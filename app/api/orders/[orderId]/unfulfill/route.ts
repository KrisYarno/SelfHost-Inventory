import { NextRequest, NextResponse } from 'next/server';
import { requireApproved, requireCompanyMembership, apiHandler, requireCSRF } from '@/lib/api-utils';
import { UnfulfillRequestSchema, type UnfulfillItem } from '@/lib/validation/unfulfill';
import {
  BUNDLE_SENTINEL_PRODUCT_ID,
  BUNDLE_SENTINEL_INVENTORY_LOG_ID,
} from '@/lib/external-orders/constants';
import { resolveBundleComponents } from '@/lib/external-orders/bundle-snapshot';
import {
  applyRateLimitHeaders,
  enforceRateLimit,
} from '@/lib/rateLimit';
import { recordChange, newBatchId } from '@/lib/change-tracking';
import { AppError } from '@/lib/error-handling';
import prisma from '@/lib/prisma';
import { Prisma, inventory_logs_logType } from '@prisma/client';
import { createInventoryLog } from '@/lib/inventory';
import { withOrderLock } from '@/lib/inventory/order-lock';
import {
  MAX_PRELOCK_KEYS,
  prelockKey,
  prelockProductLocations,
  type PrelockKeyInput,
} from '@/lib/inventory/prelock';
import { pushOrderStatusToExternal } from '@/lib/external-orders/shared';
import { pushStockForProducts } from '@/lib/external-orders/stock-sync';
import { deriveUndoFulfilment, UNDO_ROW_LIMIT } from '@/lib/orders/undo-fulfilment';
import { orderGate } from '@/lib/workbench/order-status';

export const dynamic = 'force-dynamic';

/**
 * THE LEDGER CHECK (undo fulfilment U-9, plan 2026-12-07 REV 1.4 as amended by
 * UF-G1R-4, UF-G1R-5, UF-OCR-5, UF-OCR-7 and UF-G1R-7). Runs ONLY under the
 * opt-in `expect: "ledger"` (the Undo fulfilment dialog), inside the order lock,
 * after the order load and BEFORE pass 1: a refusal throws, the transaction rolls
 * back, and nothing is written (no `fulfilledQty`, no stock, no audit, no push).
 *
 * The verdict is the undo read's own, re-derived on THIS transaction by the
 * shared helper (it opens no transaction of its own), so a stale dialog, a race
 * the lock lost, or a crafted body is refused rather than restored somewhere the
 * ledger does not say the units left from. In order:
 *   1. CANCELLED as the workbench reads it (K-5): the completion gate, which
 *      counts a cancelled NATIVE status too. Same code as the legacy check.
 *   2. The derivation; an over-large ledger is `UNDO_TOO_LARGE`, never a partial
 *      check.
 *   3. Every body item against the derived lines, by `itemId`. A missing line
 *      (refused, nothing fulfilled, unknown), an `expectedUnits` that is absent
 *      or no longer the line's `maxUnits` (FR1-1: the dialog sends the
 *      `maxUnits` it read, so a second dialog or a re-sent body after a partial
 *      undo no longer matches; every duplicate of an `itemId` must carry it
 *      too), another location, another product on a single line, or units past
 *      `maxUnits` summed per `itemId` across the whole body (duplicates
 *      included) refuses the WHOLE request. A bundle line is checked by its
 *      location only: the bundle branch reads the item's frozen snapshot, never
 *      the body's `productId` (the dialog sends its first component's,
 *      UF-OCR-5).
 * The refusal names no item: `AppError` carries only `{ error, code }`, and the
 * dialog re-reads after every outcome.
 */
