import { HttpException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { constraintName, mapConstraintError } from './prisma-errors.js';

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
