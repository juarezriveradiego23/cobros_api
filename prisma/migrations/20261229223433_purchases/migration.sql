/*
  Warnings:

  - A unique constraint covering the columns `[goods_receipt_id,variant_id]` on the table `inventory_movements` will be added. If there are existing duplicate values, this will fail.
  - A unique constraint covering the columns `[goods_receipt_id]` on the table `inventory_operations` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateEnum
CREATE TYPE "purchase_order_status" AS ENUM ('draft', 'authorized', 'partially_received', 'received', 'closed', 'cancelled');

-- CreateEnum
CREATE TYPE "purchase_order_origin" AS ENUM ('normal', 'direct');

-- CreateEnum
CREATE TYPE "purchase_payment_terms" AS ENUM ('cash', 'credit');

-- CreateEnum
CREATE TYPE "purchase_payment_status" AS ENUM ('pending', 'partially_paid', 'paid');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "inventory_operation_kind" ADD VALUE 'purchase_authorize';
ALTER TYPE "inventory_operation_kind" ADD VALUE 'purchase_receive';
ALTER TYPE "inventory_operation_kind" ADD VALUE 'purchase_receive_direct';
ALTER TYPE "inventory_operation_kind" ADD VALUE 'purchase_close';
ALTER TYPE "inventory_operation_kind" ADD VALUE 'purchase_cancel';

-- AlterTable
ALTER TABLE "inventory_movements" ADD COLUMN     "goods_receipt_id" UUID;

-- AlterTable
ALTER TABLE "inventory_operations" ADD COLUMN     "goods_receipt_id" UUID,
ADD COLUMN     "purchase_order_id" UUID;

-- CreateTable
CREATE TABLE "suppliers" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "legal_name" TEXT NOT NULL,
    "trade_name" TEXT,
    "rfc" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "address" TEXT,
    "credit_days" SMALLINT NOT NULL DEFAULT 0,
    "notes" TEXT,
    "search_text" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "deactivated_at" TIMESTAMPTZ(3),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_contacts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "position" SMALLINT NOT NULL,
    "name" TEXT NOT NULL,
    "job_title" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "supplier_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_orders" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "folio" TEXT NOT NULL,
    "status" "purchase_order_status" NOT NULL DEFAULT 'draft',
    "origin" "purchase_order_origin" NOT NULL DEFAULT 'normal',
    "version" INTEGER NOT NULL DEFAULT 1,
    "notes" TEXT,
    "expected_date" DATE,
    "line_count" SMALLINT NOT NULL,
    "subtotal" DECIMAL(14,2) NOT NULL,
    "discount_total" DECIMAL(14,2) NOT NULL,
    "tax_total" DECIMAL(14,2) NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,
    "created_by" UUID NOT NULL,
    "authorized_by" UUID,
    "authorized_at" TIMESTAMPTZ(3),
    "received_at" TIMESTAMPTZ(3),
    "closed_by" UUID,
    "closed_at" TIMESTAMPTZ(3),
    "close_reason" TEXT,
    "cancelled_by" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancel_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "purchase_order_id" UUID NOT NULL,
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
    "unit_cost" DECIMAL(14,4) NOT NULL,
    "tax_profile" "tax_profile" NOT NULL,
    "tax_rate" DECIMAL(5,4) NOT NULL,
    "discount_type" "discount_type",
    "discount_value" DECIMAL(14,2),
    "gross_amount" DECIMAL(14,2) NOT NULL,
    "discount_amount" DECIMAL(14,2) NOT NULL,
    "net_amount" DECIMAL(14,2) NOT NULL,
    "tax_amount" DECIMAL(14,2) NOT NULL,
    "total_amount" DECIMAL(14,2) NOT NULL,
    "inventory_unit_cost" DECIMAL(14,4) NOT NULL,
    "received_quantity" DECIMAL(13,3) NOT NULL DEFAULT 0,
    "not_received_quantity" DECIMAL(13,3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "purchase_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_order_events" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "purchase_order_id" UUID NOT NULL,
    "from_status" "purchase_order_status",
    "status" "purchase_order_status" NOT NULL,
    "reason" TEXT,
    "goods_receipt_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_order_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_receipts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "purchase_order_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "folio" TEXT NOT NULL,
    "received_on" DATE NOT NULL,
    "supplier_invoice_folio" CITEXT,
    "supplier_invoice_date" DATE,
    "payment_terms" "purchase_payment_terms" NOT NULL,
    "credit_days" SMALLINT,
    "due_date" DATE,
    "payment_status" "purchase_payment_status" NOT NULL DEFAULT 'pending',
    "subtotal" DECIMAL(14,2) NOT NULL,
    "discount_total" DECIMAL(14,2) NOT NULL,
    "tax_total" DECIMAL(14,2) NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "goods_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_receipt_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "goods_receipt_id" UUID NOT NULL,
    "purchase_order_id" UUID NOT NULL,
    "purchase_item_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "line_number" SMALLINT NOT NULL,
    "quantity" DECIMAL(13,3) NOT NULL,
    "unit_cost" DECIMAL(14,4) NOT NULL,
    "tax_profile" "tax_profile" NOT NULL,
    "tax_rate" DECIMAL(5,4) NOT NULL,
    "gross_amount" DECIMAL(14,2) NOT NULL,
    "discount_amount" DECIMAL(14,2) NOT NULL,
    "net_amount" DECIMAL(14,2) NOT NULL,
    "tax_amount" DECIMAL(14,2) NOT NULL,
    "total_amount" DECIMAL(14,2) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "goods_receipt_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "suppliers_organization_id_is_active_legal_name_idx" ON "suppliers"("organization_id", "is_active", "legal_name");

-- CreateIndex
CREATE INDEX "suppliers_search_text_trgm_idx" ON "suppliers" USING GIN ("search_text" gin_trgm_ops);

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_organization_id_id_key" ON "suppliers"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_org_rfc_key" ON "suppliers"("organization_id", "rfc");

-- CreateIndex
CREATE INDEX "supplier_contacts_organization_id_supplier_id_idx" ON "supplier_contacts"("organization_id", "supplier_id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_contacts_organization_id_id_key" ON "supplier_contacts"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_contacts_supplier_id_position_key" ON "supplier_contacts"("supplier_id", "position");

-- CreateIndex
CREATE INDEX "purchase_orders_organization_id_created_at_idx" ON "purchase_orders"("organization_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "purchase_orders_organization_id_status_created_at_idx" ON "purchase_orders"("organization_id", "status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "purchase_orders_organization_id_supplier_id_created_at_idx" ON "purchase_orders"("organization_id", "supplier_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "purchase_orders_organization_id_warehouse_id_status_idx" ON "purchase_orders"("organization_id", "warehouse_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_organization_id_id_key" ON "purchase_orders"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_org_folio_key" ON "purchase_orders"("organization_id", "folio");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_receipt_ref_key" ON "purchase_orders"("organization_id", "id", "supplier_id", "warehouse_id", "branch_id");

-- CreateIndex
CREATE INDEX "purchase_items_organization_id_variant_id_idx" ON "purchase_items"("organization_id", "variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_items_organization_id_id_key" ON "purchase_items"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_items_purchase_order_id_line_number_key" ON "purchase_items"("purchase_order_id", "line_number");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_items_order_variant_key" ON "purchase_items"("purchase_order_id", "variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_items_receipt_ref_key" ON "purchase_items"("organization_id", "purchase_order_id", "id", "variant_id");

-- CreateIndex
CREATE INDEX "purchase_order_events_organization_id_purchase_order_id_cre_idx" ON "purchase_order_events"("organization_id", "purchase_order_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_order_events_organization_id_id_key" ON "purchase_order_events"("organization_id", "id");

-- CreateIndex
CREATE INDEX "goods_receipts_organization_id_purchase_order_id_created_at_idx" ON "goods_receipts"("organization_id", "purchase_order_id", "created_at");

-- CreateIndex
CREATE INDEX "goods_receipts_organization_id_due_date_idx" ON "goods_receipts"("organization_id", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipts_organization_id_id_key" ON "goods_receipts"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipts_org_folio_key" ON "goods_receipts"("organization_id", "folio");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipts_supplier_invoice_key" ON "goods_receipts"("organization_id", "supplier_id", "supplier_invoice_folio");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipts_order_ref_key" ON "goods_receipts"("organization_id", "id", "purchase_order_id");

-- CreateIndex
CREATE INDEX "goods_receipt_items_organization_id_purchase_item_id_idx" ON "goods_receipt_items"("organization_id", "purchase_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipt_items_organization_id_id_key" ON "goods_receipt_items"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipt_items_receipt_item_key" ON "goods_receipt_items"("goods_receipt_id", "purchase_item_id");

-- CreateIndex
CREATE INDEX "inventory_movements_organization_id_goods_receipt_id_idx" ON "inventory_movements"("organization_id", "goods_receipt_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_movements_goods_receipt_variant_key" ON "inventory_movements"("goods_receipt_id", "variant_id");

-- CreateIndex
CREATE INDEX "inventory_operations_organization_id_purchase_order_id_idx" ON "inventory_operations"("organization_id", "purchase_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_operations_goods_receipt_key" ON "inventory_operations"("goods_receipt_id");

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_org_goods_receipt_fkey" FOREIGN KEY ("organization_id", "goods_receipt_id") REFERENCES "goods_receipts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_operations" ADD CONSTRAINT "inventory_operations_organization_id_purchase_order_id_fkey" FOREIGN KEY ("organization_id", "purchase_order_id") REFERENCES "purchase_orders"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_operations" ADD CONSTRAINT "inventory_operations_organization_id_goods_receipt_id_fkey" FOREIGN KEY ("organization_id", "goods_receipt_id") REFERENCES "goods_receipts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_contacts" ADD CONSTRAINT "supplier_contacts_organization_id_supplier_id_fkey" FOREIGN KEY ("organization_id", "supplier_id") REFERENCES "suppliers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_org_branch_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_org_branch_warehouse_fkey" FOREIGN KEY ("organization_id", "branch_id", "warehouse_id") REFERENCES "warehouses"("organization_id", "branch_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_org_supplier_fkey" FOREIGN KEY ("organization_id", "supplier_id") REFERENCES "suppliers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_organization_id_authorized_by_fkey" FOREIGN KEY ("organization_id", "authorized_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_organization_id_closed_by_fkey" FOREIGN KEY ("organization_id", "closed_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_organization_id_cancelled_by_fkey" FOREIGN KEY ("organization_id", "cancelled_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_organization_id_purchase_order_id_fkey" FOREIGN KEY ("organization_id", "purchase_order_id") REFERENCES "purchase_orders"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_org_variant_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_org_product_fkey" FOREIGN KEY ("organization_id", "product_id") REFERENCES "products"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_events" ADD CONSTRAINT "purchase_order_events_organization_id_purchase_order_id_fkey" FOREIGN KEY ("organization_id", "purchase_order_id") REFERENCES "purchase_orders"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_events" ADD CONSTRAINT "purchase_order_events_organization_id_goods_receipt_id_fkey" FOREIGN KEY ("organization_id", "goods_receipt_id") REFERENCES "goods_receipts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_events" ADD CONSTRAINT "purchase_order_events_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_order_fkey" FOREIGN KEY ("organization_id", "purchase_order_id", "supplier_id", "warehouse_id", "branch_id") REFERENCES "purchase_orders"("organization_id", "id", "supplier_id", "warehouse_id", "branch_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_organization_id_supplier_id_fkey" FOREIGN KEY ("organization_id", "supplier_id") REFERENCES "suppliers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_items" ADD CONSTRAINT "goods_receipt_items_receipt_fkey" FOREIGN KEY ("organization_id", "goods_receipt_id", "purchase_order_id") REFERENCES "goods_receipts"("organization_id", "id", "purchase_order_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_items" ADD CONSTRAINT "goods_receipt_items_item_fkey" FOREIGN KEY ("organization_id", "purchase_order_id", "purchase_item_id", "variant_id") REFERENCES "purchase_items"("organization_id", "purchase_order_id", "id", "variant_id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- CHECK constraints (manuales)
-- Las comparaciones de enum van con ::text: los valores agregados con
-- ALTER TYPE … ADD VALUE no se pueden usar como enum en la misma transacción.

-- suppliers
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_legal_name_check" CHECK (char_length("legal_name") BETWEEN 1 AND 150);
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_trade_name_check" CHECK ("trade_name" IS NULL OR char_length("trade_name") BETWEEN 1 AND 100);
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_rfc_check" CHECK ("rfc" IS NULL OR "rfc" ~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{2}[0-9A]$');
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_phone_check" CHECK ("phone" IS NULL OR "phone" ~ '^[0-9 +()-]{1,20}$');
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_email_check" CHECK ("email" IS NULL OR (char_length("email") <= 254 AND position('@' in "email") > 1));
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_address_check" CHECK ("address" IS NULL OR char_length("address") BETWEEN 1 AND 300);
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_notes_check" CHECK ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000);
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_credit_days_check" CHECK ("credit_days" BETWEEN 0 AND 365);
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_deactivated_check" CHECK ("is_active" = ("deactivated_at" IS NULL));

-- supplier_contacts
ALTER TABLE "supplier_contacts" ADD CONSTRAINT "supplier_contacts_check" CHECK (
  "position" BETWEEN 1 AND 10
  AND char_length("name") BETWEEN 1 AND 100
  AND ("job_title" IS NULL OR char_length("job_title") BETWEEN 1 AND 60)
  AND ("phone" IS NULL OR "phone" ~ '^[0-9 +()-]{1,20}$')
  AND ("email" IS NULL OR (char_length("email") <= 254 AND position('@' in "email") > 1)));

-- purchase_orders
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_folio_check" CHECK ("folio" ~ '^OC-[A-Z0-9-]{2,32}-[0-9]{6,}$');
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_amounts_check" CHECK (
  "subtotal" >= 0 AND "discount_total" >= 0 AND "discount_total" <= "subtotal" AND "tax_total" >= 0
  AND "total" > 0 AND "total" <= 9999999.99 AND "subtotal" - "discount_total" + "tax_total" = "total"
  AND "line_count" BETWEEN 1 AND 200 AND "version" >= 1);
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_text_check" CHECK (
  ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000)
  AND ("close_reason" IS NULL OR char_length("close_reason") BETWEEN 1 AND 200)
  AND ("cancel_reason" IS NULL OR char_length("cancel_reason") BETWEEN 1 AND 200));
-- A = autorizada (authorized_by y authorized_at), C = cerrada (closed_by, closed_at,
-- close_reason), X = cancelada (cancelled_by, cancelled_at, cancel_reason); cada
-- grupo va completo o en NULL.
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_state_check" CHECK (
  (
    ("status"::text = 'draft' AND "origin"::text = 'normal'
      AND "authorized_by" IS NULL AND "authorized_at" IS NULL
      AND "closed_by" IS NULL AND "closed_at" IS NULL AND "close_reason" IS NULL
      AND "cancelled_by" IS NULL AND "cancelled_at" IS NULL AND "cancel_reason" IS NULL
      AND "received_at" IS NULL)
    OR ("status"::text IN ('authorized','partially_received') AND "origin"::text = 'normal'
      AND "authorized_by" IS NOT NULL AND "authorized_at" IS NOT NULL
      AND "closed_by" IS NULL AND "closed_at" IS NULL AND "close_reason" IS NULL
      AND "cancelled_by" IS NULL AND "cancelled_at" IS NULL AND "cancel_reason" IS NULL
      AND "received_at" IS NULL)
    OR ("status"::text = 'received' AND "received_at" IS NOT NULL
      AND "closed_by" IS NULL AND "closed_at" IS NULL AND "close_reason" IS NULL
      AND "cancelled_by" IS NULL AND "cancelled_at" IS NULL AND "cancel_reason" IS NULL
      AND (("origin"::text = 'normal' AND "authorized_by" IS NOT NULL AND "authorized_at" IS NOT NULL)
        OR ("origin"::text = 'direct' AND "authorized_by" IS NULL AND "authorized_at" IS NULL)))
    OR ("status"::text = 'closed' AND "origin"::text = 'normal'
      AND "authorized_by" IS NOT NULL AND "authorized_at" IS NOT NULL
      AND "closed_by" IS NOT NULL AND "closed_at" IS NOT NULL AND "close_reason" IS NOT NULL
      AND "cancelled_by" IS NULL AND "cancelled_at" IS NULL AND "cancel_reason" IS NULL
      AND "received_at" IS NULL)
    OR ("status"::text = 'cancelled' AND "origin"::text = 'normal'
      AND (("authorized_by" IS NULL AND "authorized_at" IS NULL)
        OR ("authorized_by" IS NOT NULL AND "authorized_at" IS NOT NULL))
      AND "closed_by" IS NULL AND "closed_at" IS NULL AND "close_reason" IS NULL
      AND "cancelled_by" IS NOT NULL AND "cancelled_at" IS NOT NULL AND "cancel_reason" IS NOT NULL
      AND "received_at" IS NULL)
  )
  AND ("authorized_at" IS NULL OR "authorized_at" >= "created_at")
  AND ("received_at" IS NULL OR "received_at" >= "created_at")
  AND ("closed_at" IS NULL OR "closed_at" >= "created_at")
  AND ("cancelled_at" IS NULL OR "cancelled_at" >= "created_at"));

-- purchase_items
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_line_check" CHECK ("line_number" BETWEEN 1 AND 200 AND "unit_precision" BETWEEN 0 AND 3);
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_quantity_check" CHECK (
  "quantity" > 0 AND "quantity" <= 9999999.999 AND "received_quantity" >= 0 AND "received_quantity" <= "quantity"
  AND ("not_received_quantity" IS NULL OR "not_received_quantity" = "quantity" - "received_quantity"));
-- (net_amount > 0 OR inventory_unit_cost = 0): bonificación → costo 0.0000 (RN-12, D9).
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_cost_check" CHECK (
  "unit_cost" > 0 AND "unit_cost" <= 9999999.9999 AND "inventory_unit_cost" >= 0
  AND "inventory_unit_cost" <= "unit_cost" AND ("net_amount" > 0 OR "inventory_unit_cost" = 0));
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_amounts_check" CHECK (
  "gross_amount" = round("quantity" * "unit_cost", 2)
  AND "discount_amount" >= 0 AND "discount_amount" <= "gross_amount"
  AND "net_amount" = "gross_amount" - "discount_amount"
  AND "tax_amount" = round("net_amount" * "tax_rate", 2)
  AND "total_amount" = "net_amount" + "tax_amount" AND "total_amount" <= 9999999.99);
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_discount_check" CHECK (
  ("discount_type" IS NULL) = ("discount_value" IS NULL)
  AND ("discount_type" IS NOT NULL OR "discount_amount" = 0)
  AND ("discount_type"::text IS DISTINCT FROM 'percent'
    OR ("discount_value" > 0 AND "discount_value" <= 100 AND "discount_amount" = round("gross_amount" * "discount_value" / 100, 2)))
  AND ("discount_type"::text IS DISTINCT FROM 'amount'
    OR ("discount_value" > 0 AND "discount_amount" = "discount_value")));
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_tax_rate_check" CHECK (
  ("tax_profile"::text = 'IVA_16' AND "tax_rate" = 0.16) OR ("tax_profile"::text = 'IVA_8' AND "tax_rate" = 0.08)
  OR ("tax_profile"::text IN ('IVA_0','EXENTO') AND "tax_rate" = 0 AND "tax_amount" = 0));

-- purchase_order_events
ALTER TABLE "purchase_order_events" ADD CONSTRAINT "purchase_order_events_check" CHECK (
  (("status"::text IN ('closed','cancelled')) = ("reason" IS NOT NULL))
  AND ("reason" IS NULL OR char_length("reason") BETWEEN 1 AND 200)
  AND (("status"::text IN ('partially_received','received')) = ("goods_receipt_id" IS NOT NULL)));

-- goods_receipts
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_folio_check" CHECK ("folio" ~ '^RC-[A-Z0-9-]{2,32}-[0-9]{6,}$');
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_invoice_check" CHECK (
  ("supplier_invoice_folio" IS NULL OR (char_length("supplier_invoice_folio") BETWEEN 1 AND 40
    AND "supplier_invoice_folio"::text = btrim("supplier_invoice_folio"::text)
    AND "supplier_invoice_folio"::text !~ '[[:cntrl:]]'))
  AND ("supplier_invoice_date" IS NULL OR "supplier_invoice_date" <= "received_on"));
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_terms_check" CHECK (
  ("payment_terms"::text = 'cash' AND "credit_days" IS NULL AND "due_date" IS NULL)
  OR ("payment_terms"::text = 'credit' AND "credit_days" BETWEEN 1 AND 365
    AND "due_date" = COALESCE("supplier_invoice_date", "received_on") + "credit_days"));
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_amounts_check" CHECK (
  "subtotal" >= 0 AND "discount_total" >= 0 AND "discount_total" <= "subtotal" AND "tax_total" >= 0
  AND "total" >= 0 AND "total" <= 9999999.99 AND "subtotal" - "discount_total" + "tax_total" = "total");

-- goods_receipt_items
ALTER TABLE "goods_receipt_items" ADD CONSTRAINT "goods_receipt_items_check" CHECK (
  "quantity" > 0 AND "quantity" <= 9999999.999 AND "unit_cost" >= 0 AND "line_number" BETWEEN 1 AND 200
  AND "discount_amount" >= 0 AND "discount_amount" <= "gross_amount"
  AND "net_amount" = "gross_amount" - "discount_amount"
  AND "tax_amount" = round("net_amount" * "tax_rate", 2)
  AND "total_amount" = "net_amount" + "tax_amount");
ALTER TABLE "goods_receipt_items" ADD CONSTRAINT "goods_receipt_items_tax_rate_check" CHECK (
  ("tax_profile"::text = 'IVA_16' AND "tax_rate" = 0.16) OR ("tax_profile"::text = 'IVA_8' AND "tax_rate" = 0.08)
  OR ("tax_profile"::text IN ('IVA_0','EXENTO') AND "tax_rate" = 0 AND "tax_amount" = 0));

-- inventory_movements: purchase_receipt exige su recepción (design §2.9, D21).
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_source_check";
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_source_check" CHECK (
  ("type"::text IN ('initial_stock','adjustment_in','adjustment_out') AND "adjustment_id" IS NOT NULL AND "transfer_id" IS NULL AND "sale_id" IS NULL AND "goods_receipt_id" IS NULL)
  OR ("type"::text IN ('transfer_out','transfer_in') AND "transfer_id" IS NOT NULL AND "adjustment_id" IS NULL AND "sale_id" IS NULL AND "goods_receipt_id" IS NULL)
  OR ("type"::text IN ('sale','sale_cancellation') AND "sale_id" IS NOT NULL AND "adjustment_id" IS NULL AND "transfer_id" IS NULL AND "goods_receipt_id" IS NULL)
  OR ("type"::text = 'purchase_receipt' AND "goods_receipt_id" IS NOT NULL AND "adjustment_id" IS NULL AND "transfer_id" IS NULL AND "sale_id" IS NULL)
  OR ("type"::text IN ('sale_return','supplier_return') AND "adjustment_id" IS NULL AND "transfer_id" IS NULL AND "sale_id" IS NULL AND "goods_receipt_id" IS NULL));

-- inventory_operations: documento por tipo, con las compras.
ALTER TABLE "inventory_operations" DROP CONSTRAINT "inventory_operations_document_check";
ALTER TABLE "inventory_operations" ADD CONSTRAINT "inventory_operations_document_check" CHECK (
  ("kind"::text = 'adjustment_apply' AND "adjustment_id" IS NOT NULL AND "transfer_id" IS NULL AND "purchase_order_id" IS NULL AND "goods_receipt_id" IS NULL)
  OR ("kind"::text IN ('transfer_send','transfer_receive') AND "transfer_id" IS NOT NULL AND "adjustment_id" IS NULL AND "purchase_order_id" IS NULL AND "goods_receipt_id" IS NULL)
  OR ("kind"::text IN ('purchase_authorize','purchase_close','purchase_cancel') AND "purchase_order_id" IS NOT NULL AND "goods_receipt_id" IS NULL AND "adjustment_id" IS NULL AND "transfer_id" IS NULL)
  OR ("kind"::text IN ('purchase_receive','purchase_receive_direct') AND "purchase_order_id" IS NOT NULL AND "goods_receipt_id" IS NOT NULL AND "adjustment_id" IS NULL AND "transfer_id" IS NULL));
