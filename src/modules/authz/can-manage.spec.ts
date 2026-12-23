import { canManage } from './can-manage.js';
import { ROLE_MATRIX } from './permissions.js';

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

  it('un objetivo sin permisos siempre se puede administrar', () => {
    expect(canManage([], [])).toBe(true);
  });
});
