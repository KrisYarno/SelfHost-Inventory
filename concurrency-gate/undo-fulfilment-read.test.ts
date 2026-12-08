/**
 * concurrency-gate/undo-fulfilment-read.test.ts — THE UNDO FULFILMENT READ ON
 * REAL MYSQL (plan 2026-12-07-undo-fulfilment REV 1.4, UF-OC-14 as amended by
 * UF-G1R-2 and UF-OCR-5; milestone M1a).
 *
 * The unit suite (`__tests__/unit/lib/orders/undo-fulfilment.test.ts`) and the
 * route suite fake Prisma and evaluate the row SQL's meaning in memory, so
 * they prove the derivation and the projection, never the SQL or the writers'
 * real shapes. This file reads ledgers WRITTEN BY THE REAL WRITE PATHS:
 *
 *   - the fulfil route (`POST /api/orders/[orderId]/fulfill` ->
 *     `fulfillExternalOrder`): SALE rows, its `EXTERNAL_ORDER_FULFILLMENT` /
 *     `_PARTIAL_` event and its `fulfillment` attempt, under one minted batch,
 *     and the bundle snapshot freeze;
 *   - the unfulfill route (`POST /api/orders/[orderId]/unfulfill`, today's
 *     behaviour, no flag): CORRECTION rows and its
 *     `EXTERNAL_ORDER_UNFULFILLMENT` event under ONE minted batch;
 *   - the workbench's manual leg (`POST /api/inventory/deduct-simple`, the
 *     order chip with the order picked): stamped SALE rows;
 *   - the batch reverse (`POST /api/inventory/batches/[batchId]/reverse`):
 *     CORRECTION rows under a NEW batch with `INVENTORY_BATCH_REVERSE`.
 *
 * Every case reads with `readUndoFulfilment` on the injected client and
 * asserts the read's numbers EQUAL the `product_locations` deltas the routes
 * really made:
 *   (a) a fulfil at L1 is listed at L1, maxUnits = the units L1 lost;
 *   (b) the same order partly unfulfilled through the real route: maxUnits
 *       reduced to what L1 is still short; then the read's own line POSTed to
 *       today's unfulfill route puts L1 back exactly, and a second read lists
 *       nothing;
 *   (c) fulfil at L2, the toast's unfulfil at L2 (nothing listed), refulfil at
 *       L1: listed at L1 (the zero net at L2 ignored, UF-G1R-2);
 *   (d) one line fulfilled at L1 and at L2: split-location;
 *   (e) two stamped manual SALEs, one reversed: the manual leg is the
 *       unreversed one, the fulfilled line beside it is untouched by both;
 *   (f) a bundle: its components at one location, then the bundle undone
 *       through today's unfulfill route (its first caller with a bundle line).
 * And every read is WRITE-FREE: `CHECKSUM TABLE` of the six tables the read
 * touches is unchanged across each read.
 *
 * THE WRITE (milestone M1b; U-9 as amended by UF-G1R-5, UF-OCR-5 and UF-OCR-7;
 * K-6; UF-OCR-8): the read's own lines POSTed to the real unfulfill route WITH
 * `expect: "ledger"`, which re-derives the verdict with the same helper INSIDE
 * its order lock and refuses the whole request on any disagreement:
 *   (g) the read's lines POSTed back: 200 with `ledgerChecked: true`;
 *       `product_locations` gains EXACTLY the read's units at the read's
 *       locations and nothing anywhere else; no order-status push (K-6) while
 *       the stock push runs; a second read lists nothing;
 *   (h) the wrong location under the flag: 409 `UNDO_LEDGER_MISMATCH`, and
 *       `CHECKSUM TABLE` of every table the route writes is unchanged; any
 *       other flag value is the schema's 400 on the wire;
 *   (i) THE RACE: two POSTs of the same full line with the flag, OBSERVED
 *       queued together on the order lock (a third session holds it until the
 *       engine shows both waiting). The lock serialises them and the second
 *       derivation no longer lists the line: exactly one 200, the other
 *       DETERMINISTICALLY the 409; the stock restored once;
 *   (j) a bundle undone under the flag at its ONE location (L2, never a
 *       default): every component restored there, exactly.
 *
 * THE FIX ROUND (FR1, after the server-side code review):
 *   (k) a REMAP through the real product-links route (DELETE the line's link,
 *       POST a link for the same store product to another product, whose
 *       backfill re-links the line): the read refuses the line `untraceable`
 *       and, the line being refused, the manual leg keeps its count (FR1-3's
 *       narrow rule); a flagged POST with the old product is the 409;
 *   (l) a NON-ADMIN member's flagged POST: 200, written as that member;
 *   (m) cancelled ON THE WIRE: a native-cancelled order with a paid internal
 *       status, POSTed with the flag through the real handler, is a 400
 *       `ORDER_CANCELLED` with exactly `{ error, code }`, CHECKSUM-identical;
 *   (n) THE PARTIAL RACE (FR1-1, FR1-4 as narrowed by FR2): two flagged POSTs
 *       each undoing 2 of 5 with `expectedUnits: 5`, observed queued as in (i):
 *       one 200, one 409; the stock +2 once, `fulfilledQty` 3; the order no
 *       longer fulfilled (`fulfilledAt`/`fulfilledBy` cleared) but STILL
 *       stocked out with its stamps, because 3 units are still out (UF-FD1-1).
 *       The proof that matters: the store's REAL delete webhook
 *       (`POST /api/webhooks/[integrationId]`, `order.deleted`, the body
 *       HMAC-signed with this file's store secret and verified by the real
 *       WooCommerce adapter, as `concurrency-4.test.ts` scenario 11c does)
 *       then answers `protected`, and the order and its line are still there;
 *   (o) a re-sent identical partial body after a success (FR1-1): the 409,
 *       CHECKSUM-identical;
 *   (p) a pre-stamping history (FR1-2): the same ledger, offered while its
 *       older fulfil and undo rows are stamped to the order, refused once they
 *       are not (the shape written before the rows were stamped), and the
 *       flagged POST of what was offered is the 409.
 * They live in this file, not their own, so the lane keeps ONE fixture
 * products writer for `no-mirror-writes.test.ts`'s allowlist to name.
 *
 * THE BELT (the explain file's ritual). `beforeAll` sets `DATABASE_URL` from
 * the harness state and calls `jest.resetModules()` BEFORE the first app
 * import, every app import is dynamic, and BOTH the injected client and the
 * `@/lib/prisma` singleton (which the routes use) must answer
 * `SELECT DATABASE()` with the gate's database before a single row is written.
 *
 * THE MOCKS (`concurrency-4.test.ts`'s set, for the same reasons): the session
 * guard and CSRF (the gate never authenticates), the in-memory rate limit, and
 * egress (a blocked order-status push would commit a `platform_write_attempts`
 * row and an INTEGRATION audit row no cleanup names; the stock push is
 * fire-and-forget on a singleton this file disconnects). The belt that proves
 * the egress mock held is the last test. Both pushes are jest.fns, so the
 * write cases also prove K-6 on the real route.
 *
 * ISOLATION: users 9501-9503, products 9501-9520, and every company,
 * integration, link, order and item id prefixed `ufr-` (no other gate file
 * names a 95xx id or a `ufr-` id, grepped 2026-12-07). Everything the routes
 * wrote is taken back in `afterAll` by those ids, by the batch ids derived
 * from this file's own ledger rows, by this file's store (the link (k)'s
 * POST mints) and by this file's users (the mapping events (k) files); (n)'s
 * webhook delivery claim goes by this file's store (a `protected` delete
 * files no event; its health fields live on this file's own integration); the
 * last test proves the residue is zero,
 * so no table-wide count another gate file pins (`concurrency.test.ts`
 * scenario 2's absolute audit count) moves.
 *
 * AUTHORED IN M1a (the read) AND M1b (the write), RUN BY THE CONCURRENCY GATE
 * (the disposable-fixture carve-out).
 */

import { createHmac } from "crypto";