async function assertMatchesLedger(
  tx: Prisma.TransactionClient,
  order: { id: string; internalStatus: string; nativeStatus: string },
  items: readonly UnfulfillItem[]
): Promise<void> {
  if (orderGate({ internalStatus: order.internalStatus, nativeStatus: order.nativeStatus }) === 'cancelled') {
    throw new AppError('Cannot unfulfill cancelled order', 'ORDER_CANCELLED', 400);
  }

  const derived = await deriveUndoFulfilment(tx, { orderId: order.id, rowLimit: UNDO_ROW_LIMIT });
  if (derived.refused.some((line) => line.reason === 'too-large')) {
    throw new AppError('This order is too large to undo here.', 'UNDO_TOO_LARGE', 409);
  }

  const lineByItem = new Map(derived.lines.map((line) => [line.itemId, line]));
  const unitsByItem = new Map<string, number>();
  for (const item of items) {
    const line = lineByItem.get(item.itemId);
    const units = (unitsByItem.get(item.itemId) ?? 0) + item.quantity;
    unitsByItem.set(item.itemId, units);
    if (
      line === undefined ||
      item.expectedUnits !== line.maxUnits ||
      item.locationId !== line.locationId ||
      (!line.isBundle && item.productId !== line.productId) ||
      units > line.maxUnits
    ) {
      throw new AppError(
        'The order changed while this was open. Nothing was put back.',
        'UNDO_LEDGER_MISMATCH',
        409
      );
    }
  }
}

/**
 * ONE item that SURVIVED pass 1 — its `fulfilledQty` is already decremented and
 * every guard has passed, so pass 2 owes it exactly the stock it names.
 *
 * Discriminated because the two branches restore different things: a single
 * mapping restores its own product, a bundle restores one row per COMPONENT
 * (and answers with the sentinel entry the public shape expects). The
 * restoration quantities are computed here, in pass 1, so the prelock between
 * the passes can be built from the survivors alone.
 */
type Survivor =
  | {
      kind: 'single';
      itemId: string;
      locationId: number;
      productId: number;
      quantity: number;
    }
  | {
      kind: 'bundle';
      itemId: string;
      locationId: number;
      quantity: number;
      components: Array<{ productId: number; restoreQty: number }>;
    };

