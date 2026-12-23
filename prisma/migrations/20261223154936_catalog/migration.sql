-- pg_trgm: búsqueda por nombre y por código con LIKE indexado (GIN).
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- CreateEnum
CREATE TYPE "tax_profile" AS ENUM ('IVA_16', 'IVA_8', 'IVA_0', 'EXENTO');

-- CreateEnum
CREATE TYPE "ieps_factor" AS ENUM ('tasa', 'cuota');

-- CreateEnum
CREATE TYPE "price_change_reason" AS ENUM ('initial', 'price_changed', 'tax_profile_changed');

-- CreateEnum
CREATE TYPE "barcode_source" AS ENUM ('captured', 'generated');

-- CreateTable
CREATE TABLE "sequences" (
    "organization_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "next_value" BIGINT NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sequences_pkey" PRIMARY KEY ("organization_id","code")
);

-- CreateTable
CREATE TABLE "units" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "code" CITEXT NOT NULL,
    "name" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "allows_fraction" BOOLEAN NOT NULL,
    "precision" SMALLINT NOT NULL,
    "sat_unit_key" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "categories" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "parent_id" UUID,
    "name" CITEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brands" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" CITEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "brands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "search_name" TEXT NOT NULL,
    "description" TEXT,
    "category_id" UUID,
    "brand_id" UUID,
    "unit_id" UUID NOT NULL,
    "tax_profile" "tax_profile" NOT NULL DEFAULT 'IVA_16',
    "sat_product_key" TEXT,
    "sat_unit_key" TEXT,
    "ieps_factor" "ieps_factor",
    "ieps_value" DECIMAL(12,6),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_variants" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "sku" CITEXT NOT NULL,
    "attributes" JSONB NOT NULL DEFAULT '[]',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "product_variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_prices" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "price" DECIMAL(14,2) NOT NULL,
    "tax_profile" "tax_profile" NOT NULL,
    "tax_rate" DECIMAL(5,4) NOT NULL,
    "base" DECIMAL(14,2) NOT NULL,
    "tax" DECIMAL(14,2) NOT NULL,
    "reason" "price_change_reason" NOT NULL,
    "valid_from" TIMESTAMPTZ(3) NOT NULL,
    "valid_to" TIMESTAMPTZ(3),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "product_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "barcodes" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "variant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "source" "barcode_source" NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "barcodes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_images" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "object_key" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "position" SMALLINT NOT NULL,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "product_images_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "units_organization_id_updated_at_idx" ON "units"("organization_id", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "units_organization_id_id_key" ON "units"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "units_org_code_key" ON "units"("organization_id", "code");

