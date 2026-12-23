import { type CategoryNode, checkCategoryPlacement } from './category-tree.js';

// a → b → c (3 niveles); d raíz con hija e; f raíz suelta.
const NODES: CategoryNode[] = [
  { id: 'a', parentId: null },
  { id: 'b', parentId: 'a' },
  { id: 'c', parentId: 'b' },
  { id: 'd', parentId: null },
  { id: 'e', parentId: 'd' },
  { id: 'f', parentId: null },
];

describe('checkCategoryPlacement', () => {
  it('alta como raíz, nivel 2 y nivel 3', () => {
    expect(checkCategoryPlacement(NODES, null, null)).toBe('ok');
    expect(checkCategoryPlacement(NODES, null, 'a')).toBe('ok');
    expect(checkCategoryPlacement(NODES, null, 'b')).toBe('ok');
  });

  it('un 4.º nivel no se permite', () => {
    expect(checkCategoryPlacement(NODES, null, 'c')).toBe('too_deep');
    expect(checkCategoryPlacement(NODES, 'f', 'c')).toBe('too_deep');
  });

  it('padre inexistente', () => {
    expect(checkCategoryPlacement(NODES, null, 'x')).toBe('parent_not_found');
    expect(checkCategoryPlacement(NODES, 'b', 'x')).toBe('parent_not_found');
  });

  it('ciclo directo: una categoría no puede ser su propio padre', () => {
    expect(checkCategoryPlacement(NODES, 'a', 'a')).toBe('cycle');
  });

  it('ciclo indirecto: no puede quedar bajo una descendiente', () => {
    expect(checkCategoryPlacement(NODES, 'a', 'b')).toBe('cycle');
    expect(checkCategoryPlacement(NODES, 'a', 'c')).toBe('cycle');
    expect(checkCategoryPlacement(NODES, 'b', 'c')).toBe('cycle');
  });

  it('mover un subárbol suma su altura al nivel del nuevo padre', () => {
    // d (altura 2) bajo f (nivel 1) → 3 niveles: ok.
    expect(checkCategoryPlacement(NODES, 'd', 'f')).toBe('ok');
    // d (altura 2) bajo e o b (nivel 2) → 4 niveles.
    expect(checkCategoryPlacement(NODES, 'd', 'b')).toBe('too_deep');
    // a (altura 3) bajo f → 4 niveles.
    expect(checkCategoryPlacement(NODES, 'a', 'f')).toBe('too_deep');
    // b (altura 2) a raíz → ok; b bajo d → 3 niveles: ok.
    expect(checkCategoryPlacement(NODES, 'b', null)).toBe('ok');
    expect(checkCategoryPlacement(NODES, 'b', 'd')).toBe('ok');
    // Una hoja (c) bajo e (nivel 2) → nivel 3: ok.
    expect(checkCategoryPlacement(NODES, 'c', 'e')).toBe('ok');
  });
});
