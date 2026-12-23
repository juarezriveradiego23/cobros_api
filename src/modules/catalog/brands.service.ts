import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { brandNotFound } from './catalog-errors.js';
import { toBrandInfo } from './catalog-mappers.js';
import {
  CatalogTx,
  catalogAuditEntry,
  type RequestContext,
  type Tx,
} from './catalog-tx.js';
import type { BrandInfo } from './catalog.types.js';
import { isActiveFilter, type CatalogStatus } from './dto/common.dto.js';
import type { CreateBrandDto, UpdateBrandDto } from './dto/taxonomy.dto.js';

/** Marcas de la organización; el nombre es único sin distinguir mayúsculas. */
@Injectable()
export class BrandsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogTx: CatalogTx,
    private readonly audit: AuditService,
  ) {}

  async list(actor: AuthUser, status: CatalogStatus): Promise<BrandInfo[]> {
    const rows = await this.prisma.brand.findMany({
      where: {
        organizationId: actor.organizationId,
        ...isActiveFilter(status),
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toBrandInfo);
  }

  create(
    actor: AuthUser,
    dto: CreateBrandDto,
    context: RequestContext,
  ): Promise<BrandInfo> {
    return this.catalogTx.write(async (tx) => {
      const brand = await tx.brand.create({
        data: {
          organizationId: actor.organizationId,
          name: dto.name,
          createdById: actor.id,
        },
      });
      await this.record(tx, actor, context, 'brands.created', brand.id, {
        name: brand.name,
      });
      return toBrandInfo(brand);
    });
  }

  update(
    actor: AuthUser,
    id: string,
    dto: UpdateBrandDto,
    context: RequestContext,
  ): Promise<BrandInfo> {
    return this.catalogTx.write(async (tx) => {
      const brand = await this.find(tx, actor, id);
      if (dto.name === brand.name) {
        return toBrandInfo(brand);
      }
      const updated = await tx.brand.update({
        where: { id: brand.id },
        data: { name: dto.name },
      });
      await this.record(tx, actor, context, 'brands.updated', brand.id, {
        changed: ['name'],
      });
      return toBrandInfo(updated);
    });
  }

  setActive(
    actor: AuthUser,
    id: string,
    isActive: boolean,
    context: RequestContext,
  ): Promise<BrandInfo> {
    return this.catalogTx.write(async (tx) => {
      const brand = await this.find(tx, actor, id);
      if (brand.isActive === isActive) {
        return toBrandInfo(brand);
      }
      const updated = await tx.brand.update({
        where: { id: brand.id },
        data: { isActive },
      });
      await this.record(
        tx,
        actor,
        context,
        isActive ? 'brands.reactivated' : 'brands.deactivated',
        brand.id,
        { name: brand.name },
      );
      return toBrandInfo(updated);
    });
  }

  private async find(tx: Tx, actor: AuthUser, id: string) {
    const brand = await tx.brand.findUnique({
      where: {
        organizationId_id: { organizationId: actor.organizationId, id },
      },
    });
    if (!brand) {
      throw brandNotFound();
    }
    return brand;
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
      catalogAuditEntry(actor, context, action, 'brand', id, metadata),
      tx,
    );
  }
}
