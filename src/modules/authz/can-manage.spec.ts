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

  it('un objetivo sin permisos siempre se puede administrar', () => {
    expect(canManage([], [])).toBe(true);
  });
});