-- CreateIndex
CREATE INDEX "categories_organization_id_updated_at_idx" ON "categories"("organization_id", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "categories_organization_id_id_key" ON "categories"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "categories_org_parent_name_key" ON "categories"("organization_id", "parent_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "categories_org_root_name_key" ON "categories"("organization_id", "name") WHERE (parent_id IS NULL);

-- CreateIndex
CREATE INDEX "brands_organization_id_updated_at_idx" ON "brands"("organization_id", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "brands_organization_id_id_key" ON "brands"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "brands_org_name_key" ON "brands"("organization_id", "name");

-- CreateIndex
CREATE INDEX "products_organization_id_is_active_name_idx" ON "products"("organization_id", "is_active", "name");

-- CreateIndex
CREATE INDEX "products_organization_id_category_id_idx" ON "products"("organization_id", "category_id");

-- CreateIndex
CREATE INDEX "products_organization_id_brand_id_idx" ON "products"("organization_id", "brand_id");

-- CreateIndex
CREATE INDEX "products_organization_id_updated_at_idx" ON "products"("organization_id", "updated_at");

-- CreateIndex
CREATE INDEX "products_search_name_trgm_idx" ON "products" USING GIN ("search_name" gin_trgm_ops);

-- CreateIndex
CREATE UNIQUE INDEX "products_organization_id_id_key" ON "products"("organization_id", "id");

-- CreateIndex
CREATE INDEX "product_variants_organization_id_product_id_idx" ON "product_variants"("organization_id", "product_id");

-- CreateIndex
CREATE INDEX "product_variants_organization_id_updated_at_idx" ON "product_variants"("organization_id", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "product_variants_organization_id_id_key" ON "product_variants"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "product_variants_org_sku_key" ON "product_variants"("organization_id", "sku");

-- CreateIndex
CREATE INDEX "product_prices_organization_id_variant_id_valid_from_idx" ON "product_prices"("organization_id", "variant_id", "valid_from" DESC);

-- CreateIndex
CREATE INDEX "product_prices_organization_id_updated_at_idx" ON "product_prices"("organization_id", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "product_prices_organization_id_id_key" ON "product_prices"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "product_prices_one_current_key" ON "product_prices"("variant_id") WHERE ("valid_to" IS NULL);

-- CreateIndex
CREATE INDEX "barcodes_organization_id_variant_id_idx" ON "barcodes"("organization_id", "variant_id");

-- CreateIndex
CREATE INDEX "barcodes_organization_id_updated_at_idx" ON "barcodes"("organization_id", "updated_at");

-- CreateIndex
CREATE INDEX "barcodes_code_trgm_idx" ON "barcodes" USING GIN ("code" gin_trgm_ops);

-- CreateIndex
CREATE UNIQUE INDEX "barcodes_organization_id_id_key" ON "barcodes"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "barcodes_org_code_key" ON "barcodes"("organization_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "barcodes_one_primary_key" ON "barcodes"("variant_id") WHERE ("is_primary" = true);

-- CreateIndex
CREATE UNIQUE INDEX "product_images_object_key_key" ON "product_images"("object_key");

-- CreateIndex
CREATE INDEX "product_images_organization_id_product_id_position_idx" ON "product_images"("organization_id", "product_id", "position");

-- CreateIndex
CREATE INDEX "product_images_organization_id_updated_at_idx" ON "product_images"("organization_id", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "product_images_organization_id_id_key" ON "product_images"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "product_images_one_primary_key" ON "product_images"("product_id") WHERE ("is_primary" = true);

-- AddForeignKey
ALTER TABLE "sequences" ADD CONSTRAINT "sequences_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "units" ADD CONSTRAINT "units_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "units" ADD CONSTRAINT "units_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_org_parent_fkey" FOREIGN KEY ("organization_id", "parent_id") REFERENCES "categories"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brands" ADD CONSTRAINT "brands_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brands" ADD CONSTRAINT "brands_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_org_category_fkey" FOREIGN KEY ("organization_id", "category_id") REFERENCES "categories"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_org_brand_fkey" FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_org_unit_fkey" FOREIGN KEY ("organization_id", "unit_id") REFERENCES "units"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_organization_id_product_id_fkey" FOREIGN KEY ("organization_id", "product_id") REFERENCES "products"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_organization_id_variant_id_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "barcodes" ADD CONSTRAINT "barcodes_organization_id_variant_id_fkey" FOREIGN KEY ("organization_id", "variant_id") REFERENCES "product_variants"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "barcodes" ADD CONSTRAINT "barcodes_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_organization_id_product_id_fkey" FOREIGN KEY ("organization_id", "product_id") REFERENCES "products"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_organization_id_created_by_fkey" FOREIGN KEY ("organization_id", "created_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints (manuales)
-- Prisma no las expresa ni las introspecciona, así que no generan drift.
ALTER TABLE "sequences" ADD CONSTRAINT "sequences_code_check" CHECK ("code" ~ '^[a-z_]{2,32}$');
ALTER TABLE "sequences" ADD CONSTRAINT "sequences_next_value_check" CHECK ("next_value" >= 1);

ALTER TABLE "units" ADD CONSTRAINT "units_code_check" CHECK ("code"::text ~ '^[a-z0-9_-]{1,16}$');
ALTER TABLE "units" ADD CONSTRAINT "units_name_check" CHECK (char_length("name") BETWEEN 1 AND 40);
ALTER TABLE "units" ADD CONSTRAINT "units_symbol_check" CHECK (char_length("symbol") BETWEEN 1 AND 10);
ALTER TABLE "units" ADD CONSTRAINT "units_precision_check" CHECK (("allows_fraction" AND "precision" BETWEEN 1 AND 3) OR (NOT "allows_fraction" AND "precision" = 0));
ALTER TABLE "units" ADD CONSTRAINT "units_sat_unit_key_check" CHECK ("sat_unit_key" IS NULL OR "sat_unit_key" ~ '^[A-Z0-9]{1,3}$');

ALTER TABLE "categories" ADD CONSTRAINT "categories_name_check" CHECK (char_length("name"::text) BETWEEN 1 AND 60);
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_check" CHECK ("parent_id" IS NULL OR "parent_id" <> "id");

ALTER TABLE "brands" ADD CONSTRAINT "brands_name_check" CHECK (char_length("name"::text) BETWEEN 1 AND 60);

ALTER TABLE "products" ADD CONSTRAINT "products_name_check" CHECK (char_length("name") BETWEEN 1 AND 120);
ALTER TABLE "products" ADD CONSTRAINT "products_description_check" CHECK ("description" IS NULL OR char_length("description") <= 1000);
ALTER TABLE "products" ADD CONSTRAINT "products_sat_product_key_check" CHECK ("sat_product_key" IS NULL OR "sat_product_key" ~ '^[0-9]{8}$');
ALTER TABLE "products" ADD CONSTRAINT "products_sat_unit_key_check" CHECK ("sat_unit_key" IS NULL OR "sat_unit_key" ~ '^[A-Z0-9]{1,3}$');
ALTER TABLE "products" ADD CONSTRAINT "products_ieps_check" CHECK ((("ieps_factor" IS NULL) = ("ieps_value" IS NULL)) AND ("ieps_value" IS NULL OR "ieps_value" >= 0));

ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_name_check" CHECK (char_length("name") BETWEEN 1 AND 80);
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_sku_check" CHECK ("sku"::text ~ '^[A-Za-z0-9._-]{1,40}$');
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_attributes_check" CHECK (jsonb_typeof("attributes") = 'array' AND jsonb_array_length("attributes") <= 5);

ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_price_check" CHECK ("price" > 0 AND "price" <= 9999999.99);
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_breakdown_check" CHECK ("base" >= 0 AND "tax" >= 0 AND "base" + "tax" = "price");
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_tax_rate_check" CHECK (("tax_profile" = 'IVA_16' AND "tax_rate" = 0.16) OR ("tax_profile" = 'IVA_8' AND "tax_rate" = 0.08) OR ("tax_profile" IN ('IVA_0', 'EXENTO') AND "tax_rate" = 0 AND "tax" = 0));
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_validity_check" CHECK ("valid_to" IS NULL OR "valid_to" >= "valid_from");

ALTER TABLE "barcodes" ADD CONSTRAINT "barcodes_code_check" CHECK ("code" ~ '^[A-Za-z0-9.-]{4,32}$');
ALTER TABLE "barcodes" ADD CONSTRAINT "barcodes_generated_check" CHECK ("source" <> 'generated' OR "code" ~ '^20[0-9]{11}$');

ALTER TABLE "product_images" ADD CONSTRAINT "product_images_content_type_check" CHECK ("content_type" IN ('image/jpeg', 'image/png', 'image/webp'));
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_size_check" CHECK ("size_bytes" > 0);
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_position_check" CHECK ("position" >= 0);
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_object_key_check" CHECK (starts_with("object_key", "organization_id"::text || '/'));
