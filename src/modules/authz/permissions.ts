/**
 * Catálogo de permisos y matriz de los roles de sistema. Es la fuente única:
 * el seed, los guards y la documentación leen este archivo.
 *
 * Convención: `<dominio>.<acción>`, dominio en plural y snake_case, acción en
 * snake_case (p. ej. `sales.create`, `inventory.adjust`).
 */
export const PERMISSIONS = {
  USERS_READ: 'users.read',
  USERS_CREATE: 'users.create',
  USERS_UPDATE: 'users.update',
  USERS_DEACTIVATE: 'users.deactivate',
  USERS_RESET_PIN: 'users.reset_pin',
  ROLES_READ: 'roles.read',
  ROLES_MANAGE: 'roles.manage',
  BRANCHES_READ: 'branches.read',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS: readonly Permission[] =
  Object.values(PERMISSIONS);

export const PERMISSION_DESCRIPTIONS: Record<Permission, string> = {
  'users.read': 'Ver usuarios',
  'users.create': 'Dar de alta usuarios',
  'users.update': 'Editar datos y roles',
  'users.deactivate': 'Desactivar y reactivar',
  'users.reset_pin': 'Restablecer PIN',
  'roles.read': 'Ver roles y permisos',
  'roles.manage': 'Editar la matriz (reservado, sin endpoint todavía)',
  'branches.read': 'Ver sucursales',
};

/** Roles que el seed crea en cada organización (`is_system = true`). */
export const SYSTEM_ROLES = {
  admin: {
    name: 'Administrador',
    description: 'Acceso completo a la organización',
  },
  manager: {
    name: 'Gerente',
    description: 'Administra usuarios, salvo a los administradores',
  },
  cashier: {
    name: 'Cajero',
    description: 'Opera la caja (recibirá permisos de ventas)',
  },
  warehouse_keeper: {
    name: 'Almacenista',
    description: 'Opera el almacén (recibirá permisos de inventario)',
  },
} as const satisfies Record<string, { name: string; description: string }>;

export type SystemRoleCode = keyof typeof SYSTEM_ROLES;

/** Código del rol que cuenta para la regla "siempre queda un administrador". */
export const ADMIN_ROLE_CODE: SystemRoleCode = 'admin';

/**
 * Permisos de cada rol de sistema. Cajero y Almacenista no tienen permisos de
 * este módulo; recibirán `sales.*` e `inventory.*` en los suyos.
 */
export const ROLE_MATRIX: Record<SystemRoleCode, readonly Permission[]> = {
  admin: ALL_PERMISSIONS,
  manager: [
    PERMISSIONS.USERS_READ,
    PERMISSIONS.USERS_CREATE,
    PERMISSIONS.USERS_UPDATE,
    PERMISSIONS.USERS_DEACTIVATE,
    PERMISSIONS.USERS_RESET_PIN,
    PERMISSIONS.ROLES_READ,
    PERMISSIONS.BRANCHES_READ,
  ],
  cashier: [],
  warehouse_keeper: [],
};
