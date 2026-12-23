import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { PERMISSIONS } from '../authz/permissions.js';
import {
  lastActiveVariant,
  tooManyVariants,
  variantNotFound,
} from './catalog-errors.js';
import {
  readVariant,
  toAttributes,
  toPriceHistoryEntry,
} from './catalog-mappers.js';
import {
  CatalogTx,
  catalogAuditEntry,
  type RequestContext,
  type Tx,
} from './catalog-tx.js';
import type { PriceHistoryEntry, Variant } from './catalog.types.js';
import { MAX_VARIANTS } from './domain/limits.js';
import { defaultVariantName } from './domain/variant-name.js';
import type { CreateVariantDto } from './dto/products.dto.js';
import type { SetPriceDto, UpdateVariantDto } from './dto/variants.dto.js';
import { PricesService } from './prices.service.js';
import { ProductsService } from './products.service.js';
import { SequencesService, type SequenceCode } from './sequences.service.js';

/** Variantes de un producto: alta posterior, edición, estado y precio. */
@Injectable()
export class VariantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogTx: CatalogTx,
    private readonly sequences: SequencesService,
    private readonly prices: PricesService,
    private readonly products: ProductsService,
    private readonly audit: AuditService,
  ) {}

  /** `POST /products/:id/variants` (design §5.10, final). */
  async create(
    actor: AuthUser,
    productId: string,
    dto: CreateVariantDto,
    context: RequestContext,
  ): Promise<Variant> {
    if (dto.price !== undefined) {
      this.catalogTx.requirePermission(actor, PERMISSIONS.PRICES_UPDATE);
    }
    const organizationId = actor.organizationId;
    return this.catalogTx.write(async (tx) => {
      await this.catalogTx.lockProduct(tx, organizationId, productId);
      const count = await tx.productVariant.count({
        where: { organizationId, productId },
      });
      if (count >= MAX_VARIANTS) {
        throw tooManyVariants();
      }
      const codes: SequenceCode[] = [];
      if (dto.sku === undefined) codes.push('sku');
      if (dto.generateBarcode === true) codes.push('internal_barcode');
      if (codes.length > 0) {
        await this.sequences.lock(tx, organizationId, codes);
      }
      const created = await this.products.createVariant(tx, actor, context, {
        productId,
        input: dto,
        name: dto.name ?? defaultVariantName(dto, count, count + 1),
        reservedSkus: new Set(),
        reservedCodes: new Set(dto.barcodes ?? []),
      });
      await this.audit.record(
        catalogAuditEntry(
          actor,
          context,
          'product_variants.created',
          'product_variant',
          created.id,
          { productId, sku: created.sku },
        ),
        tx,
      );
      return readVariant(tx, organizationId, created.id);
    });
  }

  update(
    actor: AuthUser,
    id: string,
    dto: UpdateVariantDto,
    context: RequestContext,
  ): Promise<Variant> {
    const organizationId = actor.organizationId;
    return this.catalogTx.write(async (tx) => {
      await this.catalogTx.lockVariant(tx, organizationId, id);
      const variant = await tx.productVariant.findUniqueOrThrow({
        where: { organizationId_id: { organizationId, id } },
      });
      const data: Prisma.ProductVariantUpdateInput = {};
      const changed: string[] = [];
      if (dto.name !== undefined && dto.name !== variant.name) {
        data.name = dto.name;
        changed.push('name');
      }
      if (dto.sku !== undefined && dto.sku !== variant.sku) {
        data.sku = dto.sku;
        changed.push('sku');
      }
      if (dto.attributes !== undefined) {
        const attributes = dto.attributes.map(({ name, value }) => ({
          name,
          value,
        }));
        if (
          JSON.stringify(attributes) !==
          JSON.stringify(toAttributes(variant.attributes))
        ) {
          data.attributes = attributes;
          changed.push('attributes');
        }
      }
      if (changed.length > 0) {
        await tx.productVariant.update({ where: { id }, data });
        await this.audit.record(
          catalogAuditEntry(
            actor,
            context,
            'product_variants.updated',
            'product_variant',
            id,
            {
              changed,
              ...(data.sku !== undefined
                ? { skuBefore: variant.sku, skuAfter: dto.sku }
                : {}),
            },
          ),
          tx,
        );
      }
      return readVariant(tx, organizationId, id);
    });
  }

  /**
   * Desactivar o reactivar. Al desactivar se bloquea el producto para que la
   * regla "al menos una variante activa" no se rompa con dos bajas a la vez.
   */
  setActive(
    actor: AuthUser,
    id: string,
    isActive: boolean,
    context: RequestContext,
  ): Promise<Variant> {
    const organizationId = actor.organizationId;
    return this.catalogTx.write(async (tx) => {
      const found = await tx.productVariant.findUnique({
        where: { organizationId_id: { organizationId, id } },
        select: { productId: true },
      });
      if (!found) {
        throw variantNotFound();
      }
      await this.catalogTx.lockProduct(tx, organizationId, found.productId);
      await this.catalogTx.lockVariant(tx, organizationId, id);
      const variant = await tx.productVariant.findUniqueOrThrow({
        where: { id },
        select: { isActive: true, productId: true },
      });
      if (variant.isActive !== isActive) {
        if (!isActive) {
          const others = await tx.productVariant.count({
            where: {
              organizationId,
              productId: variant.productId,
              isActive: true,
              id: { not: id },
            },
          });
          if (others === 0) {
            throw lastActiveVariant();
          }
        }
        await tx.productVariant.update({ where: { id }, data: { isActive } });
        await this.audit.record(
          catalogAuditEntry(
            actor,
            context,
            isActive
              ? 'product_variants.reactivated'
              : 'product_variants.deactivated',
            'product_variant',
            id,
            { productId: variant.productId },
          ),
          tx,
        );
      }
      return readVariant(tx, organizationId, id);
    });
  }

  /** `PUT /variants/:id/price`: mismo precio y perfil → 200 sin cambios. */
  setPrice(
    actor: AuthUser,
    id: string,
    dto: SetPriceDto,
    context: RequestContext,
  ): Promise<Variant> {
    return this.catalogTx.write(async (tx) => {
      await this.prices.setPrice(
        tx,
        actor,
        id,
        new Prisma.Decimal(dto.price),
        'price_changed',
        context,
      );
      return readVariant(tx, actor.organizationId, id);
    });
  }

  async history(actor: AuthUser, id: string): Promise<PriceHistoryEntry[]> {
    const organizationId = actor.organizationId;
    await this.assertExists(this.prisma, organizationId, id);
    const rows = await this.prisma.productPrice.findMany({
      where: { organizationId, variantId: id },
      include: { createdBy: { select: { id: true, username: true } } },
      orderBy: [{ validFrom: 'desc' }, { id: 'desc' }],
    });
    return rows.map(toPriceHistoryEntry);
  }

  private async assertExists(
    client: Tx,
    organizationId: string,
    id: string,
  ): Promise<void> {
    const variant = await client.productVariant.findUnique({
      where: { organizationId_id: { organizationId, id } },
      select: { id: true },
    });
    if (!variant) {
      throw variantNotFound();
    }
  }
}
