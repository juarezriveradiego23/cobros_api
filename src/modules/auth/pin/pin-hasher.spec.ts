import { PinHasher } from './pin-hasher.js';

describe('PinHasher', () => {
  const hasher = new PinHasher();
  let stored: string;

  beforeAll(async () => {
    stored = await hasher.hash('246810');
  });

  it('guarda el hash en formato PHC de Argon2id con los parámetros de OWASP', () => {
    expect(stored).toMatch(
      /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/,
    );
  });

  it('usa una sal distinta en cada hash', async () => {
    expect(await hasher.hash('246810')).not.toBe(stored);
  });

  it('verifica el PIN correcto', async () => {
    await expect(hasher.verify('246810', stored)).resolves.toBe(true);
  });

  it('rechaza un PIN incorrecto y un hash mal formado', async () => {
    await expect(hasher.verify('246811', stored)).resolves.toBe(false);
    await expect(hasher.verify('246810', 'no-es-un-hash')).resolves.toBe(false);
  });

  it('needsRehash detecta parámetros distintos de los actuales', () => {
    expect(hasher.needsRehash(stored)).toBe(false);
    expect(hasher.needsRehash(stored.replace('m=19456', 'm=65536'))).toBe(true);
    expect(hasher.needsRehash(stored.replace('t=2', 't=3'))).toBe(true);
    expect(hasher.needsRehash('no-es-un-hash')).toBe(true);
  });

  it('el hash ficticio siempre resuelve false', async () => {
    const dummy = await hasher.warmUp();
    expect(dummy).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await hasher.warmUp()).toBe(dummy);
    await expect(hasher.dummyVerify('246810')).resolves.toBe(false);
  });
});
