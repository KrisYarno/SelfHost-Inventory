#!/usr/bin/env bash
# Proves the migration chain replays on an EMPTY MySQL 8.4 (spec section 5 fresh-bootstrap gate).
# Also asserts the drift-repaired structures exist post-chain (rev-2): NotificationHistory.locationId
# (I1), its index + FK, and the five baseline-index-repair indexes that 20250108c's hand-SQL created
# but the schema-generated baseline omitted.
set -euo pipefail
NAME=lane5-fresh-bootstrap-$$
docker run -d --name "$NAME" -e MYSQL_ROOT_PASSWORD=proof -e MYSQL_DATABASE=fresh mysql:8.4.8 >/dev/null
trap 'docker rm -f -v "$NAME" >/dev/null 2>&1 || true' EXIT   # -v: drop the anonymous data volume too (P1 QA-1)
until docker exec "$NAME" mysqladmin ping -uroot -pproof --silent 2>/dev/null; do sleep 2; done
IP=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$NAME")
# MySQL's docker entrypoint answers `mysqladmin ping` over its unix socket during the
# temporary-server init phase (skip-networking) BEFORE TCP is up. Wait for the real
# networked server so the host-side prisma migrate deploy cannot race into a P1001.
until bash -c "exec 3<>/dev/tcp/${IP}/3306" 2>/dev/null; do sleep 1; done
DATABASE_URL="mysql://root:proof@${IP}:3306/fresh" ./node_modules/.bin/prisma migrate deploy

q() { docker exec "$NAME" mysql -uroot -pproof fresh -N -e "$1"; }

# I1: NotificationHistory.locationId column must exist post-chain.
q "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='notification_history' AND COLUMN_NAME='locationId';" | tail -1 | grep -q '^1$'

# I1: the composite index including locationId must exist.
q "SELECT COUNT(DISTINCT INDEX_NAME) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='notification_history' AND INDEX_NAME='idx_user_product_loc_type';" | tail -1 | grep -q '^1$'

# I1: the FK from notification_history.locationId to locations must exist.
q "SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='notification_history' AND CONSTRAINT_NAME='notification_history_locationId_fkey';" | tail -1 | grep -q '^1$'

# Baseline index repair: all five hand-SQL indexes must exist post-chain.
q "SELECT COUNT(DISTINCT INDEX_NAME) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='fresh' AND INDEX_NAME IN ('idx_product_locations_lookup_covering','idx_product_locations_by_location','idx_products_bulk_lookup','idx_product_locations_low_stock','idx_inventory_logs_recent_changes');" | tail -1 | grep -q '^5$'

# S2/P4: webhook_deliveries table + external_orders.updatedAt index must exist post-chain.
q "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='webhook_deliveries';" | tail -1 | grep -q '^1$'
q "SELECT COUNT(DISTINCT INDEX_NAME) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='external_orders' AND INDEX_NAME='external_orders_updatedAt_idx';" | tail -1 | grep -q '^1$'

# W1-1 (inventory-accuracy lane, pack T1): both new tables must exist post-chain.
q "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME IN ('inbound_shipments','inventory_exceptions');" | tail -1 | grep -q '^2$'

# W1-1: the four staging_items additions (shipment link, line cost, count actor+time).
q "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='staging_items' AND COLUMN_NAME IN ('shipmentId','unitCostCents','countedBy','countedAt');" | tail -1 | grep -q '^4$'

# W1-1: the two inventory_logs soft-ref columns. orderRecordId is the FINAL name —
# it is deliberately NOT the prod-only legacy `externalOrderId` (INT + FK to a
# legacy-preserve table), which this chain never creates and never touches.
q "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='inventory_logs' AND COLUMN_NAME IN ('orderRecordId','inboundShipmentId');" | tail -1 | grep -q '^2$'

# W1-1: the three indexes on the new soft-ref columns must exist post-chain.
q "SELECT COUNT(DISTINCT INDEX_NAME) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='fresh' AND INDEX_NAME IN ('staging_items_shipmentId_idx','inventory_logs_orderRecordId_idx','inventory_logs_inboundShipmentId_idx');" | tail -1 | grep -q '^3$'

# W1-1: the exception key must be UNIQUE — the whole upsert-on-key lifecycle rests on it.
q "SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='inventory_exceptions' AND CONSTRAINT_NAME='inventory_exceptions_key_key' AND CONSTRAINT_TYPE='UNIQUE';" | tail -1 | grep -q '^1$'

# P1: labelled assertion — under `set -e` a bare failing grep says nothing about WHICH line died.
assert_eq() { local label="$1" sql="$2" want="$3" got; got=$(q "$sql" 2>&1 | tail -1 || true); [ "$got" = "$want" ] || { echo "FRESH BOOTSTRAP: FAIL [$label] want=$want got=$got" >&2; exit 1; }; }

