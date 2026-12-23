-- CreateEnum
CREATE TYPE "inventory_movement_type" AS ENUM ('initial_stock', 'adjustment_in', 'adjustment_out', 'transfer_out', 'transfer_in', 'sale', 'sale_return', 'purchase_receipt', 'supplier_return');

-- CreateEnum
CREATE TYPE "stock_adjustment_reason" AS ENUM ('physical_count', 'shrinkage', 'damage', 'expiry', 'initial_stock', 'correction');

-- CreateEnum
CREATE TYPE "stock_adjustment_status" AS ENUM ('draft', 'applied', 'cancelled');

-- CreateEnum
CREATE TYPE "stock_transfer_status" AS ENUM ('draft', 'sent', 'received', 'cancelled');

-- CreateEnum
CREATE TYPE "stock_direction" AS ENUM ('inbound', 'outbound');

-- CreateEnum
CREATE TYPE "inventory_operation_kind" AS ENUM ('adjustment_apply', 'transfer_send', 'transfer_receive');

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "allow_negative_stock" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "tracks_lots" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "inventories" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "on_hand" DECIMAL(13,3) NOT NULL DEFAULT 0,
    "reserved_quantity" DECIMAL(13,3) NOT NULL DEFAULT 0,
    "average_cost" DECIMAL(14,4),
    "minimum_quantity" DECIMAL(13,3),
    "last_movement_seq" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "inventories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_movements" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "type" "inventory_movement_type" NOT NULL,
    "quantity" DECIMAL(13,3) NOT NULL,
    "unit_cost" DECIMAL(14,4),
    "on_hand_after" DECIMAL(13,3) NOT NULL,
    "average_cost_after" DECIMAL(14,4),
    "adjustment_id" UUID,
    "transfer_id" UUID,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_adjustments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "folio" TEXT NOT NULL,
    "reason" "stock_adjustment_reason" NOT NULL,
    "status" "stock_adjustment_status" NOT NULL DEFAULT 'draft',
    "notes" TEXT,
    "created_by" UUID,
    "applied_by" UUID,
    "applied_at" TIMESTAMPTZ(3),
    "cancelled_by" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stock_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_adjustment_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "adjustment_id" UUID NOT NULL,
    "line_number" SMALLINT NOT NULL,
    "variant_id" UUID NOT NULL,
    "direction" "stock_direction",
    "quantity" DECIMAL(13,3),
    "counted_quantity" DECIMAL(13,3),
    "expected_quantity" DECIMAL(13,3),
    "difference" DECIMAL(13,3),
    "unit_cost" DECIMAL(14,4),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stock_adjustment_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transfers" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "folio" TEXT NOT NULL,
    "source_warehouse_id" UUID NOT NULL,
    "destination_warehouse_id" UUID NOT NULL,
    "status" "stock_transfer_status" NOT NULL DEFAULT 'draft',
    "notes" TEXT,
    "created_by" UUID,
    "sent_by" UUID,
    "sent_at" TIMESTAMPTZ(3),
    "received_by" UUID,
    "received_at" TIMESTAMPTZ(3),
    "cancelled_by" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stock_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transfer_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "transfer_id" UUID NOT NULL,
    "line_number" SMALLINT NOT NULL,
    "variant_id" UUID NOT NULL,
    "quantity" DECIMAL(13,3) NOT NULL,
    "sent_unit_cost" DECIMAL(14,4),
    "received_quantity" DECIMAL(13,3),
    "shortage_quantity" DECIMAL(13,3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stock_transfer_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_lots" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "lot_number" TEXT NOT NULL,
    "expires_on" DATE,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stock_lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_operations" (
    "organization_id" UUID NOT NULL,
    "operation_id" UUID NOT NULL,
    "kind" "inventory_operation_kind" NOT NULL,
    "adjustment_id" UUID,
    "transfer_id" UUID,
    "request_hash" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_operations_pkey" PRIMARY KEY ("organization_id","operation_id")
);

-- CreateIndex
CREATE INDEX "inventories_organization_id_warehouse_id_idx" ON "inventories"("organization_id", "warehouse_id");

