import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { TokenService } from '@nestjs/authentication';
import { Prisma } from '../../generated/prisma/client.js';
import { mapConstraintError } from '../../common/prisma-errors.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService, type AuditEntry } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { PinHasher } from '../auth/pin/pin-hasher.js';
import { PinPolicy } from '../auth/pin/pin-policy.js';
import { canManage } from '../authz/can-manage.js';
import { ADMIN_ROLE_CODE, type Permission } from '../authz/permissions.js';
import type {
  CreateUserDto,
  ListUsersQuery,
  ResetPinDto,
  UpdateUserDto,
} from './dto/users.dto.js';
import type { UserDetail, UserPage, UserSummary } from './users.types.js';

type Tx = Prisma.TransactionClient;

/** IP y user agent de la petición, para la auditoría. */
export interface RequestContext {
  ip: string | null;
  userAgent: string | null;
}

/** Campos del usuario que se leen; nunca `pinHash`. */
const USER_SELECT = {
  id: true,
  username: true,
  status: true,
  mustChangePin: true,
  lockedUntil: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true,
  deactivatedAt: true,
  employee: {
    select: {
      employeeNumber: true,
      firstName: true,
      lastName: true,
      branch: { select: { id: true, name: true } },
    },
  },
  userRoles: {
    select: {
      role: {
        select: {
          id: true,
          code: true,
          name: true,
          rolePermissions: {
            select: { permission: { select: { code: true } } },
          },
        },
      },
    },
  },
} satisfies Prisma.UserSelect;

type UserRow = Prisma.UserGetPayload<{ select: typeof USER_SELECT }>;

const ROLE_SELECT = {
  id: true,
  code: true,
  rolePermissions: { select: { permission: { select: { code: true } } } },
} satisfies Prisma.RoleSelect;

type RoleRow = Prisma.RoleGetPayload<{ select: typeof ROLE_SELECT }>;

function userNotFound(): NotFoundException {
  return new NotFoundException('El usuario no existe', {
    errorCode: 'user_not_found',
  });
}

function insufficientPrivilege(): ForbiddenException {
  return new ForbiddenException(
    'No puedes administrar a un usuario ni asignar roles con permisos que no tienes',
    { errorCode: 'insufficient_privilege' },
  );
}

function lastAdmin(): ConflictException {
  return new ConflictException(
    'La organización debe conservar al menos un administrador activo',
    { errorCode: 'last_admin' },
  );
}

function pinPolicyViolation(problem: string): BadRequestException {
  return new BadRequestException(problem, {
    errorCode: 'pin_policy_violation',
  });
}

function permissionsOf(
  roles: readonly Pick<RoleRow, 'rolePermissions'>[],
): Permission[] {
  return roles.flatMap((role) =>
    role.rolePermissions.map((rp) => rp.permission.code as Permission),
  );
}

/** `%`, `_` y `\` literales en ILIKE (Prisma no los escapa en `contains`). */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

/**
 * Administración de usuarios de la organización del actor. Cada consulta
 * filtra por `actor.organizationId`: un id de otra organización responde 404,
 * igual que uno inexistente.
 */
