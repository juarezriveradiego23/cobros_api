/** Niveles máximos del árbol de categorías (raíz = nivel 1). */
export const MAX_CATEGORY_DEPTH = 3;

export interface CategoryNode {
  id: string;
  parentId: string | null;
}

export type CategoryPlacement =
  'ok' | 'cycle' | 'too_deep' | 'parent_not_found';

/**
 * Comprueba si una categoría puede quedar bajo `newParentId` (`null` = raíz).
 *
 * - `nodes`: todas las categorías de la organización (activas e inactivas).
 * - `movingId`: la categoría que se mueve, o `null` si es un alta.
 *
 * La profundidad resultante es el nivel del nuevo padre más la altura del
 * subárbol que se mueve (1 para un alta o una hoja). El estado (activa o
 * inactiva) del padre lo revisa quien llama.
 */
export function checkCategoryPlacement(
  nodes: readonly CategoryNode[],
  movingId: string | null,
  newParentId: string | null,
): CategoryPlacement {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  let parentLevel = 0;
  if (newParentId !== null) {
    if (!byId.has(newParentId)) {
      return 'parent_not_found';
    }
    // Sube desde el nuevo padre: si pasa por la categoría que se mueve, el
    // padre es ella misma o una descendiente.
    const seen = new Set<string>();
    let current: string | null = newParentId;
    while (current !== null) {
      if (current === movingId || seen.has(current)) {
        return 'cycle';
      }
      seen.add(current);
      parentLevel++;
      current = byId.get(current)?.parentId ?? null;
    }
  }
  const height = movingId === null ? 1 : subtreeHeight(nodes, movingId);
  return parentLevel + height > MAX_CATEGORY_DEPTH ? 'too_deep' : 'ok';
}

/** Altura del subárbol con raíz en `rootId` (una hoja mide 1). */
function subtreeHeight(nodes: readonly CategoryNode[], rootId: string): number {
  const children = new Map<string, string[]>();
  for (const node of nodes) {
    if (node.parentId !== null) {
      const list = children.get(node.parentId) ?? [];
      list.push(node.id);
      children.set(node.parentId, list);
    }
  }
  let height = 0;
  let level = [rootId];
  const seen = new Set<string>();
  while (level.length > 0) {
    height++;
    const next: string[] = [];
    for (const id of level) {
      seen.add(id);
      for (const child of children.get(id) ?? []) {
        if (!seen.has(child)) {
          next.push(child);
        }
      }
    }
    level = next;
  }
  return height;
}
