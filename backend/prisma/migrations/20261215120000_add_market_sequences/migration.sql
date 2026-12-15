BEGIN;

-- Preserve historical ordering while adding a sequence for all future writes.
LOCK TABLE "Order", "Trade" IN ACCESS EXCLUSIVE MODE;

CREATE SEQUENCE "Order_admissionSequence_seq" AS BIGINT;
ALTER TABLE "Order" ADD COLUMN "admissionSequence" BIGINT;
WITH ranked AS (
    SELECT "id", row_number() OVER (ORDER BY "createdAt", "id") AS ordinal
    FROM "Order"
)
UPDATE "Order" SET "admissionSequence" = ranked.ordinal
FROM ranked WHERE "Order"."id" = ranked."id";
SELECT setval('"Order_admissionSequence_seq"', COALESCE(MAX("admissionSequence"), 1), MAX("admissionSequence") IS NOT NULL)
FROM "Order";
ALTER SEQUENCE "Order_admissionSequence_seq" OWNED BY "Order"."admissionSequence";
ALTER TABLE "Order"
    ALTER COLUMN "admissionSequence" SET DEFAULT nextval('"Order_admissionSequence_seq"'),
    ALTER COLUMN "admissionSequence" SET NOT NULL;
CREATE UNIQUE INDEX "Order_admissionSequence_key" ON "Order"("admissionSequence");

CREATE SEQUENCE "Trade_executionSequence_seq" AS BIGINT;
ALTER TABLE "Trade" ADD COLUMN "executionSequence" BIGINT;
WITH ranked AS (
    SELECT "id", row_number() OVER (ORDER BY "createdAt", "id") AS ordinal
    FROM "Trade"
)
UPDATE "Trade" SET "executionSequence" = ranked.ordinal
FROM ranked WHERE "Trade"."id" = ranked."id";
SELECT setval('"Trade_executionSequence_seq"', COALESCE(MAX("executionSequence"), 1), MAX("executionSequence") IS NOT NULL)
FROM "Trade";
ALTER SEQUENCE "Trade_executionSequence_seq" OWNED BY "Trade"."executionSequence";
ALTER TABLE "Trade"
    ALTER COLUMN "executionSequence" SET DEFAULT nextval('"Trade_executionSequence_seq"'),
    ALTER COLUMN "executionSequence" SET NOT NULL;
CREATE UNIQUE INDEX "Trade_executionSequence_key" ON "Trade"("executionSequence");
CREATE INDEX "Trade_tradingPairId_executionSequence_idx" ON "Trade"("tradingPairId", "executionSequence");

COMMIT;
