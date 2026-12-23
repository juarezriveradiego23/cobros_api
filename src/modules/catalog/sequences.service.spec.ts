import { InternalServerErrorException, Logger } from '@nestjs/common';
import type { Tx } from './catalog-tx.js';
import { SequencesService } from './sequences.service.js';

const ORG = '0190d0c0-0000-7000-8000-000000000001';

/** `tx` falso: registra las sentencias crudas y responde `next` en orden. */
function fakeTx(options: { values?: bigint[]; takenSkus?: string[] } = {}) {
  const values = [...(options.values ?? [])];
  const taken = new Set(options.takenSkus ?? []);
  const tx = {
    $executeRaw: vi.fn(
      (_strings: TemplateStringsArray, ..._params: unknown[]) =>
        Promise.resolve(1),
    ),
    $queryRaw: vi.fn(() => Promise.resolve([{ value: values.shift() ?? 0n }])),
    productVariant: {
      findUnique: vi.fn(
        (args: {
          where: {
            organizationId_sku: { organizationId: string; sku: string };
          };
        }) =>
          Promise.resolve(
            taken.has(args.where.organizationId_sku.sku) ? { id: 'x' } : null,
          ),
      ),
    },
  };
  return tx;
}

describe('SequencesService.lock', () => {
  const service = new SequencesService();

  it('ordena y quita repetidos: internal_barcode antes que sku', async () => {
    const tx = fakeTx();
    await service.lock(tx as unknown as Tx, ORG, [
      'sku',
      'internal_barcode',
      'sku',
    ]);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
    expect(tx.$executeRaw.mock.calls[0].slice(1)).toEqual([
      ORG,
      'internal_barcode',
    ]);
    expect(tx.$executeRaw.mock.calls[1].slice(1)).toEqual([ORG, 'sku']);
  });

  it('lock([]) no ejecuta nada', async () => {
    const tx = fakeTx();
    await service.lock(tx as unknown as Tx, ORG, []);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('SequencesService.nextFreeSku', () => {
  const service = new SequencesService();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('salta el reservado (otra capitalización) y el que ya existe', async () => {
    const tx = fakeTx({ values: [1n, 2n, 3n], takenSkus: ['SKU-000002'] });
    const sku = await service.nextFreeSku(
      tx as unknown as Tx,
      ORG,
      new Set(['sku-000001']),
    );
    expect(sku).toBe('SKU-000003');
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
    // El reservado no llega a consultarse.
    expect(tx.productVariant.findUnique).toHaveBeenCalledTimes(2);
  });

  it('lanza 500 tras 1000 descartes', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const tx = fakeTx();
    let n = 0n;
    tx.$queryRaw.mockImplementation(() => Promise.resolve([{ value: ++n }]));
    tx.productVariant.findUnique.mockImplementation(() =>
      Promise.resolve({ id: 'ocupado' }),
    );
    await expect(
      service.nextFreeSku(tx as unknown as Tx, ORG, new Set()),
    ).rejects.toBeInstanceOf(InternalServerErrorException);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1000);
  });
});
