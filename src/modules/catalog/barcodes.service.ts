import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import type { BarcodeSource } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import {
  barcodeNotFound,
  barcodeSequenceExhausted,
  tooManyBarcodes,
} from './catalog-errors.js';
import { readVariant } from './catalog-mappers.js';
import {
  CatalogTx,
  catalogAuditEntry,
  type RequestContext,
  type Tx,
} from './catalog-tx.js';
import type { Variant } from './catalog.types.js';
import { INTERNAL_BARCODE_MAX, internalBarcode } from './domain/ean13.js';
import { MAX_BARCODES } from './domain/limits.js';
import type { AddBarcodeDto } from './dto/variants.dto.js';
import {
  MAX_SEQUENCE_ATTEMPTS,
  SequencesService,
} from './sequences.service.js';

/**
 * Códigos de barras de una variante (design §5.7). Se comparan tal como se
 * capturan (distinguen mayúsculas). A lo sumo un principal por variante y,
 * si hay alguno, exactamente uno.
 */
@Injectable()
export class BarcodesService {
  private readonly logger = new Logger(BarcodesService.name);

  constructor(
    private readonly catalogTx: CatalogTx,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Siguiente código interno EAN-13 libre, saltando los de `reserved`
   * (códigos capturados en la petición) y los que ya existan.
   */
  async nextFreeInternalCode(
    tx: Tx,
    organizationId: string,
    reserved: ReadonlySet<string>,
  ): Promise<string> {
    for (let attempt = 0; attempt < MAX_SEQUENCE_ATTEMPTS; attempt++) {
      const n = await this.sequences.next(
        tx,
        organizationId,
        'internal_barcode',
      );
      if (n > INTERNAL_BARCODE_MAX) {
        this.logger.warn({
          organizationId,
          msg: 'secuencia de códigos internos agotada',
        });
        throw barcodeSequenceExhausted();
      }
      const candidate = internalBarcode(n);
      if (reserved.has(candidate)) {
        continue;
      }
      const taken = await tx.barcode.findUnique({
        where: { organizationId_code: { organizationId, code: candidate } },
        select: { id: true },
      });
      if (!taken) {
        return candidate;
      }
    }
    this.logger.error({
      organizationId,
      msg: `no hay código interno libre tras ${MAX_SEQUENCE_ATTEMPTS} candidatos`,
    });
    throw new InternalServerErrorException();
  }

  /** Inserta un código; quien llama decide si es principal. */
  insert(
    tx: Tx,
    actor: AuthUser,
    variantId: string,
    code: string,
    isPrimary: boolean,
    source: BarcodeSource,
  ) {
    return tx.barcode.create({
      data: {
        organizationId: actor.organizationId,
        variantId,
        code,
        isPrimary,
        source,
        createdById: actor.id,
      },
    });
  }

  /** `POST /variants/:id/barcodes`: el primero queda principal. */
  add(
    actor: AuthUser,
    variantId: string,
    dto: AddBarcodeDto,
    context: RequestContext,
  ): Promise<Variant> {
    return this.catalogTx.write(async (tx) => {
      const existing = await this.lockAndCount(tx, actor, variantId);
      const isPrimary = existing === 0 || dto.isPrimary === true;
      if (isPrimary && existing > 0) {
        // Primero se desmarca el anterior: el único parcial no admite dos.
        await this.clearPrimary(tx, actor, variantId);
      }
      const barcode = await this.insert(
        tx,
        actor,
        variantId,
        dto.code,
        isPrimary,
        'captured',
      );
      await this.record(tx, actor, context, 'barcodes.added', barcode);
      return readVariant(tx, actor.organizationId, variantId);
    });
  }

  /** `POST /variants/:id/barcodes/generate`: código interno EAN-13. */
  generate(
    actor: AuthUser,
    variantId: string,
    context: RequestContext,
  ): Promise<Variant> {
    return this.catalogTx.write(async (tx) => {
      const existing = await this.lockAndCount(tx, actor, variantId);
      const code = await this.nextFreeInternalCode(
        tx,
        actor.organizationId,
        new Set(),
      );
      const barcode = await this.insert(
        tx,
        actor,
        variantId,
        code,
        existing === 0,
        'generated',
      );
      await this.record(tx, actor, context, 'barcodes.generated', barcode);
      return readVariant(tx, actor.organizationId, variantId);
    });
  }

  /** Marca un código como principal (desmarca primero el anterior). */
  setPrimary(
    actor: AuthUser,
    variantId: string,
    barcodeId: string,
    context: RequestContext,
  ): Promise<Variant> {
    return this.catalogTx.write(async (tx) => {
      await this.catalogTx.lockVariant(tx, actor.organizationId, variantId);
      const barcode = await this.find(tx, actor, variantId, barcodeId);
      if (!barcode.isPrimary) {
        await this.clearPrimary(tx, actor, variantId);
        const updated = await tx.barcode.update({
          where: { id: barcode.id },
          data: { isPrimary: true },
        });
        await this.record(
          tx,
          actor,
          context,
          'barcodes.primary_changed',
          updated,
        );
      }
      return readVariant(tx, actor.organizationId, variantId);
    });
  }

  /**
   * Quita un código. Si era el principal, pasa a principal el restante más
   * antiguo. Toca la variante para que su `updated_at` refleje el cambio.
   */
  remove(
    actor: AuthUser,
    variantId: string,
    barcodeId: string,
    context: RequestContext,
  ): Promise<Variant> {
    return this.catalogTx.write(async (tx) => {
      await this.catalogTx.lockVariant(tx, actor.organizationId, variantId);
      const barcode = await this.find(tx, actor, variantId, barcodeId);
      await tx.barcode.delete({ where: { id: barcode.id } });
      if (barcode.isPrimary) {
        const oldest = await tx.barcode.findFirst({
          where: { organizationId: actor.organizationId, variantId },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { id: true },
        });
        if (oldest) {
          await tx.barcode.update({
            where: { id: oldest.id },
            data: { isPrimary: true },
          });
        }
      }
      await tx.productVariant.update({
        where: { id: variantId },
        data: { updatedAt: new Date() },
      });
      await this.record(tx, actor, context, 'barcodes.removed', barcode);
      return readVariant(tx, actor.organizationId, variantId);
    });
  }

  /** Bloquea la variante y cuenta sus códigos; 409 si ya tiene 10. */
  private async lockAndCount(
    tx: Tx,
    actor: AuthUser,
    variantId: string,
  ): Promise<number> {
    await this.catalogTx.lockVariant(tx, actor.organizationId, variantId);
    const existing = await tx.barcode.count({
      where: { organizationId: actor.organizationId, variantId },
    });
    if (existing >= MAX_BARCODES) {
      throw tooManyBarcodes();
    }
    return existing;
  }

  private async clearPrimary(
    tx: Tx,
    actor: AuthUser,
    variantId: string,
  ): Promise<void> {
    await tx.barcode.updateMany({
      where: {
        organizationId: actor.organizationId,
        variantId,
        isPrimary: true,
      },
      data: { isPrimary: false },
    });
  }

  private async find(
    tx: Tx,
    actor: AuthUser,
    variantId: string,
    barcodeId: string,
  ) {
    const barcode = await tx.barcode.findFirst({
      where: { organizationId: actor.organizationId, variantId, id: barcodeId },
    });
    if (!barcode) {
      throw barcodeNotFound();
    }
    return barcode;
  }

  private record(
    tx: Tx,
    actor: AuthUser,
    context: RequestContext,
    action: string,
    barcode: {
      id: string;
      variantId: string;
      code: string;
      isPrimary: boolean;
    },
  ): Promise<void> {
    return this.audit.record(
      catalogAuditEntry(actor, context, action, 'barcode', barcode.id, {
        variantId: barcode.variantId,
        code: barcode.code,
        isPrimary: barcode.isPrimary,
      }),
      tx,
    );
  }
}