# P1 storage hygiene: after the chain, EVERY table (38 models + _prisma_migrations, which Prisma
# creates as unicode_ci) is utf8mb4_unicode_ci and no column carries another collation. On a
# fresh chain the CONVERT statements are no-ops (the baseline already emits unicode_ci) — this
# asserts the END STATE the migration guarantees on prod, where the six Railway-era tables start
# at 0900_ai_ci. NOTHING here exercises a CONVERT: that proof is scripts/verify-collation-migration.sh.
assert_eq "P1 table-count tripwire (UPDATE when a migration adds a table)" "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='fresh' AND TABLE_TYPE='BASE TABLE';" "39"   # Reconciliation lane (pack C1a.3): order_attribution_attempts
assert_eq "P1 non-unicode tables" "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='fresh' AND TABLE_TYPE='BASE TABLE' AND TABLE_COLLATION<>'utf8mb4_unicode_ci';" "0"
assert_eq "P1 non-unicode columns" "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='fresh' AND COLLATION_NAME IS NOT NULL AND COLLATION_NAME<>'utf8mb4_unicode_ci';" "0"
assert_eq "P1 six legacy tables unicode" "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME IN ('inventory_logs','products','users','locations','product_locations','notification_history') AND TABLE_COLLATION='utf8mb4_unicode_ci';" "6"

# P1: the four evidenced indexes by EXACT signature (count|non_unique|type|visible|prefixed|ordered cols).
SIG="CONCAT(COUNT(*),'|',COALESCE(MIN(NON_UNIQUE),-1),'|',COALESCE(MIN(INDEX_TYPE),''),'|',COALESCE(MIN(IS_VISIBLE),''),'|',COALESCE(SUM(SUB_PART IS NOT NULL),0),'|',COALESCE(GROUP_CONCAT(CONCAT(COLUMN_NAME,':',COLLATION) ORDER BY SEQ_IN_INDEX SEPARATOR ','),''))"
assert_eq "P1 idx orderNumber" "SELECT $SIG FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='external_orders' AND INDEX_NAME='external_orders_orderNumber_idx';" "1|1|BTREE|YES|0|orderNumber:A"
assert_eq "P1 idx companyId,externalCreatedAt" "SELECT $SIG FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='external_orders' AND INDEX_NAME='external_orders_companyId_externalCreatedAt_idx';" "2|1|BTREE|YES|0|companyId:A,externalCreatedAt:A"
assert_eq "P1 idx externalCreatedAt" "SELECT $SIG FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='external_orders' AND INDEX_NAME='external_orders_externalCreatedAt_idx';" "1|1|BTREE|YES|0|externalCreatedAt:A"
assert_eq "P1 idx actionType,createdAt" "SELECT $SIG FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='audit_logs' AND INDEX_NAME='audit_logs_actionType_createdAt_idx';" "2|1|BTREE|YES|0|actionType:A,createdAt:A"

# Receiving/Labeling overhaul (pack C1.4): the wave's END STATE on a fresh chain. The overhaul
# migration adds no table (the tripwire above moved 38 -> 39 later, for the reconciliation lane).
# Both status enums are APPENDS: the legacy members keep their positions, so no stored value moves.
assert_eq "OVERHAUL staging_items.status enum" "SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='staging_items' AND COLUMN_NAME='status';" "enum('RECEIVED','GRADUATED','DISCARDED','ORDERED','VERIFIED','LABELING','COMPLETE')"
assert_eq "OVERHAUL inbound_shipments.status enum" "SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='inbound_shipments' AND COLUMN_NAME='status';" "enum('OPEN','CLOSED','CANCELLED','ORDERED','RECEIVING')"
# The default FLIP: a line that falls back to the DB default is ORDERED (a supply-order line),
# never RECEIVED (the legacy pre-staging queue). The header default stays OPEN.
assert_eq "OVERHAUL staging default ORDERED" "SELECT COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='staging_items' AND COLUMN_NAME='status';" "ORDERED"
assert_eq "OVERHAUL header default OPEN" "SELECT COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='inbound_shipments' AND COLUMN_NAME='status';" "OPEN"
# receivedAt: the CURRENT_TIMESTAMP default is KEPT (spec REV-10 clause 4 — a code rollback to
# fc195ad relies on it, and its box-create omits the column), the column is now NULLABLE, and
# DATETIME(0) precision is unchanged. The new flow protects `receivedAt IS NOT NULL` as the legacy
# discriminator from the CODE side: every new-flow create writes receivedAt: null explicitly.
assert_eq "OVERHAUL receivedAt default KEPT" "SELECT CONCAT(COALESCE(COLUMN_DEFAULT,'<null>'),'|',IS_NULLABLE,'|',COLUMN_TYPE,'|',EXTRA) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='staging_items' AND COLUMN_NAME='receivedAt';" "CURRENT_TIMESTAMP|YES|datetime|DEFAULT_GENERATED"
assert_eq "OVERHAUL three widenings nullable" "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='staging_items' AND COLUMN_NAME IN ('locationId','receivedBy','receivedAt') AND IS_NULLABLE='YES';" "3"
# The exception follow-up classification lives in its own column, not in the subject JSON.
assert_eq "OVERHAUL inventory_exceptions.resolution" "SELECT CONCAT(COLUMN_TYPE,'|',IS_NULLABLE) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='inventory_exceptions' AND COLUMN_NAME='resolution';" "varchar(32)|YES"
# The THREE frozen indexes (plan P-6) by EXACT signature — same SIG string as P1 above.
assert_eq "OVERHAUL idx status,orderedAt" "SELECT $SIG FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='inbound_shipments' AND INDEX_NAME='inbound_shipments_status_orderedAt_idx';" "2|1|BTREE|YES|0|status:A,orderedAt:A"
assert_eq "OVERHAUL idx stagingItemId" "SELECT $SIG FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='inventory_logs' AND INDEX_NAME='inventory_logs_stagingItemId_idx';" "1|1|BTREE|YES|0|stagingItemId:A"
assert_eq "OVERHAUL unique stagingItemId,bookingKey" "SELECT $SIG FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='inventory_logs' AND INDEX_NAME='inventory_logs_stagingItemId_bookingKey_key';" "2|0|BTREE|YES|0|stagingItemId:A,bookingKey:A"

