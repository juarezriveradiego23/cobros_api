import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import type { Tx } from './catalog-tx.js';

/**
 * `sale:<branch_id>`: folio de ventas por sucursal (`saleSequenceCode`).
 * `purchase_order:<branch_id>` y `goods_receipt:<branch_id>`: folios de
 * compras por sucursal (`purchases/domain/purchase-folio.ts`).
 */
export type SequenceCode =
  | 'internal_barcode'
  | 'sku'
  | 'stock_adjustment'
  | 'stock_transfer'
  | `sale:${string}`
  | `purchase_order:${string}`
  | `goods_receipt:${string}`;

/** Candidatos descartados seguidos antes de rendirse (500). */
export const MAX_SEQUENCE_ATTEMPTS = 1000;

/**
 * Secuencias por organización (tabla `sequences`). La fila queda bloqueada
 * hasta el commit, así que dos transacciones nunca reciben el mismo número.
 */
@Injectable()
export class SequencesService {
  private readonly logger = new Logger(SequencesService.name);

  /**
   * Bloquea por adelantado las filas de `codes` (en orden alfabético, sin
   * repetidos) sin consumir números. Crea la fila si no existe.
   */
  async lock(
    tx: Tx,
    organizationId: string,
    codes: readonly SequenceCode[],
  ): Promise<void> {
    for (const code of [...new Set(codes)].sort()) {
      await tx.$executeRaw`
        INSERT INTO sequences (organization_id, code, next_value, created_at, updated_at)
        VALUES (${organizationId}::uuid, ${code}, 1, now(), now())
        ON CONFLICT (organization_id, code) DO UPDATE SET next_value = sequences.next_value`;
    }
  }

  /** Siguiente número de la secuencia (1, 2, …). */
  async next(
    tx: Tx,
    organizationId: string,
    code: SequenceCode,
  ): Promise<bigint> {
    const rows = await tx.$queryRaw<{ value: bigint | number | string }[]>`
      INSERT INTO sequences (organization_id, code, next_value, created_at, updated_at)
      VALUES (${organizationId}::uuid, ${code}, 2, now(), now())
      ON CONFLICT (organization_id, code)
      DO UPDATE SET next_value = sequences.next_value + 1, updated_at = now()
      RETURNING next_value - 1 AS value`;
    return BigInt(rows[0].value);
  }

  /**
   * `SKU-000001`, … saltando los que estén en `reserved` (SKU capturados en
   * la petición, en minúsculas) o ya existan en la organización. El choque se
   * detecta con la consulta previa: un P2002 abortaría la transacción.
   */
  async nextFreeSku(
    tx: Tx,
    organizationId: string,
    reserved: ReadonlySet<string>,
  ): Promise<string> {
    for (let attempt = 0; attempt < MAX_SEQUENCE_ATTEMPTS; attempt++) {
      const n = await this.next(tx, organizationId, 'sku');
      const candidate = `SKU-${n.toString().padStart(6, '0')}`;
      if (reserved.has(candidate.toLowerCase())) {
        continue;
      }
      const taken = await tx.productVariant.findUnique({
        where: { organizationId_sku: { organizationId, sku: candidate } },
        select: { id: true },
      });
      if (!taken) {
        return candidate;
      }
    }
    this.logger.error({
      organizationId,
      msg: `no hay SKU libre tras ${MAX_SEQUENCE_ATTEMPTS} candidatos`,
    });
    throw new InternalServerErrorException();
  }
}