-- CreateIndex
CREATE INDEX "inventories_organization_id_updated_at_idx" ON "inventories"("organization_id", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "inventories_organization_id_id_key" ON "inventories"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "inventories_org_variant_warehouse_key" ON "inventories"("organization_id", "variant_id", "warehouse_id");

-- CreateIndex
CREATE INDEX "inventory_movements_organization_id_created_at_idx" ON "inventory_movements"("organization_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_movements_organization_id_id_key" ON "inventory_movements"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_movements_kardex_key" ON "inventory_movements"("organization_id", "variant_id", "warehouse_id", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_movements_adjustment_variant_key" ON "inventory_movements"("adjustment_id", "variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_movements_transfer_variant_type_key" ON "inventory_movements"("transfer_id", "variant_id", "type");

-- CreateIndex
CREATE INDEX "stock_adjustments_organization_id_status_created_at_idx" ON "stock_adjustments"("organization_id", "status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "stock_adjustments_organization_id_warehouse_id_created_at_idx" ON "stock_adjustments"("organization_id", "warehouse_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "stock_adjustments_organization_id_id_key" ON "stock_adjustments"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_adjustments_org_folio_key" ON "stock_adjustments"("organization_id", "folio");

-- CreateIndex
CREATE INDEX "stock_adjustment_items_organization_id_variant_id_idx" ON "stock_adjustment_items"("organization_id", "variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_adjustment_items_organization_id_id_key" ON "stock_adjustment_items"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_adjustment_items_adjustment_id_line_number_key" ON "stock_adjustment_items"("adjustment_id", "line_number");

-- CreateIndex
CREATE UNIQUE INDEX "stock_adjustment_items_adjustment_variant_key" ON "stock_adjustment_items"("adjustment_id", "variant_id");

-- CreateIndex
CREATE INDEX "stock_transfers_organization_id_status_created_at_idx" ON "stock_transfers"("organization_id", "status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "stock_transfers_organization_id_source_warehouse_id_status_idx" ON "stock_transfers"("organization_id", "source_warehouse_id", "status");

-- CreateIndex
CREATE INDEX "stock_transfers_organization_id_destination_warehouse_id_st_idx" ON "stock_transfers"("organization_id", "destination_warehouse_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfers_organization_id_id_key" ON "stock_transfers"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfers_org_folio_key" ON "stock_transfers"("organization_id", "folio");

-- CreateIndex
CREATE INDEX "stock_transfer_items_organization_id_variant_id_idx" ON "stock_transfer_items"("organization_id", "variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfer_items_organization_id_id_key" ON "stock_transfer_items"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfer_items_transfer_id_line_number_key" ON "stock_transfer_items"("transfer_id", "line_number");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfer_items_transfer_variant_key" ON "stock_transfer_items"("transfer_id", "variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_lots_organization_id_id_key" ON "stock_lots"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_lots_organization_id_variant_id_lot_number_key" ON "stock_lots"("organization_id", "variant_id", "lot_number");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_operations_adjustment_kind_key" ON "inventory_operations"("adjustment_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_operations_transfer_kind_key" ON "inventory_operations"("transfer_id", "kind");

-- AddForeignKey
ALTER TABLE "inventories" ADD CONSTRAINT "inventories_org_variant_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventories" ADD CONSTRAINT "inventories_org_warehouse_fkey" FOREIGN KEY ("organization_id", "warehouse_id") REFERENCES "warehouses"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_organization_id_variant_id_warehouse_i_fkey" FOREIGN KEY ("organization_id", "variant_id", "warehouse_id") REFERENCES "inventories"("organization_id", "variant_id", "warehouse_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_organization_id_adjustment_id_fkey" FOREIGN KEY ("organization_id", "adjustment_id") REFERENCES "stock_adjustments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_organization_id_transfer_id_fkey" FOREIGN KEY ("organization_id", "transfer_id") REFERENCES "stock_transfers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_org_warehouse_fkey" FOREIGN KEY ("organization_id", "warehouse_id") REFERENCES "warehouses"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_organization_id_applied_by_fkey" FOREIGN KEY ("organization_id", "applied_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_organization_id_cancelled_by_fkey" FOREIGN KEY ("organization_id", "cancelled_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_adjustment_items" ADD CONSTRAINT "stock_adjustment_items_organization_id_adjustment_id_fkey" FOREIGN KEY ("organization_id", "adjustment_id") REFERENCES "stock_adjustments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_adjustment_items" ADD CONSTRAINT "stock_adjustment_items_org_variant_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_org_source_fkey" FOREIGN KEY ("organization_id", "source_warehouse_id") REFERENCES "warehouses"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_org_destination_fkey" FOREIGN KEY ("organization_id", "destination_warehouse_id") REFERENCES "warehouses"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_organization_id_sent_by_fkey" FOREIGN KEY ("organization_id", "sent_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_organization_id_received_by_fkey" FOREIGN KEY ("organization_id", "received_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_organization_id_cancelled_by_fkey" FOREIGN KEY ("organization_id", "cancelled_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_items_organization_id_transfer_id_fkey" FOREIGN KEY ("organization_id", "transfer_id") REFERENCES "stock_transfers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_items_org_variant_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_lots" ADD CONSTRAINT "stock_lots_organization_id_variant_id_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_operations" ADD CONSTRAINT "inventory_operations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_operations" ADD CONSTRAINT "inventory_operations_organization_id_adjustment_id_fkey" FOREIGN KEY ("organization_id", "adjustment_id") REFERENCES "stock_adjustments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_operations" ADD CONSTRAINT "inventory_operations_organization_id_transfer_id_fkey" FOREIGN KEY ("organization_id", "transfer_id") REFERENCES "stock_transfers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_operations" ADD CONSTRAINT "inventory_operations_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints (manuales)
-- Prisma no las expresa ni las introspecciona, así que no generan drift.
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_code_check" CHECK ("code" ~ '^[a-z0-9_-]{1,16}$');
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_name_check" CHECK (char_length("name") BETWEEN 1 AND 60);

ALTER TABLE "inventories" ADD CONSTRAINT "inventories_on_hand_check" CHECK ("on_hand" >= 0);
ALTER TABLE "inventories" ADD CONSTRAINT "inventories_reserved_check" CHECK ("reserved_quantity" >= 0);
ALTER TABLE "inventories" ADD CONSTRAINT "inventories_average_cost_check" CHECK ("average_cost" IS NULL OR "average_cost" >= 0);
ALTER TABLE "inventories" ADD CONSTRAINT "inventories_minimum_check" CHECK ("minimum_quantity" IS NULL OR ("minimum_quantity" >= 0 AND "minimum_quantity" <= 9999999.999));
ALTER TABLE "inventories" ADD CONSTRAINT "inventories_last_movement_seq_check" CHECK ("last_movement_seq" >= 0);

ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_sequence_check" CHECK ("sequence" >= 1);
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_quantity_sign_check" CHECK (
  ("type" IN ('initial_stock', 'adjustment_in', 'transfer_in', 'sale_return', 'purchase_receipt') AND "quantity" > 0)
  OR ("type" IN ('adjustment_out', 'transfer_out', 'sale', 'supplier_return') AND "quantity" < 0));
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_cost_check" CHECK (
  ("unit_cost" IS NULL OR "unit_cost" >= 0) AND ("average_cost_after" IS NULL OR "average_cost_after" >= 0)
  AND ("unit_cost" IS NOT NULL OR "quantity" < 0));
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_source_check" CHECK (
  ("type" IN ('initial_stock', 'adjustment_in', 'adjustment_out') AND "adjustment_id" IS NOT NULL AND "transfer_id" IS NULL)
  OR ("type" IN ('transfer_out', 'transfer_in') AND "transfer_id" IS NOT NULL AND "adjustment_id" IS NULL)
  OR ("type" IN ('sale', 'sale_return', 'purchase_receipt', 'supplier_return') AND "adjustment_id" IS NULL AND "transfer_id" IS NULL));

ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_folio_check" CHECK ("folio" ~ '^AJ-[0-9]{6,}$');
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_notes_check" CHECK ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 500);
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_status_check" CHECK (
  (("status" = 'applied') = ("applied_at" IS NOT NULL)) AND (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL)));

ALTER TABLE "stock_adjustment_items" ADD CONSTRAINT "stock_adjustment_items_line_check" CHECK ("line_number" BETWEEN 1 AND 200);
ALTER TABLE "stock_adjustment_items" ADD CONSTRAINT "stock_adjustment_items_kind_check" CHECK (
  ("quantity" IS NULL) = ("direction" IS NULL)
  AND ("counted_quantity" IS NOT NULL OR "quantity" IS NOT NULL));
ALTER TABLE "stock_adjustment_items" ADD CONSTRAINT "stock_adjustment_items_quantity_check" CHECK (
  ("quantity" IS NULL OR ("quantity" > 0 AND "quantity" <= 9999999.999))
  AND ("counted_quantity" IS NULL OR ("counted_quantity" >= 0 AND "counted_quantity" <= 9999999.999)));
ALTER TABLE "stock_adjustment_items" ADD CONSTRAINT "stock_adjustment_items_count_check" CHECK (
  ("expected_quantity" IS NULL) = ("difference" IS NULL)
  AND ("difference" IS NULL OR (
    "counted_quantity" IS NOT NULL AND "difference" = "counted_quantity" - "expected_quantity"
    AND (("difference" = 0 AND "quantity" IS NULL)
      OR ("difference" > 0 AND "direction" = 'inbound' AND "quantity" = "difference")
      OR ("difference" < 0 AND "direction" = 'outbound' AND "quantity" = -"difference")))));
ALTER TABLE "stock_adjustment_items" ADD CONSTRAINT "stock_adjustment_items_unit_cost_check" CHECK ("unit_cost" IS NULL OR ("unit_cost" >= 0 AND "unit_cost" <= 9999999.9999));

ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_folio_check" CHECK ("folio" ~ '^TR-[0-9]{6,}$');
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_notes_check" CHECK ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 500);
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_warehouses_check" CHECK ("source_warehouse_id" <> "destination_warehouse_id");
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_status_check" CHECK (
  (("status" IN ('sent', 'received')) = ("sent_at" IS NOT NULL))
  AND (("status" = 'received') = ("received_at" IS NOT NULL))
  AND (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL)));

ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_items_line_check" CHECK ("line_number" BETWEEN 1 AND 200);
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_items_quantity_check" CHECK ("quantity" > 0 AND "quantity" <= 9999999.999);
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_items_cost_check" CHECK ("sent_unit_cost" IS NULL OR "sent_unit_cost" >= 0);
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_items_received_check" CHECK (
  ("received_quantity" IS NULL) = ("shortage_quantity" IS NULL)
  AND ("received_quantity" IS NULL OR (
    "sent_unit_cost" IS NOT NULL AND "received_quantity" >= 0 AND "received_quantity" <= "quantity"
    AND "shortage_quantity" = "quantity" - "received_quantity")));

ALTER TABLE "stock_lots" ADD CONSTRAINT "stock_lots_lot_number_check" CHECK (char_length("lot_number") BETWEEN 1 AND 40);

ALTER TABLE "inventory_operations" ADD CONSTRAINT "inventory_operations_document_check" CHECK (
  ("kind" = 'adjustment_apply' AND "adjustment_id" IS NOT NULL AND "transfer_id" IS NULL)
  OR ("kind" IN ('transfer_send', 'transfer_receive') AND "transfer_id" IS NOT NULL AND "adjustment_id" IS NULL));
ALTER TABLE "inventory_operations" ADD CONSTRAINT "inventory_operations_request_hash_check" CHECK ("request_hash" ~ '^[0-9a-f]{64}$');

-- Libro inmutable (manual)
-- Las filas de inventory_movements no se editan ni se borran. TRUNCATE (las
-- e2e lo usan) no dispara triggers FOR EACH ROW, así que sigue funcionando.
-- Sin ERRCODE propio: con 'restrict_violation' Prisma lo reporta como P2003
-- (como una FK); con el código por defecto (P0001) llega como P2039/P2010.
CREATE FUNCTION "inventory_movements_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'inventory_movements es de solo inserción (% rechazado)', TG_OP;
END;
$$;

CREATE TRIGGER "inventory_movements_no_update_delete"
BEFORE UPDATE OR DELETE ON "inventory_movements"
FOR EACH ROW EXECUTE FUNCTION "inventory_movements_immutable"();
