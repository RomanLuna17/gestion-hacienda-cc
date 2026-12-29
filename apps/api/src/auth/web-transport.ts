import type { Request, Response, CookieOptions } from "express";
import type { AuthenticatedSession } from "@hacienda/application";
import type { ApiConfig } from "../core/config.js";

export const WEB_ORIGIN = "http://127.0.0.1:5173";
export const REFRESH_COOKIE = "hacienda_refresh_local";
export const USER_COOKIE = "hacienda_browser_user_local";
const cookiePath = "/api/v1/auth/refresh";
const cookieOptions: CookieOptions = {
  httpOnly: true,
  sameSite: "strict",
  secure: false, // EXCLUSIVAMENTE loopback HTTP de desarrollo.
  path: cookiePath,
};

export function loadWebMode(
  config: ApiConfig,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const value = env.WEB_SESSION_MODE ?? "disabled";
  if (value === "disabled") return false;
  if (
    value !== "local" ||
    config.environment !== "development" ||
    config.host !== "127.0.0.1" ||
    config.port !== 3000
  )
    throw new Error("WEB_SESSION_MODE_INVALID");
  return true;
}

function cookieValues(req: Request, name = REFRESH_COOKIE): string[] {
  return (req.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.split("=")[0] === name)
    .map((part) => part.slice(name.length + 1));
}

// Header no simple + Origin exacto para mutaciones, sin CORS. La API
// no confía en forwarded headers. Los clientes Bearer anteriores se conservan.
export function requestTransport(
  req: Request,
  enabled: boolean,
): "bearer" | "web" | "forbidden" {
  const marker = req.get("X-Hacienda-Web");
  const origin = req.get("Origin");
  const site = req.get("Sec-Fetch-Site");
  if (
    marker === undefined &&
    origin === undefined &&
    site === undefined &&
    cookieValues(req).length === 0 &&
    cookieValues(req, USER_COOKIE).length === 0
  )
    return "bearer";
  if (
    !enabled ||
    marker !== "1" ||
    (site !== undefined && site !== "same-origin")
  )
    return "forbidden";
  if (req.method === "GET" || req.method === "HEAD")
    return origin === undefined || origin === WEB_ORIGIN ? "web" : "forbidden";
  return origin === WEB_ORIGIN ? "web" : "forbidden";
}
export function readWebRefresh(req: Request): string | undefined {
  const values = cookieValues(req);
  return values.length === 1 && /^[A-Za-z0-9_-]{43}$/.test(values[0] ?? "")
    ? values[0]
    : undefined;
}
// Vínculo de interfaz, NO credencial: la autorización sigue dependiendo del Bearer y DB.
// Evita que otra pestaña con un token válido de un usuario anterior opere sobre
// una cookie de navegador que ahora corresponde a una cuenta diferente.
export function browserUserMatches(req: Request, userId: string): boolean {
  const values = cookieValues(req, USER_COOKIE);
  return values.length === 1 && values[0] === userId;
}
export function webSession(res: Response, session: AuthenticatedSession) {
  res.cookie(REFRESH_COOKIE, session.refreshToken, {
    ...cookieOptions,
    expires: new Date(session.sessionExpiresAt),
  });
  res.cookie(USER_COOKIE, session.user.id, {
    ...cookieOptions,
    path: "/api/v1",
    expires: new Date(session.sessionExpiresAt),
  });
  return {
    accessToken: session.accessToken,
    tokenType: session.tokenType,
    sessionExpiresAt: session.sessionExpiresAt,
    user: session.user,
  };
}
export function clearWebRefresh(res: Response) {
  res.clearCookie(REFRESH_COOKIE, cookieOptions);
  res.clearCookie(USER_COOKIE, { ...cookieOptions, path: "/api/v1" });
}
