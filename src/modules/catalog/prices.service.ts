import { Injectable } from '@nestjs/common';
import type {
  PriceChangeReason,
  Prisma,
} from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { variantNotFound } from './catalog-errors.js';
import {
  CatalogTx,
  catalogAuditEntry,
  type RequestContext,
  type Tx,
} from './catalog-tx.js';
import { formatMoney } from './domain/money.js';
import { computeBreakdown } from './domain/tax.js';

/**
 * Historial de precios (design §5.3): filas inmutables con vigencia; la
 * vigente tiene `valid_to IS NULL`.
 */
@Injectable()
export class PricesService {
  constructor(
    private readonly catalogTx: CatalogTx,
    private readonly audit: AuditService,
  ) {}

  /**
   * Fija el precio vigente de la variante, dentro de la transacción de quien
   * llama. Devuelve `false` si ya tenía ese precio con ese perfil (sin fila
   * ni auditoría).
   */
  async setPrice(
    tx: Tx,
    actor: AuthUser,
    variantId: string,
    price: Prisma.Decimal,
    reason: PriceChangeReason,
    context: RequestContext,
  ): Promise<boolean> {
    const organizationId = actor.organizationId;
    await this.catalogTx.lockVariant(tx, organizationId, variantId);
    // El perfil se lee DESPUÉS del bloqueo: así ve un cambio de perfil ya
    // confirmado, y uno en curso espera a esta variante.
    const variant = await tx.productVariant.findUnique({
      where: { organizationId_id: { organizationId, id: variantId } },
      select: {
        sku: true,
        productId: true,
        product: { select: { taxProfile: true } },
      },
    });
    if (!variant) {
      throw variantNotFound();
    }
    const taxProfile = variant.product.taxProfile;
    const current = await tx.productPrice.findFirst({
      where: { organizationId, variantId, validTo: null },
    });
    if (
      current &&
      current.price.equals(price) &&
      current.taxProfile === taxProfile
    ) {
      return false;
    }
    const breakdown = computeBreakdown(price, taxProfile);
    const now = new Date();
    if (current) {
      await tx.productPrice.update({
        where: { id: current.id },
        data: { validTo: now },
      });
    }
    await tx.productPrice.create({
      data: {
        organizationId,
        variantId,
        price: breakdown.price,
        taxProfile,
        taxRate: breakdown.taxRate,
        base: breakdown.base,
        tax: breakdown.tax,
        reason,
        validFrom: now,
        createdById: actor.id,
      },
    });
    await this.audit.record(
      catalogAuditEntry(
        actor,
        context,
        'prices.changed',
        'product_variant',
        variantId,
        {
          productId: variant.productId,
          sku: variant.sku,
          reason,
          before: current
            ? {
                price: formatMoney(current.price),
                taxProfile: current.taxProfile,
                taxRate: current.taxRate.toFixed(2),
              }
            : null,
          after: {
            price: formatMoney(breakdown.price),
            taxProfile,
            taxRate: breakdown.taxRate.toFixed(2),
          },
        },
      ),
      tx,
    );
    return true;
  }
}
