import { describe, expect, it, vi } from "vitest";
import { createSessionClient } from "../src/session";
const user = {
  id: "12345678-1234-4123-8123-123456789012",
  name: "Prueba",
  email: "prueba@example.test",
  role: "ADMIN",
  isOwner: true,
  permissions: ["users.manage"],
};
const session = {
  accessToken: "access",
  tokenType: "Bearer",
  sessionExpiresAt: "2027-01-01T00:00:00.000Z",
  user,
};
const response = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const coordinator = async <T>(work: () => Promise<T>) => work();
describe("Cliente navegador sin persistencia de credenciales", () => {
  it("login usa origen relativo, refresh no sale del cliente, y me usa Bearer en memoria", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(session))
      .mockResolvedValueOnce(response({ user }));
    const client = createSessionClient(fetcher, coordinator);
    const result = await client.login(user.email, "contraseña");
    expect(result).toEqual({ kind: "session", user });
    expect(await client.me()).toEqual(user);
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/auth/login");
    expect(fetcher.mock.calls[1]?.[1]?.headers).toMatchObject({
      Authorization: "Bearer access",
      "X-Hacienda-Web": "1",
    });
    expect(fetcher.mock.calls[0]?.[1]?.credentials).toBe("same-origin");
  });
  it("recarga mediante cookie con cuerpo vacío; cliente no recibe refresh", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(session));
    expect(await createSessionClient(fetcher, coordinator).restore()).toEqual(
      user,
    );
    expect(fetcher.mock.calls[0]?.[1]?.body).toBe("{}");
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/auth/refresh");
  });
  it("segundo login conserva challenge hasta que usuario confirma", async () => {
    const challenge = {
      challengeToken: "demo",
      expiresAt: "2027-01-01T00:00:00.000Z",
      error: { code: "SESSION_ACTIVE", requestId: "req" },
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(challenge, 409))
      .mockResolvedValueOnce(response(session));
    const client = createSessionClient(fetcher, coordinator);
    const login = await client.login(user.email, "password");
    expect(login.kind).toBe("challenge");
    expect(fetcher).toHaveBeenCalledTimes(1);
    if (login.kind === "challenge")
      expect(await client.replace(login.challenge)).toEqual(user);
    expect(fetcher.mock.calls[1]?.[1]?.body).toBe('{"challengeToken":"demo"}');
  });
  it("rechaza respuesta con refresh token expuesto", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response({ ...session, refreshToken: "prohibido" }));
    await expect(
      createSessionClient(fetcher, coordinator).restore(),
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });
  it("no reintenta refresh si pierde respuesta", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("red"));
    await expect(
      createSessionClient(fetcher, coordinator).restore(),
    ).rejects.toThrow("red");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("no cierra sesión de otra cuenta al cambiar cookie entre pestañas", async () => {
    const other = {
      ...session,
      user: { ...user, id: "22345678-1234-4123-8123-123456789012" },
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(session))
      .mockResolvedValueOnce(
        response({ error: { code: "INVALID_SESSION" } }, 401),
      )
      .mockResolvedValueOnce(response(other));
    const client = createSessionClient(fetcher, coordinator);
    await client.login(user.email, "password");
    await expect(client.logout()).rejects.toMatchObject({
      code: "SESSION_CHANGED",
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("no reporta logout confirmado ante conflicto o fallo de transporte", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(session))
      .mockResolvedValueOnce(response({ error: { code: "CONFLICT" } }, 409));
    const client = createSessionClient(fetcher, coordinator);
    await client.login(user.email, "password");
    await expect(client.logout()).rejects.toMatchObject({ status: 409 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