# Reconciliation lane (pack C1a.3): the new table + the three indexes by exact signature.
assert_eq "RECON attempts table unicode" "SELECT TABLE_COLLATION FROM information_schema.TABLES WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='order_attribution_attempts';" "utf8mb4_unicode_ci"
assert_eq "RECON idx attempts (batchId,attemptedAt,id)" "SELECT $SIG FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='order_attribution_attempts' AND INDEX_NAME='order_attribution_attempts_batchId_attemptedAt_id_idx';" "3|1|BTREE|YES|0|batchId:A,attemptedAt:A,id:A"
assert_eq "RECON idx exceptions (kind,resolvedAt)" "SELECT $SIG FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='inventory_exceptions' AND INDEX_NAME='inventory_exceptions_kind_resolvedAt_idx';" "2|1|BTREE|YES|0|kind:A,resolvedAt:A"
assert_eq "RECON idx order items (isMapped,orderId)" "SELECT $SIG FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='external_order_items' AND INDEX_NAME='external_order_items_isMapped_orderId_idx';" "2|1|BTREE|YES|0|isMapped:A,orderId:A"

# P1: the string FK on a converted table and the auth unique key survive the chain.
assert_eq "P1 fk_price_source_link" "SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='products' AND CONSTRAINT_NAME='fk_price_source_link' AND COLUMN_NAME='priceSourceLinkId' AND REFERENCED_TABLE_NAME='product_links' AND REFERENCED_COLUMN_NAME='id';" "1"
assert_eq "P1 users.email unique" "SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA='fresh' AND TABLE_NAME='users' AND CONSTRAINT_NAME='email' AND CONSTRAINT_TYPE='UNIQUE';" "1"

# Prod fixes 2026-12-07 (F-1'/F-5(b)): the multi-tenant bootstrap the compose `migrate` step runs
# on EVERY deploy (after the chain) creates the Default Company only on an EMPTY companies table and
# never writes a membership. Run it against this throwaway DB the way compose does; its one marker
# line must match exactly. The old script re-created a deleted Default Company and re-added every
# user (soft-deleted ones included) on each deploy.
bootstrap_run() {
  local label="$1" want="$2" out got
  out=$(DATABASE_URL="mysql://root:proof@${IP}:3306/fresh" node scripts/migrate-to-multitenant.js 2>&1) \
    || { echo "FRESH BOOTSTRAP: FAIL [$label] the bootstrap exited nonzero: $out" >&2; exit 1; }
  got=$(printf '%s\n' "$out" | grep '^\[multitenant-bootstrap\]' || true)
  [ "$got" = "$want" ] || { echo "FRESH BOOTSTRAP: FAIL [$label] want=$want got=$got" >&2; exit 1; }
}
bootstrap_run "BOOT 1st run on the empty DB creates the default" "[multitenant-bootstrap] v2 companies=1 created=1 memberships_written=0"
bootstrap_run "BOOT 2nd run converges" "[multitenant-bootstrap] v2 companies=1 created=0 memberships_written=0"
assert_eq "BOOT one company, the default" "SELECT CONCAT(COUNT(*),'|',COALESCE(MIN(slug),''),'|',COALESCE(MIN(name),'')) FROM companies;" "1|default|Default Company"
assert_eq "BOOT no memberships after two runs" "SELECT COUNT(*) FROM user_companies;" "0"
# A non-default company and a user with NO membership (location 1 first: users.defaultLocationId
# defaults to 1 behind fk_user_default_location; compose seeds it only AFTER this script).
q "INSERT INTO locations (id, name) VALUES (1, 'Main') ON DUPLICATE KEY UPDATE id = id;
   INSERT INTO companies (id, name, slug, updatedAt) VALUES ('boot-proof-co', 'Proof Co', 'proof-co', NOW(3));
   INSERT INTO users (username, email, isApproved) VALUES ('boot-proof', 'boot-proof@example.test', 1);" >/dev/null
