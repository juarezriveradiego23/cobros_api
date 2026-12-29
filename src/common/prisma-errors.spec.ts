import { HttpException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import {
  CONCURRENT_UPDATE_MESSAGE,
  SALES_CONCURRENT_UPDATE_MESSAGE,
  STOCK_CONCURRENT_UPDATE_MESSAGE,
  constraintName,
  mapConstraintError,
} from './prisma-errors.js';

/** Error con la forma real que da Prisma 7.10.1 con @prisma/adapter-pg. */
function adapterError(
  code: 'P2002' | 'P2003',
  constraint: { index?: string; fields?: string[] },
  kind = code === 'P2002'
    ? 'UniqueConstraintViolation'
    : 'ForeignKeyConstraintViolation',
) {
  return new Prisma.PrismaClientKnownRequestError('violación de restricción', {
    code,
    clientVersion: '7.10.1',
    meta: {
      modelName: 'User',
      driverAdapterError: {
        name: 'DriverAdapterError',
        cause: {
          originalCode: code === 'P2002' ? '23505' : '23503',
          kind,
          constraint,
          table: 'users',
        },
      },
    },
  });
}

describe('constraintName', () => {
  it('lee el nombre de meta.driverAdapterError.cause.constraint.index', () => {
    expect(
      constraintName(
        adapterError('P2002', { index: 'users_org_username_key' }),
      ),
    ).toBe('users_org_username_key');
  });

  it('usa fields unidos por coma si no hay index', () => {
    expect(
      constraintName(
        adapterError('P2002', { fields: ['organization_id', 'username'] }),
      ),
    ).toBe('organization_id,username');
  });

  it('ignora meta.target y los errores que no son de Prisma', () => {
    const withTarget = new Prisma.PrismaClientKnownRequestError('duplicado', {
      code: 'P2002',
      clientVersion: '7.10.1',
      meta: { target: ['organization_id', 'username'] },
    });
    expect(constraintName(withTarget)).toBeUndefined();
    expect(constraintName(new Error('otro'))).toBeUndefined();
  });
});

describe('mapConstraintError', () => {
  function expectHttp(
    error: HttpException | undefined,
    status: number,
    errorCode: string,
  ) {
    expect(error).toBeInstanceOf(HttpException);
    expect(error?.getStatus()).toBe(status);
    expect(error?.errorCode).toBe(errorCode);
  }

  it('P2002 de users_org_username_key → 409 username_taken', () => {
    expectHttp(
      mapConstraintError(
        adapterError('P2002', { index: 'users_org_username_key' }),
      ),
      409,
      'username_taken',
    );
  });

  it('P2002 de employees_org_employee_number_key → 409 employee_number_taken', () => {
    expectHttp(
      mapConstraintError(
        adapterError('P2002', { index: 'employees_org_employee_number_key' }),
      ),
      409,
      'employee_number_taken',
    );
  });

  it('P2003 de user_roles_org_role_fkey → 400 invalid_role', () => {
    expectHttp(
      mapConstraintError(
        adapterError('P2003', { index: 'user_roles_org_role_fkey' }),
      ),
      400,
      'invalid_role',
    );
  });

  it('P2003 de employees_org_branch_fkey → 400 invalid_branch', () => {
    expectHttp(
      mapConstraintError(
        adapterError('P2003', { index: 'employees_org_branch_fkey' }),
      ),
      400,
      'invalid_branch',
    );
  });

  it.each([
    ['P2002', 'product_variants_org_sku_key', 409, 'sku_taken'],
    ['P2002', 'barcodes_org_code_key', 409, 'barcode_taken'],
    ['P2002', 'categories_org_parent_name_key', 409, 'category_name_taken'],
    ['P2002', 'categories_org_root_name_key', 409, 'category_name_taken'],
    ['P2002', 'brands_org_name_key', 409, 'brand_name_taken'],
    ['P2002', 'units_org_code_key', 409, 'unit_code_taken'],
    ['P2002', 'product_prices_one_current_key', 409, 'concurrent_update'],
    ['P2002', 'barcodes_one_primary_key', 409, 'concurrent_update'],
    ['P2002', 'product_images_one_primary_key', 409, 'concurrent_update'],
    ['P2003', 'products_org_category_fkey', 400, 'invalid_category'],
    ['P2003', 'products_org_brand_fkey', 400, 'invalid_brand'],
    ['P2003', 'products_org_unit_fkey', 400, 'invalid_unit'],
    ['P2003', 'categories_org_parent_fkey', 400, 'invalid_category_parent'],
  ] as const)(
    'catálogo: %s de %s → %i %s',
    (code, index, status, errorCode) => {
      expectHttp(
        mapConstraintError(adapterError(code, { index })),
        status,
        errorCode,
      );
    },
  );

  it.each([
    [
      'P2002',
      'warehouses_organization_id_code_key',
      409,
      'warehouse_code_taken',
    ],
    ['P2002', 'warehouses_branch_id_key', 409, 'concurrent_update'],
    [
      'P2003',
      'warehouses_organization_id_branch_id_fkey',
      400,
      'invalid_branch',
    ],
    ['P2002', 'inventory_operations_pkey', 409, 'idempotency_key_reused'],
    [
      'P2002',
      'inventory_operations_adjustment_kind_key',
      409,
      'concurrent_update',
    ],
    [
      'P2002',
      'inventory_operations_transfer_kind_key',
      409,
      'concurrent_update',
    ],
    [
      'P2002',
      'inventories_org_variant_warehouse_key',
      409,
      'concurrent_update',
    ],
    ['P2002', 'inventory_movements_kardex_key', 409, 'concurrent_update'],
    [
      'P2002',
      'inventory_movements_adjustment_variant_key',
      409,
      'concurrent_update',
    ],
    [
      'P2002',
      'inventory_movements_transfer_variant_type_key',
      409,
      'concurrent_update',
    ],
    ['P2002', 'stock_adjustments_org_folio_key', 409, 'concurrent_update'],
    ['P2002', 'stock_transfers_org_folio_key', 409, 'concurrent_update'],
    [
      'P2002',
      'stock_adjustment_items_adjustment_variant_key',
      400,
      'validation_failed',
    ],
    [
      'P2002',
      'stock_transfer_items_transfer_variant_key',
      400,
      'validation_failed',
    ],
    ['P2003', 'inventories_org_warehouse_fkey', 400, 'invalid_warehouse'],
    ['P2003', 'stock_adjustments_org_warehouse_fkey', 400, 'invalid_warehouse'],
    ['P2003', 'stock_transfers_org_source_fkey', 400, 'invalid_warehouse'],
    ['P2003', 'stock_transfers_org_destination_fkey', 400, 'invalid_warehouse'],
    ['P2003', 'inventories_org_variant_fkey', 400, 'invalid_variant'],
    [
      'P2003',
      'stock_adjustment_items_org_variant_fkey',
      400,
      'invalid_variant',
    ],
    ['P2003', 'stock_transfer_items_org_variant_fkey', 400, 'invalid_variant'],
  ] as const)(
    'inventario: %s de %s → %i %s',
    (code, index, status, errorCode) => {
      expectHttp(
        mapConstraintError(adapterError(code, { index })),
        status,
        errorCode,
      );
    },
  );

  it.each([
    ['P2002', 'cash_registers_org_code_key', 409, 'cash_register_code_taken'],
    [
      'P2002',
      'cash_sessions_one_open_per_register_key',
      409,
      'cash_register_busy',
    ],
    [
      'P2002',
      'cash_sessions_one_open_per_cashier_key',
      409,
      'cash_session_already_open',
    ],
    ['P2002', 'commerce_operations_pkey', 409, 'idempotency_key_reused'],
    ['P2002', 'sales_org_operation_key', 409, 'idempotency_key_reused'],
    ['P2002', 'commerce_operations_sale_kind_key', 409, 'concurrent_update'],
    ['P2002', 'commerce_operations_session_kind_key', 409, 'concurrent_update'],
    [
      'P2002',
      'commerce_operations_cash_movement_key',
      409,
      'concurrent_update',
    ],
    ['P2002', 'commerce_operations_payment_key', 409, 'concurrent_update'],
    ['P2002', 'sales_org_folio_key', 409, 'concurrent_update'],
    ['P2002', 'sales_org_branch_folio_number_key', 409, 'concurrent_update'],
    [
      'P2002',
      'inventory_movements_sale_variant_type_key',
      409,
      'concurrent_update',
    ],
    ['P2002', 'cash_movements_sale_type_key', 409, 'concurrent_update'],
    ['P2002', 'payments_one_cash_key', 409, 'concurrent_update'],
    ['P2002', 'sale_discounts_one_global_key', 409, 'concurrent_update'],
    ['P2003', 'cash_registers_org_branch_fkey', 400, 'invalid_branch'],
    [
      'P2003',
      'cash_registers_org_branch_warehouse_fkey',
      400,
      'invalid_warehouse',
    ],
    ['P2003', 'payments_org_method_fkey', 400, 'invalid_payment_method'],
    ['P2002', 'sale_items_sale_variant_key', 400, 'validation_failed'],
    ['P2003', 'sale_items_org_variant_fkey', 400, 'invalid_variant'],
  ] as const)(
    'ventas y caja (§11.1): %s de %s → %i %s',
    (code, index, status, errorCode) => {
      expectHttp(
        mapConstraintError(adapterError(code, { index })),
        status,
        errorCode,
      );
    },
  );

  it('concurrent_update de ventas y caja usa SALES_CONCURRENT_UPDATE_MESSAGE', () => {
    expect(
      mapConstraintError(
        adapterError('P2002', { index: 'sales_org_folio_key' }),
      )?.message,
    ).toBe(SALES_CONCURRENT_UPDATE_MESSAGE);
    expect(SALES_CONCURRENT_UPDATE_MESSAGE).toBe(
      'Otra operación modificó la venta o la caja al mismo tiempo; vuelve a intentarlo',
    );
  });

  it('concurrent_update de existencias usa STOCK_CONCURRENT_UPDATE_MESSAGE; el catálogo conserva el suyo', () => {
    expect(
      mapConstraintError(
        adapterError('P2002', {
          index: 'inventories_org_variant_warehouse_key',
        }),
      )?.message,
    ).toBe(STOCK_CONCURRENT_UPDATE_MESSAGE);
    expect(STOCK_CONCURRENT_UPDATE_MESSAGE).toBe(
      'Otra operación modificó las existencias al mismo tiempo; vuelve a intentarlo',
    );
    expect(
      mapConstraintError(
        adapterError('P2002', { index: 'product_prices_one_current_key' }),
      )?.message,
    ).toBe(CONCURRENT_UPDATE_MESSAGE);
    expect(
      mapConstraintError(
        adapterError('P2002', { index: 'warehouses_branch_id_key' }),
      )?.message,
    ).toBe(
      'Otro usuario cambió el almacén predeterminado al mismo tiempo; vuelve a intentarlo',
    );
  });

  it('un error solo con meta.target no se mapea', () => {
    const withTarget = new Prisma.PrismaClientKnownRequestError('duplicado', {
      code: 'P2002',
      clientVersion: '7.10.1',
      meta: { target: 'users_org_username_key' },
    });
    expect(mapConstraintError(withTarget)).toBeUndefined();
  });

  it('una restricción desconocida no se mapea (quien llama la relanza)', () => {
    expect(
      mapConstraintError(
        adapterError('P2003', {
          index: 'users_organization_id_created_by_fkey',
        }),
      ),
    ).toBeUndefined();
  });
});
