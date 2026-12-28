import { describe, expect, it } from "vitest";
import { createArgon2PasswordHasher } from "../src/index.js";

describe("Argon2id real", () => {
  const hasher = createArgon2PasswordHasher();
  const password = "  prueba de contraseña 123  ";

  it("hash PHC aleatorio y verificación exacta, no almacenar password", async () => {
    const one = await hasher.hash(password);
    const two = await hasher.hash(password);
    expect(one).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    expect(two).not.toBe(one);
    expect(one).not.toContain(password);
    expect(await hasher.verify(password, one)).toBe(true);
    expect(await hasher.verify(password.trim(), one)).toBe(false);
    expect(await hasher.verify("otra contraseña 123", one)).toBe(false);
  });

  it("hash inválido o parámetros PHC adulterados se rechazan", async () => {
    const encoded = await hasher.hash(password);
    expect(await hasher.verify(password, "incorrecto")).toBe(false);
    expect(
      await hasher.verify(password, encoded.replace("m=65536", "m=999999999")),
    ).toBe(false);
    await expect(hasher.hash("corta")).rejects.toThrow(
      "INVALID_IDENTITY_FIELD:password",
    );
  });
});
