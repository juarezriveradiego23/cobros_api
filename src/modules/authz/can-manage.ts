import type { Permission } from './permissions.js';

/**
 * Regla anti-escalada: un actor solo puede asignar un rol, o administrar a un
 * usuario, si todos los permisos del objetivo están dentro de los suyos (⊆).
 */
export function canManage(
  actorPerms: Iterable<Permission>,
  targetPerms: Iterable<Permission>,
): boolean {
  const actor = new Set(actorPerms);
  for (const permission of targetPerms) {
    if (!actor.has(permission)) {
      return false;
    }
  }
  return true;
}
