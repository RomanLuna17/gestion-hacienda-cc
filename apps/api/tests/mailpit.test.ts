import { createServer, type Socket } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { createMailpitMailer, loadMailMode } from "../src/mail/mailpit.js";
import { randomBytes } from "node:crypto";
import type { ApiConfig } from "../src/core/config.js";

const local = {
  host: "127.0.0.1",
  port: 3000,
  environment: "development",
} as const satisfies ApiConfig;
// SMTP real sobre loopback efímero; no depende de Docker ni intercepta Mailpit del usuario.
async function smtpFixture(reject = false) {
  const messages: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.setEncoding("utf8");
    socket.write("220 fixture SMTP\r\n");
    let buffer = "",
      data = false,
      raw = "";
    socket.on("data", (chunk) => {
      buffer += chunk;
      let i: number;
      while ((i = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (data) {
          if (line === ".") {
            data = false;
            messages.push(raw);
            raw = "";
            socket.write("250 accepted\r\n");
          } else raw += line + "\r\n";
        } else if (/^EHLO |^HELO /.test(line)) socket.write("250 fixture\r\n");
        else if (/^MAIL FROM:/.test(line)) socket.write("250 OK\r\n");
        else if (/^RCPT TO:/.test(line))
          socket.write(reject ? "550 denied\r\n" : "250 OK\r\n");
        else if (line === "DATA") {
          data = true;
          socket.write("354 send\r\n");
        } else if (line === "QUIT") {
          socket.end("221 bye\r\n");
        } else socket.write("250 OK\r\n");
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture");
  return {
    port: address.port,
    messages,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
describe("Adaptador de correo local", () => {
  it("deshabilitado por defecto; Mailpit exclusivamente desarrollo loopback", () => {
    expect(loadMailMode(local, {})).toBe("disabled");
    expect(loadMailMode(local, { MAIL_MODE: "mailpit" })).toBe("mailpit");
    expect(() =>
      loadMailMode(
        { ...local, environment: "production" },
        { MAIL_MODE: "mailpit" },
      ),
    ).toThrow("MAIL_MODE_INVALID");
    expect(() =>
      loadMailMode({ ...local, host: "0.0.0.0" }, { MAIL_MODE: "mailpit" }),
    ).toThrow("MAIL_MODE_INVALID");
    expect(() => loadMailMode(local, { MAIL_MODE: "smtp" })).toThrow(
      "MAIL_MODE_INVALID",
    );
  });
  it("SMTP acepta código en mensaje y aviso sin secretos", async () => {
    const f = await smtpFixture();
    try {
      const log = vi.fn(),
        mailer = createMailpitMailer(log, f.port),
        token = randomBytes(32).toString("base64url");
      expect(
        await mailer.send({
          kind: "RESET_PASSWORD",
          to: "demo@example.test",
          token,
          expiresAt: new Date("2030-01-01"),
        }),
      ).toBe("ACCEPTED");
      expect(
        await mailer.send({
          kind: "PASSWORD_RESET_NOTICE",
          to: "demo@example.test",
        }),
      ).toBe("ACCEPTED");
      expect(f.messages).toHaveLength(2);
      expect(f.messages[0]).toContain(token);
      expect(f.messages[0]).toContain("demo@example.test");
      expect(f.messages[1]).not.toContain(token);
      expect(log).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });
  it("rechazo SMTP no confirma entrega ni filtra destinatario/token al log", async () => {
    const f = await smtpFixture(true);
    try {
      const log = vi.fn(),
        mailer = createMailpitMailer(log, f.port);
      expect(
        await mailer.send({
          kind: "INVITATION",
          to: "demo@example.test",
          token: randomBytes(32).toString("base64url"),
          expiresAt: new Date(),
        }),
      ).toBe("NOT_CONFIRMED");
      expect(log).toHaveBeenCalledExactlyOnceWith({
        event: "account_mail_not_confirmed",
        kind: "INVITATION",
      });
      expect(f.messages).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
});
