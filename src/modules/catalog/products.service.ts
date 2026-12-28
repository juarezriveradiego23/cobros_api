import { Injectable } from '@nestjs/common';
import { Prisma, type TaxProfile } from '../../generated/prisma/client.js';
import { escapeLike } from '../../common/escape-like.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { PERMISSIONS } from '../authz/permissions.js';
import { BarcodesService } from './barcodes.service.js';
import {
  barcodeLookupNotFound,
  invalidBrand,
  invalidCategory,
  invalidUnit,
  unitChangeBlocked,
} from './catalog-errors.js';
import {
  categoryPlaces,
  loadCategories,
  PRODUCT_SUMMARY_INCLUDE,
  readProductDetail,
  toAttributes,
  toCurrentPrice,
  toProductSummary,
  toUnitRef,
} from './catalog-mappers.js';
import {
  CatalogTx,
  catalogAuditEntry,
  type RequestContext,
  type Tx,
} from './catalog-tx.js';
import type {
  BarcodeLookup,
  ProductDetail,
  ProductPage,
} from './catalog.types.js';
import { formatMoney } from './domain/money.js';
import { normalizeSearchText } from './domain/search-text.js';
import { defaultVariantName } from './domain/variant-name.js';
import { isActiveFilter } from './dto/common.dto.js';
import type {
  CreateProductDto,
  CreateVariantDto,
  ListProductsQuery,
  UpdateProductDto,
} from './dto/products.dto.js';
import { PricesService } from './prices.service.js';
import { SequencesService, type SequenceCode } from './sequences.service.js';

/** Alta y cambio de perfil de IVA: hasta 50 variantes con 10 códigos cada una. */
const LONG_TX_TIMEOUT = 15_000;

/** Formato posible de un código en `by-barcode` (si no, ninguno coincide). */
const LOOKUP_CODE = /^[A-Za-z0-9.-]{1,32}$/;

/**
 * Productos de la organización del actor. Toda consulta filtra por
 * `actor.organizationId`: un id de otra organización responde 404.
 */
