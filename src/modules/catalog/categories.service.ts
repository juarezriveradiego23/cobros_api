import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { categoryNotFound, invalidCategoryParent } from './catalog-errors.js';
import {
  categoryPlaces,
  loadCategories,
  toCategoryInfo,
  type CategoryNodeRow,
} from './catalog-mappers.js';
import {
  CatalogTx,
  catalogAuditEntry,
  type RequestContext,
  type Tx,
} from './catalog-tx.js';
import type { CategoryInfo } from './catalog.types.js';
import { isActiveFilter, type CatalogStatus } from './dto/common.dto.js';
import type {
  CreateCategoryDto,
  UpdateCategoryDto,
} from './dto/taxonomy.dto.js';
import {
  checkCategoryPlacement,
  MAX_CATEGORY_DEPTH,
} from './domain/category-tree.js';

/**
 * Árbol de categorías de la organización (design §5.9): a lo sumo 3 niveles,
 * sin ciclos. Las escrituras se serializan por organización con un bloqueo
 * consultivo; desactivar una categoría no toca a sus hijas.
 */
@Injectable()
export class CategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogTx: CatalogTx,
    private readonly audit: AuditService,
  ) {}

  async list(actor: AuthUser, status: CatalogStatus): Promise<CategoryInfo[]> {
    const rows = await loadCategories(this.prisma, actor.organizationId);
    const places = categoryPlaces(rows);
    const filter = isActiveFilter(status);
    return rows
      .filter(
        (row) =>
          filter.isActive === undefined || row.isActive === filter.isActive,
      )
      .map((row) => toCategoryInfo(row, places))
      .sort((a, b) => a.path.localeCompare(b.path, 'es') || cmp(a.id, b.id));
  }

  create(
    actor: AuthUser,
    dto: CreateCategoryDto,
    context: RequestContext,
  ): Promise<CategoryInfo> {
    return this.catalogTx.write(async (tx) => {
      const nodes = await this.lockTree(tx, actor.organizationId);
      const parentId = dto.parentId ?? null;
      this.assertPlacement(nodes, null, parentId);
      const category = await tx.category.create({
        data: {
          organizationId: actor.organizationId,
          parentId,
          name: dto.name,
          createdById: actor.id,
        },
        select: { id: true },
      });
      await this.record(tx, actor, context, 'categories.created', category.id, {
        name: dto.name,
        parentId,
      });
      return this.info(tx, actor, category.id);
    });
  }

  update(
    actor: AuthUser,
    id: string,
    dto: UpdateCategoryDto,
    context: RequestContext,
  ): Promise<CategoryInfo> {
    return this.catalogTx.write(async (tx) => {
      const nodes = await this.lockTree(tx, actor.organizationId);
      const category = nodes.find((node) => node.id === id);
      if (!category) {
        throw categoryNotFound();
      }
      const data: Prisma.CategoryUncheckedUpdateInput = {};
      const changed: string[] = [];
      if (dto.name !== undefined && dto.name !== category.name) {
        data.name = dto.name;
        changed.push('name');
      }
      if (dto.parentId !== undefined && dto.parentId !== category.parentId) {
        this.assertPlacement(nodes, id, dto.parentId);
        data.parentId = dto.parentId;
        changed.push('parentId');
      }
      if (changed.length > 0) {
        await tx.category.update({ where: { id }, data });
        await this.record(tx, actor, context, 'categories.updated', id, {
          changed,
        });
      }
      return this.info(tx, actor, id);
    });
  }

  setActive(
    actor: AuthUser,
    id: string,
    isActive: boolean,
    context: RequestContext,
  ): Promise<CategoryInfo> {
    return this.catalogTx.write(async (tx) => {
      const nodes = await this.lockTree(tx, actor.organizationId);
      const category = nodes.find((node) => node.id === id);
      if (!category) {
        throw categoryNotFound();
      }
      if (category.isActive !== isActive) {
        await tx.category.update({ where: { id }, data: { isActive } });
        await this.record(
          tx,
          actor,
          context,
          isActive ? 'categories.reactivated' : 'categories.deactivated',
          id,
          { name: category.name, parentId: category.parentId },
        );
      }
      return this.info(tx, actor, id);
    });
  }

  /**
   * Bloqueo consultivo de las categorías de la organización y lectura del
   * árbol completo tras tomarlo. `$executeRaw` porque la función devuelve
   * `void` (con `$queryRaw` el adaptador no puede deserializarla).
   */
  private async lockTree(
    tx: Tx,
    organizationId: string,
  ): Promise<CategoryNodeRow[]> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${organizationId} || ':categories', 0))`;
    return loadCategories(tx, organizationId);
  }

  private assertPlacement(
    nodes: readonly CategoryNodeRow[],
    movingId: string | null,
    parentId: string | null,
  ): void {
    switch (checkCategoryPlacement(nodes, movingId, parentId)) {
      case 'parent_not_found':
        throw invalidCategoryParent('no existe');
      case 'cycle':
        throw invalidCategoryParent(
          'es la misma categoría o una de sus subcategorías',
        );
      case 'too_deep':
        throw invalidCategoryParent(
          `se pasaría de ${MAX_CATEGORY_DEPTH} niveles`,
        );
      case 'ok':
        break;
    }
    const parent = nodes.find((node) => node.id === parentId);
    if (parent && !parent.isActive) {
      throw invalidCategoryParent('está inactiva');
    }
  }

  private async info(
    tx: Tx,
    actor: AuthUser,
    id: string,
  ): Promise<CategoryInfo> {
    const rows = await loadCategories(tx, actor.organizationId);
    const row = rows.find((category) => category.id === id);
    if (!row) {
      throw categoryNotFound();
    }
    return toCategoryInfo(row, categoryPlaces(rows));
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
      catalogAuditEntry(actor, context, action, 'category', id, metadata),
      tx,
    );
  }
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