import type { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { openClient } from "./clients";
import { LOCATION_MAIN, LOCATION_SECOND } from "./seed";
import { GATE_DB_NAME, gateDatabaseUrl } from "./state";

/** The session the guards would have returned: this file's own admin (a real user row, for the FKs). */
const mockUfrSession = {
  id: 9501,
  email: "ufr-admin@concurrency.invalid",
  name: "UFR Admin",
  isAdmin: true,
  isApproved: true,
  defaultLocationId: 1,
};

/** (l): a member of the order's company, not an admin (a real user row). */
const mockUfrMemberSession = {
  id: 9502,
  email: "ufr-user-9502@concurrency.invalid",
  name: "UFR Member",
  isAdmin: false,
  isApproved: true,
  defaultLocationId: 1,
};

jest.mock("@/lib/api-utils", () => ({
  ...jest.requireActual("@/lib/api-utils"),
  requireApproved: jest.fn(async () => ({ user: mockUfrSession })),
  // (k): the product-links route asks for an admin; the real one would call the real session.
  requireAdmin: jest.fn(async () => ({ user: mockUfrSession })),
  requireCSRF: jest.fn(async () => undefined),
}));

jest.mock("@/lib/rateLimit", () => ({
  ...jest.requireActual("@/lib/rateLimit"),
  enforceRateLimit: jest.fn(() => ({})),
}));

jest.mock("@/lib/external-orders/shared", () => ({
  ...jest.requireActual("@/lib/external-orders/shared"),
  pushOrderStatusToExternal: jest.fn(async () => ({ success: false, blockedReason: "gate" })),
}));

jest.mock("@/lib/external-orders/stock-sync", () => ({
  ...jest.requireActual("@/lib/external-orders/stock-sync"),
  pushStockForProducts: jest.fn(async () => undefined),
}));

type UndoModule = typeof import("@/lib/orders/undo-fulfilment");
type GuardModule = typeof import("@/types/undo-fulfilment");
type PiiModule = typeof import("@/lib/reconciliation/pii");
type SingleArgRoute = { POST: (request: NextRequest) => Promise<Response> };
type ParamRoute<P> = { POST: (request: NextRequest, ctx: { params: P }) => Promise<Response> };
type LinksRoute = ParamRoute<{ id: string }> & {
  DELETE: (request: NextRequest, ctx: { params: { id: string } }) => Promise<Response>;
};

let undo: UndoModule;
let guard: GuardModule;
let pii: PiiModule;
let fulfillRoute: ParamRoute<{ orderId: string }>;
let unfulfillRoute: ParamRoute<{ orderId: string }>;
let deductSimpleRoute: SingleArgRoute;
let reverseRoute: ParamRoute<{ batchId: string }>;
let linksRoute: LinksRoute;
/** FR2 (UF-FD1-1): the store's delete webhook, driven with a REALLY signed body. */
let webhookRoute: ParamRoute<{ integrationId: string }>;
let requireApprovedMock: jest.Mock;
let pushOrderStatus: jest.Mock;
let pushStock: jest.Mock;
let client: PrismaClient;
let singleton: PrismaClient;

// --------------------------------------------------------------------------
// The fixture
// --------------------------------------------------------------------------

const NOW = new Date("2026-12-07T12:00:00.000Z");
const L1 = LOCATION_MAIN;
const L2 = LOCATION_SECOND;
const OPENING = 50;

const COMPANY = "ufr-company";
const COMPANY_X = "ufr-company-x";
const COMPANY_IDS = [COMPANY, COMPANY_X];
const INT = "ufr-int";
const INTEGRATION_IDS = [INT];
/** (n): the store's webhook signing secret (a test value in the throwaway container). */
const UFR_WEBHOOK_SECRET = "ufr-webhook-secret";

/** The routes' session; reads as an admin. */
const ADMIN = { id: 9501, isAdmin: true };
/** A member of COMPANY. */
const MEMBER = { id: 9502, isAdmin: false };
/** A member of COMPANY_X only. */
const FOREIGN = { id: 9503, isAdmin: false };
const USER_IDS = [ADMIN.id, MEMBER.id, FOREIGN.id];

const P = {
  a: 9501,
  c: 9502,
  d: 9503,
  e: 9504,
  manual: 9505,
  f1: 9506,
  f2: 9507,
  // M1b's write cases.
  g1: 9508,
  g2: 9509,
  h: 9510,
  i: 9511,
  j1: 9512,
  j2: 9513,
  // FR1's cases: (k) is remapped from k to k2.
  k: 9514,
  k2: 9515,
  l: 9516,
  m: 9517,
  n: 9518,
  o: 9519,
  p: 9520,
} as const;
const PRODUCT_IDS: number[] = Object.values(P);
const productName = (id: number) => `UFR product ${id}`;

/** One order per case, each with ONE line. */
const CASES = {
  a: { order: "ufr-order-a", item: "ufr-item-a", link: "ufr-link-a", quantity: 3, productId: P.a as number | null },
  c: { order: "ufr-order-c", item: "ufr-item-c", link: "ufr-link-c", quantity: 2, productId: P.c as number | null },
  d: { order: "ufr-order-d", item: "ufr-item-d", link: "ufr-link-d", quantity: 4, productId: P.d as number | null },
  e: { order: "ufr-order-e", item: "ufr-item-e", link: "ufr-link-e", quantity: 2, productId: P.e as number | null },
  f: { order: "ufr-order-f", item: "ufr-item-f", link: "ufr-link-f", quantity: 1, productId: null as number | null },
};
type WriteLine = { item: string; link: string; quantity: number; productId: number | null };

/** M1b's and FR1's write cases: one order each; (g) carries TWO single lines, (j) one bundle line. */
const WRITE_CASES: Record<"g" | "h" | "i" | "j" | "k" | "l" | "m" | "n" | "o" | "p", { order: string; lines: WriteLine[] }> = {
  g: {
    order: "ufr-order-g",
    lines: [
      { item: "ufr-item-g1", link: "ufr-link-g1", quantity: 3, productId: P.g1 },
      { item: "ufr-item-g2", link: "ufr-link-g2", quantity: 2, productId: P.g2 },
    ],
  },
  h: { order: "ufr-order-h", lines: [{ item: "ufr-item-h", link: "ufr-link-h", quantity: 2, productId: P.h }] },
  i: { order: "ufr-order-i", lines: [{ item: "ufr-item-i", link: "ufr-link-i", quantity: 4, productId: P.i }] },
  j: { order: "ufr-order-j", lines: [{ item: "ufr-item-j", link: "ufr-link-j", quantity: 2, productId: null }] },
  k: { order: "ufr-order-k", lines: [{ item: "ufr-item-k", link: "ufr-link-k", quantity: 2, productId: P.k }] },
  l: { order: "ufr-order-l", lines: [{ item: "ufr-item-l", link: "ufr-link-l", quantity: 2, productId: P.l }] },
  m: { order: "ufr-order-m", lines: [{ item: "ufr-item-m", link: "ufr-link-m", quantity: 2, productId: P.m }] },
  n: { order: "ufr-order-n", lines: [{ item: "ufr-item-n", link: "ufr-link-n", quantity: 5, productId: P.n }] },
  o: { order: "ufr-order-o", lines: [{ item: "ufr-item-o", link: "ufr-link-o", quantity: 5, productId: P.o }] },
  p: { order: "ufr-order-p", lines: [{ item: "ufr-item-p", link: "ufr-link-p", quantity: 4, productId: P.p }] },
};
const WRITE_LINES = Object.values(WRITE_CASES).flatMap((w) => w.lines.map((line) => ({ ...line, order: w.order })));
const WRITE_ORDER_IDS = Object.values(WRITE_CASES).map((w) => w.order);

const ORDER_IDS = [...Object.values(CASES).map((c) => c.order), ...WRITE_ORDER_IDS];
const ITEM_IDS = [...Object.values(CASES).map((c) => c.item), ...WRITE_LINES.map((line) => line.item)];
const LINK_IDS = [...Object.values(CASES).map((c) => c.link), ...WRITE_LINES.map((line) => line.link)];

/** Seeded so the projection has something to leave out. */
const PII_MARKERS = ["ufr-customer-secret", "ufr-payload-secret", "ufr-variant-secret", "ufr-store-url-secret", "ufr-sku-secret"];

async function seedFixture(): Promise<void> {
  await client.user.createMany({
    data: USER_IDS.map((id) => ({
      id,
      username: `ufr-user-${id}`,
      email: `ufr-user-${id}@concurrency.invalid`,
      isAdmin: id === ADMIN.id,
      isApproved: true,
      defaultLocationId: L1,
    })),
  });
  await client.company.createMany({
    data: [
      { id: COMPANY, name: "UFR Company", slug: "ufr-company" },
      { id: COMPANY_X, name: "UFR Company X", slug: "ufr-company-x" },
    ],
  });
  await client.userCompany.createMany({
    data: [
      { userId: ADMIN.id, companyId: COMPANY },
      { userId: MEMBER.id, companyId: COMPANY },
      { userId: FOREIGN.id, companyId: COMPANY_X },
    ],
  });
  // The signing secret is stored PLAIN (`resolveWebhookSecret` accepts both shapes; no ENCRYPTION_KEY), for (n)'s webhook.
  await client.integration.create({
    data: {
      id: INT,
      companyId: COMPANY,
      platform: "WOOCOMMERCE",
      name: "UFR Store",
      storeUrl: "https://ufr-store-url-secret.invalid",
      webhookSecret: UFR_WEBHOOK_SECRET,
    },
  });
  // `lowStockThreshold` has NO default since lane 3, so every row names it.
  await client.product.createMany({
    data: PRODUCT_IDS.map((id) => ({
      id,
      name: productName(id),
      baseName: null,
      unit: null,
      numericValue: null,
      location: L1,
      costPrice: null,
      retailPrice: null,
      lowStockThreshold: null,
    })),
  });
  await client.product_locations.createMany({
    data: PRODUCT_IDS.flatMap((productId) =>
      [L1, L2].map((locationId) => ({ productId, locationId, quantity: OPENING, minQuantity: 0, version: 0 })),
    ),
  });
  await client.productLink.createMany({
    data: Object.values(CASES).map((c) => ({
      id: c.link,
      integrationId: INT,
      externalProductId: `ext-${c.link}`,
      internalProductId: c.productId,
      isBundle: c.productId === null,
    })),
  });
  // The bundle: one of f1 and TWO of f2 per unit, so the multiplier is a real claim.
  await client.bundleComponent.createMany({
    data: [
      { productLinkId: CASES.f.link, internalProductId: P.f1, quantity: 1, sortOrder: 0 },
      { productLinkId: CASES.f.link, internalProductId: P.f2, quantity: 2, sortOrder: 1 },
    ],
  });
  await client.externalOrder.createMany({
    data: ORDER_IDS.map((id, index) => ({
      id,
      companyId: COMPANY,
      integrationId: INT,
      externalId: `ext-${id}`,
      orderNumber: `UFR-${2001 + index}`,
      internalStatus: "processing",
      nativeStatus: "processing",
      total: "12.34",
      rawPayload: { marker: "ufr-payload-secret" },
      customerName: "UFR Customer",
      customerEmail: "ufr-customer-secret@concurrency.invalid",
    })),
  });
  // The bundle's snapshot is left NULL: the fulfil route freezes it, as in production.
  await client.externalOrderItem.createMany({
    data: Object.values(CASES).map((c) => ({
      id: c.item,
      orderId: c.order,
      externalItemId: `ext-${c.item}`,
      externalProductId: `ext-${c.link}`,
      name: `UFR line ${c.item}`,
      variantName: "ufr-variant-secret",
      sku: "ufr-sku-secret",
      quantity: c.quantity,
      price: 0,
      productLinkId: c.link,
      isMapped: true,
    })),
  });

  // M1b's write cases (their orders are in ORDER_IDS, seeded above): their
  // links, the bundle's components (j1 x1, j2 x2) and their lines, in the same
  // shapes.
  await client.productLink.createMany({
    data: WRITE_LINES.map((line) => ({
      id: line.link,
      integrationId: INT,
      externalProductId: `ext-${line.link}`,
      internalProductId: line.productId,
      isBundle: line.productId === null,
    })),
  });
  await client.bundleComponent.createMany({
    data: [
      { productLinkId: "ufr-link-j", internalProductId: P.j1, quantity: 1, sortOrder: 0 },
      { productLinkId: "ufr-link-j", internalProductId: P.j2, quantity: 2, sortOrder: 1 },
    ],
  });
  await client.externalOrderItem.createMany({
    data: WRITE_LINES.map((line) => ({
      id: line.item,
      orderId: line.order,
      externalItemId: `ext-${line.item}`,
      externalProductId: `ext-${line.link}`,
      name: `UFR line ${line.item}`,
      variantName: "ufr-variant-secret",
      sku: "ufr-sku-secret",
      quantity: line.quantity,
      price: 0,
      productLinkId: line.link,
      isMapped: true,
    })),
  });
}

/** FK order. Every statement names this file's ids, or batch ids derived from this file's own ledger rows. Idempotent. */
async function removeFixture(): Promise<void> {
  const batchIds = (
    await client.inventory_logs.findMany({
      where: { productId: { in: PRODUCT_IDS }, batchId: { not: null } },
      select: { batchId: true },
      distinct: ["batchId"],
    })
  ).flatMap((row) => (row.batchId === null ? [] : [row.batchId]));
  await client.inventory_logs.deleteMany({ where: { productId: { in: PRODUCT_IDS } } });
  await client.orderAttributionAttempt.deleteMany({ where: { batchId: { in: batchIds } } });
  await client.auditLog.deleteMany({
    where: {
      OR: [
        { batchId: { in: batchIds } },
        { entityType: "ORDER", entityId: { in: ORDER_IDS } },
        // (k)'s MAPPING events, filed by this file's admin.
        { userId: { in: USER_IDS } },
      ],
    },
  });
  await client.externalOrderItem.deleteMany({ where: { id: { in: ITEM_IDS } } });
  // The links' BundleComponents cascade; (k)'s POST minted one more link under this file's store.
  await client.productLink.deleteMany({ where: { OR: [{ id: { in: LINK_IDS } }, { integrationId: { in: INTEGRATION_IDS } }] } });
  await client.externalOrder.deleteMany({ where: { id: { in: ORDER_IDS } } });
  // (n)'s webhook delivery claim (it would cascade with the store; named so the residue can say so).
  await client.webhookDelivery.deleteMany({ where: { integrationId: { in: INTEGRATION_IDS } } });
  await client.integration.deleteMany({ where: { id: { in: INTEGRATION_IDS } } });
  await client.userCompany.deleteMany({ where: { userId: { in: USER_IDS } } });
  await client.product_locations.deleteMany({ where: { productId: { in: PRODUCT_IDS } } });
  await client.product.deleteMany({ where: { id: { in: PRODUCT_IDS } } });
  await client.user.deleteMany({ where: { id: { in: USER_IDS } } });
  await client.company.deleteMany({ where: { id: { in: COMPANY_IDS } } });
}

// --------------------------------------------------------------------------

beforeAll(async () => {
  // In order, for a reason: the singleton binds DATABASE_URL at construction,
  // so the URL is set and the registry cleared BEFORE the first app import.
  process.env.DATABASE_URL = gateDatabaseUrl();
  jest.resetModules();

  undo = await import("@/lib/orders/undo-fulfilment");
  guard = await import("@/types/undo-fulfilment");
  pii = await import("@/lib/reconciliation/pii");
  fulfillRoute = (await import("@/app/api/orders/[orderId]/fulfill/route")) as unknown as ParamRoute<{ orderId: string }>;
  unfulfillRoute = (await import("@/app/api/orders/[orderId]/unfulfill/route")) as unknown as ParamRoute<{
    orderId: string;
  }>;
  deductSimpleRoute = (await import("@/app/api/inventory/deduct-simple/route")) as unknown as SingleArgRoute;
  reverseRoute = (await import("@/app/api/inventory/batches/[batchId]/reverse/route")) as unknown as ParamRoute<{
    batchId: string;
  }>;
  linksRoute = (await import("@/app/api/products/[id]/links/route")) as unknown as LinksRoute;
  webhookRoute = (await import("@/app/api/webhooks/[integrationId]/route")) as unknown as ParamRoute<{
    integrationId: string;
  }>;
  // The SAME registry the routes resolved: (l) swaps the session for one call.
  requireApprovedMock = (await import("@/lib/api-utils")).requireApproved as unknown as jest.Mock;
  // The SAME registry the routes resolved: these are the mocks they call (M1b's K-6 pins).
  pushOrderStatus = (await import("@/lib/external-orders/shared")).pushOrderStatusToExternal as unknown as jest.Mock;
  pushStock = (await import("@/lib/external-orders/stock-sync")).pushStockForProducts as unknown as jest.Mock;
  singleton = (await import("@/lib/prisma")).default;
  client = openClient();

  // FAIL CLOSED, before a single write.
  for (const [label, candidate] of [
    ["the injected client", client],
    ["the @/lib/prisma singleton", singleton],
  ] as const) {
    const rows = await candidate.$queryRawUnsafe<{ db: string | null }[]>("SELECT DATABASE() AS db");
    if (rows[0]?.db !== GATE_DB_NAME) {
      throw new Error(
        `${label} connected to "${rows[0]?.db}" instead of "${GATE_DB_NAME}" — refusing to seed, write or ` +
          "read the undo read's fixture against anything but the throwaway container",
      );
    }
  }

  await removeFixture();
  await seedFixture();
});

afterAll(async () => {
  try {
    if (client) await removeFixture();
  } finally {
    if (client) await client.$disconnect();
    if (singleton) await singleton.$disconnect();
  }
});

// --------------------------------------------------------------------------
// Helpers
// --------------------------------------------------------------------------

type RouteAnswer = { status: number; body: Record<string, any> };

async function post(route: SingleArgRoute, path: string, body: unknown): Promise<RouteAnswer> {
  const request = new NextRequest(`http://concurrency-gate.invalid${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const response = await route.POST(request);
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

async function postParam<P>(route: ParamRoute<P>, path: string, params: P, body?: unknown): Promise<RouteAnswer> {
  const request = new NextRequest(
    `http://concurrency-gate.invalid${path}`,
    body === undefined
      ? { method: "POST" }
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  );
  const response = await route.POST(request, { params });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

/** The REAL fulfil route: `quantity` of the order's one line at `locationId`. */
async function fulfil(orderId: string, itemId: string, quantity: number, locationId: number): Promise<void> {
  const answer = await postParam(fulfillRoute, `/api/orders/${orderId}/fulfill`, { orderId }, {
    locationId,
    items: [{ itemId, quantity }],
  });
  expect(answer.status).toBe(200);
  expect(answer.body.results.fulfilled).toHaveLength(1);
  expect(answer.body.results.skipped).toEqual([]);
  expect(answer.body.results.failed).toEqual([]);
}

/** TODAY's unfulfill route (no flag): the body the toast sends. */
async function unfulfil(
  orderId: string,
  item: { itemId: string; productId: number; quantity: number; locationId: number },
): Promise<RouteAnswer> {
  const answer = await postParam(unfulfillRoute, `/api/orders/${orderId}/unfulfill`, { orderId }, { items: [item] });
  expect(answer.status).toBe(200);
  expect(answer.body.skipped).toEqual([]);
  expect(answer.body.restored).toHaveLength(1);
  return answer;
}

/** The workbench's manual leg: deduct-simple with the order chip and the order picked (stamped). */
async function manualSale(orderId: string, productId: number, quantity: number, locationId: number): Promise<string> {
  const answer = await post(deductSimpleRoute, "/api/inventory/deduct-simple", {
    locationId,
    items: [{ productId, quantity }],
    intent: "order",
    selectedExternalOrderId: orderId,
  });
  expect(answer.status).toBe(200);
  expect(typeof answer.body.batchId).toBe("string");
  return String(answer.body.batchId);
}

/** The batch reverse: no body. */
async function reverseBatch(batchId: string): Promise<void> {
  const answer = await postParam(reverseRoute, `/api/inventory/batches/${batchId}/reverse`, { batchId });
  expect(answer.status).toBe(200);
}

/** On-hand at one key, from the one table every stock write moves. */
async function onHand(productId: number, locationId: number): Promise<number> {
  const row = await client.product_locations.findFirst({ where: { productId, locationId }, select: { quantity: true } });
  if (row === null) throw new Error(`no product_locations row for ${productId}@${locationId}`);
  return row.quantity;
}

/** How many units the routes took out of a key, net (OPENING - on-hand). */
const short = async (productId: number, locationId: number) => OPENING - (await onHand(productId, locationId));

/** The tables a read must never touch, by MySQL's own CHECKSUM TABLE. */
const CHECKSUMMED_TABLES = [
  "inventory_logs",
  "audit_logs",
  "order_attribution_attempts",
  "external_orders",
  "external_order_items",
  "product_locations",
];

async function checksums(): Promise<Record<string, string>> {
  // CHECKSUM TABLE answers (Table, Checksum), read by POSITION (the explain file's note).
  const rows = await client.$queryRawUnsafe<Array<Record<string, unknown>>>(`CHECKSUM TABLE ${CHECKSUMMED_TABLES.join(", ")}`);
  const out: Record<string, string> = {};
  for (const row of rows) {
    const [table, checksum] = Object.values(row);
    if (typeof table !== "string" || checksum === null || checksum === undefined) {
      throw new Error(`no checksum in a CHECKSUM TABLE row with ${Object.keys(row).length} columns`);
    }
    out[table] = String(checksum);
  }
  expect(Object.keys(out)).toHaveLength(CHECKSUMMED_TABLES.length);
  return out;
}

/** The read, as the wire carries it, proven write-free around itself and shape-checked by the client's guard. */
async function read(orderId: string, user: { id: number; isAdmin: boolean } = ADMIN): Promise<any> {
  const before = await checksums();
  const reply = JSON.parse(JSON.stringify(await undo.readUndoFulfilment(client, { orderId, user, now: NOW })));
  expect(await checksums()).toEqual(before);
  expect(guard.isUndoFulfilmentReply(reply)).toBe(true);
  return reply;
}

const single = (c: { item: string }, productId: number, locationId: number, maxUnits: number) => ({
  itemId: c.item,
  lineName: `UFR line ${c.item}`,
  productId,
  productName: productName(productId),
  components: null,
  locationId,
  locationName: locationId === L1 ? "Gate Main" : "Gate Overflow",
  maxUnits,
  isBundle: false,
});

// --------------------------------------------------------------------------
// M1b's helpers: the write under the flag
// --------------------------------------------------------------------------

/** The REAL unfulfill route with whatever body the case sends; the answer, unjudged. */
function postUnfulfill(orderId: string, body: unknown): Promise<RouteAnswer> {
  return postParam(unfulfillRoute, `/api/orders/${orderId}/unfulfill`, { orderId }, body);
}

/**
 * The dialog's body (U-4): the read's own lines, the host's notes, the flag; a bundle sends components[0]
 * (UF-OCR-5); every item carries the `maxUnits` it read as `expectedUnits` (FR1-1).
 */
function undoBody(lines: any[]): { items: Array<Record<string, number | string>>; notes: string; expect: "ledger" } {
  return {
    items: lines.map((line) => ({
      itemId: line.itemId,
      productId: line.isBundle ? line.components[0].productId : line.productId,
      quantity: line.maxUnits,
      locationId: line.locationId,
      expectedUnits: line.maxUnits,
    })),
    notes: "Undone from the Orders page",
    expect: "ledger",
  };
}

/** Every fixture key's on-hand, as `product@location`. */
async function stock(): Promise<Record<string, number>> {
  const rows = await client.product_locations.findMany({
    where: { productId: { in: PRODUCT_IDS } },
    select: { productId: true, locationId: true, quantity: true },
  });
  expect(rows).toHaveLength(PRODUCT_IDS.length * 2);
  return Object.fromEntries(rows.map((row) => [`${row.productId}@${row.locationId}`, row.quantity]));
}

/** What moved between two `stock()` reads: only the keys that changed. */
function moved(before: Record<string, number>, after: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of Object.keys(after)) {
    const delta = after[key] - before[key];
    if (delta !== 0) out[key] = delta;
  }
  return out;
}

/** What the read says its lines put back, per `product@location`. */
function expectedGain(lines: any[]): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (productId: number, locationId: number, units: number) => {
    const key = `${productId}@${locationId}`;
    out[key] = (out[key] ?? 0) + units;
  };
  for (const line of lines) {
    if (line.isBundle) for (const component of line.components) add(component.productId, line.locationId, component.units);
    else add(line.productId, line.locationId, line.maxUnits);
  }
  return out;
}

