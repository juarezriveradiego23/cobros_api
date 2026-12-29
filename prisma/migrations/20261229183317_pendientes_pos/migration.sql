-- CreateEnum
CREATE TYPE "refund_method" AS ENUM ('transfer', 'cash');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "commerce_operation_kind" ADD VALUE 'refund_complete';
ALTER TYPE "commerce_operation_kind" ADD VALUE 'refund_reject';

-- AlterEnum
ALTER TYPE "payment_status" ADD VALUE 'refund_rejected';

-- AlterEnum
ALTER TYPE "payment_transaction_type" ADD VALUE 'refund_rejected';

-- AlterEnum
ALTER TYPE "refund_status" ADD VALUE 'rejected';

-- AlterTable
ALTER TABLE "commerce_operations" ADD COLUMN     "refund_id" UUID;

-- AlterTable
ALTER TABLE "refunds" ADD COLUMN     "completion_method" "refund_method",
ADD COLUMN     "completion_notes" TEXT,
ADD COLUMN     "completion_reference" TEXT,
ADD COLUMN     "rejected_at" TIMESTAMPTZ(3),
ADD COLUMN     "rejected_by" UUID,
ADD COLUMN     "rejection_reason" TEXT;

-- CreateTable
CREATE TABLE "inventory_cost_resolutions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "outbound_movement_id" UUID NOT NULL,
    "inbound_movement_id" UUID NOT NULL,
    "quantity" DECIMAL(13,3) NOT NULL,
    "unit_cost" DECIMAL(14,4) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_cost_resolutions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "inventory_cost_resolutions_organization_id_outbound_movemen_idx" ON "inventory_cost_resolutions"("organization_id", "outbound_movement_id");

