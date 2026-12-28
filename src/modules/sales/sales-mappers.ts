import type { CashierRef } from './sales.types.js';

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
