import { createHash, randomBytes } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { AccessTokenCodec, TokenMaterial } from "@hacienda/application";

const issuer = "gestion-hacienda-cc";
const audience = "hacienda-api";
const lifetime = 15 * 60;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

export function createTokenMaterial(): TokenMaterial {
  return {
    random: () => randomBytes(32).toString("base64url"),
    digest: (token) => createHash("sha256").update(token, "utf8").digest("hex"),
    valid: (token) =>
      typeof token === "string" &&
      tokenPattern.test(token) &&
      Buffer.from(token, "base64url").toString("base64url") === token,
  };
}

export function createAccessTokenCodec(
  secret: string,
  clock: () => Date = () => new Date(),
): AccessTokenCodec {
  if (typeof secret !== "string" || !/^[a-fA-F0-9]{64}$/.test(secret))
    throw new Error("INVALID_JWT_SECRET");
  const key = Buffer.from(secret, "hex");
  return {
    async issue(sessionId, userId, sessionExpiresAt) {
      const now = Math.floor(clock().getTime() / 1000);
      const exp = Math.min(
        now + lifetime,
        Math.floor(sessionExpiresAt.getTime() / 1000),
      );
      if (
        !uuid.test(sessionId) ||
        !uuid.test(userId) ||
        !Number.isFinite(exp) ||
        exp <= now
      ) {
        throw new Error("INVALID_SESSION_FOR_JWT");
      }
      return new SignJWT({ sid: sessionId })
        .setProtectedHeader({ alg: "HS256", typ: "JWT" })
        .setIssuer(issuer)
        .setAudience(audience)
        .setSubject(userId)
        .setIssuedAt(now)
        .setExpirationTime(exp)
        .sign(key);
    },
    async verify(token) {
      if (typeof token !== "string" || token.length > 2048) return undefined;
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: ["HS256"],
          typ: "JWT",
          issuer,
          audience,
          requiredClaims: ["sid", "sub", "iat", "exp"],
          maxTokenAge: "15m",
          currentDate: clock(),
        });
        if (
          typeof payload.sid !== "string" ||
          !uuid.test(payload.sid) ||
          typeof payload.sub !== "string" ||
          !uuid.test(payload.sub) ||
          typeof payload.exp !== "number" ||
          typeof payload.iat !== "number" ||
          payload.exp - payload.iat > lifetime ||
          payload.exp <= payload.iat
        )
          return undefined;
        return { sessionId: payload.sid, userId: payload.sub };
      } catch {
        return undefined;
      }
    },
  };
}
