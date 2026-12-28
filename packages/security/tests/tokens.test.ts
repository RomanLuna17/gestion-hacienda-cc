import { randomBytes, randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { createAccessTokenCodec, createTokenMaterial } from "../src/index.js";

describe("JWT y secretos opacos", () => {
  const key = randomBytes(32).toString("hex");
  const sid = randomUUID(),
    sub = randomUUID();
  const now = new Date("2026-12-28T12:00:00Z");
  const future = new Date(now.getTime() + 60 * 60 * 1000);
  it("emite JWT firmado con sid/sub y vence a los 15 min", async () => {
    let clock = now;
    const codec = createAccessTokenCodec(key, () => clock);
    const token = await codec.issue(sid, sub, future);
    expect(await codec.verify(token)).toEqual({ sessionId: sid, userId: sub });
    clock = new Date(now.getTime() + 15 * 60 * 1000);
    expect(await codec.verify(token)).toBeUndefined();
  });
  it("no emite acceso más largo que la sesión ni para una sesión vencida", async () => {
    let clock = now;
    const codec = createAccessTokenCodec(key, () => clock);
    const token = await codec.issue(sid, sub, new Date(now.getTime() + 3000));
    clock = new Date(now.getTime() + 3000);
    expect(await codec.verify(token)).toBeUndefined();
    await expect(codec.issue(sid, sub, now)).rejects.toThrow();
  });
  it("rechaza token alterado, otra clave, algoritmo none y firma incorrecta", async () => {
    const codec = createAccessTokenCodec(key, () => now);
    const token = await codec.issue(sid, sub, future);
    const pieces = token.split(".");
    const signature = pieces[2]!;
    const altered = (signature[0] === "A" ? "B" : "A") + signature.slice(1);
    expect(
      await codec.verify([pieces[0], pieces[1], altered].join(".")),
    ).toBeUndefined();
    expect(
      await createAccessTokenCodec(
        randomBytes(32).toString("hex"),
        () => now,
      ).verify(token),
    ).toBeUndefined();
    expect(
      await codec.verify("eyJhbGciOiJub25lIn0.eyJzdWIiOiIxIn0."),
    ).toBeUndefined();
    expect(await codec.verify("x".repeat(2050))).toBeUndefined();
  });
  it.each([
    { issuer: "otro", audience: "hacienda-api", sid },
    { issuer: "gestion-hacienda-cc", audience: "otra", sid },
    {
      issuer: "gestion-hacienda-cc",
      audience: "hacienda-api",
      sid: "not-a-uuid",
    },
  ])(
    "rechaza claims incorrectos aun con firma válida %#",
    async ({ issuer, audience, sid: sessionId }) => {
      const token = await new SignJWT({ sid: sessionId })
        .setProtectedHeader({ alg: "HS256", typ: "JWT" })
        .setIssuer(issuer)
        .setAudience(audience)
        .setSubject(sub)
        .setIssuedAt(Math.floor(now.getTime() / 1000))
        .setExpirationTime(Math.floor(now.getTime() / 1000) + 600)
        .sign(Buffer.from(key, "hex"));
      expect(
        await createAccessTokenCodec(key, () => now).verify(token),
      ).toBeUndefined();
    },
  );
  it("rechaza clave ausente o corta", () => {
    expect(() => createAccessTokenCodec("")).toThrow("INVALID_JWT_SECRET");
    expect(() => createAccessTokenCodec("short")).toThrow("INVALID_JWT_SECRET");
  });
  it("secreto aleatorio de 256 bits, digest estable y formato canónico", () => {
    const tokens = createTokenMaterial();
    const a = tokens.random(),
      b = tokens.random();
    expect(a).not.toBe(b);
    expect(tokens.valid(a)).toBe(true);
    expect(tokens.valid(a + "=")).toBe(false);
    expect(tokens.valid("!".repeat(43))).toBe(false);
    expect(tokens.digest(a)).toMatch(/^[a-f0-9]{64}$/);
    expect(tokens.digest(a)).not.toBe(tokens.digest(b));
    expect(tokens.digest(a)).toBe(tokens.digest(a));
  });
});
