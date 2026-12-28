import { ConflictException, HttpException, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { InventoryTx } from './inventory-tx.js';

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
        originalCode: kind === 'TransactionWriteConflict' ? '40P01' : '23505',
        ...(constraint ? { constraint } : {}),
      },
    },
  };
}

function failingWith(error: unknown) {
  const prisma = {
    $transaction: vi.fn(() => Promise.reject(error)),
  } as unknown as PrismaService;
  return new InventoryTx(prisma);
}

const STOCK_MESSAGE =
  'Otra operación modificó las existencias al mismo tiempo; vuelve a intentarlo';

async function rejection(tx: InventoryTx): Promise<HttpException> {
  return (await tx
    .write(() => Promise.resolve())
    .catch((e: unknown) => e)) as HttpException;
}

describe('InventoryTx.write (§7.4)', () => {
  let errorLog: ReturnType<typeof vi.spyOn>;
  let warnLog: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorLog = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    warnLog = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('pasa timeout (5 s por defecto o el indicado) y maxWait de 5 s', async () => {
    const prisma = {
      $transaction: vi.fn(
        (fn: (tx: unknown) => Promise<unknown>, _options?: unknown) => fn({}),
      ),
    };
    const inventoryTx = new InventoryTx(prisma as unknown as PrismaService);
    await expect(inventoryTx.write(() => Promise.resolve(1))).resolves.toBe(1);
    await inventoryTx.write(() => Promise.resolve(2), { timeout: 15_000 });
    expect(prisma.$transaction.mock.calls[0][1]).toEqual({
      timeout: 5_000,
      maxWait: 5_000,
    });
    expect(prisma.$transaction.mock.calls[1][1]).toEqual({
      timeout: 15_000,
      maxWait: 5_000,
    });
  });

  it.each([
    ['P2034', knownError('P2034')],
    [
      'P2010 TransactionWriteConflict',
      knownError('P2010', adapterMeta('TransactionWriteConflict')),
    ],
  ])(
    '%s → 409 concurrent_update con el mensaje de existencias y log error sin el objeto',
    async (_name, error) => {
      const thrown = await rejection(failingWith(error));
      expect(thrown).toBeInstanceOf(ConflictException);
      expect(thrown.getResponse()).toMatchObject({
        statusCode: 409,
        errorCode: 'concurrent_update',
        message: STOCK_MESSAGE,
      });
      expect(errorLog).toHaveBeenCalledTimes(1);
      const logged = errorLog.mock.calls[0][0] as Record<string, unknown>;
      expect(Object.keys(logged).sort()).toEqual(['code', 'kind', 'msg']);
    },
  );

  it('P2028 (transacción expirada) → 409 concurrent_update con log warn', async () => {
    const thrown = await rejection(failingWith(knownError('P2028')));
    expect(thrown).toBeInstanceOf(ConflictException);
    expect(thrown.getResponse()).toMatchObject({
      errorCode: 'concurrent_update',
      message: STOCK_MESSAGE,
    });
    expect(warnLog).toHaveBeenCalledWith({
      code: 'P2028',
      msg: 'transacción expirada',
    });
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('P2002 en inventory_operations_pkey → 409 idempotency_key_reused sin log', async () => {
    const thrown = await rejection(
      failingWith(
        knownError(
          'P2002',
          adapterMeta('UniqueConstraintViolation', {
            index: 'inventory_operations_pkey',
          }),
        ),
      ),
    );
    expect(thrown.getStatus()).toBe(409);
    expect(thrown.errorCode).toBe('idempotency_key_reused');
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('P2002 mapeado a concurrent_update → log error "faltó un bloqueo"', async () => {
    const thrown = await rejection(
      failingWith(
        knownError(
          'P2002',
          adapterMeta('UniqueConstraintViolation', {
            index: 'inventory_movements_kardex_key',
          }),
        ),
      ),
    );
    expect(thrown.errorCode).toBe('concurrent_update');
    expect(thrown.message).toBe(STOCK_MESSAGE);
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it('P2003 mapeado → 400 con log error', async () => {
    const thrown = await rejection(
      failingWith(
        knownError(
          'P2003',
          adapterMeta('ForeignKeyConstraintViolation', {
            index: 'stock_adjustments_org_warehouse_fkey',
          }),
        ),
      ),
    );
    expect(thrown.getStatus()).toBe(400);
    expect(thrown.errorCode).toBe('invalid_warehouse');
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'P2002 sin mapear',
      knownError(
        'P2002',
        adapterMeta('UniqueConstraintViolation', { index: 'otra_key' }),
      ),
      1,
    ],
    [
      'P2010 de una CHECK (23514)',
      knownError('P2010', adapterMeta('postgres')),
      0,
    ],
    ['P2039', knownError('P2039'), 0],
  ])('%s se relanza tal cual (500)', async (_name, error, errorLogs) => {
    await expect(
      failingWith(error).write(() => Promise.resolve()),
    ).rejects.toBe(error);
    expect(errorLog).toHaveBeenCalledTimes(errorLogs);
  });

  it('una HttpException de la lógica se relanza sin log', async () => {
    const error = new ConflictException('x', {
      errorCode: 'insufficient_stock',
    });
    await expect(
      failingWith(error).write(() => Promise.resolve()),
    ).rejects.toBe(error);
    expect(errorLog).not.toHaveBeenCalled();
    expect(warnLog).not.toHaveBeenCalled();
  });
});

describe('InventoryTx.snapshot (NIT-2)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('abre la transacción en REPEATABLE READ con timeout y maxWait de 5 s', async () => {
    const prisma = {
      $transaction: vi.fn(
        (fn: (tx: unknown) => Promise<unknown>, _options?: unknown) => fn({}),
      ),
    };
    const inventoryTx = new InventoryTx(prisma as unknown as PrismaService);
    await expect(inventoryTx.snapshot(() => Promise.resolve(3))).resolves.toBe(
      3,
    );
    expect(prisma.$transaction.mock.calls[0][1]).toEqual({
      timeout: 5_000,
      maxWait: 5_000,
      isolationLevel: 'RepeatableRead',
    });
  });

  it('P2028 → 409 concurrent_update, igual que write', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const thrown = (await failingWith(knownError('P2028'))
      .snapshot(() => Promise.resolve())
      .catch((e: unknown) => e)) as HttpException;
    expect(thrown).toBeInstanceOf(ConflictException);
    expect(thrown.errorCode).toBe('concurrent_update');
  });
});

describe('InventoryTx.requirePermission', () => {
  const inventoryTx = new InventoryTx({} as PrismaService);
  const actor = (permissions: string[]) =>
    ({ permissions: new Set(permissions) }) as unknown as AuthUser;

  it('403 permission_denied si falta el permiso', () => {
    try {
      inventoryTx.requirePermission(actor(['products.read']), 'prices.update');
      expect.unreachable();
    } catch (e) {
      expect((e as HttpException).getStatus()).toBe(403);
      expect((e as HttpException).errorCode).toBe('permission_denied');
    }
  });

  it('no hace nada si lo tiene', () => {
    expect(() =>
      inventoryTx.requirePermission(actor(['prices.update']), 'prices.update'),
    ).not.toThrow();
  });
});
