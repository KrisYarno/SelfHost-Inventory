/**
 * concurrency-gate/f3-workbench-queue.test.ts — THE TO PACK QUEUE ON REAL MYSQL
 * (facelift F3 S1, plan M1-7; OC-4).
 *
 * The route suite (`__tests__/integration/api/f3-workbench-queue.test.ts`)
 * mocks Prisma, so it proves the queue's logic and its projection, never the
 * SQL. This file is the ONLY real-database proof of the classifier: the
 * population `where` (its two status arms and its COALESCE date window) as
 * MySQL evaluates it, the producer's raw deducted-side aggregate over real
 * ledger rows, the matcher's tolerance on real product facts, a REPEATABLE READ
 * interactive transaction per chunk, the 404 for an order outside the caller's
 * memberships, and Show all's cursor over `(externalCreatedAt DESC, createdAt
 * DESC, id DESC)`. F3 S1 FR1 adds a WPC bundle order (the parent mapped as a
 * bundle AND its children mapped to the parts, through a real bundle link and
 * its components) and a foreign company's order whose id is refused as a
 * cursor (SEC-4). F3 S1 FR4 adds QA-1's kit: an admin-made bundle link (no
 * WPC child lines) fulfilled through its frozen snapshot, beside a separate
 * line for its part. F3 S1R-a (plan F10, REV 2.1 FV-3) adds an order the
 * matcher REFUSES (a mapped line of quantity -1): it is Couldn't check, counted
 * in `counts.unknown` and never in `counts.partly`, and still listed; and the
 * owner's `owedUnits` rides every row (none 2, partly 3, WPC 0, tolerance 0).
 * F3 S1R-a1 (plan A1-2, spec §15.9) adds a case where a floor (`startsAt`)
 * between the seeded orders' dates cuts the earlier ones from both lists and
 * every count on real MySQL, while order mode and Show all ignore it. It
 * passes the floor straight to the core (no route here), so no other case
 * moves. F3 S1R-a2 (plan Pins "Real MySQL", OC-12; spec §15.10) adds a NEW
 * user, 9304, a member of BOTH companies, and a case where a company filter
 * narrows both lists and every count to the caller's own matching
 * memberships on real rows, echoes what it applied (never normalised), and
 * falls back to every membership (echo null) for a non-member, a company that
 * does not exist and a case variant (MySQL's collation would match one; the
 * core's in-memory `===` does not, and nothing is read by the requested id).
 * MEMBER's memberships and pins do not move.
 *
 * NOTHING HERE WRITES THROUGH THE APP. `readWorkbenchQueue` is read-only; the
 * fixture goes in by direct `createMany` on this file's own client (no route,
 * so no audit or attempt rows) and comes out in `afterAll` in FK order.
 *
 * THE BELT (plan REV 3, R2-1). The queue core reads only through the client it
 * is handed, which here is `openClient()` (bound to the throwaway database by
 * `state.ts`'s refusal belt). Its import graph still reaches the `@/lib/prisma`
 * singleton (through `company-scope.ts`), so `beforeAll` sets `DATABASE_URL`
 * from the harness state and calls `jest.resetModules()` BEFORE the first app
 * import, every app import is dynamic, and BOTH the injected client and the
 * singleton must answer `SELECT DATABASE()` with the gate's database before a
 * single row is written. It fails closed otherwise (the `concurrency-3.test.ts`
 * ritual).
 *
 * ISOLATION (plan REV 3, R2-14): users 9301-9304 (S1R-a2 adds 9304; re-grepped
 * 2026-12-02: no other gate file seeds a USER 9304, and the other 9304s are a
 * product here and a ledger row id in `seed.ts`, other tables), products 9301-9316 (FR1 adds
 * 9313-9314, the WPC bundle's parts, FR4 adds 9315, QA-1's kit part, and
 * S1R-a adds 9316, the refused order's product; no other gate file names any
 * of them, re-grepped 2026-11-30), and
 * every company, integration, link, bundle component's link, order and item id
 * prefixed `f3q-`. The ledger rows carry the gate's location and this file's
 * products only, and are deleted by product id. No table-wide count another gate file pins
 * (`concurrency.test.ts:124-125`, `concurrency-4.test.ts:396-413`) is moved by
 * the time this file ends; the last test proves the residue is zero.
 */

import { Prisma, type PrismaClient } from "@prisma/client";

import { openClient } from "./clients";
import { LOCATION_MAIN } from "./seed";
import { GATE_DB_NAME, gateDatabaseUrl } from "./state";
import {
  QUEUE_ALL_REPLY_KEYS,
  QUEUE_ALL_ROW_KEYS,
  QUEUE_LIST_REPLY_KEYS,
  QUEUE_ORDER_REPLY_KEYS,
  QUEUE_ORDER_ROW_KEYS,
  QUEUE_ROW_KEYS,
} from "../__tests__/fixtures/workbench-queue";

type QueueModule = typeof import("@/lib/workbench/queue");

let queue: QueueModule;
let client: PrismaClient;
let singleton: PrismaClient;

// --------------------------------------------------------------------------
// The fixture
// --------------------------------------------------------------------------