/** The unfulfill route's put-back events for one order. */
function unfulfilEvents(orderId: string): Promise<number> {
  return client.auditLog.count({
    where: { actionType: "EXTERNAL_ORDER_UNFULFILLMENT", entityType: "ORDER", entityId: orderId },
  });
}

async function fulfilledQty(itemId: string): Promise<number> {
  const row = await client.externalOrderItem.findUnique({ where: { id: itemId }, select: { fulfilledQty: true } });
  if (row === null) throw new Error(`no item ${itemId}`);
  return row.fulfilledQty;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Block until `parties` DISTINCT transactions are WAITING on a row lock of the
 * gate database's `external_orders` (the order lock), scoped by schema and
 * table as `concurrency-4.test.ts`'s rendezvous is (`data_lock_waits` alone is
 * server-wide). Distinct requesters, because a waiter queued behind another
 * waiter can appear once per blocker. The gate's doctrine: simultaneity is
 * OBSERVED, never inferred.
 */
async function waitForOrderLockWaiters(probe: PrismaClient, parties: number, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await probe.$queryRawUnsafe<{ n: bigint | number }[]>(
      `SELECT COUNT(DISTINCT w.REQUESTING_ENGINE_TRANSACTION_ID) AS n
         FROM performance_schema.data_lock_waits w
         JOIN performance_schema.data_locks l ON l.ENGINE_LOCK_ID = w.REQUESTING_ENGINE_LOCK_ID
        WHERE l.OBJECT_SCHEMA = ? AND l.OBJECT_NAME = 'external_orders' AND l.LOCK_STATUS = 'WAITING'`,
      GATE_DB_NAME,
    );
    if (Number(rows[0]?.n ?? 0) >= parties) return true;
    await sleep(10);
  }
  return false;
}

