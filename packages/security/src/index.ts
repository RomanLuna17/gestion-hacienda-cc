import { hash, verify, type Options } from "@node-rs/argon2";
import { validatePassword } from "@hacienda/domain";
import type { PasswordHasher } from "@hacienda/application";

// Política inicial (medir en hardware del despliegue antes de habilitar login).
// Sal aleatoria del proveedor, formato PHC incluye parámetros. Sin pepper global.
const options = {
  algorithm: 2, // Algorithm.Argon2id (ambient const enum del proveedor)
  version: 1, // Version.V0x13 (Argon2 v19)
  memoryCost: 65536, // KiB
  timeCost: 3,
  parallelism: 1,
  outputLen: 32,
} satisfies Options;

export function createArgon2PasswordHasher(): PasswordHasher {
  return {
    async hash(password) {
      return hash(validatePassword(password), options);
    },
    async verify(password, encoded) {
      // No delegar parámetros PHC arbitrarios al motor (coste potencialmente enorme).
      if (
        !/^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/.test(
          encoded,
        )
      )
        return false;
      try {
        validatePassword(password);
        return await verify(encoded, password);
      } catch {
        return false;
      }
    },
  };
}

export { createAccessTokenCodec, createTokenMaterial } from "./auth/tokens.js";
