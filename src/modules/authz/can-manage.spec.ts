import { canManage } from './can-manage.js';
import {
  ALL_PERMISSIONS,
  PERMISSION_DESCRIPTIONS,
  ROLE_MATRIX,
  type Permission,
} from './permissions.js';

describe('canManage', () => {
  it('permite cuando los permisos del objetivo son un subconjunto', () => {
    expect(canManage(ROLE_MATRIX.admin, ROLE_MATRIX.manager)).toBe(true);
    expect(canManage(ROLE_MATRIX.manager, ROLE_MATRIX.manager)).toBe(true);
    expect(canManage(ROLE_MATRIX.manager, ROLE_MATRIX.cashier)).toBe(true);
    expect(canManage(ROLE_MATRIX.manager, ROLE_MATRIX.warehouse_keeper)).toBe(
      true,
    );
    expect(canManage(new Set(ROLE_MATRIX.admin), ROLE_MATRIX.admin)).toBe(true);
  });

  it('niega cuando al objetivo le sobra algún permiso', () => {
    // Al Gerente le falta roles.manage: no toca a un Administrador.
    expect(canManage(ROLE_MATRIX.manager, ROLE_MATRIX.admin)).toBe(false);
    expect(canManage(ROLE_MATRIX.cashier, ['users.read'])).toBe(false);
    expect(canManage(ROLE_MATRIX.warehouse_keeper, ROLE_MATRIX.manager)).toBe(
      false,
    );
  });

  it('con los permisos de inventario, Gerente ⊇ Cajero y Almacenista', () => {
    expect(ROLE_MATRIX.manager).toEqual(
      expect.arrayContaining([
        'inventory.read',
        'inventory.adjust',
        'inventory.transfer',
        'inventory.read_costs',
        'warehouses.manage',
      ]),
    );
    expect(ROLE_MATRIX.cashier).toContain('inventory.read');
    expect(ROLE_MATRIX.warehouse_keeper).toEqual(
      expect.arrayContaining([
        'inventory.read',
        'inventory.adjust',
        'inventory.transfer',
        'inventory.read_costs',
      ]),
    );
    expect(ROLE_MATRIX.warehouse_keeper).not.toContain('warehouses.manage');
    expect(canManage(ROLE_MATRIX.manager, ROLE_MATRIX.cashier)).toBe(true);
    expect(canManage(ROLE_MATRIX.manager, ROLE_MATRIX.warehouse_keeper)).toBe(
      true,
    );
    // El Cajero no administra a un Almacenista (le faltan ajustes y costos).
    expect(canManage(ROLE_MATRIX.cashier, ROLE_MATRIX.warehouse_keeper)).toBe(
      false,
    );
  });

  it('ventas y caja: matriz de design §5.3; Cajero y Almacenista ⊆ Gerente (criterio 3)', () => {
    // Permiso → [Admin, Gerente, Cajero, Almacenista]
    const MATRIX: Record<string, [boolean, boolean, boolean, boolean]> = {
      'sales.create': [true, true, true, false],
      'sales.read': [true, true, true, false],
      'sales.read_all': [true, true, false, false],
      'sales.cancel': [true, true, false, false],
      'sales.authorize_discount': [true, true, false, false],
      'payments.verify': [true, true, false, false],
      'payments.refund': [true, true, false, false],
      'cash.open': [true, true, true, false],
      'cash.close': [true, true, true, false],
      'cash.movements': [true, true, true, false],
      'cash.close_any': [true, true, false, false],
      'reports.cash': [true, true, false, false],
      'cash_registers.manage': [true, false, false, false],
      'ticket_settings.manage': [true, false, false, false],
    };
    const roles = ['admin', 'manager', 'cashier', 'warehouse_keeper'] as const;
    for (const [permission, row] of Object.entries(MATRIX)) {
      expect(ALL_PERMISSIONS, permission).toContain(permission);
      expect(PERMISSION_DESCRIPTIONS[permission as Permission]).toBeTruthy();
      roles.forEach((role, i) => {
        expect(
          (ROLE_MATRIX[role] as readonly string[]).includes(permission),
          `${role} ${permission}`,
        ).toBe(row[i]);
      });
    }
    expect(canManage(ROLE_MATRIX.manager, ROLE_MATRIX.cashier)).toBe(true);
    expect(canManage(ROLE_MATRIX.manager, ROLE_MATRIX.warehouse_keeper)).toBe(
      true,
    );
    expect(canManage(ROLE_MATRIX.manager, ROLE_MATRIX.admin)).toBe(false);
  });
  it('compras y proveedores: matriz de design §4; Cajero y Almacenista ⊆ Gerente (criterio 3)', () => {
    const purchasing = (role: keyof typeof ROLE_MATRIX) =>
      ROLE_MATRIX[role].filter(
        (p) => p.startsWith('purchases.') || p.startsWith('suppliers.'),
      );
    const ALL = [
      'suppliers.read',
      'suppliers.manage',
      'purchases.read',
      'purchases.create',
      'purchases.approve',
      'purchases.receive',
      'purchases.receive_direct',
      'purchases.cancel',
    ];
    expect(purchasing('admin')).toEqual(ALL);
    expect(purchasing('manager')).toEqual(ALL);
    expect(purchasing('warehouse_keeper')).toEqual([
      'suppliers.read',
      'purchases.read',
      'purchases.create',
      'purchases.receive',
      'purchases.receive_direct',
    ]);
    expect(purchasing('cashier')).toEqual([]);
    for (const permission of ALL) {
      expect(ALL_PERMISSIONS, permission).toContain(permission);
      expect(PERMISSION_DESCRIPTIONS[permission as Permission]).toBeTruthy();
    }
    // Costos de compra con inventory.read_costs (D1): Adm, Ger y Alm, no el Cajero.
    expect(PERMISSION_DESCRIPTIONS['inventory.read_costs']).toBe(
      'Ver y capturar costos de inventario y de compras',
    );
    expect(ROLE_MATRIX.warehouse_keeper).toContain('inventory.read_costs');
    expect(ROLE_MATRIX.cashier).not.toContain('inventory.read_costs');
    expect(canManage(ROLE_MATRIX.manager, ROLE_MATRIX.cashier)).toBe(true);
    expect(canManage(ROLE_MATRIX.manager, ROLE_MATRIX.warehouse_keeper)).toBe(
      true,
    );
    expect(canManage(ROLE_MATRIX.manager, ROLE_MATRIX.admin)).toBe(false);
  });
  it('todo rol con un comando de compras puede leer compras (design §4)', () => {
    for (const [role, perms] of Object.entries(ROLE_MATRIX)) {
      if (
        perms.some((p) => p.startsWith('purchases.') && p !== 'purchases.read')
      ) {
        expect(perms, role).toContain('purchases.read');
      }
    }
  });
  it('suppliers.manage implica suppliers.read (design §4)', () => {
    for (const [role, perms] of Object.entries(ROLE_MATRIX)) {
      if (perms.includes('suppliers.manage')) {
        expect(perms, role).toContain('suppliers.read');
      }
    }
  });
  it('todo permiso tiene un solo punto (permissions_code_check) y descripción', () => {
    for (const permission of ALL_PERMISSIONS) {
      expect(permission).toMatch(/^[a-z][a-z_]*\.[a-z][a-z_]*$/);
      expect(PERMISSION_DESCRIPTIONS[permission]).toBeTruthy();
    }
    expect(new Set(ALL_PERMISSIONS).size).toBe(ALL_PERMISSIONS.length);
  });
  it('un objetivo sin permisos siempre se puede administrar', () => {
    expect(canManage([], [])).toBe(true);
  });
});
