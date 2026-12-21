import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const argon2Async = promisify(argon2);

/** Parámetros mínimos de OWASP para Argon2id. */
export const PIN_HASH_PARAMS = {
  memory: 19456,
  passes: 2,
  parallelism: 1,
  tagLength: 32,
} as const;

const SALT_BYTES = 16;
const ARGON2_VERSION = 19;
const PHC =
  /^\$argon2id\$v=(\d+)\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

interface ParsedHash {
  version: number;
  memory: number;
  passes: number;
  parallelism: number;
  salt: Buffer;
  hash: Buffer;
}

function b64(buffer: Buffer): string {
  return buffer.toString('base64').replace(/=+$/, '');
}

function parse(stored: string): ParsedHash | undefined {
  const match = PHC.exec(stored);
  if (!match) {
    return undefined;
  }
  return {
    version: Number(match[1]),
    memory: Number(match[2]),
    passes: Number(match[3]),
    parallelism: Number(match[4]),
    salt: Buffer.from(match[5], 'base64'),
    hash: Buffer.from(match[6], 'base64'),
  };
}

/**
 * Hash de PIN con `node:crypto.argon2` (Argon2id), en formato PHC:
 * `$argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>` (base64 sin relleno).
 * No depende de Nest: lo usan el seed, las fixtures y AuthService.
 */
export class PinHasher {
  private dummyHash?: Promise<string>;

  async hash(pin: string): Promise<string> {
    const salt = randomBytes(SALT_BYTES);
    const hash = await argon2Async('argon2id', {
      message: pin,
      nonce: salt,
      ...PIN_HASH_PARAMS,
    });
    const { memory, passes, parallelism } = PIN_HASH_PARAMS;
    return `$argon2id$v=${ARGON2_VERSION}$m=${memory},t=${passes},p=${parallelism}$${b64(salt)}$${b64(hash)}`;
  }

  /**
   * Verifica con los parámetros guardados en el hash, no con los actuales.
   * Un hash con formato inválido nunca verifica.
   */
  async verify(pin: string, stored: string): Promise<boolean> {
    const parsed = parse(stored);
    if (
      !parsed ||
      parsed.version !== ARGON2_VERSION ||
      parsed.hash.length < 4
    ) {
      return false;
    }
    let candidate: Buffer;
    try {
      candidate = await argon2Async('argon2id', {
        message: pin,
        nonce: parsed.salt,
        memory: parsed.memory,
        passes: parsed.passes,
        parallelism: parsed.parallelism,
        tagLength: parsed.hash.length,
      });
    } catch {
      // Parámetros guardados fuera de rango: se trata como hash inválido.
      return false;
    }
    return timingSafeEqual(candidate, parsed.hash);
  }

  /** `true` si el hash no usa los parámetros actuales y hay que rehacerlo. */
  needsRehash(stored: string): boolean {
    const parsed = parse(stored);
    return (
      !parsed ||
      parsed.version !== ARGON2_VERSION ||
      parsed.memory !== PIN_HASH_PARAMS.memory ||
      parsed.passes !== PIN_HASH_PARAMS.passes ||
      parsed.parallelism !== PIN_HASH_PARAMS.parallelism ||
      parsed.hash.length !== PIN_HASH_PARAMS.tagLength ||
      parsed.salt.length !== SALT_BYTES
    );
  }

  /**
   * Calcula el hash ficticio por adelantado (llamar al arrancar) para que la
   * primera verificación ficticia no tarde el doble.
   */
  warmUp(): Promise<string> {
    this.dummyHash ??= this.hash(randomBytes(SALT_BYTES).toString('hex'));
    return this.dummyHash;
  }

  /**
   * Verifica contra un hash ficticio cuando no hay PIN real que comprobar
   * (usuario inexistente, inactivo o bloqueado), para que el tiempo de
   * respuesta no revele nada. Siempre resuelve `false`.
   */
  async dummyVerify(pin: string): Promise<false> {
    await this.verify(pin, await this.warmUp());
    return false;
  }
}
