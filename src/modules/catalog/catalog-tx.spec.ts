import { ConflictException, HttpException, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { CatalogTx, isWriteConflict } from './catalog-tx.js';

function knownError(code: string, meta?: Record<string, unknown>) {
  return new Prisma.PrismaClientKnownRequestError('falló', {
    code,
    clientVersion: '7.10.1',
    meta,
  });
}

/** Forma real de un error de adaptador envuelto en P2010 o P2002. */
function adapterMeta(kind: string, constraint?: { index: string }) {
  return {
    driverAdapterError: {
      name: 'DriverAdapterError',
      cause: {
        kind,
        originalCode: '40P01',
        ...(constraint ? { constraint } : {}),
      },
    },
  };
}

const CONFLICT_LOG = {
  code: expect.any(String),
  kind: 'TransactionWriteConflict',
  msg: 'interbloqueo o conflicto de escritura',
};

function catalogTxFailingWith(error: unknown) {
  const prisma = {
    $transaction: vi.fn(() => Promise.reject(error)),
  } as unknown as PrismaService;
  return { tx: new CatalogTx(prisma), prisma };
}

describe('isWriteConflict', () => {
  it('P2034 es conflicto', () => {
    expect(isWriteConflict(knownError('P2034'))).toBe(true);
  });

  it('P2010 con cause.kind TransactionWriteConflict es conflicto', () => {
    expect(
      isWriteConflict(
        knownError('P2010', adapterMeta('TransactionWriteConflict')),
      ),
    ).toBe(true);
  });

  it('P2010 con otro kind o sin meta no es conflicto', () => {
    expect(isWriteConflict(knownError('P2010', adapterMeta('postgres')))).toBe(
      false,
    );
    expect(isWriteConflict(knownError('P2010'))).toBe(false);
  });

  it('otros errores no son conflicto', () => {
    expect(isWriteConflict(knownError('P2002'))).toBe(false);
    expect(isWriteConflict(new Error('x'))).toBe(false);
  });
});

describe('CatalogTx.write', () => {
  let errorLog: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorLog = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('pasa el timeout por defecto (5 s) o el indicado', async () => {
    const prisma = {
      $transaction: vi.fn(
        (fn: (tx: unknown) => Promise<unknown>, _options?: unknown) => fn({}),
      ),
    };
    const catalogTx = new CatalogTx(prisma as unknown as PrismaService);
    await expect(catalogTx.write(() => Promise.resolve(1))).resolves.toBe(1);
    await catalogTx.write(() => Promise.resolve(2), { timeout: 15_000 });
    expect(prisma.$transaction.mock.calls[0][1]).toEqual({ timeout: 5_000 });
    expect(prisma.$transaction.mock.calls[1][1]).toEqual({ timeout: 15_000 });
  });

  it.each([
    ['P2034', knownError('P2034')],
    [
      'P2010 TransactionWriteConflict',
      knownError('P2010', adapterMeta('TransactionWriteConflict')),
    ],
  ])(
    '%s → 409 concurrent_update y log error sin el objeto de error',
    async (_name, error) => {
      const { tx } = catalogTxFailingWith(error);
      const promise = tx.write(() => Promise.resolve());
      await expect(promise).rejects.toBeInstanceOf(ConflictException);
      const thrown = (await promise.catch((e: unknown) => e)) as HttpException;
      expect(thrown.getResponse()).toMatchObject({
        statusCode: 409,
        errorCode: 'concurrent_update',
        message:
          'Otro usuario modificó el producto al mismo tiempo; vuelve a intentarlo',
      });
      expect(errorLog).toHaveBeenCalledWith(CONFLICT_LOG);
      const logged = errorLog.mock.calls[0][0] as Record<string, unknown>;
      expect(Object.keys(logged).sort()).toEqual(['code', 'kind', 'msg']);
    },
  );

  it.each([
    ['P2010 con otro kind', knownError('P2010', adapterMeta('postgres'))],
    ['P2010 sin meta', knownError('P2010')],
  ])('%s se relanza tal cual (500)', async (_name, error) => {
    const { tx } = catalogTxFailingWith(error);
    await expect(tx.write(() => Promise.resolve())).rejects.toBe(error);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('P2002 mapeado → su HttpException sin log', async () => {
    const error = knownError(
      'P2002',
      adapterMeta('UniqueConstraintViolation', {
        index: 'product_variants_org_sku_key',
      }),
    );
    const { tx } = catalogTxFailingWith(error);
    const thrown = (await tx
      .write(() => Promise.resolve())
      .catch((e: unknown) => e)) as HttpException;
    expect(thrown).toBeInstanceOf(HttpException);
    expect(thrown.getStatus()).toBe(409);
    expect(thrown.errorCode).toBe('sku_taken');
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('P2002 de un índice parcial → 409 concurrent_update con log error', async () => {
    const error = knownError(
      'P2002',
      adapterMeta('UniqueConstraintViolation', {
        index: 'product_prices_one_current_key',
      }),
    );
    const { tx } = catalogTxFailingWith(error);
    const thrown = (await tx
      .write(() => Promise.resolve())
      .catch((e: unknown) => e)) as HttpException;
    expect(thrown.errorCode).toBe('concurrent_update');
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it('P2002 sin mapear → se relanza el original con log error', async () => {
    const error = knownError(
      'P2002',
      adapterMeta('UniqueConstraintViolation', { index: 'otra_key' }),
    );
    const { tx } = catalogTxFailingWith(error);
    await expect(tx.write(() => Promise.resolve())).rejects.toBe(error);
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it('P2003 mapeado → 400 con log error', async () => {
    const error = knownError(
      'P2003',
      adapterMeta('ForeignKeyConstraintViolation', {
        index: 'products_org_unit_fkey',
      }),
    );
    const { tx } = catalogTxFailingWith(error);
    const thrown = (await tx
      .write(() => Promise.resolve())
      .catch((e: unknown) => e)) as HttpException;
    expect(thrown.getStatus()).toBe(400);
    expect(thrown.errorCode).toBe('invalid_unit');
    expect(errorLog).toHaveBeenCalledTimes(1);
  });
});

describe('CatalogTx.requirePermission', () => {
  const catalogTx = new CatalogTx({} as PrismaService);
  const actor = (permissions: string[]) =>
    ({ permissions: new Set(permissions) }) as unknown as AuthUser;

  it('403 permission_denied si falta el permiso', () => {
    try {
      catalogTx.requirePermission(actor(['products.create']), 'prices.update');
      expect.unreachable();
    } catch (e) {
      expect((e as HttpException).getStatus()).toBe(403);
      expect((e as HttpException).errorCode).toBe('permission_denied');
    }
  });

  it('no hace nada si lo tiene', () => {
    expect(() =>
      catalogTx.requirePermission(actor(['prices.update']), 'prices.update'),
    ).not.toThrow();
  });
});
