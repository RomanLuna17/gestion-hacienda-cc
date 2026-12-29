import { z } from "zod";

const principal = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
  role: z.enum(["ADMIN", "EMPLEADO"]),
  isOwner: z.boolean(),
  permissions: z.array(z.string()),
});
export type Principal = z.infer<typeof principal>;
const session = z
  .object({
    accessToken: z.string().min(1),
    tokenType: z.literal("Bearer"),
    sessionExpiresAt: z.iso.datetime(),
    user: principal,
  })
  .strict();
const challenge = z
  .object({
    challengeToken: z.string().min(1),
    expiresAt: z.iso.datetime(),
    error: z.object({
      code: z.literal("SESSION_ACTIVE"),
      requestId: z.string(),
    }),
  })
  .strict();
export type Challenge = { challengeToken: string; expiresAt: string };
export type Login =
  | { kind: "session"; user: Principal }
  | { kind: "challenge"; challenge: Challenge };
export class WebError extends Error {
  constructor(
    readonly code: string,
    readonly status: number = 0,
  ) {
    super(code);
  }
}
type Coordinator = <T>(work: () => Promise<T>) => Promise<T>;
export const browserCoordinator: Coordinator = async (work) => {
  if (!navigator.locks) throw new WebError("BROWSER_NOT_SUPPORTED");
  return navigator.locks.request("hacienda-web-session-v1", work);
};
type Fetcher = typeof fetch;

export function createSessionClient(
  fetcher: Fetcher = fetch,
  coordinate: Coordinator = browserCoordinator,
) {
  let access: string | undefined;
  let currentUserId: string | undefined;
  async function call(
    path: string,
    method: "GET" | "POST",
    data?: object,
    authorized = false,
  ) {
    const headers: Record<string, string> = {
      "X-Hacienda-Web": "1",
      Accept: "application/json",
    };
    if (method === "POST") headers["Content-Type"] = "application/json";
    if (authorized && access) headers.Authorization = "Bearer " + access;
    const response = await fetcher("/api/v1/auth" + path, {
      method,
      headers,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    let value: unknown;
    if (response.status !== 204) {
      try {
        value = await response.json();
      } catch {
        throw new WebError("INVALID_RESPONSE", response.status);
      }
    }
    if (!response.ok && !(path === "/login" && response.status === 409)) {
      const parsed = z
        .object({ error: z.object({ code: z.string() }) })
        .safeParse(value);
      throw new WebError(
        parsed.success ? parsed.data.error.code : "REQUEST_FAILED",
        response.status,
      );
    }
    if (response.ok && response.status !== (path === "/logout" ? 204 : 200))
      throw new WebError("INVALID_RESPONSE", response.status);
    return { status: response.status, value };
  }
  function acceptSession(value: unknown, restoring = false) {
    const parsed = session.safeParse(value);
    if (!parsed.success) throw new WebError("INVALID_RESPONSE");
    if (restoring && currentUserId && currentUserId !== parsed.data.user.id) {
      access = undefined;
      currentUserId = undefined;
      throw new WebError("SESSION_CHANGED", 401);
    }
    currentUserId = parsed.data.user.id;
    access = parsed.data.accessToken;
    return parsed.data.user;
  }
  async function restoreUnlocked() {
    try {
      const r = await call("/refresh", "POST", {});
      return acceptSession(r.value, true);
    } catch (e) {
      access = undefined;
      throw e;
    }
  }
  return {
    login(email: string, password: string): Promise<Login> {
      return coordinate(async () => {
        const r = await call("/login", "POST", { email, password });
        if (r.status === 409) {
          const parsed = challenge.safeParse(r.value);
          if (!parsed.success) throw new WebError("INVALID_RESPONSE");
          return {
            kind: "challenge",
            challenge: {
              challengeToken: parsed.data.challengeToken,
              expiresAt: parsed.data.expiresAt,
            },
          };
        }
        return { kind: "session", user: acceptSession(r.value) };
      });
    },
    replace(value: Challenge) {
      return coordinate(async () =>
        acceptSession(
          (
            await call("/replace-session", "POST", {
              challengeToken: value.challengeToken,
            })
          ).value,
        ),
      );
    },
    restore() {
      return coordinate(restoreUnlocked);
    },
    async me() {
      const r = await call("/me", "GET", undefined, true);
      const parsed = z.object({ user: principal }).safeParse(r.value);
      if (!parsed.success) throw new WebError("INVALID_RESPONSE");
      return parsed.data.user;
    },
    logout() {
      return coordinate(async () => {
        // No repetir logout tras fallo incierto. Un 401 explícito permite
        // solicitar acceso con refresh una sola vez y volver a intentar.
        try {
          await call("/logout", "POST", {}, true);
        } catch (e) {
          if (!(e instanceof WebError) || e.status !== 401) throw e;
          await restoreUnlocked();
          await call("/logout", "POST", {}, true);
        }
        access = undefined;
        currentUserId = undefined;
      });
    },
  };
}
