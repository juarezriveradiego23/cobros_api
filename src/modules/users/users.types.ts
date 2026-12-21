/** Fila de `GET /users`. Nunca incluye el hash del PIN. */
export interface UserSummary {
  id: string;
  username: string;
  status: 'active' | 'inactive';
  mustChangePin: boolean;
  /** Datos del empleado; `null` solo si el usuario no tiene empleado. */
  firstName: string | null;
  lastName: string | null;
  employeeNumber: string | null;
  branch: { id: string; name: string } | null;
  /** Ordenados por `code`. */
  roles: { id: string; code: string; name: string }[];
  /** ISO 8601; `null` si no está bloqueado o el bloqueo ya venció. */
  lockedUntil: string | null;
  lastLoginAt: string | null;
}

/** `GET /users/:id` y respuesta de alta, edición, baja y reactivación. */
export interface UserDetail extends UserSummary {
  createdAt: string;
  updatedAt: string;
  deactivatedAt: string | null;
}

export interface UserPage {
  items: UserSummary[];
  total: number;
  page: number;
  pageSize: number;
}