@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly hasher: PinHasher,
    private readonly audit: AuditService,
  ) {}

  async list(actor: AuthUser, query: ListUsersQuery): Promise<UserPage> {
    const contains = query.search
      ? { contains: escapeLike(query.search), mode: 'insensitive' as const }
      : undefined;
    const where: Prisma.UserWhereInput = {
      organizationId: actor.organizationId,
      ...(query.status ? { status: query.status } : {}),
      ...(contains
        ? {
            OR: [
              { username: contains },
              { employee: { is: { firstName: contains } } },
              { employee: { is: { lastName: contains } } },
              { employee: { is: { employeeNumber: contains } } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: USER_SELECT,
        orderBy: { username: 'asc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.user.count({ where }),
    ]);
    return {
      items: rows.map(toSummary),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async get(actor: AuthUser, id: string): Promise<UserDetail> {
    return toDetail(await this.findTarget(this.prisma, actor, id));
  }

  async create(
    actor: AuthUser,
    dto: CreateUserDto,
    context: RequestContext,
  ): Promise<UserDetail> {
    const problem = PinPolicy.validate(dto.temporaryPin);
    if (problem) {
      throw pinPolicyViolation(problem);
    }
    const pinHash = await this.hasher.hash(dto.temporaryPin);
    const organizationId = actor.organizationId;
    const id = await this.write(async (tx) => {
      await this.assertBranch(tx, actor, dto.branchId);
      const roles = await this.loadRoles(tx, actor, dto.roleIds);
      if (!canManage(actor.permissions, permissionsOf(roles))) {
        throw insufficientPrivilege();
      }
      const user = await tx.user.create({
        data: {
          organizationId,
          username: dto.username,
          pinHash,
          mustChangePin: true,
          createdById: actor.id,
        },
        select: { id: true },
      });
      await tx.employee.create({
        data: {
          organizationId,
          userId: user.id,
          branchId: dto.branchId,
          employeeNumber: dto.employeeNumber,
          firstName: dto.firstName,
          lastName: dto.lastName,
          createdById: actor.id,
        },
      });
      await tx.userRole.createMany({
        data: roles.map((role) => ({
          organizationId,
          userId: user.id,
          roleId: role.id,
          createdById: actor.id,
        })),
      });
      await this.audit.record(
        this.entry(actor, user.id, context, 'users.created', {
          username: dto.username,
          roleCodes: roles.map((role) => role.code).sort(),
          branchId: dto.branchId,
        }),
        tx,
      );
      return user.id;
    });
    return this.get(actor, id);
  }

  async update(
    actor: AuthUser,
    id: string,
    dto: UpdateUserDto,
    context: RequestContext,
  ): Promise<UserDetail> {
    await this.write(async (tx) => {
      if (dto.roleIds) {
        // Serializa los cambios de roles de la organización (last_admin).
        await this.lockOrganization(tx, actor.organizationId);
      }
      const target = await this.findManageable(tx, actor, id);

      if (dto.branchId !== undefined) {
        await this.assertBranch(tx, actor, dto.branchId);
      }
      const employee = target.employee;
      const changed: string[] = [];
      const data: Prisma.EmployeeUncheckedUpdateInput = {};
      if (dto.firstName != null && dto.firstName !== employee?.firstName) {
        data.firstName = dto.firstName;
        changed.push('firstName');
      }
      if (dto.lastName != null && dto.lastName !== employee?.lastName) {
        data.lastName = dto.lastName;
        changed.push('lastName');
      }
      if (
        dto.employeeNumber != null &&
        dto.employeeNumber !== employee?.employeeNumber
      ) {
        data.employeeNumber = dto.employeeNumber;
        changed.push('employeeNumber');
      }
      if (dto.branchId != null && dto.branchId !== employee?.branch.id) {
        data.branchId = dto.branchId;
        changed.push('branchId');
      }
      if (changed.length > 0) {
        await tx.employee.update({ where: { userId: target.id }, data });
        await this.audit.record(
          this.entry(actor, target.id, context, 'users.updated', { changed }),
          tx,
        );
      }

      if (dto.roleIds) {
        await this.replaceRoles(tx, actor, target, dto.roleIds, context);
      }
    });
    return this.get(actor, id);
  }

  async deactivate(
    actor: AuthUser,
    id: string,
    context: RequestContext,
  ): Promise<UserDetail> {
    if (id === actor.id) {
      throw new ConflictException('No puedes desactivar tu propia cuenta', {
        errorCode: 'cannot_deactivate_self',
      });
    }
    const changed = await this.write(async (tx) => {
      await this.lockOrganization(tx, actor.organizationId);
      const target = await this.findManageable(tx, actor, id);
      if (target.status === 'inactive') {
        return false;
      }
      if (
        isAdmin(target) &&
        (await this.otherActiveAdmins(tx, actor, target.id)) === 0
      ) {
        throw lastAdmin();
      }
      await tx.user.update({
        where: { id: target.id },
        data: {
          status: 'inactive',
          deactivatedAt: new Date(),
          deactivatedById: actor.id,
          sessionVersion: { increment: 1 },
        },
      });
      await this.audit.record(
        this.entry(actor, target.id, context, 'users.deactivated', {}),
        tx,
      );
      return true;
    });
    if (changed) {
      await this.revokeAll(id);
    }
    return this.get(actor, id);
  }

  async reactivate(
    actor: AuthUser,
    id: string,
    context: RequestContext,
  ): Promise<UserDetail> {
    await this.write(async (tx) => {
      const target = await this.findManageable(tx, actor, id);
      if (target.status === 'active') {
        return;
      }
      // No cambia session_version ni el PIN: las familias ya se revocaron
      // al desactivar.
      await tx.user.update({
        where: { id: target.id },
        data: { status: 'active', deactivatedAt: null, deactivatedById: null },
      });
      await this.audit.record(
        this.entry(actor, target.id, context, 'users.reactivated', {}),
        tx,
      );
    });
    return this.get(actor, id);
  }

  async resetPin(
    actor: AuthUser,
    id: string,
    dto: ResetPinDto,
    context: RequestContext,
  ): Promise<void> {
    if (id === actor.id) {
      throw new BadRequestException(
        'No puedes restablecer tu propio PIN; usa el cambio de PIN',
        { errorCode: 'cannot_reset_own_pin' },
      );
    }
    const problem = PinPolicy.validate(dto.temporaryPin);
    if (problem) {
      throw pinPolicyViolation(problem);
    }
    const pinHash = await this.hasher.hash(dto.temporaryPin);
    await this.write(async (tx) => {
      const target = await this.findManageable(tx, actor, id);
      const wasLocked =
        target.lockedUntil !== null && target.lockedUntil > new Date();
      await tx.user.update({
        where: { id: target.id },
        data: {
          pinHash,
          mustChangePin: true,
          failedPinAttempts: 0,
          lastFailedPinAt: null,
          lockedUntil: null,
          sessionVersion: { increment: 1 },
        },
      });
      await this.audit.record(
        this.entry(actor, target.id, context, 'users.pin_reset', { wasLocked }),
        tx,
      );
    });
    await this.revokeAll(id);
  }

  /** Reemplaza el conjunto de roles; audita el antes y el después. */
  private async replaceRoles(
    tx: Tx,
    actor: AuthUser,
    target: UserRow,
    roleIds: string[],
    context: RequestContext,
  ): Promise<void> {
    const roles = await this.loadRoles(tx, actor, roleIds);
    if (!canManage(actor.permissions, permissionsOf(roles))) {
      throw insufficientPrivilege();
    }
    const before = target.userRoles.map(({ role }) => role.code).sort();
    const after = roles.map((role) => role.code).sort();
    if (before.join() === after.join()) {
      return;
    }
    if (
      target.status === 'active' &&
      isAdmin(target) &&
      !after.includes(ADMIN_ROLE_CODE) &&
      (await this.otherActiveAdmins(tx, actor, target.id)) === 0
    ) {
      throw lastAdmin();
    }
    await tx.userRole.deleteMany({ where: { userId: target.id } });
    await tx.userRole.createMany({
      data: roles.map((role) => ({
        organizationId: actor.organizationId,
        userId: target.id,
        roleId: role.id,
        createdById: actor.id,
      })),
    });
    await this.audit.record(
      this.entry(actor, target.id, context, 'users.roles_changed', {
        before,
        after,
      }),
      tx,
    );
  }

  private async findTarget(
    client: Tx,
    actor: AuthUser,
    id: string,
  ): Promise<UserRow> {
    const user = await client.user.findUnique({
      where: {
        organizationId_id: { organizationId: actor.organizationId, id },
      },
      select: USER_SELECT,
    });
    if (!user) {
      throw userNotFound();
    }
    return user;
  }

  /** El objetivo existe en la organización y sus permisos ⊆ los del actor. */
  private async findManageable(
    tx: Tx,
    actor: AuthUser,
    id: string,
  ): Promise<UserRow> {
    const target = await this.findTarget(tx, actor, id);
    const targetPerms = permissionsOf(target.userRoles.map(({ role }) => role));
    if (!canManage(actor.permissions, targetPerms)) {
      throw insufficientPrivilege();
    }
    return target;
  }

  private async assertBranch(
    tx: Tx,
    actor: AuthUser,
    branchId: string,
  ): Promise<void> {
    const branch = await tx.branch.findFirst({
      where: {
        id: branchId,
        organizationId: actor.organizationId,
        isActive: true,
      },
      select: { id: true },
    });
    if (!branch) {
      throw new BadRequestException('La sucursal no existe o está inactiva', {
        errorCode: 'invalid_branch',
      });
    }
  }

  private async loadRoles(
    tx: Tx,
    actor: AuthUser,
    roleIds: string[],
  ): Promise<RoleRow[]> {
    const roles = await tx.role.findMany({
      where: { organizationId: actor.organizationId, id: { in: roleIds } },
      select: ROLE_SELECT,
    });
    if (roles.length !== roleIds.length) {
      throw new BadRequestException('Algún rol no existe', {
        errorCode: 'invalid_role',
      });
    }
    return roles;
  }

  /** `SELECT … FOR UPDATE` de la organización: serializa la regla last_admin. */
  private async lockOrganization(
    tx: Tx,
    organizationId: string,
  ): Promise<void> {
    await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR UPDATE`;
  }

  /** Administradores activos de la organización, sin contar a `excludeId`. */
  private otherActiveAdmins(
    tx: Tx,
    actor: AuthUser,
    excludeId: string,
  ): Promise<number> {
    return tx.user.count({
      where: {
        organizationId: actor.organizationId,
        status: 'active',
        id: { not: excludeId },
        userRoles: { some: { role: { code: ADMIN_ROLE_CODE } } },
      },
    });
  }

  /**
   * Transacción de escritura. Las violaciones de restricción conocidas
   * (P2002/P2003) se traducen por el nombre de la restricción; las demás se
   * relanzan (500).
   */
  private async write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(fn);
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        (e.code === 'P2002' || e.code === 'P2003')
      ) {
        const mapped = mapConstraintError(e);
        if (e.code === 'P2003' || !mapped) {
          // Una FK cruzada que la validación previa no atrapó es un bug.
          this.logger.error({
            err: e,
            code: e.code,
            msg: mapped
              ? 'violación de FK no atrapada por la validación'
              : 'violación de restricción sin mapear',
          });
        }
        if (mapped) {
          throw mapped;
        }
      }
      throw e;
    }
  }

  /** Después del commit: si falla, `sv` ya invalidó las sesiones. */
  private async revokeAll(userId: string): Promise<void> {
    try {
      await this.tokens.revokeAll(userId);
    } catch (err) {
      this.logger.error({
        err,
        userId,
        msg: 'no se pudieron revocar las sesiones',
      });
    }
  }

  private entry(
    actor: AuthUser,
    userId: string,
    context: RequestContext,
    action: string,
    metadata: Record<string, unknown>,
  ): AuditEntry {
    return {
      organizationId: actor.organizationId,
      actorUserId: actor.id,
      action,
      entityType: 'user',
      entityId: userId,
      metadata,
      ...context,
    };
  }
}

function isAdmin(user: UserRow): boolean {
  return user.userRoles.some(({ role }) => role.code === ADMIN_ROLE_CODE);
}

function toSummary(user: UserRow): UserSummary {
  const employee = user.employee;
  const locked =
    user.lockedUntil !== null && user.lockedUntil > new Date()
      ? user.lockedUntil.toISOString()
      : null;
  return {
    id: user.id,
    username: user.username,
    status: user.status,
    mustChangePin: user.mustChangePin,
    firstName: employee?.firstName ?? null,
    lastName: employee?.lastName ?? null,
    employeeNumber: employee?.employeeNumber ?? null,
    branch: employee?.branch ?? null,
    roles: user.userRoles
      .map(({ role }) => ({ id: role.id, code: role.code, name: role.name }))
      .sort((a, b) => a.code.localeCompare(b.code)),
    lockedUntil: locked,
    lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
  };
}

function toDetail(user: UserRow): UserDetail {
  return {
    ...toSummary(user),
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
    deactivatedAt: user.deactivatedAt?.toISOString() ?? null,
  };
}
