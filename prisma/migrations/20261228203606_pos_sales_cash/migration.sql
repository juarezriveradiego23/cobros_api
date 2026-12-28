/*
  Warnings:

  - A unique constraint covering the columns `[sale_id,variant_id,type]` on the table `inventory_movements` will be added. If there are existing duplicate values, this will fail.
  - A unique constraint covering the columns `[organization_id,branch_id,id]` on the table `warehouses` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateEnum
CREATE TYPE "cash_session_status" AS ENUM ('open', 'closed');

-- CreateEnum
CREATE TYPE "cash_movement_type" AS ENUM ('sale', 'sale_cancellation', 'deposit', 'withdrawal');

-- CreateEnum
CREATE TYPE "sale_status" AS ENUM ('completed', 'cancelled');

-- CreateEnum
CREATE TYPE "sale_origin" AS ENUM ('pos', 'online');

-- CreateEnum
CREATE TYPE "discount_type" AS ENUM ('percent', 'amount');

-- CreateEnum
CREATE TYPE "discount_scope" AS ENUM ('line', 'sale');

-- CreateEnum
CREATE TYPE "payment_method_code" AS ENUM ('cash', 'card', 'transfer');

-- CreateEnum
CREATE TYPE "payment_status" AS ENUM ('completed', 'pending_verification', 'verified', 'rejected', 'voided', 'cancelled', 'refunded', 'refund_pending');

-- CreateEnum
CREATE TYPE "payment_transaction_type" AS ENUM ('captured', 'verified', 'rejected', 'voided', 'cancelled', 'refunded', 'refund_requested');

-- CreateEnum
CREATE TYPE "refund_status" AS ENUM ('pending', 'completed');

-- CreateEnum
CREATE TYPE "commerce_operation_kind" AS ENUM ('sale_confirm', 'sale_cancel', 'cash_session_open', 'cash_session_close', 'cash_movement', 'payment_verify', 'payment_reject');

-- AlterEnum
ALTER TYPE "inventory_movement_type" ADD VALUE 'sale_cancellation';

-- AlterTable
ALTER TABLE "branches" ADD COLUMN     "address" TEXT,
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "ticket_updated_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "inventory_movements" ADD COLUMN     "sale_id" UUID;

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "discount_limit_percent" DECIMAL(5,2) NOT NULL DEFAULT 10.00,
ADD COLUMN     "ticket_footer" TEXT,
ADD COLUMN     "ticket_updated_at" TIMESTAMPTZ(3),
ADD COLUMN     "trade_name" TEXT;

-- CreateTable
CREATE TABLE "payment_methods" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "code" "payment_method_code" NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" SMALLINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_methods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_registers" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "code" CITEXT NOT NULL,
    "name" TEXT NOT NULL,
    "branch_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "deactivated_at" TIMESTAMPTZ(3),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cash_registers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_sessions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "cash_register_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "cashier_id" UUID NOT NULL,
    "status" "cash_session_status" NOT NULL DEFAULT 'open',
    "opening_float" DECIMAL(14,2) NOT NULL,
    "opened_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(3),
    "closed_by" UUID,
    "close_reason" TEXT,
    "expected_cash" DECIMAL(14,2),
    "counted_cash" DECIMAL(14,2),
    "difference" DECIMAL(14,2),
    "close_notes" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cash_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_movements" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "cash_session_id" UUID NOT NULL,
    "type" "cash_movement_type" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "reason" TEXT,
    "sale_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cash_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "cash_register_id" UUID NOT NULL,
    "cash_session_id" UUID NOT NULL,
    "cashier_id" UUID NOT NULL,
    "customer_id" UUID,
    "folio" TEXT NOT NULL,
    "folio_number" BIGINT NOT NULL,
    "status" "sale_status" NOT NULL DEFAULT 'completed',
    "origin" "sale_origin" NOT NULL DEFAULT 'pos',
    "operation_id" UUID NOT NULL,
    "client_created_at" TIMESTAMPTZ(3),
    "device_id" UUID,
    "line_count" SMALLINT NOT NULL,
    "subtotal" DECIMAL(14,2) NOT NULL,
    "discount_total" DECIMAL(14,2) NOT NULL,
    "tax_total" DECIMAL(14,2) NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,
    "change_amount" DECIMAL(14,2) NOT NULL,
    "discount_limit_percent" DECIMAL(5,2) NOT NULL,
    "max_discount_percent" DECIMAL(5,2) NOT NULL,
    "discount_authorized_by" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancelled_by" UUID,
    "cancel_authorized_by" UUID,
    "cancel_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sales_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "line_number" SMALLINT NOT NULL,
    "variant_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "sku" TEXT NOT NULL,
    "product_name" TEXT NOT NULL,
    "variant_name" TEXT NOT NULL,
    "unit_code" TEXT NOT NULL,
    "unit_symbol" TEXT NOT NULL,
    "unit_precision" SMALLINT NOT NULL,
    "quantity" DECIMAL(13,3) NOT NULL,
    "unit_price" DECIMAL(14,2) NOT NULL,
    "tax_profile" "tax_profile" NOT NULL,
    "tax_rate" DECIMAL(5,4) NOT NULL,
    "gross_amount" DECIMAL(14,2) NOT NULL,
    "line_discount_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "global_discount_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total_amount" DECIMAL(14,2) NOT NULL,
    "base_amount" DECIMAL(14,2) NOT NULL,
    "tax_amount" DECIMAL(14,2) NOT NULL,
    "unit_cost" DECIMAL(14,4),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_discounts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "scope" "discount_scope" NOT NULL,
    "sale_item_id" UUID,
    "type" "discount_type" NOT NULL,
    "value" DECIMAL(14,2) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_discounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_tax_details" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "tax_profile" "tax_profile" NOT NULL,
    "tax_rate" DECIMAL(5,4) NOT NULL,
    "base_amount" DECIMAL(14,2) NOT NULL,
    "tax_amount" DECIMAL(14,2) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_tax_details_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "line_number" SMALLINT NOT NULL,
    "method_code" "payment_method_code" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "tendered" DECIMAL(14,2) NOT NULL,
    "change_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "reference" TEXT,
    "status" "payment_status" NOT NULL,
    "status_changed_at" TIMESTAMPTZ(3) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_transactions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "type" "payment_transaction_type" NOT NULL,
    "status_after" "payment_status" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "reason" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refunds" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "method_code" "payment_method_code" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "status" "refund_status" NOT NULL,
    "reason" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(3),
    "completed_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_operations" (
    "organization_id" UUID NOT NULL,
    "operation_id" UUID NOT NULL,
    "kind" "commerce_operation_kind" NOT NULL,
    "sale_id" UUID,
    "cash_session_id" UUID,
    "cash_movement_id" UUID,
    "payment_id" UUID,
    "request_hash" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_operations_pkey" PRIMARY KEY ("organization_id","operation_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_methods_organization_id_id_key" ON "payment_methods"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_methods_org_code_key" ON "payment_methods"("organization_id", "code");

-- CreateIndex
CREATE INDEX "cash_registers_organization_id_branch_id_is_active_idx" ON "cash_registers"("organization_id", "branch_id", "is_active");

-- CreateIndex
CREATE INDEX "cash_registers_organization_id_warehouse_id_idx" ON "cash_registers"("organization_id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "cash_registers_organization_id_id_key" ON "cash_registers"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cash_registers_org_code_key" ON "cash_registers"("organization_id", "code");

-- CreateIndex
CREATE INDEX "cash_sessions_organization_id_status_opened_at_idx" ON "cash_sessions"("organization_id", "status", "opened_at" DESC);

-- CreateIndex
CREATE INDEX "cash_sessions_organization_id_cashier_id_opened_at_idx" ON "cash_sessions"("organization_id", "cashier_id", "opened_at" DESC);

-- CreateIndex
CREATE INDEX "cash_sessions_organization_id_cash_register_id_opened_at_idx" ON "cash_sessions"("organization_id", "cash_register_id", "opened_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "cash_sessions_organization_id_id_key" ON "cash_sessions"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cash_sessions_one_open_per_register_key" ON "cash_sessions"("cash_register_id") WHERE (status = 'open');

-- CreateIndex
CREATE UNIQUE INDEX "cash_sessions_one_open_per_cashier_key" ON "cash_sessions"("cashier_id") WHERE (status = 'open');

-- CreateIndex
CREATE UNIQUE INDEX "cash_sessions_sale_ref_key" ON "cash_sessions"("organization_id", "id", "cash_register_id", "branch_id", "warehouse_id", "cashier_id");

-- CreateIndex
CREATE INDEX "cash_movements_organization_id_cash_session_id_created_at_idx" ON "cash_movements"("organization_id", "cash_session_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "cash_movements_organization_id_id_key" ON "cash_movements"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cash_movements_sale_type_key" ON "cash_movements"("sale_id", "type");

-- CreateIndex
CREATE INDEX "sales_organization_id_created_at_idx" ON "sales"("organization_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "sales_organization_id_cash_session_id_idx" ON "sales"("organization_id", "cash_session_id");

-- CreateIndex
CREATE INDEX "sales_organization_id_status_created_at_idx" ON "sales"("organization_id", "status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "sales_organization_id_cashier_id_created_at_idx" ON "sales"("organization_id", "cashier_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "sales_organization_id_id_key" ON "sales"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sales_org_folio_key" ON "sales"("organization_id", "folio");

-- CreateIndex
CREATE UNIQUE INDEX "sales_org_branch_folio_number_key" ON "sales"("organization_id", "branch_id", "folio_number");

-- CreateIndex
CREATE UNIQUE INDEX "sales_org_operation_key" ON "sales"("organization_id", "operation_id");

-- CreateIndex
CREATE UNIQUE INDEX "sales_session_ref_key" ON "sales"("organization_id", "id", "cash_session_id");

-- CreateIndex
CREATE INDEX "sale_items_organization_id_variant_id_idx" ON "sale_items"("organization_id", "variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_items_organization_id_id_key" ON "sale_items"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_items_sale_id_line_number_key" ON "sale_items"("sale_id", "line_number");

-- CreateIndex
CREATE UNIQUE INDEX "sale_items_sale_variant_key" ON "sale_items"("sale_id", "variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_discounts_organization_id_id_key" ON "sale_discounts"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_discounts_sale_item_id_key" ON "sale_discounts"("sale_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_discounts_one_global_key" ON "sale_discounts"("sale_id") WHERE (scope = 'sale');

-- CreateIndex
CREATE UNIQUE INDEX "sale_tax_details_organization_id_id_key" ON "sale_tax_details"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_tax_details_sale_id_tax_profile_key" ON "sale_tax_details"("sale_id", "tax_profile");

-- CreateIndex
CREATE INDEX "payments_organization_id_status_method_code_created_at_idx" ON "payments"("organization_id", "status", "method_code", "created_at" DESC);

-- CreateIndex
CREATE INDEX "payments_organization_id_sale_id_idx" ON "payments"("organization_id", "sale_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_organization_id_id_key" ON "payments"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_sale_id_line_number_key" ON "payments"("sale_id", "line_number");

-- CreateIndex
CREATE UNIQUE INDEX "payments_one_cash_key" ON "payments"("sale_id") WHERE (method_code = 'cash');

-- CreateIndex
CREATE UNIQUE INDEX "payments_sale_ref_key" ON "payments"("organization_id", "id", "sale_id");

-- CreateIndex
CREATE INDEX "payment_transactions_organization_id_payment_id_created_at_idx" ON "payment_transactions"("organization_id", "payment_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_organization_id_id_key" ON "payment_transactions"("organization_id", "id");

-- CreateIndex
CREATE INDEX "refunds_organization_id_status_created_at_idx" ON "refunds"("organization_id", "status", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "refunds_organization_id_id_key" ON "refunds"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_operations_sale_kind_key" ON "commerce_operations"("sale_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_operations_session_kind_key" ON "commerce_operations"("cash_session_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_operations_cash_movement_key" ON "commerce_operations"("cash_movement_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_operations_payment_key" ON "commerce_operations"("payment_id");

-- CreateIndex
CREATE INDEX "inventory_movements_organization_id_sale_id_idx" ON "inventory_movements"("organization_id", "sale_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_movements_sale_variant_type_key" ON "inventory_movements"("sale_id", "variant_id", "type");

-- CreateIndex
CREATE UNIQUE INDEX "warehouses_org_branch_id_key" ON "warehouses"("organization_id", "branch_id", "id");

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_org_sale_fkey" FOREIGN KEY ("organization_id", "sale_id") REFERENCES "sales"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_methods" ADD CONSTRAINT "payment_methods_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_registers" ADD CONSTRAINT "cash_registers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_registers" ADD CONSTRAINT "cash_registers_org_branch_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_registers" ADD CONSTRAINT "cash_registers_org_branch_warehouse_fkey" FOREIGN KEY ("organization_id", "branch_id", "warehouse_id") REFERENCES "warehouses"("organization_id", "branch_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_registers" ADD CONSTRAINT "cash_registers_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_organization_id_cash_register_id_fkey" FOREIGN KEY ("organization_id", "cash_register_id") REFERENCES "cash_registers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_org_branch_warehouse_fkey" FOREIGN KEY ("organization_id", "branch_id", "warehouse_id") REFERENCES "warehouses"("organization_id", "branch_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_organization_id_cashier_id_fkey" FOREIGN KEY ("organization_id", "cashier_id") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_organization_id_closed_by_fkey" FOREIGN KEY ("organization_id", "closed_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_organization_id_cash_session_id_fkey" FOREIGN KEY ("organization_id", "cash_session_id") REFERENCES "cash_sessions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_sale_session_fkey" FOREIGN KEY ("organization_id", "sale_id", "cash_session_id") REFERENCES "sales"("organization_id", "id", "cash_session_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_session_fkey" FOREIGN KEY ("organization_id", "cash_session_id", "cash_register_id", "branch_id", "warehouse_id", "cashier_id") REFERENCES "cash_sessions"("organization_id", "id", "cash_register_id", "branch_id", "warehouse_id", "cashier_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_organization_id_discount_authorized_by_fkey" FOREIGN KEY ("organization_id", "discount_authorized_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_organization_id_cancelled_by_fkey" FOREIGN KEY ("organization_id", "cancelled_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_organization_id_cancel_authorized_by_fkey" FOREIGN KEY ("organization_id", "cancel_authorized_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_organization_id_sale_id_fkey" FOREIGN KEY ("organization_id", "sale_id") REFERENCES "sales"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_org_variant_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_organization_id_product_id_fkey" FOREIGN KEY ("organization_id", "product_id") REFERENCES "products"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_discounts" ADD CONSTRAINT "sale_discounts_organization_id_sale_id_fkey" FOREIGN KEY ("organization_id", "sale_id") REFERENCES "sales"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_discounts" ADD CONSTRAINT "sale_discounts_organization_id_sale_item_id_fkey" FOREIGN KEY ("organization_id", "sale_item_id") REFERENCES "sale_items"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_tax_details" ADD CONSTRAINT "sale_tax_details_organization_id_sale_id_fkey" FOREIGN KEY ("organization_id", "sale_id") REFERENCES "sales"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_organization_id_sale_id_fkey" FOREIGN KEY ("organization_id", "sale_id") REFERENCES "sales"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_org_method_fkey" FOREIGN KEY ("organization_id", "method_code") REFERENCES "payment_methods"("organization_id", "code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_organization_id_payment_id_fkey" FOREIGN KEY ("organization_id", "payment_id") REFERENCES "payments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_sale_fkey" FOREIGN KEY ("organization_id", "payment_id", "sale_id") REFERENCES "payments"("organization_id", "id", "sale_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_organization_id_completed_by_fkey" FOREIGN KEY ("organization_id", "completed_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_operations" ADD CONSTRAINT "commerce_operations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_operations" ADD CONSTRAINT "commerce_operations_organization_id_sale_id_fkey" FOREIGN KEY ("organization_id", "sale_id") REFERENCES "sales"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_operations" ADD CONSTRAINT "commerce_operations_organization_id_cash_session_id_fkey" FOREIGN KEY ("organization_id", "cash_session_id") REFERENCES "cash_sessions"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_operations" ADD CONSTRAINT "commerce_operations_organization_id_cash_movement_id_fkey" FOREIGN KEY ("organization_id", "cash_movement_id") REFERENCES "cash_movements"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_operations" ADD CONSTRAINT "commerce_operations_organization_id_payment_id_fkey" FOREIGN KEY ("organization_id", "payment_id") REFERENCES "payments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_operations" ADD CONSTRAINT "commerce_operations_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints (manuales)
-- Quitar / reemplazar
ALTER TABLE "inventories" DROP CONSTRAINT "inventories_on_hand_check";
ALTER TABLE "sequences" DROP CONSTRAINT "sequences_code_check";
ALTER TABLE "sequences" ADD CONSTRAINT "sequences_code_check" CHECK ("code" ~ '^[a-z_]{2,32}(:[0-9a-f-]{36})?$');
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_quantity_sign_check";
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_quantity_sign_check" CHECK (
  ("type"::text IN ('initial_stock','adjustment_in','transfer_in','sale_return','purchase_receipt','sale_cancellation') AND "quantity" > 0)
  OR ("type"::text IN ('adjustment_out','transfer_out','sale','supplier_return') AND "quantity" < 0));
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_cost_check";
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_cost_check" CHECK (
  ("unit_cost" IS NULL OR "unit_cost" >= 0) AND ("average_cost_after" IS NULL OR "average_cost_after" >= 0)
  AND ("unit_cost" IS NOT NULL OR "quantity" < 0 OR "type"::text = 'sale_cancellation'));
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_source_check";
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_source_check" CHECK (
  ("type"::text IN ('initial_stock','adjustment_in','adjustment_out') AND "adjustment_id" IS NOT NULL AND "transfer_id" IS NULL AND "sale_id" IS NULL)
  OR ("type"::text IN ('transfer_out','transfer_in') AND "transfer_id" IS NOT NULL AND "adjustment_id" IS NULL AND "sale_id" IS NULL)
  OR ("type"::text IN ('sale','sale_cancellation') AND "sale_id" IS NOT NULL AND "adjustment_id" IS NULL AND "transfer_id" IS NULL)
  OR ("type"::text IN ('sale_return','purchase_receipt','supplier_return') AND "adjustment_id" IS NULL AND "transfer_id" IS NULL AND "sale_id" IS NULL));

-- organizations / branches
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_trade_name_check" CHECK ("trade_name" IS NULL OR char_length("trade_name") BETWEEN 1 AND 80);
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_ticket_footer_check" CHECK ("ticket_footer" IS NULL OR (char_length("ticket_footer") BETWEEN 1 AND 300 AND array_length(string_to_array("ticket_footer", E'\n'), 1) <= 5));
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_discount_limit_check" CHECK ("discount_limit_percent" BETWEEN 0 AND 100);
ALTER TABLE "branches" ADD CONSTRAINT "branches_address_check" CHECK ("address" IS NULL OR char_length("address") BETWEEN 1 AND 200);
ALTER TABLE "branches" ADD CONSTRAINT "branches_phone_check" CHECK ("phone" IS NULL OR "phone" ~ '^[0-9 +()-]{1,20}$');

-- payment_methods / cash_registers
ALTER TABLE "payment_methods" ADD CONSTRAINT "payment_methods_name_check" CHECK (char_length("name") BETWEEN 1 AND 40);
ALTER TABLE "cash_registers" ADD CONSTRAINT "cash_registers_code_check" CHECK ("code"::text ~ '^[a-z0-9_-]{1,16}$');
ALTER TABLE "cash_registers" ADD CONSTRAINT "cash_registers_name_check" CHECK (char_length("name") BETWEEN 1 AND 60);
ALTER TABLE "cash_registers" ADD CONSTRAINT "cash_registers_deactivated_check" CHECK ("is_active" = ("deactivated_at" IS NULL));

-- cash_sessions
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_opening_float_check" CHECK ("opening_float" BETWEEN 0 AND 9999999.99);
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_closed_check" CHECK (
  ("status" = 'open' AND "closed_at" IS NULL AND "closed_by" IS NULL AND "expected_cash" IS NULL AND "counted_cash" IS NULL AND "difference" IS NULL AND "close_reason" IS NULL AND "close_notes" IS NULL)
  OR ("status" = 'closed' AND "closed_at" IS NOT NULL AND "closed_by" IS NOT NULL AND "expected_cash" IS NOT NULL AND "counted_cash" IS NOT NULL
      AND "difference" = "counted_cash" - "expected_cash" AND "closed_at" >= "opened_at"));
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_counted_check" CHECK ("counted_cash" IS NULL OR "counted_cash" BETWEEN 0 AND 9999999.99);
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_close_reason_check" CHECK (
  ("closed_by" IS NULL OR "closed_by" = "cashier_id" OR "close_reason" IS NOT NULL)
  AND ("close_reason" IS NULL OR char_length("close_reason") BETWEEN 1 AND 200)
  AND ("close_notes" IS NULL OR char_length("close_notes") BETWEEN 1 AND 500));

-- cash_movements
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_amount_check" CHECK (
  "amount" <> 0 AND abs("amount") <= 9999999.99
  AND (("type" IN ('sale','deposit') AND "amount" > 0) OR ("type" IN ('sale_cancellation','withdrawal') AND "amount" < 0)));
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_source_check" CHECK (
  ("type" IN ('sale','sale_cancellation') AND "sale_id" IS NOT NULL AND "reason" IS NULL)
  OR ("type" IN ('deposit','withdrawal') AND "sale_id" IS NULL AND "reason" IS NOT NULL AND char_length("reason") BETWEEN 1 AND 200));

-- sales
ALTER TABLE "sales" ADD CONSTRAINT "sales_folio_check" CHECK ("folio" ~ '^[A-Z0-9-]{2,32}-[0-9]{6,}$' AND "folio_number" >= 1);
ALTER TABLE "sales" ADD CONSTRAINT "sales_amounts_check" CHECK (
  "subtotal" >= 0 AND "discount_total" >= 0 AND "tax_total" >= 0 AND "change_amount" >= 0
  AND "total" > 0 AND "total" <= 9999999.99 AND "subtotal" - "discount_total" = "total" AND "tax_total" <= "total");
ALTER TABLE "sales" ADD CONSTRAINT "sales_line_count_check" CHECK ("line_count" BETWEEN 1 AND 200);
ALTER TABLE "sales" ADD CONSTRAINT "sales_discount_check" CHECK (
  "discount_limit_percent" BETWEEN 0 AND 100 AND "max_discount_percent" BETWEEN 0 AND 100
  AND ("discount_authorized_by" IS NULL OR "discount_total" > 0));
ALTER TABLE "sales" ADD CONSTRAINT "sales_cancelled_check" CHECK (
  ("status" = 'completed' AND "cancelled_at" IS NULL AND "cancelled_by" IS NULL AND "cancel_authorized_by" IS NULL AND "cancel_reason" IS NULL)
  OR ("status" = 'cancelled' AND "cancelled_at" IS NOT NULL AND "cancelled_by" IS NOT NULL AND "cancel_authorized_by" IS NOT NULL
      AND char_length("cancel_reason") BETWEEN 1 AND 200 AND "cancelled_at" >= "created_at"));

-- sale_items
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_line_check" CHECK ("line_number" BETWEEN 1 AND 200 AND "unit_precision" BETWEEN 0 AND 3);
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_quantity_check" CHECK ("quantity" > 0 AND "quantity" <= 9999999.999);
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_amounts_check" CHECK (
  "unit_price" > 0 AND "gross_amount" = round("unit_price" * "quantity", 2)
  AND "line_discount_amount" >= 0 AND "line_discount_amount" <= "gross_amount" AND "global_discount_amount" >= 0
  AND "total_amount" = "gross_amount" - "line_discount_amount" - "global_discount_amount" AND "total_amount" >= 0
  AND "base_amount" >= 0 AND "tax_amount" >= 0 AND "base_amount" + "tax_amount" = "total_amount");
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_tax_rate_check" CHECK (
  ("tax_profile" = 'IVA_16' AND "tax_rate" = 0.16) OR ("tax_profile" = 'IVA_8' AND "tax_rate" = 0.08)
  OR ("tax_profile" IN ('IVA_0','EXENTO') AND "tax_rate" = 0 AND "tax_amount" = 0));
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_unit_cost_check" CHECK ("unit_cost" IS NULL OR "unit_cost" >= 0);

-- sale_discounts / sale_tax_details
ALTER TABLE "sale_discounts" ADD CONSTRAINT "sale_discounts_scope_check" CHECK (("scope" = 'line') = ("sale_item_id" IS NOT NULL));
ALTER TABLE "sale_discounts" ADD CONSTRAINT "sale_discounts_value_check" CHECK (
  "amount" >= 0 AND (("type" = 'percent' AND "value" > 0 AND "value" <= 100) OR ("type" = 'amount' AND "value" > 0 AND "amount" = "value")));
ALTER TABLE "sale_tax_details" ADD CONSTRAINT "sale_tax_details_amounts_check" CHECK ("base_amount" >= 0 AND "tax_amount" >= 0);
ALTER TABLE "sale_tax_details" ADD CONSTRAINT "sale_tax_details_rate_check" CHECK (
  ("tax_profile" = 'IVA_16' AND "tax_rate" = 0.16) OR ("tax_profile" = 'IVA_8' AND "tax_rate" = 0.08)
  OR ("tax_profile" IN ('IVA_0','EXENTO') AND "tax_rate" = 0 AND "tax_amount" = 0));

-- payments
ALTER TABLE "payments" ADD CONSTRAINT "payments_line_check" CHECK ("line_number" BETWEEN 1 AND 5);
ALTER TABLE "payments" ADD CONSTRAINT "payments_amounts_check" CHECK (
  "amount" > 0 AND "amount" <= 9999999.99 AND "change_amount" >= 0 AND "tendered" = "amount" + "change_amount"
  AND ("method_code" = 'cash' OR "change_amount" = 0));
ALTER TABLE "payments" ADD CONSTRAINT "payments_reference_check" CHECK (
  ("method_code" = 'cash' AND "reference" IS NULL)
  OR ("method_code" = 'card' AND "reference" ~ '^[A-Za-z0-9-]{1,32}$')
  OR ("method_code" = 'transfer' AND char_length("reference") BETWEEN 1 AND 64));
ALTER TABLE "payments" ADD CONSTRAINT "payments_status_check" CHECK (
  ("method_code" = 'cash' AND "status" IN ('completed','refunded'))
  OR ("method_code" = 'card' AND "status" IN ('completed','voided'))
  OR ("method_code" = 'transfer' AND "status" IN ('pending_verification','verified','rejected','cancelled','refund_pending')));
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_check" CHECK (
  "amount" > 0 AND ("reason" IS NULL OR char_length("reason") BETWEEN 1 AND 200));
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_check" CHECK (
  "amount" > 0 AND char_length("reason") BETWEEN 1 AND 200
  AND (("status" = 'completed') = ("completed_at" IS NOT NULL)) AND (("completed_at" IS NULL) = ("completed_by" IS NULL)));

-- commerce_operations
ALTER TABLE "commerce_operations" ADD CONSTRAINT "commerce_operations_request_hash_check" CHECK ("request_hash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "commerce_operations" ADD CONSTRAINT "commerce_operations_document_check" CHECK (
  ("kind" IN ('sale_confirm','sale_cancel') AND "sale_id" IS NOT NULL AND "cash_session_id" IS NULL AND "cash_movement_id" IS NULL AND "payment_id" IS NULL)
  OR ("kind" IN ('cash_session_open','cash_session_close') AND "cash_session_id" IS NOT NULL AND "sale_id" IS NULL AND "cash_movement_id" IS NULL AND "payment_id" IS NULL)
  OR ("kind" = 'cash_movement' AND "cash_movement_id" IS NOT NULL AND "sale_id" IS NULL AND "cash_session_id" IS NULL AND "payment_id" IS NULL)
  OR ("kind" IN ('payment_verify','payment_reject') AND "payment_id" IS NOT NULL AND "sale_id" IS NULL AND "cash_session_id" IS NULL AND "cash_movement_id" IS NULL));
