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
  PRODUCTS_READ: 'products.read',
  PRODUCTS_CREATE: 'products.create',
  PRODUCTS_UPDATE: 'products.update',
  PRODUCTS_DEACTIVATE: 'products.deactivate',
  PRICES_UPDATE: 'prices.update',
  CATEGORIES_MANAGE: 'categories.manage',
  BRANDS_MANAGE: 'brands.manage',
  UNITS_MANAGE: 'units.manage',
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
  'products.read':
    'Ver productos, categorías, marcas, unidades e historial de precios',
  'products.create': 'Dar de alta productos',
  'products.update':
    'Editar productos, variantes, códigos de barras e imágenes',
  'products.deactivate': 'Desactivar y reactivar productos y variantes',
  'prices.update': 'Fijar y cambiar precios y el perfil de IVA',
  'categories.manage': 'Administrar categorías',
  'brands.manage': 'Administrar marcas',
  'units.manage': 'Administrar unidades de medida',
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
    description: 'Opera la caja y consulta el catálogo',
  },
  warehouse_keeper: {
    name: 'Almacenista',
    description: 'Opera el almacén; da de alta y edita productos',
  },
} as const satisfies Record<string, { name: string; description: string }>;

export type SystemRoleCode = keyof typeof SYSTEM_ROLES;

/** Código del rol que cuenta para la regla "siempre queda un administrador". */
export const ADMIN_ROLE_CODE: SystemRoleCode = 'admin';

/**
 * Permisos de cada rol de sistema. El Gerente tiene todo el catálogo pero no
 * `roles.manage` (no administra a los administradores). El Cajero solo
 * consulta el catálogo y el Almacenista además da de alta y edita productos,
 * sin precios, perfil de IVA ni desactivaciones. Cajero y Almacenista son
 * subconjuntos del Gerente, así que este los puede administrar. Recibirán
 * `sales.*` e `inventory.*` en sus módulos.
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
    PERMISSIONS.PRODUCTS_READ,
    PERMISSIONS.PRODUCTS_CREATE,
    PERMISSIONS.PRODUCTS_UPDATE,
    PERMISSIONS.PRODUCTS_DEACTIVATE,
    PERMISSIONS.PRICES_UPDATE,
    PERMISSIONS.CATEGORIES_MANAGE,
    PERMISSIONS.BRANDS_MANAGE,
    PERMISSIONS.UNITS_MANAGE,
  ],
  cashier: [PERMISSIONS.PRODUCTS_READ],
  warehouse_keeper: [
    PERMISSIONS.PRODUCTS_READ,
    PERMISSIONS.PRODUCTS_CREATE,
    PERMISSIONS.PRODUCTS_UPDATE,
  ],
};
