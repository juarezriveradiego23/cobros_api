import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { escapeLike } from '../../common/escape-like.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { isActiveFilter } from '../catalog/dto/common.dto.js';
import { normalizeSearchText } from '../catalog/domain/search-text.js';
import {
  InventoryTx,
  inventoryAuditEntry,
  type RequestContext,
  type Tx,
} from '../inventory/inventory-tx.js';
import { rfcProblem } from './domain/rfc.js';
import type { SupplierDto, SuppliersQuery } from './dto/suppliers.dto.js';
import { invalidRfc, supplierNotFound } from './purchases-errors.js';
import { toSupplierDetail, toSupplierSummary } from './purchases-mappers.js';
import type { SupplierDetail, SupplierPage } from './purchases.types.js';

/** Contactos en el orden de captura (NIT R4). */
const DETAIL_INCLUDE = {
  contacts: { orderBy: { position: 'asc' } },
} as const satisfies Prisma.SupplierInclude;

/** Columnas de datos que forman el `before`/`after` de la auditoría. */
interface SupplierData {
  legal_name: string;
  trade_name: string | null;
  rfc: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  credit_days: number;
  notes: string | null;
}

/** Campos del cuerpo ya resueltos (`PUT` reemplaza todo: omitido = null / 0). */
function supplierData(dto: SupplierDto) {
  const data = {
    legalName: dto.legalName,
    tradeName: dto.tradeName ?? null,
    rfc: dto.rfc ?? null,
    phone: dto.phone ?? null,
    email: dto.email ?? null,
    address: dto.address ?? null,
    creditDays: dto.creditDays ?? 0,
    notes: dto.notes ?? null,
  };
  return {
    ...data,
    // Los nulos se omiten: con `+` quedaría el texto "null" en el índice.
    searchText: normalizeSearchText(
      [data.legalName, data.tradeName, data.rfc]
        .filter((s) => s != null)
        .join(' '),
    ),
  };
}

const auditFields = (data: ReturnType<typeof supplierData>) => ({
  legalName: data.legalName,
  tradeName: data.tradeName,
  rfc: data.rfc,
  phone: data.phone,
  email: data.email,
  address: data.address,
  creditDays: data.creditDays,
  notes: data.notes,
});

/**
 * Proveedores (design de compras §5.3): alta, edición completa con sus
 * contactos, desactivar y reactivar (idempotentes), listado con búsqueda sin
 * acentos y detalle.
 */