const MISMATCH_BODY = {
  error: "The order changed while this was open. Nothing was put back.",
  code: "UNDO_LEDGER_MISMATCH",
};

// --------------------------------------------------------------------------
// FR1's helpers
// --------------------------------------------------------------------------

const CANCELLED_BODY = { error: "Cannot unfulfill cancelled order", code: "ORDER_CANCELLED" };

/** A partial undo of ONE read line, as the dialog sends it: `quantity` of it, the `maxUnits` it read as `expectedUnits`. */
function partialBody(line: any, quantity: number): ReturnType<typeof undoBody> {
  const body = undoBody([line]);
  return { ...body, items: [{ ...body.items[0], quantity }] };
}

/** The order's fulfilled signals (FR1-4). */
async function fulfilledSignals(orderId: string) {
  const row = await client.externalOrder.findUnique({
    where: { id: orderId },
    select: { stockedOut: true, stockedOutAt: true, stockedOutBy: true, fulfilledAt: true, fulfilledBy: true },
  });
  if (row === null) throw new Error(`no order ${orderId}`);
  return row;
}

/**
 * FR2 (UF-FD1-1): the store's `order.deleted` delivery for one of this file's
 * orders, through the REAL webhook route. The body is Base64 HMAC-SHA256
 * signed with the store's secret, exactly as WooCommerce signs a delivery, and
 * verified by the REAL adapter (`concurrency-4.test.ts` scenario 11c's idiom).
 * The dedup key is sha256(body), so each order gets one delivery.
 */