bootstrap_run "BOOT memberless user + a non-default company: nothing written" "[multitenant-bootstrap] v2 companies=2 created=0 memberships_written=0"
assert_eq "BOOT still two companies" "SELECT COUNT(*) FROM companies;" "2"
assert_eq "BOOT the memberless user stays memberless" "SELECT COUNT(*) FROM user_companies;" "0"
# The non-reappearance proof: an admin deletes Default Company; the next deploy's run leaves it gone.
q "DELETE FROM companies WHERE slug = 'default';" >/dev/null
bootstrap_run "BOOT a deleted default is not re-created" "[multitenant-bootstrap] v2 companies=1 created=0 memberships_written=0"
assert_eq "BOOT no default company after the run" "SELECT COUNT(*) FROM companies WHERE slug = 'default';" "0"
assert_eq "BOOT still no memberships" "SELECT COUNT(*) FROM user_companies;" "0"

# FR1 (PF-CR-1): the company delete's clean-up spares ACTIVE members, on the real FKs. Company X
# has ONE active member and ONE soft-deleted member. The route's EXACT deleteMany
# (app/api/admin/companies/[id]/route.ts) runs through @prisma/client against this throwaway DB:
# it removes only the soft-deleted user's membership, and the active one's still holds the company
# (company.delete -> P2003 on user_companies_companyId_fkey, ON DELETE RESTRICT).
q "INSERT INTO companies (id, name, slug, updatedAt) VALUES ('boot-cascade-co', 'Cascade Co', 'cascade-co', NOW(3));
   INSERT INTO users (username, email, isApproved) VALUES ('boot-active', 'boot-active@example.test', 1);
   INSERT INTO users (username, email, isApproved, deletedAt) VALUES ('boot-gone', 'boot-gone@example.test', 1, NOW());
   INSERT INTO user_companies (userId, companyId)
     SELECT id, 'boot-cascade-co' FROM users WHERE email IN ('boot-active@example.test', 'boot-gone@example.test');" >/dev/null
assert_eq "CASCADE X has one active + one soft-deleted member" "SELECT CONCAT(SUM(u.deletedAt IS NULL),'|',SUM(u.deletedAt IS NOT NULL)) FROM user_companies uc JOIN users u ON u.id = uc.userId WHERE uc.companyId = 'boot-cascade-co';" "1|1"
cascade_out=$(DATABASE_URL="mysql://root:proof@${IP}:3306/fresh" node -e '
const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();
(async () => {
  const removed = await prisma.userCompany.deleteMany({
    where: { companyId: "boot-cascade-co", user: { deletedAt: { not: null } } },
  });
  console.log("CASCADE deleteMany count=" + removed.count);
  try {
    await prisma.company.delete({ where: { id: "boot-cascade-co" } });
    console.log("CASCADE company.delete ok");
  } catch (e) {
    console.log("CASCADE company.delete code=" + (e && e.code ? e.code : "none"));
  }
})()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
' 2>&1) || { echo "FRESH BOOTSTRAP: FAIL [CASCADE the Prisma run exited nonzero] $cascade_out" >&2; exit 1; }
cascade_want=$'CASCADE deleteMany count=1\nCASCADE company.delete code=P2003'
cascade_got=$(printf '%s\n' "$cascade_out" | grep '^CASCADE ' || true)
[ "$cascade_got" = "$cascade_want" ] || { echo "FRESH BOOTSTRAP: FAIL [CASCADE the route's deleteMany spares the active member] want=$cascade_want got=$cascade_got" >&2; exit 1; }
assert_eq "CASCADE the active membership is still present" "SELECT COUNT(*) FROM user_companies uc JOIN users u ON u.id = uc.userId WHERE uc.companyId = 'boot-cascade-co' AND u.email = 'boot-active@example.test';" "1"
assert_eq "CASCADE the soft-deleted membership is gone" "SELECT COUNT(*) FROM user_companies uc JOIN users u ON u.id = uc.userId WHERE uc.companyId = 'boot-cascade-co' AND u.email = 'boot-gone@example.test';" "0"
assert_eq "CASCADE the FK kept company X" "SELECT COUNT(*) FROM companies WHERE id = 'boot-cascade-co';" "1"

echo "FRESH BOOTSTRAP: PASS"
