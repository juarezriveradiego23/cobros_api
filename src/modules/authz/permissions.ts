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
  INVENTORY_READ: 'inventory.read',
  INVENTORY_ADJUST: 'inventory.adjust',
  INVENTORY_TRANSFER: 'inventory.transfer',
  // `inventory.costs.read` no cabe: permissions_code_check admite un solo punto.
  INVENTORY_READ_COSTS: 'inventory.read_costs',
  WAREHOUSES_MANAGE: 'warehouses.manage',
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
  'inventory.read':
    'Ver existencias, kardex, ajustes, transferencias y almacenes',
  'inventory.adjust':
    'Crear, editar, aplicar y cancelar ajustes; fijar mínimos',
  'inventory.transfer':
    'Crear, editar, enviar, recibir y cancelar transferencias',
  'inventory.read_costs': 'Ver y capturar costos de inventario',
  'warehouses.manage': 'Dar de alta, editar, desactivar y reactivar almacenes',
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
 * Permisos de cada rol de sistema. El Gerente tiene todo el catálogo y todo
 * el inventario pero no `roles.manage` (no administra a los administradores).
 * El Cajero solo consulta el catálogo y las existencias. El Almacenista además
 * da de alta y edita productos (sin precios, perfil de IVA ni
 * desactivaciones) y opera el inventario (ajustes, transferencias y costos),
 * sin administrar almacenes. Cajero y Almacenista son subconjuntos del
 * Gerente, así que este los puede administrar. Cada módulo nuevo agrega aquí
 * sus permisos y mantiene esa regla.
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
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.INVENTORY_ADJUST,
    PERMISSIONS.INVENTORY_TRANSFER,
    PERMISSIONS.INVENTORY_READ_COSTS,
    PERMISSIONS.WAREHOUSES_MANAGE,
  ],
  cashier: [PERMISSIONS.PRODUCTS_READ, PERMISSIONS.INVENTORY_READ],
  warehouse_keeper: [
    PERMISSIONS.PRODUCTS_READ,
    PERMISSIONS.PRODUCTS_CREATE,
    PERMISSIONS.PRODUCTS_UPDATE,
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.INVENTORY_ADJUST,
    PERMISSIONS.INVENTORY_TRANSFER,
    PERMISSIONS.INVENTORY_READ_COSTS,
  ],
};