async function postDeleteWebhook(orderId: string): Promise<RouteAnswer> {
  const rawBody = JSON.stringify({ id: `ext-${orderId}` });
  const request = new NextRequest(`http://concurrency-gate.invalid/api/webhooks/${INT}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-WC-Webhook-Signature": createHmac("sha256", UFR_WEBHOOK_SECRET).update(rawBody).digest("base64"),
      "X-WC-Webhook-Topic": "order.deleted",
      "X-WC-Webhook-ID": `ufr-wh-${orderId}`,
    },
    body: rawBody,
  });
  const response = await webhookRoute.POST(request, { params: { integrationId: INT } });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

/**
 * Two POSTs of the same body, OBSERVED queued together on the order lock,
 * exactly as case (i) arranges them: a third session holds the order's row lock
 * while both are sent and lets go only once the engine shows both waiting.
 */
async function raceOnTheOrderLock(orderId: string, body: unknown): Promise<{ bothQueued: boolean; answers: RouteAnswer[] }> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held!: () => void;
  const holding = new Promise<void>((resolve) => {
    held = resolve;
  });
  const holder = client.$transaction(
    async (tx) => {
      await tx.$queryRawUnsafe("SELECT id FROM external_orders WHERE id = ? FOR UPDATE", orderId);
      held();
      await released;
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
  let racers: Promise<RouteAnswer[]> | undefined;
  let bothQueued = false;
  try {
    await holding;
    racers = Promise.all([postUnfulfill(orderId, body), postUnfulfill(orderId, body)]);
    bothQueued = await waitForOrderLockWaiters(client, 2);
  } finally {
    release();
    await holder;
  }
  return { bothQueued, answers: await racers };
}

/** The REAL product-links route's DELETE: unlink `linkId` from `productId`. */
async function deleteLink(productId: number, linkId: string): Promise<RouteAnswer> {
  const request = new NextRequest(
    `http://concurrency-gate.invalid/api/products/${productId}/links?linkId=${encodeURIComponent(linkId)}`,
    { method: "DELETE" },
  );
  const response = await linksRoute.DELETE(request, { params: { id: String(productId) } });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

// --------------------------------------------------------------------------

describe("the undo fulfilment read on real MySQL, over the real writers' ledgers (UF-OC-14)", () => {
  jest.setTimeout(120_000);

  test("(a) a fulfil at L1: listed at L1, maxUnits = the units L1 lost; the scope holds on real rows", async () => {
    const c = CASES.a;
    await fulfil(c.order, c.item, 3, L1);

    const reply = await read(c.order);
    expect(reply).toMatchObject({ orderId: c.order, orderNumber: "UFR-2001", storeName: "UFR Store", cancelled: false });
    expect(reply.lines).toEqual([single(c, P.a, L1, 3)]);
    expect(reply.refused).toEqual([]);
    expect(reply.manualLeg).toEqual({ units: 0 });
    // The read's number is the stock the route really moved.
    expect(await short(P.a, L1)).toBe(reply.lines[0].maxUnits);
    expect(await short(P.a, L2)).toBe(0);

    // A member reads the same; another company's member gets the missing-order 404.
    expect(await read(c.order, MEMBER)).toEqual(reply);
    const notFound = { statusCode: 404, code: "NOT_FOUND", message: "Order not found" };
    await expect(undo.readUndoFulfilment(client, { orderId: c.order, user: FOREIGN, now: NOW })).rejects.toMatchObject(notFound);
    await expect(undo.readUndoFulfilment(client, { orderId: "ufr-no-such-order", user: MEMBER, now: NOW })).rejects.toMatchObject(
      notFound,
    );

    // The projection on a real reply: no customer, payload, variant, SKU or store URL.
    expect(() => pii.assertNoPiiKeys(reply)).not.toThrow();
    const text = JSON.stringify(reply);
    for (const marker of PII_MARKERS) expect(text).not.toContain(marker);
    expect(text).not.toContain(COMPANY);
  });

  test("(b) the same order partly unfulfilled through the REAL route: maxUnits reduced; the read's line POSTed back puts L1 back exactly", async () => {
    const c = CASES.a;
    await unfulfil(c.order, { itemId: c.item, productId: P.a, quantity: 1, locationId: L1 });

    const reply = await read(c.order);
    expect(reply.lines).toEqual([single(c, P.a, L1, 2)]);
    expect(await short(P.a, L1)).toBe(2);

    // The read's own line, as the dialog will send it, to TODAY's route (no flag).
    const [line] = reply.lines;
    await unfulfil(c.order, { itemId: line.itemId, productId: line.productId, quantity: line.maxUnits, locationId: line.locationId });
    expect(await onHand(P.a, L1)).toBe(OPENING);
    expect(await onHand(P.a, L2)).toBe(OPENING);

    // A second read: nothing left to undo.
    expect(await read(c.order)).toMatchObject({ lines: [], refused: [], manualLeg: { units: 0 } });
  });

  test("(c) fulfil at L2, the toast's unfulfil at L2, refulfil at L1: listed at L1, the zero net at L2 ignored (UF-G1R-2)", async () => {
    const c = CASES.c;
    await fulfil(c.order, c.item, 2, L2);
    await unfulfil(c.order, { itemId: c.item, productId: P.c, quantity: 2, locationId: L2 });
    // After the toast's undo the line is at fulfilledQty 0: listed nowhere.
    expect(await read(c.order)).toMatchObject({ lines: [], refused: [], manualLeg: { units: 0 } });

    await fulfil(c.order, c.item, 2, L1);
    const reply = await read(c.order);
    expect(reply.lines).toEqual([single(c, P.c, L1, 2)]);
    expect(reply.refused).toEqual([]);
    expect(await short(P.c, L1)).toBe(2);
    expect(await short(P.c, L2)).toBe(0);
  });

  test("(d) one line fulfilled at L1 AND at L2: split-location, and the stock really left both", async () => {
    const c = CASES.d;
    await fulfil(c.order, c.item, 2, L1);
    await fulfil(c.order, c.item, 2, L2);
    const reply = await read(c.order);
    expect(reply.lines).toEqual([]);
    expect(reply.refused).toEqual([{ itemId: c.item, lineName: `UFR line ${c.item}`, reason: "split-location" }]);
    expect(await short(P.d, L1)).toBe(2);
    expect(await short(P.d, L2)).toBe(2);
  });

  test("(e) the manual leg: two stamped SALEs (one of the fulfilled product), one batch-reversed — never counted as fulfilled, never subtracted from the fulfil", async () => {
    const c = CASES.e;
    await fulfil(c.order, c.item, 2, L1);
    const sameProduct = await manualSale(c.order, P.e, 3, L1);
    await manualSale(c.order, P.manual, 2, L1);

    const before = await read(c.order);
    expect(before.lines).toEqual([single(c, P.e, L1, 2)]);
    expect(before.manualLeg).toEqual({ units: 5 });
    expect((await short(P.e, L1)) - before.lines[0].maxUnits).toBe(3);

    await reverseBatch(sameProduct);
    const after = await read(c.order);
    // The reverse's CORRECTION came off the manual leg, not off the fulfil net.
    expect(after.lines).toEqual([single(c, P.e, L1, 2)]);
    expect(after.manualLeg).toEqual({ units: 2 });
    expect(await short(P.e, L1)).toBe(after.lines[0].maxUnits);
    expect(await short(P.manual, L1)).toBe(after.manualLeg.units);
  });

  test("(f) a bundle: its components at ONE location with their units; then undone through today's route, exactly (UF-OCR-5)", async () => {
    const c = CASES.f;
    await fulfil(c.order, c.item, 1, L1);
    const reply = await read(c.order);
    expect(reply.lines).toEqual([
      {
        itemId: c.item,
        lineName: `UFR line ${c.item}`,
        productId: null,
        productName: null,
        components: [
          { productId: P.f1, productName: productName(P.f1), units: 1, perBundle: 1 },
          { productId: P.f2, productName: productName(P.f2), units: 2, perBundle: 2 },
        ],
        locationId: L1,
        locationName: "Gate Main",
        maxUnits: 1,
        isBundle: true,
      },
    ]);
    for (const component of reply.lines[0].components) expect(await short(component.productId, L1)).toBe(component.units);

    // The dialog's body for a bundle: productId = components[0].productId (the bundle branch never reads it).
    const [line] = reply.lines;
    const answer = await unfulfil(c.order, {
      itemId: line.itemId,
      productId: line.components[0].productId,
      quantity: line.maxUnits,
      locationId: line.locationId,
    });
    expect(answer.body.restored[0]).toMatchObject({ isBundle: true, componentIds: [P.f1, P.f2] });
    expect(await onHand(P.f1, L1)).toBe(OPENING);
    expect(await onHand(P.f2, L1)).toBe(OPENING);
    expect(await read(c.order)).toMatchObject({ lines: [], refused: [], manualLeg: { units: 0 } });
  });

  test("an overflow on real rows: every fulfilled line too-large, no lines, no manual leg", async () => {
    const reply = JSON.parse(
      JSON.stringify(
        await undo.readUndoFulfilment(client, { orderId: CASES.e.order, user: ADMIN, now: NOW }, { rowLimit: 2 }),
      ),
    );
    expect(reply.lines).toEqual([]);
    expect(reply.manualLeg).toBeNull();
    expect(reply.refused).toEqual([{ itemId: CASES.e.item, lineName: `UFR line ${CASES.e.item}`, reason: "too-large" }]);
  });

  // ------------------------------------------------------------------------
  // M1b: the write under expect: "ledger" (U-9, K-6, UF-OCR-8)
  // ------------------------------------------------------------------------

  test("(g) the read's own lines POSTed back with the flag: 200 + ledgerChecked; exactly the read's units at the read's locations; no status push; a second read lists nothing", async () => {
    const w = WRITE_CASES.g;
    const [g1, g2] = w.lines;
    await fulfil(w.order, g1.item, 3, L1);
    await fulfil(w.order, g2.item, 2, L2);

    const reply = await read(w.order);
    expect(reply.lines).toEqual([single(g1, P.g1, L1, 3), single(g2, P.g2, L2, 2)]);
    expect(reply.refused).toEqual([]);

    const before = await stock();
    pushOrderStatus.mockClear();
    pushStock.mockClear();
    const answer = await postUnfulfill(w.order, undoBody(reply.lines));

    expect(answer.status).toBe(200);
    expect(answer.body.ledgerChecked).toBe(true);
    expect(answer.body.skipped).toEqual([]);
    expect(answer.body.restored.map((r: any) => [r.itemId, r.productId, r.quantity, r.locationId])).toEqual([
      [g1.item, P.g1, 3, L1],
      [g2.item, P.g2, 2, L2],
    ]);
    // EXACTLY the read's units at the read's locations, and nothing anywhere else.
    expect(moved(before, await stock())).toEqual(expectedGain(reply.lines));
    expect(await onHand(P.g1, L1)).toBe(OPENING);
    expect(await onHand(P.g2, L2)).toBe(OPENING);

    // K-6 on the real route: no order-status push; the stock push as ever.
    expect(pushOrderStatus).not.toHaveBeenCalled();
    expect(pushStock).toHaveBeenCalledTimes(1);
    expect(pushStock).toHaveBeenCalledWith(INT, [P.g1, P.g2]);
    // The audit event as ever: one put-back event.
    expect(await unfulfilEvents(w.order)).toBe(1);

    // A second read: nothing left to undo.
    expect(await read(w.order)).toMatchObject({ lines: [], refused: [], manualLeg: { units: 0 } });
  });

  test("(h) the wrong location under the flag: 409, and CHECKSUM TABLE of every table the route writes is unchanged; a bad flag value is a 400", async () => {
    const w = WRITE_CASES.h;
    const [h] = w.lines;
    await fulfil(w.order, h.item, 2, L1);
    const reply = await read(w.order);
    expect(reply.lines).toEqual([single(h, P.h, L1, 2)]);

    const before = await checksums();
    const stockBefore = await stock();
    const eventsBefore = await unfulfilEvents(w.order);
    const auditBefore = await client.auditLog.count();

    const body = undoBody(reply.lines);
    const answer = await postUnfulfill(w.order, { ...body, items: [{ ...body.items[0], locationId: L2 }] });

    expect(answer).toEqual({ status: 409, body: MISMATCH_BODY });
    expect(await checksums()).toEqual(before);
    expect(await stock()).toEqual(stockBefore);
    expect(await fulfilledQty(h.item)).toBe(2);
    expect(await unfulfilEvents(w.order)).toBe(eventsBefore);
    expect(await client.auditLog.count()).toBe(auditBefore);

    // Any other flag value is the schema's 400 on the wire, before any transaction.
    const badFlag = await postUnfulfill(w.order, { ...body, expect: "other" });
    expect(badFlag.status).toBe(400);
    expect(badFlag.body.code).toBe("VALIDATION_ERROR");
    expect(await checksums()).toEqual(before);

    // The read still offers the line, untouched.
    expect((await read(w.order)).lines).toEqual(reply.lines);
  });

  test("(i) the race: two POSTs of the same full line with the flag, observed queued on the order lock — exactly one 200, the other DETERMINISTICALLY the 409; stock restored once", async () => {
    const w = WRITE_CASES.i;
    const [i] = w.lines;
    await fulfil(w.order, i.item, 4, L1);
    const reply = await read(w.order);
    expect(reply.lines).toEqual([single(i, P.i, L1, 4)]);

    const before = await stock();
    const body = undoBody(reply.lines);

    // The rendezvous: a third session holds the order's row lock while BOTH
    // POSTs are sent, and lets go only once the engine shows both queued on
    // it. Neither has pinned a read view yet: the lock is statement 1.
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held!: () => void;
    const holding = new Promise<void>((resolve) => {
      held = resolve;
    });
    const holder = client.$transaction(
      async (tx) => {
        await tx.$queryRawUnsafe("SELECT id FROM external_orders WHERE id = ? FOR UPDATE", w.order);
        held();
        await released;
      },
      { maxWait: 10_000, timeout: 60_000 },
    );
    let racers: Promise<RouteAnswer[]> | undefined;
    let bothQueued = false;
    try {
      await holding;
      racers = Promise.all([postUnfulfill(w.order, body), postUnfulfill(w.order, body)]);
      bothQueued = await waitForOrderLockWaiters(client, 2);
    } finally {
      release();
      await holder;
    }
    expect(bothQueued).toBe(true);
    const answers = await racers;

    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    const winner = answers.find((a) => a.status === 200) as RouteAnswer;
    const loser = answers.find((a) => a.status === 409) as RouteAnswer;
    expect(loser.body).toEqual(MISMATCH_BODY);
    expect(winner.body.ledgerChecked).toBe(true);
    expect(winner.body.skipped).toEqual([]);
    expect(winner.body.restored.map((r: any) => [r.itemId, r.quantity, r.locationId])).toEqual([[i.item, 4, L1]]);

    // Restored ONCE: the read's units, one CORRECTION row, one put-back event.
    expect(moved(before, await stock())).toEqual(expectedGain(reply.lines));
    expect(await onHand(P.i, L1)).toBe(OPENING);
    expect(await fulfilledQty(i.item)).toBe(0);
    expect(await unfulfilEvents(w.order)).toBe(1);
    const corrections = await client.inventory_logs.findMany({
      where: { productId: P.i, logType: "CORRECTION" },
      select: { delta: true, locationId: true, orderRecordId: true },
    });
    expect(corrections).toEqual([{ delta: 4, locationId: L1, orderRecordId: w.order }]);
    expect(await read(w.order)).toMatchObject({ lines: [], refused: [] });
  });

  test("(j) a bundle under the flag: every component restored at its ONE location (L2), exactly (UF-OCR-5)", async () => {
    const w = WRITE_CASES.j;
    const [j] = w.lines;
    await fulfil(w.order, j.item, 2, L2);
    const reply = await read(w.order);
    expect(reply.lines).toEqual([
      {
        itemId: j.item,
        lineName: `UFR line ${j.item}`,
        productId: null,
        productName: null,
        components: [
          { productId: P.j1, productName: productName(P.j1), units: 2, perBundle: 1 },
          { productId: P.j2, productName: productName(P.j2), units: 4, perBundle: 2 },
        ],
        locationId: L2,
        locationName: "Gate Overflow",
        maxUnits: 2,
        isBundle: true,
      },
    ]);

    const before = await stock();
    pushOrderStatus.mockClear();
    const answer = await postUnfulfill(w.order, undoBody(reply.lines));

    expect(answer.status).toBe(200);
    expect(answer.body.ledgerChecked).toBe(true);
    expect(answer.body.skipped).toEqual([]);
    expect(answer.body.restored).toEqual([
      { itemId: j.item, quantity: 2, locationId: L2, isBundle: true, componentIds: [P.j1, P.j2] },
    ]);
    const gained = moved(before, await stock());
    expect(gained).toEqual({ [`${P.j1}@${L2}`]: 2, [`${P.j2}@${L2}`]: 4 });
    expect(gained).toEqual(expectedGain(reply.lines));
    for (const productId of [P.j1, P.j2]) {
      expect(await onHand(productId, L1)).toBe(OPENING);
      expect(await onHand(productId, L2)).toBe(OPENING);
    }
    expect(pushOrderStatus).not.toHaveBeenCalled();
    expect(await read(w.order)).toMatchObject({ lines: [], refused: [], manualLeg: { units: 0 } });
  });

  // ------------------------------------------------------------------------
  // FR1: the fix round's cases on real MySQL
  // ------------------------------------------------------------------------

  test("(k) a remap through the real product-links route: the read refuses the line untraceable, the manual leg counted; a flagged POST with the old product is the 409", async () => {
    const w = WRITE_CASES.k;
    const [k] = w.lines;
    await fulfil(w.order, k.item, 2, L1);
    const before = await read(w.order);
    expect(before.lines).toEqual([single(k, P.k, L1, 2)]);

    // The remap a user makes: unlink the store product from k, link it to k2. The POST's backfill re-links the line.
    expect((await deleteLink(P.k, k.link)).status).toBe(200);
    const created = await postParam(linksRoute, `/api/products/${P.k2}/links`, { id: String(P.k2) }, {
      integrationId: INT,
      externalProductId: `ext-${k.link}`,
    });
    expect(created.status).toBe(201);
    expect(created.body.backfilledCount).toBe(1);
    const relinked = await client.externalOrderItem.findUnique({
      where: { id: k.item },
      select: { isMapped: true, fulfilledQty: true, productLink: { select: { internalProductId: true } } },
    });
    expect(relinked).toEqual({ isMapped: true, fulfilledQty: 2, productLink: { internalProductId: P.k2 } });

    const after = await read(w.order);
    expect(after.lines).toEqual([]);
    expect(after.refused).toEqual([{ itemId: k.item, lineName: `UFR line ${k.item}`, reason: "untraceable" }]);
    // FR1-3 (narrow): k's fulfil units are expected by no line now, but the refused row discloses them, so the count stands.
    expect(after.manualLeg).toEqual({ units: 0 });

    const sums = await checksums();
    const answer = await postUnfulfill(w.order, undoBody(before.lines));
    expect(answer).toEqual({ status: 409, body: MISMATCH_BODY });
    expect(await checksums()).toEqual(sums);
    expect(await short(P.k, L1)).toBe(2);
    expect(await fulfilledQty(k.item)).toBe(2);
  });

  test("(l) a NON-ADMIN member of the order's company undoes a line with the flag: 200, written as that member", async () => {
    const w = WRITE_CASES.l;
    const [l] = w.lines;
    await fulfil(w.order, l.item, 2, L1);
    const reply = await read(w.order, MEMBER);
    expect(reply.lines).toEqual([single(l, P.l, L1, 2)]);

    requireApprovedMock.mockImplementationOnce(async () => ({ user: mockUfrMemberSession }));
    const answer = await postUnfulfill(w.order, undoBody(reply.lines));

    expect(answer.status).toBe(200);
    expect(answer.body.ledgerChecked).toBe(true);
    expect(answer.body.skipped).toEqual([]);
    expect(answer.body.restored.map((r: any) => [r.itemId, r.productId, r.quantity, r.locationId])).toEqual([[l.item, P.l, 2, L1]]);
    expect(await onHand(P.l, L1)).toBe(OPENING);
    // Written as the member, not as this file's admin.
    expect(
      await client.inventory_logs.findMany({ where: { productId: P.l, logType: "CORRECTION" }, select: { userId: true, delta: true } }),
    ).toEqual([{ userId: MEMBER.id, delta: 2 }]);
    expect(
      await client.auditLog.findMany({
        where: { actionType: "EXTERNAL_ORDER_UNFULFILLMENT", entityType: "ORDER", entityId: w.order },
        select: { userId: true },
      }),
    ).toEqual([{ userId: MEMBER.id }]);
  });

  test("(m) cancelled on the wire: a native-cancelled order with a paid internal status, flagged, is a 400 ORDER_CANCELLED with exactly { error, code }, CHECKSUM-identical", async () => {
    const w = WRITE_CASES.m;
    const [m] = w.lines;
    await fulfil(w.order, m.item, 2, L1);
    const reply = await read(w.order);
    expect(reply.lines).toEqual([single(m, P.m, L1, 2)]);

    // The store sync's write when Woo cancels the order after the fulfilment; the internal status stays paid.
    await client.externalOrder.update({ where: { id: w.order }, data: { nativeStatus: "cancelled" } });
    expect(await read(w.order)).toMatchObject({ cancelled: true, lines: [], refused: [], manualLeg: null });

    const sums = await checksums();
    const stockBefore = await stock();
    const answer = await postUnfulfill(w.order, undoBody(reply.lines));
    expect(answer).toEqual({ status: 400, body: CANCELLED_BODY });
    expect(Object.keys(answer.body).sort()).toEqual(["code", "error"]);
    expect(await checksums()).toEqual(sums);
    expect(await stock()).toEqual(stockBefore);
    expect(await fulfilledQty(m.item)).toBe(2);
    expect(await unfulfilEvents(w.order)).toBe(0);
  });

  test("(n) THE PARTIAL RACE: two flagged POSTs each undoing 2 of 5 (expectedUnits 5), observed queued — one 200, one 409; stock +2 once, fulfilledQty 3, the order no longer fulfilled but still stocked out, so the store's delete webhook answers protected", async () => {
    const w = WRITE_CASES.n;
    const [n] = w.lines;
    await fulfil(w.order, n.item, 5, L1);
    const reply = await read(w.order);
    expect(reply.lines).toEqual([single(n, P.n, L1, 5)]);
    const stamped = await fulfilledSignals(w.order);
    expect(stamped).toMatchObject({ stockedOut: true, stockedOutBy: ADMIN.id, fulfilledBy: ADMIN.id });
    expect(stamped.stockedOutAt).not.toBeNull();
    expect(stamped.fulfilledAt).not.toBeNull();

    const before = await stock();
    const { bothQueued, answers } = await raceOnTheOrderLock(w.order, partialBody(reply.lines[0], 2));
    expect(bothQueued).toBe(true);

    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    const winner = answers.find((a) => a.status === 200) as RouteAnswer;
    const loser = answers.find((a) => a.status === 409) as RouteAnswer;
    expect(loser.body).toEqual(MISMATCH_BODY);
    expect(winner.body.ledgerChecked).toBe(true);
    expect(winner.body.skipped).toEqual([]);
    expect(winner.body.restored.map((r: any) => [r.itemId, r.quantity, r.locationId])).toEqual([[n.item, 2, L1]]);

    // Restored ONCE.
    expect(moved(before, await stock())).toEqual({ [`${P.n}@${L1}`]: 2 });
    expect(await fulfilledQty(n.item)).toBe(3);
    expect(await unfulfilEvents(w.order)).toBe(1);
    // FR1-4 as narrowed by FR2 (UF-FD1-1): a line is short of its quantity, so the order is no longer
    // FULFILLED; but 3 units are still out, so it stays stocked out with the fulfil's own stamps.
    const signals = await fulfilledSignals(w.order);
    expect(signals).toEqual({
      stockedOut: true,
      stockedOutAt: stamped.stockedOutAt,
      stockedOutBy: stamped.stockedOutBy,
      fulfilledAt: null,
      fulfilledBy: null,
    });
    // `stockedOut` is the exact field the store's delete webhook decides `protected` from
    // (`app/api/webhooks/[integrationId]/route.ts`, `if (existing.stockedOut)`): drive it for real.
    const deleted = await postDeleteWebhook(w.order);
    expect(deleted.status).toBe(200);
    expect(deleted.body).toMatchObject({ success: true, protected: true });
    expect(deleted.body.deleted).toBeUndefined();
    // The order and its line are still there, untouched by the delivery, and the claim says it was processed.
    expect(await fulfilledSignals(w.order)).toEqual(signals);
    expect(await client.externalOrderItem.count({ where: { orderId: w.order } })).toBe(1);
    expect(await fulfilledQty(n.item)).toBe(3);
    expect(
      await client.webhookDelivery.findMany({ where: { integrationId: INT }, select: { status: true } }),
    ).toEqual([{ status: "PROCESSED" }]);
    // FR1-5 on the real row: the event says it was ledger-checked.
    const [event] = await client.auditLog.findMany({
      where: { actionType: "EXTERNAL_ORDER_UNFULFILLMENT", entityType: "ORDER", entityId: w.order },
      select: { details: true },
    });
    expect(event.details).toMatchObject({ ledgerChecked: true });
    // The rest stays undoable, at what is left.
    expect((await read(w.order)).lines).toEqual([single(n, P.n, L1, 3)]);
  });

  test("(o) a re-sent identical partial body after a success: the 409, CHECKSUM-identical", async () => {
    const w = WRITE_CASES.o;
    const [o] = w.lines;
    await fulfil(w.order, o.item, 5, L1);
    const reply = await read(w.order);
    expect(reply.lines).toEqual([single(o, P.o, L1, 5)]);
    const body = partialBody(reply.lines[0], 2);

    const first = await postUnfulfill(w.order, body);
    expect(first.status).toBe(200);
    expect(first.body.restored.map((r: any) => [r.itemId, r.quantity, r.locationId])).toEqual([[o.item, 2, L1]]);

    // The reply was lost, say, and the same body goes again: 2 still fits the 3 left, but it read 5.
    const sums = await checksums();
    const again = await postUnfulfill(w.order, body);
    expect(again).toEqual({ status: 409, body: MISMATCH_BODY });
    expect(await checksums()).toEqual(sums);
    expect(await short(P.o, L1)).toBe(3);
    expect(await fulfilledQty(o.item)).toBe(3);
    expect(await unfulfilEvents(w.order)).toBe(1);
  });

  test("(p) a pre-stamping history (FR1-2): offered while the older fulfil and undo rows are stamped to the order, refused once they are not; the flagged POST of the offer is the 409", async () => {
    const w = WRITE_CASES.p;
    const [p] = w.lines;
    // An older fulfil at L2 and the toast's undo of it, then a refulfil at L1 (case (c)'s shape).
    await fulfil(w.order, p.item, 2, L2);
    await unfulfil(w.order, { itemId: p.item, productId: P.p, quantity: 2, locationId: L2 });
    const olderBatches = (
      await client.auditLog.findMany({
        where: { entityType: "ORDER", entityId: w.order },
        orderBy: { id: "asc" },
        select: { batchId: true },
      })
    ).map((event) => event.batchId);
    expect(olderBatches).toHaveLength(2);
    await fulfil(w.order, p.item, 2, L1);
    const offered = await read(w.order);
    expect(offered.lines).toEqual([single(p, P.p, L1, 2)]);

    // The same ledger as written before the rows were stamped to the order: the events still name it, the rows do not.
    const unstamped = await client.inventory_logs.updateMany({
      where: { batchId: { in: olderBatches as string[] }, orderRecordId: w.order },
      data: { orderRecordId: null },
    });
    expect(unstamped.count).toBe(2);
    const refused = await read(w.order);
    expect(refused.lines).toEqual([]);
    expect(refused.refused).toEqual([{ itemId: p.item, lineName: `UFR line ${p.item}`, reason: "untraceable" }]);
    expect(refused.manualLeg).toEqual({ units: 0 });

    const sums = await checksums();
    const answer = await postUnfulfill(w.order, undoBody(offered.lines));
    expect(answer).toEqual({ status: 409, body: MISMATCH_BODY });
    expect(await checksums()).toEqual(sums);
    expect(await short(P.p, L1)).toBe(2);
  });

  test("the egress mock held: no platform write attempt and no PLATFORM_WRITE_ATTEMPT audit row for this file's store", async () => {
    const attempts = await client.$queryRawUnsafe<Array<{ n: unknown }>>(
      "SELECT COUNT(*) AS n FROM platform_write_attempts WHERE integrationId = ?",
      INT,
    );
    const audits = await client.auditLog.count({ where: { actionType: "PLATFORM_WRITE_ATTEMPT", entityId: INT } });
    expect(Number(attempts[0]?.n ?? 0)).toBe(0);
    expect(audits).toBe(0);
  });

  test("the fixture leaves nothing behind (no table-wide count another file pins can move)", async () => {
    const auditsBefore = await client.auditLog.count({ where: { entityType: "ORDER", entityId: { in: ORDER_IDS } } });
    // Not vacuous: the routes really filed their ORDER events.
    expect(auditsBefore).toBeGreaterThan(0);
    await removeFixture();
    const residue = await Promise.all([
      client.inventory_logs.count({ where: { productId: { in: PRODUCT_IDS } } }),
      client.auditLog.count({ where: { entityType: "ORDER", entityId: { in: ORDER_IDS } } }),
      client.auditLog.count({ where: { userId: { in: USER_IDS } } }),
      client.orderAttributionAttempt.count({ where: { actorUserId: { in: USER_IDS } } }),
      client.externalOrderItem.count({ where: { id: { in: ITEM_IDS } } }),
      client.productLink.count({ where: { OR: [{ id: { in: LINK_IDS } }, { integrationId: { in: INTEGRATION_IDS } }] } }),
      client.bundleComponent.count({ where: { productLinkId: { in: LINK_IDS } } }),
      client.externalOrder.count({ where: { id: { in: ORDER_IDS } } }),
      client.webhookDelivery.count({ where: { integrationId: { in: INTEGRATION_IDS } } }),
      client.integration.count({ where: { id: { in: INTEGRATION_IDS } } }),
      client.userCompany.count({ where: { userId: { in: USER_IDS } } }),
      client.product_locations.count({ where: { productId: { in: PRODUCT_IDS } } }),
      client.product.count({ where: { id: { in: PRODUCT_IDS } } }),
      client.user.count({ where: { id: { in: USER_IDS } } }),
      client.company.count({ where: { id: { in: COMPANY_IDS } } }),
    ]);
    expect(residue).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });
});