@Injectable()
export class SuppliersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryTx: InventoryTx,
    private readonly audit: AuditService,
  ) {}

  async list(actor: AuthUser, query: SuppliersQuery): Promise<SupplierPage> {
    const where: Prisma.SupplierWhereInput = {
      organizationId: actor.organizationId,
      ...isActiveFilter(query.status),
      ...(query.search
        ? {
            searchText: {
              contains: escapeLike(normalizeSearchText(query.search)),
            },
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.supplier.findMany({
        where,
        include: { _count: { select: { contacts: true } } },
        orderBy: [{ legalName: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.supplier.count({ where }),
    ]);
    return {
      items: rows.map((row) => toSupplierSummary(row, row._count.contacts)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  get(actor: AuthUser, id: string): Promise<SupplierDetail> {
    return this.detail(this.prisma, actor, id);
  }

  create(
    actor: AuthUser,
    dto: SupplierDto,
    context: RequestContext,
  ): Promise<SupplierDetail> {
    const data = this.validated(dto);
    return this.inventoryTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      const supplier = await tx.supplier.create({
        data: { organizationId, ...data, createdById: actor.id },
        select: { id: true },
      });
      await this.insertContacts(tx, organizationId, supplier.id, dto);
      await this.record(tx, actor, context, 'suppliers.created', supplier.id, {
        ...auditFields(data),
        contacts: dto.contacts?.length ?? 0,
      });
      return this.detail(tx, actor, supplier.id);
    });
  }

  /** Reemplaza todo (no es un parche); los contactos se borran e insertan 1…n. */
  update(
    actor: AuthUser,
    id: string,
    dto: SupplierDto,
    context: RequestContext,
  ): Promise<SupplierDetail> {
    const data = this.validated(dto);
    return this.inventoryTx.write(async (tx) => {
      const organizationId = actor.organizationId;
      // FOR NO KEY UPDATE: no choca con el FOR KEY SHARE de las FK de órdenes y recepciones.
      const rows = await tx.$queryRaw<SupplierData[]>`
        SELECT legal_name, trade_name, rfc, phone, email, address, credit_days, notes
        FROM suppliers
        WHERE organization_id = ${organizationId}::uuid AND id = ${id}::uuid
        FOR NO KEY UPDATE`;
      if (rows.length === 0) {
        throw supplierNotFound();
      }
      const before = rows[0];
      await tx.supplier.update({ where: { id }, data });
      await tx.supplierContact.deleteMany({
        where: { organizationId, supplierId: id },
      });
      await this.insertContacts(tx, organizationId, id, dto);
      await this.record(tx, actor, context, 'suppliers.updated', id, {
        before: {
          legalName: before.legal_name,
          tradeName: before.trade_name,
          rfc: before.rfc,
          phone: before.phone,
          email: before.email,
          address: before.address,
          creditDays: Number(before.credit_days),
          notes: before.notes,
        },
        after: auditFields(data),
        contacts: dto.contacts?.length ?? 0,
      });
      return this.detail(tx, actor, id);
    });
  }

  /** Idempotente: si ya está así responde sin cambios ni auditoría. No revisa órdenes abiertas (RN-38). */
  setActive(
    actor: AuthUser,
    id: string,
    isActive: boolean,
    context: RequestContext,
  ): Promise<SupplierDetail> {
    return this.inventoryTx.write(async (tx) => {
      const rows = await tx.$queryRaw<{ is_active: boolean }[]>`
        SELECT is_active FROM suppliers
        WHERE organization_id = ${actor.organizationId}::uuid AND id = ${id}::uuid
        FOR NO KEY UPDATE`;
      if (rows.length === 0) {
        throw supplierNotFound();
      }
      if (rows[0].is_active !== isActive) {
        await tx.supplier.update({
          where: { id },
          data: { isActive, deactivatedAt: isActive ? null : new Date() },
        });
        await this.record(
          tx,
          actor,
          context,
          isActive ? 'suppliers.reactivated' : 'suppliers.deactivated',
          id,
          {},
        );
      }
      return this.detail(tx, actor, id);
    });
  }

  /** RFC (RN-36) antes de abrir la transacción → 400 `invalid_rfc`. */
  private validated(dto: SupplierDto) {
    if (dto.rfc != null) {
      const problem = rfcProblem(dto.rfc);
      if (problem) {
        throw invalidRfc(problem);
      }
    }
    return supplierData(dto);
  }

  private async insertContacts(
    tx: Tx,
    organizationId: string,
    supplierId: string,
    dto: SupplierDto,
  ): Promise<void> {
    const contacts = dto.contacts ?? [];
    if (contacts.length === 0) {
      return;
    }
    await tx.supplierContact.createMany({
      data: contacts.map((contact, index) => ({
        organizationId,
        supplierId,
        position: index + 1,
        name: contact.name,
        jobTitle: contact.jobTitle ?? null,
        phone: contact.phone ?? null,
        email: contact.email ?? null,
      })),
    });
  }

  private async detail(
    client: Tx,
    actor: AuthUser,
    id: string,
  ): Promise<SupplierDetail> {
    const row = await client.supplier.findUnique({
      where: {
        organizationId_id: { organizationId: actor.organizationId, id },
      },
      include: DETAIL_INCLUDE,
    });
    if (!row) {
      throw supplierNotFound();
    }
    return toSupplierDetail(row);
  }

  private record(
    tx: Tx,
    actor: AuthUser,
    context: RequestContext,
    action: string,
    id: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record(
      inventoryAuditEntry(actor, context, action, 'supplier', id, metadata),
      tx,
    );
  }
}