-- CreateIndex
CREATE INDEX "inventory_cost_resolutions_organization_id_inbound_movement_idx" ON "inventory_cost_resolutions"("organization_id", "inbound_movement_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_cost_resolutions_organization_id_id_key" ON "inventory_cost_resolutions"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_cost_resolutions_pair_key" ON "inventory_cost_resolutions"("outbound_movement_id", "inbound_movement_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_operations_refund_key" ON "commerce_operations"("refund_id");

-- CreateIndex
CREATE INDEX "inventory_movements_cost_pending_idx" ON "inventory_movements"("organization_id", "variant_id", "warehouse_id", "sequence") WHERE (type = 'sale' AND unit_cost IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "inventory_movements_stock_ref_key" ON "inventory_movements"("organization_id", "variant_id", "warehouse_id", "id");

-- AddForeignKey
ALTER TABLE "inventory_cost_resolutions" ADD CONSTRAINT "inventory_cost_resolutions_outbound_fkey" FOREIGN KEY ("organization_id", "variant_id", "warehouse_id", "outbound_movement_id") REFERENCES "inventory_movements"("organization_id", "variant_id", "warehouse_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_cost_resolutions" ADD CONSTRAINT "inventory_cost_resolutions_inbound_fkey" FOREIGN KEY ("organization_id", "variant_id", "warehouse_id", "inbound_movement_id") REFERENCES "inventory_movements"("organization_id", "variant_id", "warehouse_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_organization_id_rejected_by_fkey" FOREIGN KEY ("organization_id", "rejected_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_operations" ADD CONSTRAINT "commerce_operations_organization_id_refund_id_fkey" FOREIGN KEY ("organization_id", "refund_id") REFERENCES "refunds"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints (manuales)
-- Los valores de enum agregados arriba se comparan con ::text: la migración
-- corre en una transacción y PostgreSQL no deja usarlos como enum todavía.

-- inventory_cost_resolutions
ALTER TABLE "inventory_cost_resolutions" ADD CONSTRAINT "inventory_cost_resolutions_check" CHECK (
  "quantity" > 0 AND "quantity" <= 9999999.999 AND "unit_cost" >= 0
  AND "amount" = round("quantity" * "unit_cost", 2)
  AND "outbound_movement_id" <> "inbound_movement_id");

CREATE FUNCTION "inventory_cost_resolutions_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'inventory_cost_resolutions es de solo inserción (% rechazado)', TG_OP;
END;
$$;

CREATE TRIGGER "inventory_cost_resolutions_no_update_delete"
BEFORE UPDATE OR DELETE ON "inventory_cost_resolutions"
FOR EACH ROW EXECUTE FUNCTION "inventory_cost_resolutions_immutable"();

-- refunds
ALTER TABLE "refunds" DROP CONSTRAINT "refunds_check";
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_check" CHECK (
  "amount" > 0 AND char_length("reason") BETWEEN 1 AND 200);
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_state_check" CHECK (
  ("status"::text = 'pending'
    AND "completed_at" IS NULL AND "completed_by" IS NULL
    AND "completion_method" IS NULL AND "completion_reference" IS NULL AND "completion_notes" IS NULL
    AND "rejected_at" IS NULL AND "rejected_by" IS NULL AND "rejection_reason" IS NULL)
  OR ("status"::text = 'completed'
    AND "completed_at" IS NOT NULL AND "completed_by" IS NOT NULL
    AND "rejected_at" IS NULL AND "rejected_by" IS NULL AND "rejection_reason" IS NULL
    AND ("completion_method" IS NOT NULL OR "method_code"::text = 'cash')
    AND ("completion_method"::text IS DISTINCT FROM 'transfer' OR "completion_reference" IS NOT NULL))
  OR ("status"::text = 'rejected'
    AND "rejected_at" IS NOT NULL AND "rejected_by" IS NOT NULL
    AND char_length("rejection_reason") BETWEEN 1 AND 200
    AND "completed_at" IS NULL AND "completed_by" IS NULL
    AND "completion_method" IS NULL AND "completion_reference" IS NULL AND "completion_notes" IS NULL));
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_completion_check" CHECK (
  ("completion_reference" IS NULL OR char_length("completion_reference") BETWEEN 1 AND 64)
  AND ("completion_notes" IS NULL OR char_length("completion_notes") BETWEEN 1 AND 500));

-- payments
ALTER TABLE "payments" DROP CONSTRAINT "payments_status_check";
ALTER TABLE "payments" ADD CONSTRAINT "payments_status_check" CHECK (
  ("method_code" = 'cash' AND "status"::text IN ('completed','refunded'))
  OR ("method_code" = 'card' AND "status"::text IN ('completed','voided'))
  OR ("method_code" = 'transfer' AND "status"::text IN ('pending_verification','verified','rejected','cancelled','refund_pending','refunded','refund_rejected')));

-- commerce_operations
ALTER TABLE "commerce_operations" DROP CONSTRAINT "commerce_operations_document_check";
ALTER TABLE "commerce_operations" ADD CONSTRAINT "commerce_operations_document_check" CHECK (
  ("kind"::text IN ('sale_confirm','sale_cancel') AND "sale_id" IS NOT NULL AND "cash_session_id" IS NULL AND "cash_movement_id" IS NULL AND "payment_id" IS NULL AND "refund_id" IS NULL)
  OR ("kind"::text IN ('cash_session_open','cash_session_close') AND "cash_session_id" IS NOT NULL AND "sale_id" IS NULL AND "cash_movement_id" IS NULL AND "payment_id" IS NULL AND "refund_id" IS NULL)
  OR ("kind"::text = 'cash_movement' AND "cash_movement_id" IS NOT NULL AND "sale_id" IS NULL AND "cash_session_id" IS NULL AND "payment_id" IS NULL AND "refund_id" IS NULL)
  OR ("kind"::text IN ('payment_verify','payment_reject') AND "payment_id" IS NOT NULL AND "sale_id" IS NULL AND "cash_session_id" IS NULL AND "cash_movement_id" IS NULL AND "refund_id" IS NULL)
  OR ("kind"::text IN ('refund_complete','refund_reject') AND "refund_id" IS NOT NULL AND "sale_id" IS NULL AND "cash_session_id" IS NULL AND "cash_movement_id" IS NULL AND "payment_id" IS NULL));
