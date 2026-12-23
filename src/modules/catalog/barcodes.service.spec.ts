import { HttpException, Logger } from '@nestjs/common';
import type { AuditService } from '../audit/audit.service.js';
import { BarcodesService } from './barcodes.service.js';
import type { CatalogTx, Tx } from './catalog-tx.js';
import { internalBarcode } from './domain/ean13.js';
import type { SequencesService } from './sequences.service.js';

const ORG = '0190d0c0-0000-7000-8000-000000000001';

function setup(values: bigint[], takenCodes: string[] = []) {
  const queue = [...values];
  const sequences = {
    next: vi.fn(() => Promise.resolve(queue.shift() ?? 0n)),
  };
  const taken = new Set(takenCodes);
  const tx = {
    barcode: {
      findUnique: vi.fn(
        (args: {
          where: {
            organizationId_code: { organizationId: string; code: string };
          };
        }) =>
          Promise.resolve(
            taken.has(args.where.organizationId_code.code) ? { id: 'x' } : null,
          ),
      ),
    },
  };
  const service = new BarcodesService(
    {} as CatalogTx,
    sequences as unknown as SequencesService,
    {} as AuditService,
  );
  return { service, sequences, tx: tx as unknown as Tx, rawTx: tx };
}

describe('BarcodesService.nextFreeInternalCode', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('salta un código reservado de la petición y uno que ya existe', async () => {
    const { service, sequences, tx, rawTx } = setup(
      [1n, 2n, 3n],
      [internalBarcode(2n)],
    );
    const code = await service.nextFreeInternalCode(
      tx,
      ORG,
      new Set([internalBarcode(1n)]),
    );
    expect(code).toBe(internalBarcode(3n));
    expect(code).toBe('2000000000039');
    expect(sequences.next).toHaveBeenCalledWith(tx, ORG, 'internal_barcode');
    expect(sequences.next).toHaveBeenCalledTimes(3);
    expect(rawTx.barcode.findUnique).toHaveBeenCalledTimes(2);
  });

  it('n > 9 999 999 999 → 409 barcode_sequence_exhausted (log warn)', async () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const { service, tx } = setup([10_000_000_000n]);
    const error = (await service
      .nextFreeInternalCode(tx, ORG, new Set())
      .catch((e: unknown) => e)) as HttpException;
    expect(error).toBeInstanceOf(HttpException);
    expect(error.getStatus()).toBe(409);
    expect(error.errorCode).toBe('barcode_sequence_exhausted');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