export const POST = apiHandler(async (
  request: NextRequest,
  { params }: { params: { orderId: string } }
) => {
  const { user } = await requireApproved();

  const rateLimitHeaders = enforceRateLimit(request, 'orders:unfulfill', {
    identifier: user.id,
  });

  await requireCSRF(request);

  const body = UnfulfillRequestSchema.parse(await request.json());

  // Undo fulfilment U-9 / K-6 / UF-OCR-8: the opt-in. Without it (the workbench
  // toast, the complete dialog's rollback) every step below runs as before.
  const ledgerChecked = body.expect === 'ledger';

  // P0-4: Verify user belongs to the order's company.
  const orderCompany = await prisma.externalOrder.findUnique({
    where: { id: params.orderId },
    select: { companyId: true },
  });
  if (!orderCompany) {
    return NextResponse.json({ error: 'Order not found' }, { status: 404 });
  }
  await requireCompanyMembership(user.id, orderCompany.companyId, user.isAdmin);

  const restored: Array<{
    itemId: string;
    productId: number;
    quantity: number;
    locationId: number;
    inventoryLogId: number;
    /** P0 #6: For bundle items, the per-item component productIds restored. */
    componentIds?: number[];
    isBundle?: boolean;
  }> = [];

  const skipped: Array<{
    itemId: string;
    reason: string;
  }> = [];

  // P0-3: Component productIds restored for bundle items (used to push bundle WC stock)
  const restoredComponentIds: number[] = [];

  let newOrderStatus: string = '';
  let orderExternalId: string = '';
  let orderIntegrationId: string = '';

  // ONE batchId per request, shared by the change event and echoed into its
  // details so the audit row and the restoration's ledger rows are joinable.
  const batchId = newBatchId();

  // Reconciliation Part 2 (spec §2.7(1), pack CB1b.3): the ORDER LOCK is
  // statement 1 of this transaction — before the order read below, which is its
  // first consistent read. The route's own 30 second budget rides through as
  // `txOptions`; the wrapper must not drop it.
  await withOrderLock(
    prisma,
    { required: [params.orderId] },
    async (tx) => {
      // Load order with productLink for productId verification (P1-4)
      const order = await tx.externalOrder.findUnique({
        where: { id: params.orderId },
        include: {
          items: {
            include: {
              productLink: {
                select: {
                  internalProductId: true,
                  isBundle: true,
                  bundleComponents: {
                    orderBy: { sortOrder: 'asc' },
                  },
                },
              },
            },
          },
          integration: {
            select: {
              id: true,
              fulfillmentPushEnabled: true,
            },
          },
        },
      });

      if (!order) {
        throw new AppError(`Order ${params.orderId} not found`, 'ORDER_NOT_FOUND', 404);
      }

      if (order.internalStatus === 'cancelled') {
        throw new AppError(`Cannot unfulfill cancelled order ${params.orderId}`, 'ORDER_CANCELLED', 400);
      }

      // Undo fulfilment U-9: under the flag, the request must match the ledger
      // as derived NOW, under this lock — or pass 1 never runs (see above).
      if (ledgerChecked) {
        await assertMatchesLedger(tx, order, body.items);
      }

      // Capture external order info for fulfillment push
      orderExternalId = order.externalId;
      orderIntegrationId = order.integrationId;

      // ---------------------------------------------------------------------
      // PASS 1 — decide, and decrement `fulfilledQty` (pack CB1b.3).
      //
      // Everything that can refuse an item happens here: the mapping checks,
      // the bundle resolution, the deleted-product check and the atomic
      // fulfilledQty decrement that IS this route's concurrency guard. What
      // comes out is the SURVIVORS — the items this request will restore stock
      // for — and with them the complete key set the prelock has to cover. The
      // stock writes wait for pass 2 because the prelock has to sit between:
      // interleaving them, as this route used to, would take
      // `product_locations` locks one item at a time, in request order, which
      // is exactly the lock order the lane is removing.
      // ---------------------------------------------------------------------
      const survivors: Survivor[] = [];

      for (const unfulfillItem of body.items) {
        // Find the order item in the loaded order
        const orderItem = order.items.find(
          (item) => item.id === unfulfillItem.itemId
        );

        if (!orderItem) {
          skipped.push({
            itemId: unfulfillItem.itemId,
            reason: 'Item not found in order',
          });
          continue;
        }

        // Bundle reversal path: isBundle=true → expand into per-component restorations
        if (orderItem.isMapped && orderItem.productLink?.isBundle) {
          // FIX B (P0): D7 invariant — fulfill now freezes the snapshot at first
          // fulfill (for both legacy and new items). Unfulfill MUST read from the
          // frozen snapshot, never the live composition — otherwise a PATCH to
          // the bundle between fulfill and unfulfill would restore stock for
          // components that were never deducted (phantom inventory).
          //
          // Post-Fix-B, any item with fulfilledQty > 0 must have a snapshot. If
          // we see snapshot=null with fulfilledQty>0, it's a data-integrity bug;
          // refuse to restore so we don't compound the issue.
          if (
            orderItem.bundleComponentSnapshot === null ||
            orderItem.bundleComponentSnapshot === undefined
          ) {
            if (orderItem.fulfilledQty > 0) {
              skipped.push({
                itemId: unfulfillItem.itemId,
                reason: `Bundle item ${orderItem.id} has fulfilledQty=${orderItem.fulfilledQty} but no bundleComponentSnapshot — refusing to restore (data integrity error, please investigate)`,
              });
              continue;
            }
            // snapshot=null AND fulfilledQty=0 — the fulfilledQty decrement
            // below will return 0 affected rows and skip naturally; we still
            // resolve from live so the downstream empty-components check
            // fires consistently for legacy rows.
          }

          // FIX G: shared helper handles snapshot Zod parse + normalize + fallback.
          const resolved = resolveBundleComponents(
            orderItem.bundleComponentSnapshot,
            orderItem.productLink.bundleComponents,
          );

          if (!resolved.ok) {
            if (resolved.reason === 'malformed_snapshot') {
              skipped.push({
                itemId: unfulfillItem.itemId,
                reason: `Bundle item ${orderItem.id} has malformed bundleComponentSnapshot: ${resolved.detail}`,
              });
            } else {
              // 'empty' — no components in snapshot OR live mapping
              skipped.push({
                itemId: unfulfillItem.itemId,
                reason: `Bundle item ${orderItem.id} has no components in snapshot or live mapping`,
              });
            }
            continue;
          }

          const components = resolved.components;

          // Atomic fulfilledQty decrement for the bundle item
          const bundleFulfilledAffected = await tx.$executeRaw(Prisma.sql`
            UPDATE external_order_items
            SET fulfilledQty = fulfilledQty - ${unfulfillItem.quantity}
            WHERE id = ${unfulfillItem.itemId}
              AND fulfilledQty >= ${unfulfillItem.quantity}
          `);

          if (bundleFulfilledAffected === 0) {
            skipped.push({
              itemId: unfulfillItem.itemId,
              reason: `Cannot unfulfill: insufficient fulfilled quantity (concurrent modification or already reversed)`,
            });
            continue;
          }

          // The component restorations this item earned — computed now, written
          // in pass 2. Each component's units are multiplied by the unfulfilled
          // quantity exactly as before.
          survivors.push({
            kind: 'bundle',
            itemId: unfulfillItem.itemId,
            locationId: unfulfillItem.locationId,
            quantity: unfulfillItem.quantity,
            components: components.map((component) => ({
              productId: component.internalProductId,
              restoreQty: component.quantity * unfulfillItem.quantity,
            })),
          });

          continue; // Skip the single-mapping path below
        }

        // P1-4: Verify productId matches the item's mapping. Rejects client-supplied
        // productId values that don't correspond to what was actually fulfilled.
        if (
          !orderItem.productLink ||
          orderItem.productLink.internalProductId !== unfulfillItem.productId
        ) {
          skipped.push({
            itemId: unfulfillItem.itemId,
            reason: `Product mismatch: item is mapped to product ${orderItem.productLink?.internalProductId ?? 'none'}, not ${unfulfillItem.productId}`,
          });
          continue;
        }

        // Amendment 3: Check product exists (could be soft-deleted)
        const product = await tx.product.findUnique({
          where: { id: unfulfillItem.productId },
          select: { id: true, deletedAt: true },
        });

        if (!product || product.deletedAt) {
          skipped.push({
            itemId: unfulfillItem.itemId,
            reason: `Product ${unfulfillItem.productId} not found or deleted — stock not restored`,
          });
          continue;
        }

        // Atomic fulfilledQty decrement with guard. Race-safe: concurrent unfulfills
        // for the same item cannot both succeed because the WHERE fulfilledQty >= ?
        // is evaluated at UPDATE time.
        const fulfilledAffected = await tx.$executeRaw(Prisma.sql`
          UPDATE external_order_items
          SET fulfilledQty = fulfilledQty - ${unfulfillItem.quantity}
          WHERE id = ${unfulfillItem.itemId}
            AND fulfilledQty >= ${unfulfillItem.quantity}
        `);

        if (fulfilledAffected === 0) {
          skipped.push({
            itemId: unfulfillItem.itemId,
            reason: `Cannot unfulfill: insufficient fulfilled quantity (concurrent modification or already reversed)`,
          });
          continue;
        }

        survivors.push({
          kind: 'single',
          itemId: unfulfillItem.itemId,
          locationId: unfulfillItem.locationId,
          productId: unfulfillItem.productId,
          quantity: unfulfillItem.quantity,
        });
      }

      // ---------------------------------------------------------------------
      // THE PRELOCK — one statement pair over EVERY surviving key, components
      // included (spec §2.7(3), pack CB1b.3).
      //
      // A bundle multiplies keys past the request's item count, so the request
      // schema's cap of 100 items does not bound this set on its own: the count
      // is checked here, against the prelock's own cap, and refused as a 400
      // rather than reaching the library's RangeError (an unhelpful 500). The
      // refusal aborts the transaction atomically — pass 1's decrements included.
      // ---------------------------------------------------------------------
      const restorationKeys: PrelockKeyInput[] = [];
      for (const survivor of survivors) {
        if (survivor.kind === 'bundle') {
          survivor.components.forEach((component) => {
            restorationKeys.push({
              productId: component.productId,
              locationId: survivor.locationId,
            });
          });
        } else {
          restorationKeys.push({
            productId: survivor.productId,
            locationId: survivor.locationId,
          });
        }
      }

      const distinctKeys = new Set(
        restorationKeys.map((key) => prelockKey(key.productId, key.locationId))
      );
      if (distinctKeys.size > MAX_PRELOCK_KEYS) {
        throw new AppError(
          'too many restorations in one request — split it',
          'TOO_MANY_KEYS',
          400
        );
      }

      await prelockProductLocations(tx, restorationKeys);

      // ---------------------------------------------------------------------
      // PASS 2 — the restorations themselves, on rows this transaction already
      // holds. Every `product_locations` row named here was materialized by the
      // prelock, so the "row doesn't exist, create it" fallback that used to
      // guard each increment is dead code and is gone (pack CB1b.3).
      // ---------------------------------------------------------------------
      for (const survivor of survivors) {
        if (survivor.kind === 'bundle') {
          // Restore each component inside the same transaction (all-or-nothing)
          for (const component of survivor.components) {
            await createInventoryLog(
              {
                userId: user.id,
                productId: component.productId,
                locationId: survivor.locationId,
                delta: +component.restoreQty, // POSITIVE (restoration)
                // Phase C (P-C2): unfulfill reverses a prior SALE — a CORRECTION,
                // not a fresh adjustment; batchId joins the row to the audit event.
                logType: inventory_logs_logType.CORRECTION,
                reasonCode: 'CORRECTION',
                batchId,
                // W2-1 (pack T7 stamping): the reversal names the same order the
                // deduction did, so a reconciliation sees BOTH halves of the
                // movement. `order.id` is this transaction's loaded order (path
                // parameter, membership-checked above) — never a body field.
                orderRecordId: order.id,
              },
              tx
            );

            // Atomic product_locations increment for this component
            await tx.$executeRaw(Prisma.sql`
              UPDATE product_locations
              SET quantity = quantity + ${component.restoreQty},
                  version = version + 1,
                  updatedAt = NOW()
              WHERE productId = ${component.productId}
                AND locationId = ${survivor.locationId}
            `);
          }

          // Per-item component IDs for clean public response (Fix C P0 #6)
          const itemComponentIds = survivor.components.map((c) => c.productId);

          restored.push({
            itemId: survivor.itemId,
            productId: BUNDLE_SENTINEL_PRODUCT_ID,
            quantity: survivor.quantity,
            locationId: survivor.locationId,
            inventoryLogId: BUNDLE_SENTINEL_INVENTORY_LOG_ID,
            isBundle: true,
            componentIds: itemComponentIds,
          });

          // P0-3: Accumulate component IDs so the route can push bundle WC stock
          for (const componentId of itemComponentIds) {
            if (!restoredComponentIds.includes(componentId)) {
              restoredComponentIds.push(componentId);
            }
          }

          continue;
        }

        // Create inventory log (restoration) — only after fulfilledQty decrement succeeded
        const log = await createInventoryLog(
          {
            userId: user.id,
            productId: survivor.productId,
            locationId: survivor.locationId,
            delta: +survivor.quantity, // POSITIVE (restoration)
            // Phase C (P-C2): unfulfill reverses a prior SALE — a CORRECTION,
            // not a fresh adjustment; batchId joins the row to the audit event.
            logType: inventory_logs_logType.CORRECTION,
            reasonCode: 'CORRECTION',
            batchId,
            // W2-1 (pack T7 stamping): as above — the reversal is attributed to
            // the order it reverses, from the loaded order, not the body.
            orderRecordId: order.id,
          },
          tx
        );

        // Atomic product_locations increment. No WHERE quantity guard needed
        // because we're adding stock, and no missing-row case to handle: the
        // prelock materialized this key before pass 2 began.
        await tx.$executeRaw(Prisma.sql`
          UPDATE product_locations
          SET quantity = quantity + ${survivor.quantity},
              version = version + 1,
              updatedAt = NOW()
          WHERE productId = ${survivor.productId}
            AND locationId = ${survivor.locationId}
        `);

        restored.push({
          itemId: survivor.itemId,
          productId: survivor.productId,
          quantity: survivor.quantity,
          locationId: survivor.locationId,
          inventoryLogId: log.id,
        });
      }

      // Recalculate order status after all items
      const allItems = await tx.externalOrderItem.findMany({
        where: { orderId: order.id },
        select: {
          quantity: true,
          fulfilledQty: true,
        },
      });

      const totalFulfilled = allItems.reduce(
        (sum, item) => sum + item.fulfilledQty,
        0
      );

      // stockedOut separation: unfulfill writes stockedOut but NEVER writes
      // internalStatus (that's WC's domain). If all items are restored,
      // clear stockedOut. If some remain fulfilled, keep it true.
      const stillStockedOut = totalFulfilled > 0;

      // Undo fulfilment FR1-4 (UF-OCC-3) as narrowed by FR2 (UF-FD1-1), UNDER
      // THE FLAG ONLY: an undo that leaves ANY line short of its quantity clears
      // the order's FULFILLED pair, which fulfil sets only on a full deduction
      // (`lib/fulfillment.ts`), so "Fulfilled by X at T" stops showing on an
      // order that is no longer fully fulfilled. (The Orders sheet still keys
      // its Fulfill button on `stockedOut`, as after any partial fulfil:
      // registered as UF-REG-2 (a); re-packing goes through the workbench.)
      // `stockedOut` and its stamps NEVER follow the flag: they mean "any stock
      // is out for this order", and the store's delete webhook keeps an order
      // only while `stockedOut` is true (`webhooks/[integrationId]/route.ts`,
      // the `protected` answer). Clearing it while units are still out would
      // let a store delete hard-delete the order and orphan its ledger rows.
      // Without the flag (the toast, the rollback) all five fields are
      // `stillStockedOut`, exactly as before.
      const keepFulfilled =
        stillStockedOut &&
        !(ledgerChecked && allItems.some((item) => item.fulfilledQty < item.quantity));

      await tx.externalOrder.update({
        where: { id: params.orderId },
        data: {
          stockedOut: stillStockedOut,
          stockedOutAt: stillStockedOut ? order.stockedOutAt : null,
          stockedOutBy: stillStockedOut ? order.stockedOutBy : null,
          fulfilledAt: keepFulfilled ? order.fulfilledAt : null,
          fulfilledBy: keepFulfilled ? order.fulfilledBy : null,
        },
      });

      newOrderStatus = order.internalStatus;

      // Task 12: capture the ORDER change on THIS tx (after all restorations
      // and the order update) so an unrecordable unfulfillment never commits
      // (spec R-D2). entityType=ORDER, entityId=the ExternalOrder cuid,
      // companyId from the loaded order (company-scoped, asserted). FIX C: the
      // details items are sanitized (mirrors publicRestored) so the bundle
      // sentinel productId never lands in the audit trail.
      if (restored.length > 0) {
        await recordChange(tx, {
          actor: { userId: user.id },
          actionType: 'EXTERNAL_ORDER_UNFULFILLMENT',
          entityType: 'ORDER',
          entityId: params.orderId,
          companyId: orderCompany.companyId,
          action: `Unfulfilled external order ${params.orderId}`,
          details: {
            orderId: params.orderId,
            items: restored.map((r) => {
              if (r.productId === BUNDLE_SENTINEL_PRODUCT_ID) {
                const { productId: _pid, inventoryLogId: _lid, ...rest } = r;
                void _pid;
                void _lid;
                return {
                  ...rest,
                  isBundle: true,
                  componentIds: r.componentIds ?? [],
                };
              }
              return r;
            }),
            skipped,
            notes: body.notes,
            batchId,
            // Undo fulfilment FR1-5 (UF-OCC-4): the audit row says the undo was
            // checked against the ledger, set here, never from the body. Without
            // the flag the details are exactly as before.
            ...(ledgerChecked ? { ledgerChecked: true } : {}),
          },
          affectedCount: restored.length,
          batchId,
        });
      }
    },
    {
      timeout: 30000, // 30 second timeout matching fulfillment
    }
  );

  // FIX C (P0 #6): Sanitize restored entries — bundle items carry the
  // BUNDLE_SENTINEL_PRODUCT_ID (-1) internally; replace with {isBundle,
  // componentIds} so audit logs and API consumers never see the sentinel.
  const publicRestored = restored.map((r) => {
    if (r.productId === BUNDLE_SENTINEL_PRODUCT_ID) {
      const { productId: _pid, inventoryLogId: _lid, ...rest } = r;
      void _pid;
      void _lid;
      return {
        ...rest,
        isBundle: true,
        componentIds: r.componentIds ?? [],
      };
    }
    return r;
  });

  // Push status revert to external platform (best-effort, never fails the unfulfillment)
  //
  // Undo fulfilment K-6: a ledger-checked undo never changes the store's order
  // status, so under the flag this block is skipped entirely. The stock-level
  // push below still runs.
  if (!ledgerChecked && orderIntegrationId && orderExternalId && restored.length > 0) {
    try {
      // LANE 6: the caller-side `fulfillmentPushEnabled` check is gone. The gate
      // now lives inside egress.pushOrderStatus (fresh DB read, ANDed with the
      // master switch, capability allowlist, write credential, and kill switch),
      // where no call site can forget it. See the note in fulfill/route.ts.
      //
      // Either way this reverts to 'processing' — WC has no 'pending'.
      const wcStatus = 'processing';

      const pushResult = await pushOrderStatusToExternal(
        orderIntegrationId,
        orderExternalId,
        wcStatus
      );

      if (!pushResult.success) {
        if (pushResult.blockedReason) {
          console.log(
            `Order-status revert not sent for order ${params.orderId}: ${pushResult.blockedReason}`
          );
        } else {
          console.error(
            `Unfulfillment push failed for order ${params.orderId}:`,
            pushResult.error
          );
        }
      }
    } catch (pushError) {
      console.error(
        `Unfulfillment push error for order ${params.orderId}:`,
        pushError
      );
      // Don't fail the unfulfillment. Log for manual follow-up.
    }
  }

  // Phase 7f / P0-3: Best-effort stock status push for products that were restored.
  // For single-product items, pass their productId directly.
  // For bundle items, pass the component IDs (restoredComponentIds) so that
  // pushStockForProducts can also find and push the bundle's WC stock_status.
  // The BUNDLE_SENTINEL_PRODUCT_ID (-1) is filtered out — only positive productIds are meaningful here.
  if (orderIntegrationId && restored.length > 0) {
    const singleProductIds = restored
      .map((r) => r.productId)
      .filter((id) => id !== BUNDLE_SENTINEL_PRODUCT_ID);
    const uniqueProductIds = Array.from(
      new Set([...singleProductIds, ...restoredComponentIds])
    );
    if (uniqueProductIds.length > 0) {
      pushStockForProducts(orderIntegrationId, uniqueProductIds).catch(
        (err) => {
          console.error(
            `Post-unfulfillment stock push failed for order ${params.orderId}:`,
            err
          );
        }
      );
    }
  }

  const response = NextResponse.json({
    success: true,
    restored: publicRestored,
    skipped,
    newOrderStatus,
    // UF-OCR-8: the echo that the ledger check ran. Without the flag the key is
    // absent and the reply is exactly as before.
    ...(ledgerChecked ? { ledgerChecked: true } : {}),
  });

  return applyRateLimitHeaders(response, rateLimitHeaders);
});