const NOW = new Date("2026-11-24T12:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const COMPANY = "f3q-company";
const INT_A = "f3q-int-a";
const INT_B = "f3q-int-b";
/**
 * FR1 (SEC-4): a company that MEMBER, NON_MEMBER and ADMIN do not belong to,
 * with one order whose id is offered as a cursor. Since F3 S1R-a2, MULTI
 * (9304) belongs to it (S1R-a2 FR1, CR-8: the wording only).
 */
const COMPANY_X = "f3q-company-x";
const INT_X = "f3q-int-x";
const COMPANY_IDS = [COMPANY, COMPANY_X];
const INTEGRATION_IDS = [INT_A, INT_B, INT_X];

const MEMBER = { id: 9301, isAdmin: false };
const NON_MEMBER = { id: 9302, isAdmin: false };
const ADMIN = { id: 9303, isAdmin: true };
/** F3 S1R-a2 (OC-12): a member of BOTH companies, for the company filter. */
const MULTI = { id: 9304, isAdmin: false };
const USER_IDS = [MEMBER.id, NON_MEMBER.id, ADMIN.id, MULTI.id];

const P = {
  none: 9301,
  partly: 9302,
  full: 9303,
  prestamp: 9304,
  elsewhere: 9305,
  untracked: 9306,
  mg5: 9307,
  mg10: 9308,
  toleranceOther: 9309,
  outDelivery: 9310,
  cancelled: 9311,
  older: 9312,
  wpcA: 9313,
  wpcB: 9314,
  qa1Part: 9315,
  refused: 9316,
} as const;
const PRODUCT_IDS: number[] = Object.values(P);

/** The customer's email is seeded so the projection has something to leave out. */
const PII_EMAIL = "f3q-customer-secret@concurrency.invalid";

/** `bundle`: the line is the WPC parent, mapped to the bundle link (its product is null). */
type LineSpec = { productId: number | null; quantity: number; fulfilledQty?: number; bundle?: true };
type LedgerSpec = { productId: number; delta: number; logType: "SALE" | "ADJUSTMENT" };
type OrderSpec = {
  id: string;
  orderNumber: string;
  companyId?: string;
  integrationId?: string;
  internalStatus?: string;
  nativeStatus?: string;
  age: number;
  lines: LineSpec[];
  ledger?: LedgerSpec[];
};

const ORDERS: OrderSpec[] = [
  { id: "f3q-none", orderNumber: "F3Q-1001", age: 1 * DAY, lines: [{ productId: P.none, quantity: 2 }] },
  {
    id: "f3q-partly",
    orderNumber: "F3Q-1002",
    integrationId: INT_B,
    age: 2 * DAY,
    lines: [{ productId: P.partly, quantity: 5, fulfilledQty: 2 }],
    ledger: [{ productId: P.partly, delta: -2, logType: "SALE" }],
  },
  {
    id: "f3q-full",
    orderNumber: "F3Q-1003",
    age: 36 * HOUR,
    lines: [{ productId: P.full, quantity: 3, fulfilledQty: 3 }],
    ledger: [{ productId: P.full, delta: -3, logType: "SALE" }],
  },
  {
    // Fulfilled before the ledger was stamped: fulfilledQty, and no ledger row.
    id: "f3q-prestamp",
    orderNumber: "F3Q-1004",
    age: 3 * DAY,
    lines: [{ productId: P.prestamp, quantity: 2, fulfilledQty: 2 }],
  },
  {
    // An Adjust of 2 stamped to a 3-unit line.
    id: "f3q-elsewhere",
    orderNumber: "F3Q-1005",
    age: 60 * HOUR,
    lines: [{ productId: P.elsewhere, quantity: 3 }],
    ledger: [{ productId: P.elsewhere, delta: -2, logType: "ADJUSTMENT" }],
  },
  {
    // Everything mapped was fulfilled; one line is unmapped.
    id: "f3q-untracked",
    orderNumber: "F3Q-1006",
    integrationId: INT_B,
    age: 84 * HOUR,
    lines: [
      { productId: P.untracked, quantity: 1, fulfilledQty: 1 },
      { productId: null, quantity: 1 },
    ],
    ledger: [{ productId: P.untracked, delta: -1, logType: "SALE" }],
  },
  {
    // 2 x 5 mg ordered, packed as 1 x 10 mg (an Adjust); the other line fulfilled.
    id: "f3q-tolerance",
    orderNumber: "F3Q-1007",
    age: 29 * HOUR,
    lines: [
      { productId: P.mg5, quantity: 2 },
      { productId: P.toleranceOther, quantity: 1, fulfilledQty: 1 },
    ],
    ledger: [
      { productId: P.mg10, delta: -1, logType: "ADJUSTMENT" },
      { productId: P.toleranceOther, delta: -1, logType: "SALE" },
    ],
  },
  {
    id: "f3q-out-delivery",
    orderNumber: "F3Q-1008",
    internalStatus: "pending",
    nativeStatus: "out-delivery",
    age: 12 * HOUR,
    lines: [{ productId: P.outDelivery, quantity: 1 }],
  },
  {
    id: "f3q-cancelled",
    orderNumber: "F3Q-1009",
    internalStatus: "cancelled",
    nativeStatus: "cancelled",
    age: 26 * HOUR,
    lines: [{ productId: P.cancelled, quantity: 1 }],
  },
  { id: "f3q-old8", orderNumber: "F3Q-1010", age: 8 * DAY, lines: [{ productId: P.older, quantity: 1 }] },
  { id: "f3q-old91", orderNumber: "F3Q-1011", age: 91 * DAY, lines: [{ productId: P.none, quantity: 1 }] },
  // Plan REV 4, ruling B: internal `pending` with native `processing` is paid...
  {
    id: "f3q-pend-proc",
    orderNumber: "F3Q-1012",
    internalStatus: "pending",
    nativeStatus: "processing",
    age: 6 * HOUR,
    lines: [{ productId: P.none, quantity: 1 }],
  },
  // ...and native `cancelled` wins over internal `processing` (read, then dropped in memory).
  {
    id: "f3q-proc-cancelled",
    orderNumber: "F3Q-1013",
    internalStatus: "processing",
    nativeStatus: "cancelled",
    age: 27 * HOUR,
    lines: [{ productId: P.cancelled, quantity: 1 }],
  },
  // Plan REV 4, ruling A: tolerance in its single-line form. 2 x 5 mg ordered,
  // ONLY 1 x 10 mg deducted (an Adjust), nothing fulfilled.
  {
    id: "f3q-tolerance1",
    orderNumber: "F3Q-1014",
    age: 30 * HOUR,
    lines: [{ productId: P.mg5, quantity: 2 }],
    ledger: [{ productId: P.mg10, delta: -1, logType: "ADJUSTMENT" }],
  },
  // Ruling A: an unmapped line fulfilled with an override product
  // (`lib/fulfillment.ts:777-783`): the line's fulfilledQty, plus the override
  // product's stamped SALE. No ordered line at all.
  {
    id: "f3q-override",
    orderNumber: "F3Q-1015",
    age: 90 * HOUR,
    lines: [{ productId: null, quantity: 1, fulfilledQty: 1 }],
    ledger: [{ productId: P.untracked, delta: -1, logType: "SALE" }],
  },
  // F3 S1 FR1 (A1, OC-1): a WooCommerce Product Bundles order. The parent line
  // is mapped to a bundle link (1 x wpcA, 2 x wpcB), AND the children are
  // mapped to the parts and were the lines fulfilled. Summing the parent's
  // expansion with the children read it as half packed; it is done.
  {
    id: "f3q-wpc",
    orderNumber: "F3Q-1016",
    age: 40 * HOUR,
    lines: [
      { productId: null, quantity: 1, bundle: true },
      { productId: P.wpcA, quantity: 1, fulfilledQty: 1 },
      { productId: P.wpcB, quantity: 2, fulfilledQty: 2 },
    ],
    ledger: [
      { productId: P.wpcA, delta: -1, logType: "SALE" },
      { productId: P.wpcB, delta: -2, logType: "SALE" },
    ],
  },
  // F3 S1R-a (plan F10, FV-3): an order the matcher REFUSES. Its one line is
  // MAPPED to a real, non-bundle product (an unmapped line never reaches the
  // matcher's unit check, `match.ts:243-245`), with quantity -1, so
  // `MatcherRefusal` leaves it out and it reads `match-error`: unknown. Ten
  // days old ON PURPOSE: an unknown row from the 8-to-90-day window is listed
  // in To pack like a partly one, never in Older, and counted only as
  // Couldn't check. F3Q-1017 does not contain the search pins' "F3Q-100".
  {
    id: "f3q-refused",
    orderNumber: "F3Q-1017",
    age: 10 * DAY,
    lines: [{ productId: P.refused, quantity: -1 }],
  },
  // FR1 (SEC-4): another company's order. The member never sees it; its id
  // offered as a Show all cursor is a 400, the same as a missing one.
  {
    id: "f3q-foreign",
    orderNumber: "F3Q-2001",
    companyId: COMPANY_X,
    integrationId: INT_X,
    age: 20 * HOUR,
    lines: [{ productId: null, quantity: 1 }],
  },
  // Twelve unpaid fillers, older than everything above: they are in no list, and
  // they push Show all past one page so the real cursor is exercised.
  ...Array.from({ length: 12 }, (_, i): OrderSpec => ({
    id: `f3q-fill-${String(i).padStart(2, "0")}`,
    orderNumber: `F3Q-9${String(i).padStart(3, "0")}`,
    internalStatus: "pending",
    nativeStatus: "on-hold",
    age: (100 + i) * DAY,
    lines: [{ productId: P.none, quantity: 1 }],
  })),
];

const linkId = (productId: number) => `f3q-link-${productId}`;
/** The WPC parent's bundle link (INT_A): 1 x wpcA, 2 x wpcB. */
const WPC_BUNDLE_LINK = "f3q-link-wpc-bundle";

/**
 * F3 S1 FR4 (QA-1): a KIT. The mass-map screen can bundle-map any product, so
 * a bundle link is not always a WPC parent: this one (3 x qa1Part) has no child
 * lines in the order. Bought once and fulfilled through its frozen snapshot (a
 * SALE of 3), beside a separate line of 1 x qa1Part that was never fulfilled.
 * Truth: 4 ordered, 3 taken, so partly and owed. The max over the two sides
 * read 3 of 3 and called it done.
 *
 * It sits in the second company (INT_X, its own links), so no list, count or
 * Show all page the member's cases pin moves; the admin, who needs no
 * membership, reads it in order mode, which runs the lists' own classifier.
 */
const QA1_ORDER = "f3q-qa1-kit";
const QA1_KIT_LINK = "f3q-link-qa1-kit";
const QA1_PART_LINK = "f3q-link-qa1-part";

async function seedFixture(): Promise<void> {
  await client.user.createMany({
    data: USER_IDS.map((id) => ({
      id,
      username: `f3q-user-${id}`,
      email: `f3q-user-${id}@concurrency.invalid`,
      isAdmin: id === ADMIN.id,
      isApproved: true,
      defaultLocationId: LOCATION_MAIN,
    })),
  });
  await client.company.createMany({
    data: [
      { id: COMPANY, name: "F3Q Company", slug: "f3q-company" },
      { id: COMPANY_X, name: "F3Q Company X", slug: "f3q-company-x" },
    ],
  });
  // Of the S1 users only the member belongs (to COMPANY); the non-member and the
  // admin have no memberships at all. MULTI's two follow (S1R-a2 FR1, CR-8).
  await client.userCompany.createMany({ data: [{ userId: MEMBER.id, companyId: COMPANY }] });
  // F3 S1R-a2: MULTI belongs to both companies (no other user's memberships move).
  await client.userCompany.createMany({
    data: [
      { userId: MULTI.id, companyId: COMPANY },
      { userId: MULTI.id, companyId: COMPANY_X },
    ],
  });
  await client.integration.createMany({
    data: [
      { id: INT_A, companyId: COMPANY, platform: "WOOCOMMERCE", name: "F3Q Store A", storeUrl: "https://f3q-a.invalid" },
      { id: INT_B, companyId: COMPANY, platform: "WOOCOMMERCE", name: "F3Q Store B", storeUrl: "https://f3q-b.invalid" },
      { id: INT_X, companyId: COMPANY_X, platform: "WOOCOMMERCE", name: "F3Q Store X", storeUrl: "https://f3q-x.invalid" },
    ],
  });
  // `lowStockThreshold` has NO default since lane 3 (its DROP DEFAULT), so a
  // strict-mode insert must name it, and every row carries the same key set
  // (the `seed.ts` `productRestoreData` shape). The two tolerance products carry
  // the mass facts the matcher balances; the rest are undecomposable.
  await client.product.createMany({
    data: PRODUCT_IDS.map((id) => ({
      id,
      name: `F3Q product ${id}`,
      baseName: id === P.mg5 || id === P.mg10 ? "F3Q Peptide" : null,
      unit: id === P.mg5 || id === P.mg10 ? "mg" : null,
      numericValue: id === P.mg5 ? "5.00" : id === P.mg10 ? "10.00" : null,
      location: LOCATION_MAIN,
      costPrice: null,
      retailPrice: null,
      lowStockThreshold: null,
    })),
  });
  await client.productLink.createMany({
    data: [INT_A, INT_B].flatMap((integrationId) =>
      PRODUCT_IDS.map((productId) => ({
        id: `${linkId(productId)}-${integrationId}`,
        integrationId,
        internalProductId: productId,
        externalProductId: `f3q-ext-${productId}`,
        isBundle: false,
      })),
    ),
  });
  // The WPC parent's link: a bundle (no product of its own) and its live
  // components. The parent line has no frozen snapshot, so the reader takes
  // the live fallback, as it does for every order the fulfil path never froze.
  await client.productLink.createMany({
    data: [
      {
        id: WPC_BUNDLE_LINK,
        integrationId: INT_A,
        internalProductId: null,
        externalProductId: "f3q-ext-wpc-bundle",
        isBundle: true,
      },
    ],
  });
  await client.bundleComponent.createMany({
    data: [
      { productLinkId: WPC_BUNDLE_LINK, internalProductId: P.wpcA, quantity: 1, sortOrder: 0 },
      { productLinkId: WPC_BUNDLE_LINK, internalProductId: P.wpcB, quantity: 2, sortOrder: 1 },
    ],
  });
  await client.externalOrder.createMany({
    data: ORDERS.map((order) => ({
      id: order.id,
      companyId: order.companyId ?? COMPANY,
      integrationId: order.integrationId ?? INT_A,
      externalId: `ext-${order.id}`,
      orderNumber: order.orderNumber,
      internalStatus: order.internalStatus ?? "processing",
      nativeStatus: order.nativeStatus ?? "processing",
      total: "12.34",
      rawPayload: { marker: "f3q-payload-secret" },
      customerName: "F3Q Customer",
      customerEmail: PII_EMAIL,
      externalCreatedAt: ago(order.age),
      createdAt: ago(order.age),
    })),
  });
  await client.externalOrderItem.createMany({
    data: ORDERS.flatMap((order) =>
      order.lines.map((line, index) => {
        const integrationId = order.integrationId ?? INT_A;
        if (line.bundle) {
          return {
            id: `${order.id}-item-${index}`,
            orderId: order.id,
            externalProductId: "f3q-ext-wpc-bundle",
            name: "f3q item name secret",
            quantity: line.quantity,
            fulfilledQty: line.fulfilledQty ?? 0,
            price: "1.00",
            isMapped: true,
            productLinkId: WPC_BUNDLE_LINK,
          };
        }
        return {
          id: `${order.id}-item-${index}`,
          orderId: order.id,
          externalProductId: line.productId === null ? "f3q-unmapped" : `f3q-ext-${line.productId}`,
          name: "f3q item name secret",
          quantity: line.quantity,
          fulfilledQty: line.fulfilledQty ?? 0,
          price: "1.00",
          isMapped: line.productId !== null,
          productLinkId: line.productId === null ? null : `${linkId(line.productId)}-${integrationId}`,
        };
      }),
    ),
  });
  await client.inventory_logs.createMany({
    data: ORDERS.flatMap((order) =>
      (order.ledger ?? []).map((row, index) => ({
        userId: MEMBER.id,
        productId: row.productId,
        delta: row.delta,
        changeTime: ago(order.age - HOUR),
        locationId: LOCATION_MAIN,
        logType: row.logType,
        batchId: `f3q-batch-${order.id}-${index}`.slice(0, 36),
        orderRecordId: order.id,
      })),
    ),
  });

  // F3 S1 FR4 (QA-1): the kit order, with its own links, rows and ledger.
  await client.productLink.createMany({
    data: [
      {
        id: QA1_KIT_LINK,
        integrationId: INT_X,
        internalProductId: null,
        externalProductId: "f3q-ext-qa1-kit",
        isBundle: true,
      },
      {
        id: QA1_PART_LINK,
        integrationId: INT_X,
        internalProductId: P.qa1Part,
        externalProductId: `f3q-ext-${P.qa1Part}`,
        isBundle: false,
      },
    ],
  });
  await client.bundleComponent.createMany({
    data: [{ productLinkId: QA1_KIT_LINK, internalProductId: P.qa1Part, quantity: 3, sortOrder: 0 }],
  });
  await client.externalOrder.createMany({
    data: [
      {
        id: QA1_ORDER,
        companyId: COMPANY_X,
        integrationId: INT_X,
        externalId: `ext-${QA1_ORDER}`,
        orderNumber: "F3Q-2002",
        internalStatus: "processing",
        nativeStatus: "processing",
        total: "12.34",
        rawPayload: { marker: "f3q-payload-secret" },
        customerName: "F3Q Customer",
        customerEmail: PII_EMAIL,
        externalCreatedAt: ago(30 * HOUR),
        createdAt: ago(30 * HOUR),
      },
    ],
  });
  await client.externalOrderItem.createMany({
    data: [
      {
        // The kit: fulfilled once, so the fulfil froze its composition.
        id: `${QA1_ORDER}-item-0`,
        orderId: QA1_ORDER,
        externalProductId: "f3q-ext-qa1-kit",
        name: "f3q item name secret",
        quantity: 1,
        fulfilledQty: 1,
        price: "1.00",
        isMapped: true,
        productLinkId: QA1_KIT_LINK,
        bundleComponentSnapshot: [
          { internalProductId: P.qa1Part, internalProductName: `F3Q product ${P.qa1Part}`, quantity: 3, sortOrder: 0 },
        ],
      },
      {
        // The separate line for the kit's part, never fulfilled.
        id: `${QA1_ORDER}-item-1`,
        orderId: QA1_ORDER,
        externalProductId: `f3q-ext-${P.qa1Part}`,
        name: "f3q item name secret",
        quantity: 1,
        fulfilledQty: 0,
        price: "1.00",
        isMapped: true,
        productLinkId: QA1_PART_LINK,
        bundleComponentSnapshot: Prisma.DbNull,
      },
    ],
  });
  await client.inventory_logs.createMany({
    data: [
      {
        userId: MEMBER.id,
        productId: P.qa1Part,
        delta: -3,
        changeTime: ago(29 * HOUR),
        locationId: LOCATION_MAIN,
        logType: "SALE",
        batchId: `f3q-batch-${QA1_ORDER}`,
        orderRecordId: QA1_ORDER,
      },
    ],
  });
}

/** FK order. Every statement names this file's ids only. Idempotent. */
async function removeFixture(): Promise<void> {
  await client.inventory_logs.deleteMany({ where: { productId: { in: PRODUCT_IDS } } });
  await client.externalOrderItem.deleteMany({ where: { orderId: { startsWith: "f3q-" } } });
  await client.externalOrder.deleteMany({ where: { id: { startsWith: "f3q-" } } });
  await client.bundleComponent.deleteMany({ where: { productLinkId: { startsWith: "f3q-" } } });
  await client.productLink.deleteMany({ where: { id: { startsWith: "f3q-" } } });
  await client.integration.deleteMany({ where: { id: { in: INTEGRATION_IDS } } });
  await client.userCompany.deleteMany({ where: { userId: { in: USER_IDS } } });
  await client.user.deleteMany({ where: { id: { in: USER_IDS } } });
  await client.product.deleteMany({ where: { id: { in: PRODUCT_IDS } } });
  await client.company.deleteMany({ where: { id: { in: COMPANY_IDS } } });
}

// --------------------------------------------------------------------------

beforeAll(async () => {
  // In order, for a reason: the singleton binds DATABASE_URL at construction,
  // so the URL is set and the registry cleared BEFORE the first app import.
  process.env.DATABASE_URL = gateDatabaseUrl();
  jest.resetModules();

  queue = await import("@/lib/workbench/queue");
  singleton = (await import("@/lib/prisma")).default;
  client = openClient();

  // FAIL CLOSED, before a single write: both the client the core is handed and
  // the singleton its import graph reaches must be on the throwaway database.
  for (const [label, candidate] of [
    ["the injected client", client],
    ["the @/lib/prisma singleton", singleton],
  ] as const) {
    const rows = await candidate.$queryRawUnsafe<{ db: string | null }[]>("SELECT DATABASE() AS db");
    if (rows[0]?.db !== GATE_DB_NAME) {
      throw new Error(
        `${label} connected to "${rows[0]?.db}" instead of "${GATE_DB_NAME}" — refusing to seed or ` +
          "read the workbench queue against anything but the throwaway container",
      );
    }
  }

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

const read = (user: { id: number; isAdmin: boolean }, args: Omit<Parameters<QueueModule["readWorkbenchQueue"]>[1], "user" | "now">) =>
  queue.readWorkbenchQueue(client, { user, now: NOW, ...args });

/** The reply as the wire carries it. */
const wire = (reply: unknown): any => JSON.parse(JSON.stringify(reply));
const ids = (rows: Array<{ id: string }>) => rows.map((row) => row.id);
const sorted = (keys: readonly string[]) => [...keys].sort();

// --------------------------------------------------------------------------

describe("the To pack queue on real MySQL (plan M1-7)", () => {
  jest.setTimeout(120_000);

  test("to-pack: the buckets and counts, every row from the real classifier", async () => {
    const reply = wire(await read(MEMBER, { mode: "to-pack" }));
    expect(reply.scope).toBe("ok");
    expect(reply.truncated).toBe(false);
    expect(reply.countsAreLowerBounds).toBe(false);
    // to-pack: none, out-delivery. partly: partly (short fulfil), elsewhere
    // (Adjust), untracked (unmapped line), override (an override-fulfilled
    // unmapped line). older: the 8-day order. unknown (S1R-a): the refused
    // order, never in partly. done (full, pre-stamping, both
    // tolerance forms, and the WPC bundle order: FR1 A1), the two cancelled
    // ones, the 91-day one, the unpaid fillers and the other company's order
    // are in no count. To pack also holds internal pending / native
    // processing (ruling B).
    expect(reply.counts).toEqual({ toPack: 3, partly: 4, older: 1, unknown: 1 });
    // Oldest first; the 10-day refused row is listed here, in the one date sort.
    expect(ids(reply.orders)).toEqual([
      "f3q-refused",
      "f3q-override",
      "f3q-untracked",
      "f3q-elsewhere",
      "f3q-partly",
      "f3q-none",
      "f3q-out-delivery",
      "f3q-pend-proc",
    ]);

    const byId = Object.fromEntries(reply.orders.map((o: any) => [o.id, o]));
    expect(byId["f3q-none"].bucket).toBe("to-pack");
    expect(byId["f3q-none"].deduction).toEqual({
      state: "none",
      reasons: [],
      orderedUnits: 2,
      takenUnits: 0,
      owedUnits: 2,
      elsewhereUnits: 0,
      untrackedLines: 0,
    });
    expect(byId["f3q-out-delivery"].bucket).toBe("to-pack");
    expect(byId["f3q-out-delivery"].internalStatus).toBe("pending");

    expect(byId["f3q-partly"].bucket).toBe("partly");
    expect(byId["f3q-partly"].deduction).toMatchObject({
      state: "partly",
      reasons: ["owed"],
      takenUnits: 2,
      orderedUnits: 5,
      owedUnits: 3,
    });
    expect(byId["f3q-partly"].store).toEqual({ integrationId: INT_B, name: "F3Q Store B" });
    expect(byId["f3q-partly"].lineCount).toBe(1);
    expect(byId["f3q-partly"].unitCount).toBe(3);

    expect(byId["f3q-elsewhere"].deduction).toMatchObject({ state: "partly", reasons: ["owed"], elsewhereUnits: 2, takenUnits: 2 });

    expect(byId["f3q-untracked"].deduction).toMatchObject({
      state: "partly",
      reasons: ["untracked-lines"],
      untrackedLines: 1,
    });
    expect(byId["f3q-untracked"].undeductibleLineCount).toBe(1);

    expect(byId["f3q-override"].bucket).toBe("partly");
    expect(byId["f3q-override"].deduction).toEqual({
      state: "partly",
      reasons: ["untracked-lines"],
      orderedUnits: 0,
      takenUnits: 0,
      owedUnits: 0,
      // FR1 A3: the override product was not an ordered product of this order.
      elsewhereUnits: 1,
      untrackedLines: 1,
    });
    // FR1 D3 (CR1-2): its one unmapped line is already fulfilled, so the cart
    // has nothing it cannot deduct; the tracking fact above still counts it.
    expect(byId["f3q-override"].undeductibleLineCount).toBe(0);
    expect(byId["f3q-override"].lineCount).toBe(0);

    // F3 S1R-a (F10): the refused order, on real rows. Unknown, every ledger
    // figure null, owed included; its line asks for nothing the cart can do.
    expect(byId["f3q-refused"].bucket).toBe("unknown");
    expect(byId["f3q-refused"].deduction).toEqual({
      state: "unknown",
      reasons: ["match-error"],
      orderedUnits: -1,
      takenUnits: null,
      owedUnits: null,
      elsewhereUnits: null,
      untrackedLines: 0,
    });
    expect(byId["f3q-refused"].lineCount).toBe(0);
    expect(byId["f3q-refused"].unitCount).toBe(0);

    expect(byId["f3q-pend-proc"].bucket).toBe("to-pack");
    expect(byId["f3q-pend-proc"].internalStatus).toBe("pending");
    expect(byId["f3q-pend-proc"].nativeStatus).toBe("processing");

    expect(byId["f3q-none"].createdAt).toBe(ago(DAY).toISOString());
    expect(byId["f3q-none"].beforeLinking).toBe(false);

    // The projection held on the real rows.
    expect(sorted(Object.keys(reply))).toEqual(sorted(QUEUE_LIST_REPLY_KEYS));
    for (const row of reply.orders) expect(sorted(Object.keys(row))).toEqual(sorted(QUEUE_ROW_KEYS));
    const text = JSON.stringify(reply);
    expect(text).not.toContain(PII_EMAIL);
    expect(text).not.toContain("f3q-payload-secret");
    expect(text).not.toContain("f3q item name secret");
    expect(text).not.toContain("12.34");
  });

  test("older: the 8-to-90-day to-pack row only; the 91-day order is outside the window", async () => {
    const reply = wire(await read(MEMBER, { mode: "older" }));
    // The 10-day refused (unknown) row is To pack's, never Older's.
    expect(ids(reply.orders)).toEqual(["f3q-old8"]);
    expect(reply.counts).toEqual({ toPack: 3, partly: 4, older: 1, unknown: 1 });
  });

  test("the search filters in memory and leaves the counts alone", async () => {
    const reply = wire(await read(MEMBER, { mode: "to-pack", search: " f3q-100 " }));
    expect(reply.counts).toEqual({ toPack: 3, partly: 4, older: 1, unknown: 1 });
    // F3Q-1015 (override), F3Q-1012 (pend-proc) and F3Q-1017 (refused) do not contain "F3Q-100".
    expect(ids(reply.orders)).toEqual([
      "f3q-untracked",
      "f3q-elsewhere",
      "f3q-partly",
      "f3q-none",
      "f3q-out-delivery",
    ]);
    const narrow = wire(await read(MEMBER, { mode: "to-pack", search: "1005" }));
    expect(ids(narrow.orders)).toEqual(["f3q-elsewhere"]);
    // The unknown row is searchable in To pack like any other.
    const refused = wire(await read(MEMBER, { mode: "to-pack", search: "1017" }));
    expect(ids(refused.orders)).toEqual(["f3q-refused"]);
  });

  test("all: every status and age, newest first, each with its word; the real cursor walks to the end", async () => {
    const page1 = wire(await read(MEMBER, { mode: "all" }));
    expect(sorted(Object.keys(page1))).toEqual(sorted(QUEUE_ALL_REPLY_KEYS));
    expect(page1.orders).toHaveLength(20);
    expect(page1.hasMore).toBe(true);
    for (const row of page1.orders) expect(sorted(Object.keys(row))).toEqual(sorted(QUEUE_ALL_ROW_KEYS));

    const words = Object.fromEntries(page1.orders.map((o: any) => [o.id, o.deductionWord]));
    expect(ids(page1.orders).slice(0, 16)).toEqual([
      "f3q-pend-proc",
      "f3q-out-delivery",
      "f3q-none",
      "f3q-cancelled",
      "f3q-proc-cancelled",
      "f3q-tolerance",
      "f3q-tolerance1",
      "f3q-full",
      "f3q-wpc",
      "f3q-partly",
      "f3q-elsewhere",
      "f3q-prestamp",
      "f3q-untracked",
      "f3q-override",
      "f3q-old8",
      // F3 S1R-a: ten days old, between the 8-day and the 91-day orders.
      "f3q-refused",
    ]);
    expect(words).toMatchObject({
      "f3q-pend-proc": "not-deducted",
      "f3q-out-delivery": "not-deducted",
      "f3q-none": "not-deducted",
      "f3q-cancelled": "not-eligible",
      "f3q-proc-cancelled": "not-eligible",
      // Tolerance: 2 x 5 mg ordered, 1 x 10 mg deducted, the other line fulfilled.
      "f3q-tolerance": "deducted",
      // Tolerance, single-line form (ruling A): the substitute alone.
      "f3q-tolerance1": "deducted",
      "f3q-override": "partly",
      "f3q-full": "deducted",
      // FR1 A1: the bundle's parts counted once.
      "f3q-wpc": "deducted",
      "f3q-partly": "partly",
      "f3q-elsewhere": "partly",
      // Pre-stamping: fulfilledQty only, no ledger row.
      "f3q-prestamp": "deducted",
      "f3q-untracked": "partly",
      "f3q-old8": "not-deducted",
      "f3q-refused": "unknown",
      // Now 17th, still on page 1.
      "f3q-old91": "not-deducted",
      "f3q-fill-00": "not-eligible",
    });

    const page2 = wire(await read(MEMBER, { mode: "all", cursor: page1.nextCursor }));
    expect(page1.nextCursor).toBe(page1.orders[19].id);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();
    // 17 + 12 fillers = 29 (the other company's order is never here): nine
    // left, the oldest fillers, no repeats.
    expect(ids(page2.orders)).toEqual(
      Array.from({ length: 9 }, (_, i) => `f3q-fill-${String(i + 3).padStart(2, "0")}`),
    );
    expect(new Set([...ids(page1.orders), ...ids(page2.orders)]).size).toBe(29);
    expect([...ids(page1.orders), ...ids(page2.orders)]).not.toContain("f3q-foreign");

    const searched = wire(await read(MEMBER, { mode: "all", search: "F3Q-900" }));
    expect(ids(searched.orders)).toEqual(
      Array.from({ length: 10 }, (_, i) => `f3q-fill-${String(i).padStart(2, "0")}`),
    );
  });

  test("order mode: the member gets any order, with elsewhereByProduct; the classification matches the lists", async () => {
    const reply = wire(await read(MEMBER, { mode: "order", orderId: "f3q-elsewhere" }));
    expect(sorted(Object.keys(reply))).toEqual(sorted(QUEUE_ORDER_REPLY_KEYS));
    expect(sorted(Object.keys(reply.order))).toEqual(sorted(QUEUE_ORDER_ROW_KEYS));
    expect(reply.order.bucket).toBe("partly");
    expect(reply.order.elsewhereByProduct).toEqual({ [String(P.elsewhere)]: 2 });

    const tolerance = wire(await read(MEMBER, { mode: "order", orderId: "f3q-tolerance" }));
    expect(tolerance.order.bucket).toBe("done");
    expect(tolerance.order.deduction).toEqual({
      state: "full",
      reasons: [],
      orderedUnits: 3,
      takenUnits: 1,
      // F3 S1R-a (F10): balanced by the matcher's tolerance on real facts: nothing owed.
      owedUnits: 0,
      // FR1 A3: the 10 mg substitute, and the 5 mg line it stood in for.
      elsewhereUnits: 1, // FR3 FD2-1: a physical count, the one 10 mg (the 5 mg row note still credits 2)
      untrackedLines: 0,
    });
    expect(tolerance.order.elsewhereByProduct).toEqual({ [String(P.mg5)]: 2 });

    const prestamp = wire(await read(MEMBER, { mode: "order", orderId: "f3q-prestamp" }));
    expect(prestamp.order.deduction.state).toBe("full");

    // Ruling A on real rows: the single-line substitute is full, and the
    // override-fulfilled unmapped line is partly (untracked).
    const tolerance1 = wire(await read(MEMBER, { mode: "order", orderId: "f3q-tolerance1" }));
    expect(tolerance1.order.bucket).toBe("done");
    expect(tolerance1.order.deduction).toEqual({
      state: "full",
      reasons: [],
      orderedUnits: 2,
      takenUnits: 0,
      owedUnits: 0,
      elsewhereUnits: 1, // FR3 FD2-1: a physical count, the one 10 mg (the 5 mg row note still credits 2)
      untrackedLines: 0,
    });
    const override = wire(await read(MEMBER, { mode: "order", orderId: "f3q-override" }));
    expect(override.order.bucket).toBe("partly");
    expect(override.order.deduction.reasons).toEqual(["untracked-lines"]);

    // Ruling B: native cancelled wins over internal processing in order mode too.
    const procCancelled = wire(await read(MEMBER, { mode: "order", orderId: "f3q-proc-cancelled" }));
    expect(procCancelled.order.bucket).toBe("not-eligible");

    const old = wire(await read(MEMBER, { mode: "order", orderId: "f3q-old91" }));
    expect(old.order.bucket).toBe("to-pack");

    // FR1 A1 on real rows: the WPC parent (a real bundle link and its
    // components, the live fallback) plus its fulfilled children is done, its
    // parts counted once. The parent line itself still needs the cart (it is
    // a bundle, and its own fulfilledQty is 0).
    const wpc = wire(await read(MEMBER, { mode: "order", orderId: "f3q-wpc" }));
    expect(wpc.order.bucket).toBe("done");
    expect(wpc.order.deduction).toEqual({
      state: "full",
      reasons: [],
      orderedUnits: 3,
      takenUnits: 3,
      // F3 S1R-a (F10): the WPC parts counted once, all taken.
      owedUnits: 0,
      elsewhereUnits: 0,
      untrackedLines: 0,
    });
    expect(wpc.order.elsewhereByProduct).toEqual({});
    expect(wpc.order.lineCount).toBe(1);
    expect(wpc.order.undeductibleLineCount).toBe(1);
  });

  test("FR1 (SEC-4): Show all refuses a cursor outside the caller's companies, and a missing one, with the same 400", async () => {
    for (const cursor of ["f3q-foreign", "f3q-no-such-order"]) {
      await expect(read(MEMBER, { mode: "all", cursor })).rejects.toMatchObject({
        statusCode: 400,
        code: "VALIDATION_ERROR",
        message: "Invalid cursor",
      });
    }
    // The other company's order exists (the admin reads it in order mode), so
    // the refusal is the scope, not the id.
    const foreign = wire(await read(ADMIN, { mode: "order", orderId: "f3q-foreign" }));
    expect(foreign.order.id).toBe("f3q-foreign");
    // And the member cannot read it at all.
    await expect(read(MEMBER, { mode: "order", orderId: "f3q-foreign" })).rejects.toMatchObject({ statusCode: 404 });
  });

  test("order mode: an admin with no memberships gets the order; the non-member and a missing id get the same 404", async () => {
    const adminReply = wire(await read(ADMIN, { mode: "order", orderId: "f3q-cancelled" }));
    expect(adminReply.order.id).toBe("f3q-cancelled");
    expect(adminReply.order.bucket).toBe("not-eligible");

    await expect(read(NON_MEMBER, { mode: "order", orderId: "f3q-none" })).rejects.toMatchObject({
      statusCode: 404,
      code: "NOT_FOUND",
      message: "Order not found",
    });
    await expect(read(MEMBER, { mode: "order", orderId: "f3q-no-such-order" })).rejects.toMatchObject({
      statusCode: 404,
      code: "NOT_FOUND",
      message: "Order not found",
    });
  });

  test("the list views: the non-member and the admin with no memberships are no-memberships, counts null", async () => {
    for (const user of [NON_MEMBER, ADMIN]) {
      for (const mode of ["to-pack", "older"] as const) {
        const reply = wire(await read(user, { mode }));
        expect(reply.scope).toBe("no-memberships");
        expect(reply.counts).toBeNull();
        expect(reply.orders).toEqual([]);
      }
      const all = wire(await read(user, { mode: "all" }));
      expect(all).toMatchObject({ scope: "no-memberships", orders: [], hasMore: false, nextCursor: null });
    }
  });

  test("FR4 (QA-1) on real rows: a kit fulfilled through its snapshot beside a separate part line not fulfilled is partly, owed, 4 ordered, 3 taken", async () => {
    const reply = wire(await read(ADMIN, { mode: "order", orderId: QA1_ORDER }));
    expect(reply.order.bucket).toBe("partly");
    expect(reply.order.deduction).toEqual({
      state: "partly",
      reasons: ["owed"],
      // The part's direct side (1) is below the kit's expansion (3): not the
      // WPC shape, so two purchases, summed.
      orderedUnits: 4,
      takenUnits: 3,
      // F3 S1R-a: the sum shape, the kit taken: the separate part's one unit.
      owedUnits: 1,
      elsewhereUnits: 0,
      untrackedLines: 0,
    });
    expect(reply.order.elsewhereByProduct).toEqual({});
    // What the cart still has: the separate part line, which it can deduct.
    expect(reply.order.lineCount).toBe(1);
    expect(reply.order.unitCount).toBe(1);
    expect(reply.order.undeductibleLineCount).toBe(0);
    // And the member, outside that company, cannot read it.
    await expect(read(MEMBER, { mode: "order", orderId: QA1_ORDER })).rejects.toMatchObject({ statusCode: 404 });
  });

  test("F3 S1R-a (F10): on real MySQL, unknown is never partly, and owedUnits is the owner's figure by state", async () => {
    const list = wire(await read(MEMBER, { mode: "to-pack" }));
    expect(list.counts.partly).toBe(4);
    expect(list.counts.unknown).toBe(1);
    const buckets = Object.fromEntries(list.orders.map((o: any) => [o.id, o.bucket]));
    // Listed, and the partly count is exactly the partly rows.
    expect(buckets["f3q-refused"]).toBe("unknown");
    expect(Object.values(buckets).filter((b) => b === "partly")).toHaveLength(list.counts.partly);
    expect(Object.values(buckets).filter((b) => b === "unknown")).toHaveLength(list.counts.unknown);
    expect(sorted(Object.keys(list.definitions))).toEqual(["older", "partly", "toPack", "unknown"]);

    const owed = async (orderId: string) => wire(await read(MEMBER, { mode: "order", orderId })).order.deduction.owedUnits;
    expect(await owed("f3q-partly")).toBe(3);
    expect(await owed("f3q-wpc")).toBe(0);
    expect(await owed("f3q-tolerance")).toBe(0);
    expect(await owed("f3q-none")).toBe(2);
    expect(await owed("f3q-refused")).toBeNull();
    // The list rows carry the same figure as order mode (one classifier).
    const listed = Object.fromEntries(list.orders.map((o: any) => [o.id, o.deduction.owedUnits]));
    expect(listed["f3q-partly"]).toBe(3);
    expect(listed["f3q-none"]).toBe(2);
    expect(listed["f3q-refused"]).toBeNull();
  });

  test("F3 S1R-a1 (spec §15.9): on real MySQL, a floor between the seeded dates cuts the earlier orders from both lists and every count; order mode and Show all ignore it", async () => {
    const { QUEUE_DEFINITIONS, QUEUE_STARTS_NOTE } = await import("@/lib/workbench/to-pack-copy");
    // 50 hours ago: after f3q-elsewhere (60 h), f3q-untracked (84 h),
    // f3q-override (90 h), f3q-old8 (8 d) and f3q-refused (10 d); before
    // f3q-partly (48 h) and every newer listed order.
    const startsAt = ago(50 * HOUR);

    const plain = wire(await read(MEMBER, { mode: "to-pack" }));
    const floored = wire(await read(MEMBER, { mode: "to-pack", startsAt }));
    expect(plain.counts).toEqual({ toPack: 3, partly: 4, older: 1, unknown: 1 });
    // The counts drop to match: the three earlier partly rows, the 8-day
    // Older row and the 10-day refused row are gone.
    expect(floored.counts).toEqual({ toPack: 3, partly: 1, older: 0, unknown: 0 });
    expect(ids(floored.orders)).toEqual(["f3q-partly", "f3q-none", "f3q-out-delivery", "f3q-pend-proc"]);
    // Classified as before: the kept rows are exactly the unfloored rows dated
    // after the floor, field for field.
    expect(floored.orders).toEqual(plain.orders.filter((o: any) => Date.parse(o.createdAt) > startsAt.getTime()));

    const older = wire(await read(MEMBER, { mode: "older", startsAt }));
    expect(older.orders).toEqual([]);
    expect(older.counts).toEqual(floored.counts);

    // The floor is inside To pack's 7 days: every definition says so; without it, none does.
    const keys = ["toPack", "partly", "older", "unknown"] as const;
    for (const key of keys) {
      expect(floored.definitions[key]).toBe(`${QUEUE_DEFINITIONS[key]} ${QUEUE_STARTS_NOTE}`);
      expect(plain.definitions[key]).toBe(QUEUE_DEFINITIONS[key]);
    }

    // Order mode and Show all never read the floor: a pre-floor order answers,
    // and every page lists, exactly as without it.
    for (const orderId of ["f3q-elsewhere", "f3q-old8", "f3q-refused"]) {
      expect(wire(await read(MEMBER, { mode: "order", orderId, startsAt }))).toEqual(
        wire(await read(MEMBER, { mode: "order", orderId })),
      );
    }
    const allFloored = wire(await read(MEMBER, { mode: "all", startsAt }));
    expect(allFloored).toEqual(wire(await read(MEMBER, { mode: "all" })));
    expect(ids(allFloored.orders)).toEqual(expect.arrayContaining(["f3q-elsewhere", "f3q-old8", "f3q-refused"]));
  });

  test("F3 S1R-a2 (spec §15.10): on real MySQL, a company filter narrows both lists and every count to the caller's own matching memberships, echoes what it applied, and never widens", async () => {
    const member = wire(await read(MEMBER, { mode: "to-pack" }));
    expect(member.companyFilter).toBeNull();

    // MULTI, unfiltered: both companies. COMPANY_X adds f3q-foreign (an
    // unmapped line, nothing taken: to-pack, 20 h) and the QA-1 kit (partly,
    // 30 h) to the member's queue.
    const all = wire(await read(MULTI, { mode: "to-pack" }));
    expect(all.companyFilter).toBeNull();
    expect(all.counts).toEqual({ toPack: 4, partly: 5, older: 1, unknown: 1 });
    expect(sorted(ids(all.orders))).toEqual(sorted([...ids(member.orders), "f3q-foreign", QA1_ORDER]));
    expect(sorted(Object.keys(all))).toEqual(sorted(QUEUE_LIST_REPLY_KEYS));

    // Filtered to COMPANY: exactly the member's queue, rows and counts, with the echo.
    const onlyCompany = wire(await read(MULTI, { mode: "to-pack", companyFilter: [COMPANY] }));
    expect(onlyCompany.companyFilter).toEqual({ ids: [COMPANY], of: 2 });
    expect({ ...onlyCompany, companyFilter: null }).toEqual(member);

    // Filtered to COMPANY_X: its two orders only, and the counts follow, in both lists.
    const onlyX = wire(await read(MULTI, { mode: "to-pack", companyFilter: [COMPANY_X] }));
    expect(onlyX.companyFilter).toEqual({ ids: [COMPANY_X], of: 2 });
    expect(ids(onlyX.orders)).toEqual([QA1_ORDER, "f3q-foreign"]);
    expect(onlyX.counts).toEqual({ toPack: 1, partly: 1, older: 0, unknown: 0 });
    const olderX = wire(await read(MULTI, { mode: "older", companyFilter: [COMPANY_X] }));
    expect(olderX.orders).toEqual([]);
    expect(olderX.counts).toEqual(onlyX.counts);
    expect(olderX.companyFilter).toEqual({ ids: [COMPANY_X], of: 2 });

    // Every membership chosen: never normalised (FV-4), and the unfiltered queue.
    const both = wire(await read(MULTI, { mode: "to-pack", companyFilter: [COMPANY_X, COMPANY] }));
    expect(both.companyFilter).toEqual({ ids: [COMPANY, COMPANY_X], of: 2 });
    expect({ ...both, companyFilter: null }).toEqual(all);

    // A case variant: MySQL's case-insensitive collation WOULD match it if any
    // read were keyed by it; the core's in-memory === does not, so the reply
    // is every membership, echo null, identical to the unfiltered one.
    expect(wire(await read(MULTI, { mode: "to-pack", companyFilter: [COMPANY_X.toUpperCase()] }))).toEqual(all);

    // The member names COMPANY_X, a real company that is not theirs: their own
    // queue, echo null; COMPANY_X's orders never appear. A company that does
    // not exist reads the same way (no oracle).
    const memberX = wire(await read(MEMBER, { mode: "to-pack", companyFilter: [COMPANY_X] }));
    expect(memberX).toEqual(member);
    expect(ids(memberX.orders)).not.toContain("f3q-foreign");
    expect(ids(memberX.orders)).not.toContain(QA1_ORDER);
    expect(wire(await read(MEMBER, { mode: "to-pack", companyFilter: ["f3q-no-such-company"] }))).toEqual(member);
    // Named WITH their own: only theirs, and the other is never in the echo.
    const memberMixed = wire(await read(MEMBER, { mode: "to-pack", companyFilter: [COMPANY_X, COMPANY] }));
    expect(memberMixed.companyFilter).toEqual({ ids: [COMPANY], of: 1 });
    expect({ ...memberMixed, companyFilter: null }).toEqual(member);

    // An admin with no memberships is bound like everyone: no-memberships, whatever it names.
    const admin = wire(await read(ADMIN, { mode: "to-pack", companyFilter: [COMPANY, COMPANY_X] }));
    expect(admin).toMatchObject({ scope: "no-memberships", counts: null, orders: [], companyFilter: null });

    // Show all and one order refuse a filter (the core's belt), before any read.
    for (const args of [
      { mode: "all" as const, companyFilter: [COMPANY] },
      { mode: "order" as const, orderId: "f3q-none", companyFilter: [COMPANY] },
    ]) {
      await expect(read(MULTI, args)).rejects.toMatchObject({
        statusCode: 400,
        code: "VALIDATION_ERROR",
        message: "companies is only valid with view=to-pack or view=older",
      });
    }
  });

  test("the fixture leaves nothing behind (no table-wide count another file pins can move)", async () => {
    await removeFixture();
    const residue = await Promise.all([
      client.inventory_logs.count({ where: { productId: { in: PRODUCT_IDS } } }),
      client.externalOrderItem.count({ where: { orderId: { startsWith: "f3q-" } } }),
      client.externalOrder.count({ where: { id: { startsWith: "f3q-" } } }),
      client.productLink.count({ where: { id: { startsWith: "f3q-" } } }),
      client.bundleComponent.count({ where: { productLinkId: { startsWith: "f3q-" } } }),
      client.integration.count({ where: { id: { in: INTEGRATION_IDS } } }),
      client.userCompany.count({ where: { userId: { in: USER_IDS } } }),
      client.user.count({ where: { id: { in: USER_IDS } } }),
      client.product.count({ where: { id: { in: PRODUCT_IDS } } }),
      client.company.count({ where: { id: { in: COMPANY_IDS } } }),
      client.auditLog.count({ where: { batchId: { startsWith: "f3q-" } } }),
    ]);
    expect(residue).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });
});