@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogTx: CatalogTx,
    private readonly sequences: SequencesService,
    private readonly prices: PricesService,
    private readonly barcodes: BarcodesService,
    private readonly audit: AuditService,
  ) {}

  async list(actor: AuthUser, query: ListProductsQuery): Promise<ProductPage> {
    const organizationId = actor.organizationId;
    const categories = await loadCategories(this.prisma, organizationId);
    const where: Prisma.ProductWhereInput = {
      organizationId,
      ...isActiveFilter(query.status),
      ...(query.categoryId
        ? { categoryId: { in: descendants(categories, query.categoryId) } }
        : {}),
      ...(query.brandId ? { brandId: query.brandId } : {}),
      ...(query.search ? { OR: searchConditions(query.search) } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        include: PRODUCT_SUMMARY_INCLUDE,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.product.count({ where }),
    ]);
    const places = categoryPlaces(categories);
    return {
      items: rows.map((row) => toProductSummary(row, categories, places)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  get(actor: AuthUser, id: string): Promise<ProductDetail> {
    return readProductDetail(this.prisma, actor.organizationId, id);
  }

  /** Búsqueda exacta del POS; solo producto y variante activos. */
  async lookupByBarcode(actor: AuthUser, raw: string): Promise<BarcodeLookup> {
    const code = raw.trim();
    if (!LOOKUP_CODE.test(code)) {
      throw barcodeLookupNotFound();
    }
    const barcode = await this.prisma.barcode.findUnique({
      where: {
        organizationId_code: { organizationId: actor.organizationId, code },
      },
      include: {
        variant: {
          include: {
            prices: { where: { validTo: null }, take: 1 },
            product: { include: { unit: true } },
          },
        },
      },
    });
    const variant = barcode?.variant;
    if (!barcode || !variant?.isActive || !variant.product.isActive) {
      throw barcodeLookupNotFound();
    }
    const product = variant.product;
    const current = variant.prices[0];
    return {
      product: {
        id: product.id,
        name: product.name,
        taxProfile: product.taxProfile,
        unit: toUnitRef(product.unit),
      },
      variant: {
        id: variant.id,
        name: variant.name,
        sku: variant.sku,
        attributes: toAttributes(variant.attributes),
      },
      barcode: { code: barcode.code, isPrimary: barcode.isPrimary },
      price: current ? toCurrentPrice(current) : null,
    };
  }

  /** Alta en el orden de design §5.10, con las referencias dentro de la transacción. */
  async create(
    actor: AuthUser,
    dto: CreateProductDto,
    context: RequestContext,
  ): Promise<ProductDetail> {
    const organizationId = actor.organizationId;
    const variants: CreateVariantDto[] = dto.variants ?? [{}];
    // 1. Permiso de los campos de precio, sin abrir la transacción.
    if (
      dto.taxProfile !== undefined ||
      variants.some((variant) => variant.price !== undefined)
    ) {
      this.catalogTx.requirePermission(actor, PERMISSIONS.PRICES_UPDATE);
    }
    // 2. Transacción larga.
    return this.catalogTx.write(
      async (tx) => {
        // 3. Referencias activas de la organización, bloqueadas hasta el
        // final para que una desactivación simultánea espere.
        await this.assertReferences(tx, actor, {
          unitId: dto.unitId,
          categoryId: dto.categoryId ?? null,
          brandId: dto.brandId ?? null,
        });
        // 4. Producto.
        const product = await tx.product.create({
          data: {
            organizationId,
            name: dto.name,
            searchName: normalizeSearchText(dto.name),
            description: dto.description ?? null,
            categoryId: dto.categoryId ?? null,
            brandId: dto.brandId ?? null,
            unitId: dto.unitId,
            taxProfile: dto.taxProfile ?? 'IVA_16',
            satProductKey: dto.satProductKey ?? null,
            satUnitKey: dto.satUnitKey ?? null,
            createdById: actor.id,
          },
          select: { id: true },
        });
        // 4.1 Secuencias por adelantado (orden alfabético dentro de lock).
        const codes: SequenceCode[] = [];
        if (variants.some((variant) => variant.sku === undefined)) {
          codes.push('sku');
        }
        if (variants.some((variant) => variant.generateBarcode === true)) {
          codes.push('internal_barcode');
        }
        if (codes.length > 0) {
          await this.sequences.lock(tx, organizationId, codes);
        }
        // 4.2 Valores capturados de la petición.
        const reservedSkus = new Set(
          variants.flatMap((v) => (v.sku ? [v.sku.toLowerCase()] : [])),
        );
        const reservedCodes = new Set(
          variants.flatMap((v) => v.barcodes ?? []),
        );
        // 5. Variantes en serie, en el orden de la petición.
        const audited: Record<string, unknown>[] = [];
        for (const [index, input] of variants.entries()) {
          const created = await this.createVariant(tx, actor, context, {
            productId: product.id,
            input,
            name:
              input.name ?? defaultVariantName(input, index, variants.length),
            reservedSkus,
            reservedCodes,
          });
          audited.push(created);
        }
        // 6. Auditoría del alta.
        await this.audit.record(
          catalogAuditEntry(
            actor,
            context,
            'products.created',
            'product',
            product.id,
            {
              name: dto.name,
              taxProfile: dto.taxProfile ?? 'IVA_16',
              variants: audited,
            },
          ),
          tx,
        );
        // 7. Detalle dentro de la misma transacción.
        return readProductDetail(tx, organizationId, product.id);
      },
      { timeout: LONG_TX_TIMEOUT },
    );
  }

  /**
   * Una variante del alta (o del alta posterior): SKU, variante, precio,
   * códigos capturados (el primero principal) y el generado. Devuelve lo que
   * va en la auditoría.
   */
  async createVariant(
    tx: Tx,
    actor: AuthUser,
    context: RequestContext,
    args: {
      productId: string;
      input: CreateVariantDto;
      name: string;
      reservedSkus: ReadonlySet<string>;
      reservedCodes: ReadonlySet<string>;
    },
  ): Promise<{
    id: string;
    sku: string;
    price: string | null;
    barcodes: string[];
  }> {
    const organizationId = actor.organizationId;
    const { input } = args;
    const sku =
      input.sku ??
      (await this.sequences.nextFreeSku(tx, organizationId, args.reservedSkus));
    const variant = await tx.productVariant.create({
      data: {
        organizationId,
        productId: args.productId,
        name: args.name,
        sku,
        attributes: (input.attributes ?? []).map(({ name, value }) => ({
          name,
          value,
        })),
        createdById: actor.id,
      },
      select: { id: true },
    });
    let price: string | null = null;
    if (input.price !== undefined) {
      const amount = new Prisma.Decimal(input.price);
      await this.prices.setPrice(
        tx,
        actor,
        variant.id,
        amount,
        'initial',
        context,
      );
      price = formatMoney(amount);
    }
    const codes: string[] = [];
    for (const code of input.barcodes ?? []) {
      await this.barcodes.insert(
        tx,
        actor,
        variant.id,
        code,
        codes.length === 0,
        'captured',
      );
      codes.push(code);
    }
    if (input.generateBarcode) {
      const code = await this.barcodes.nextFreeInternalCode(
        tx,
        organizationId,
        args.reservedCodes,
      );
      await this.barcodes.insert(
        tx,
        actor,
        variant.id,
        code,
        codes.length === 0,
        'generated',
      );
      codes.push(code);
    }
    return { id: variant.id, sku, price, barcodes: codes };
  }

  async update(
    actor: AuthUser,
    id: string,
    dto: UpdateProductDto,
    context: RequestContext,
  ): Promise<ProductDetail> {
    if (dto.taxProfile !== undefined) {
      this.catalogTx.requirePermission(actor, PERMISSIONS.PRICES_UPDATE);
    }
    const organizationId = actor.organizationId;
    return this.catalogTx.write(
      async (tx) => {
        await this.catalogTx.lockProduct(tx, organizationId, id);
        const product = await tx.product.findUniqueOrThrow({
          where: { organizationId_id: { organizationId, id } },
        });
        // Con movimientos de inventario la unidad queda fija (design §5.9):
        // el producto ya está bloqueado y el ledger lo toma FOR SHARE.
        if (
          dto.unitId !== undefined &&
          dto.unitId.toLowerCase() !== product.unitId
        ) {
          const movement = await tx.inventoryMovement.findFirst({
            where: {
              organizationId,
              inventory: { variant: { productId: id } },
            },
            select: { id: true },
          });
          if (movement) {
            throw unitChangeBlocked();
          }
        }
        // Solo se validan las referencias que cambian: conservar una
        // inactiva es válido.
        await this.assertReferences(tx, actor, {
          unitId:
            dto.unitId !== undefined && dto.unitId !== product.unitId
              ? dto.unitId
              : null,
          categoryId:
            dto.categoryId != null && dto.categoryId !== product.categoryId
              ? dto.categoryId
              : null,
          brandId:
            dto.brandId != null && dto.brandId !== product.brandId
              ? dto.brandId
              : null,
        });
        const data: Prisma.ProductUncheckedUpdateInput = {};
        const changed: string[] = [];
        const set = <K extends keyof typeof product>(
          field: K,
          value: (typeof product)[K] | undefined,
        ) => {
          if (value !== undefined && value !== product[field]) {
            (data as Record<string, unknown>)[field] = value;
            changed.push(field);
          }
        };
        set('name', dto.name);
        set('description', dto.description);
        set('categoryId', dto.categoryId);
        set('brandId', dto.brandId);
        set('unitId', dto.unitId);
        set('satProductKey', dto.satProductKey);
        set('satUnitKey', dto.satUnitKey);
        if (data.name !== undefined) {
          data.searchName = normalizeSearchText(dto.name as string);
        }
        if (changed.length > 0) {
          await tx.product.update({ where: { id }, data });
          await this.audit.record(
            catalogAuditEntry(
              actor,
              context,
              'products.updated',
              'product',
              id,
              { changed },
            ),
            tx,
          );
        }
        if (
          dto.taxProfile !== undefined &&
          dto.taxProfile !== product.taxProfile
        ) {
          await this.changeTaxProfile(tx, actor, context, id, {
            before: product.taxProfile,
            after: dto.taxProfile,
          });
        }
        return readProductDetail(tx, organizationId, id);
      },
      { timeout: LONG_TX_TIMEOUT },
    );
  }

  setActive(
    actor: AuthUser,
    id: string,
    isActive: boolean,
    context: RequestContext,
  ): Promise<ProductDetail> {
    const organizationId = actor.organizationId;
    return this.catalogTx.write(async (tx) => {
      await this.catalogTx.lockProduct(tx, organizationId, id);
      const product = await tx.product.findUniqueOrThrow({
        where: { organizationId_id: { organizationId, id } },
        select: { isActive: true },
      });
      if (product.isActive !== isActive) {
        await tx.product.update({ where: { id }, data: { isActive } });
        await this.audit.record(
          catalogAuditEntry(
            actor,
            context,
            isActive ? 'products.reactivated' : 'products.deactivated',
            'product',
            id,
            {},
          ),
          tx,
        );
      }
      return readProductDetail(tx, organizationId, id);
    });
  }

  /**
   * Cambio de perfil de IVA (design §5.4), con el producto ya bloqueado:
   * cada variante (por `id`) se bloquea y su precio vigente se reabre con el
   * mismo importe y el desglose del perfil nuevo.
   */
  private async changeTaxProfile(
    tx: Tx,
    actor: AuthUser,
    context: RequestContext,
    productId: string,
    change: { before: TaxProfile; after: TaxProfile },
  ): Promise<void> {
    const organizationId = actor.organizationId;
    await tx.product.update({
      where: { id: productId },
      data: { taxProfile: change.after },
    });
    const variants = await tx.productVariant.findMany({
      where: { organizationId, productId },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    let repricedVariants = 0;
    for (const variant of variants) {
      await this.catalogTx.lockVariant(tx, organizationId, variant.id);
      const current = await tx.productPrice.findFirst({
        where: { organizationId, variantId: variant.id, validTo: null },
        select: { price: true },
      });
      if (
        current &&
        (await this.prices.setPrice(
          tx,
          actor,
          variant.id,
          current.price,
          'tax_profile_changed',
          context,
        ))
      ) {
        repricedVariants++;
      }
    }
    await this.audit.record(
      catalogAuditEntry(
        actor,
        context,
        'products.tax_profile_changed',
        'product',
        productId,
        { before: change.before, after: change.after, repricedVariants },
      ),
      tx,
    );
  }

  /**
   * Unidad, categoría y marca activas de la organización (en ese orden);
   * `null` = no se comprueba. `FOR SHARE`: una desactivación simultánea
   * espera a que termine la transacción (o esta ve la fila ya inactiva).
   */
  private async assertReferences(
    tx: Tx,
    actor: AuthUser,
    refs: {
      unitId: string | null;
      categoryId: string | null;
      brandId: string | null;
    },
  ): Promise<void> {
    const organizationId = actor.organizationId;
    if (refs.unitId) {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM units
        WHERE organization_id = ${organizationId}::uuid
          AND id = ${refs.unitId}::uuid AND is_active
        FOR SHARE`;
      if (rows.length === 0) throw invalidUnit();
    }
    if (refs.categoryId) {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM categories
        WHERE organization_id = ${organizationId}::uuid
          AND id = ${refs.categoryId}::uuid AND is_active
        FOR SHARE`;
      if (rows.length === 0) throw invalidCategory();
    }
    if (refs.brandId) {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM brands
        WHERE organization_id = ${organizationId}::uuid
          AND id = ${refs.brandId}::uuid AND is_active
        FOR SHARE`;
      if (rows.length === 0) throw invalidBrand();
    }
  }
}

/** La categoría y todas sus descendientes (vacío si no es de la organización). */
function descendants(
  categories: readonly { id: string; parentId: string | null }[],
  rootId: string,
): string[] {
  if (!categories.some((category) => category.id === rootId)) {
    return [];
  }
  const result = [rootId];
  for (let i = 0; i < result.length; i++) {
    for (const category of categories) {
      if (category.parentId === result[i] && !result.includes(category.id)) {
        result.push(category.id);
      }
    }
  }
  return result;
}

/** Nombre sin acentos (contiene), SKU o código (prefijo, sin mayúsculas). */
function searchConditions(term: string): Prisma.ProductWhereInput[] {
  const prefix = escapeLike(term);
  return [
    { searchName: { contains: escapeLike(normalizeSearchText(term)) } },
    {
      variants: {
        some: { sku: { startsWith: prefix, mode: 'insensitive' } },
      },
    },
    {
      variants: {
        some: {
          barcodes: {
            some: { code: { startsWith: prefix, mode: 'insensitive' } },
          },
        },
      },
    },
  ];
}
