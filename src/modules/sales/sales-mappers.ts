import type { Prisma } from '../../generated/prisma/client.js';
import type {
  CashMovementView,
  CashRegisterView,
  CashSessionView,
  CashierRef,
  NamedRef,
  UserRef,
} from './sales.types.js';

type Decimal = Prisma.Decimal;

/** Usuario con su empleado (relación 1:1 opcional), como lo traen las consultas. */
export interface UserWithEmployee {
  id: string;
  username: string;
  employee: { firstName: string; lastName: string } | null;
}

/**
 * Nombre para mostrar del cajero (design §5.5): "Nombre Apellido" del
 * empleado o, sin empleado, el `username`. Las consultas incluyen
 * `employee: { select: { firstName: true, lastName: true } }` (o el
 * `LEFT JOIN employees` equivalente).
 */
export function cashierDisplayName(user: {
  username: string;
  employee: { firstName: string; lastName: string } | null;
}): string {
  return user.employee
    ? `${user.employee.firstName} ${user.employee.lastName}`
    : user.username;
}

export function toCashierRef(user: UserWithEmployee): CashierRef {
  return {
    id: user.id,
    username: user.username,
    displayName: cashierDisplayName(user),
  };
}

// Selects de Prisma de las respuestas de ventas y caja.

export const USER_REF = { select: { id: true, username: true } } as const;

export const CASHIER_SELECT = {
  select: {
    id: true,
    username: true,
    employee: { select: { firstName: true, lastName: true } },
  },
} as const;

export const NAMED_REF = {
  select: { id: true, code: true, name: true },
} as const;

/** Sesión con caja, almacén (y su sucursal), cajero y quien cerró. */
export const SESSION_INCLUDE = {
  cashRegister: NAMED_REF,
  warehouse: {
    select: { id: true, code: true, name: true, branch: NAMED_REF },
  },
  cashier: CASHIER_SELECT,
  closedBy: USER_REF,
} as const;

/** Caja con sucursal, almacén y su sesión abierta (a lo sumo una). */
export const REGISTER_INCLUDE = {
  branch: NAMED_REF,
  warehouse: NAMED_REF,
  sessions: {
    where: { status: 'open' },
    select: { id: true, openedAt: true, cashier: CASHIER_SELECT },
    take: 1,
  },
} as const;

/** Importe de salida con 2 decimales. */
export const money = (value: Decimal): string => value.toFixed(2);

export const moneyOrNull = (value: Decimal | null): string | null =>
  value === null ? null : value.toFixed(2);

export const iso = (value: Date): string => value.toISOString();

export const isoOrNull = (value: Date | null): string | null =>
  value ? value.toISOString() : null;

export const toNamedRef = (row: NamedRef): NamedRef => ({
  id: row.id,
  code: row.code,
  name: row.name,
});

export const toUserRef = (row: UserRef): UserRef => ({
  id: row.id,
  username: row.username,
});

export interface SessionRow {
  id: string;
  status: 'open' | 'closed';
  openedAt: Date;
  openingFloat: Decimal;
  closedAt: Date | null;
  closeReason: string | null;
  expectedCash: Decimal | null;
  countedCash: Decimal | null;
  difference: Decimal | null;
  closeNotes: string | null;
  cashRegister: NamedRef;
  warehouse: NamedRef & { branch: NamedRef };
  cashier: UserWithEmployee;
  closedBy: UserRef | null;
}

/** Cifras en vivo de una sesión (`sessionStats`). */
export interface SessionStats {
  salesCount: number;
  salesTotal: Decimal;
  expectedCash: Decimal;
}

/**
 * Sesión de caja (design §5.5). `expectedCash`: el guardado si está
 * cerrada; si no, el de `stats` (en vivo).
 */
export function toSessionView(
  row: SessionRow,
  stats: SessionStats,
): CashSessionView {
  return {
    id: row.id,
    status: row.status,
    cashRegister: toNamedRef(row.cashRegister),
    branch: toNamedRef(row.warehouse.branch),
    warehouse: toNamedRef(row.warehouse),
    cashier: toCashierRef(row.cashier),
    openedAt: iso(row.openedAt),
    openingFloat: money(row.openingFloat),
    salesCount: stats.salesCount,
    salesTotal: money(stats.salesTotal),
    expectedCash: money(
      row.status === 'closed' && row.expectedCash !== null
        ? row.expectedCash
        : stats.expectedCash,
    ),
    closedAt: isoOrNull(row.closedAt),
    closedBy: row.closedBy ? toUserRef(row.closedBy) : null,
    closeReason: row.closeReason,
    countedCash: moneyOrNull(row.countedCash),
    difference: moneyOrNull(row.difference),
    closeNotes: row.closeNotes,
  };
}

export interface RegisterRow {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  deactivatedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  branch: NamedRef;
  warehouse: NamedRef;
  sessions: { id: string; openedAt: Date; cashier: UserWithEmployee }[];
}

export function toRegisterView(row: RegisterRow): CashRegisterView {
  const [open] = row.sessions;
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    isActive: row.isActive,
    deactivatedAt: isoOrNull(row.deactivatedAt),
    branch: toNamedRef(row.branch),
    warehouse: toNamedRef(row.warehouse),
    openSession: open
      ? {
          id: open.id,
          cashier: toCashierRef(open.cashier),
          openedAt: iso(open.openedAt),
        }
      : null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export interface MovementRow {
  id: string;
  cashSessionId: string;
  type: 'sale' | 'sale_cancellation' | 'deposit' | 'withdrawal';
  amount: Decimal;
  reason: string | null;
  createdAt: Date;
  createdBy: UserRef;
}

/** Entrada o retiro (`deposit` → `in`, `withdrawal` → `out`), importe sin signo. */
export function toMovementView(row: MovementRow): CashMovementView {
  return {
    id: row.id,
    cashSessionId: row.cashSessionId,
    type: row.type === 'withdrawal' ? 'out' : 'in',
    amount: money(row.amount.abs()),
    reason: row.reason ?? '',
    createdAt: iso(row.createdAt),
    createdBy: toUserRef(row.createdBy),
  };
}
