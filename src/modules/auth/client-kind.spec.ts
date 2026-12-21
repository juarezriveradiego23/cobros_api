import { resolveClientKind } from './client-kind.js';

describe('resolveClientKind', () => {
  it('es web solo con X-Cobros-Client: web', () => {
    expect(resolveClientKind({ headers: { 'x-cobros-client': 'web' } })).toBe(
      'web',
    );
  });

  it('es nativo sin la cabecera o con otro valor', () => {
    expect(resolveClientKind({ headers: {} })).toBe('native');
    expect(resolveClientKind({ headers: { 'x-cobros-client': 'WEB' } })).toBe(
      'native',
    );
    expect(
      resolveClientKind({ headers: { 'x-cobros-client': 'android' } }),
    ).toBe('native');
    expect(
      resolveClientKind({ headers: { 'x-cobros-client': ['web', 'web'] } }),
    ).toBe('native');
  });
});
