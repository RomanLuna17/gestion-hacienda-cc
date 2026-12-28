import nodemailer from "nodemailer";
import { normalizeEmail } from "@hacienda/domain";
import type { AccountMail, AccountMailer } from "@hacienda/application";
import type { ApiConfig } from "../core/config.js";

export function loadMailMode(
  config: ApiConfig,
  env: NodeJS.ProcessEnv = process.env,
) {
  const mode = env.MAIL_MODE ?? "disabled";
  if (mode === "disabled") return mode;
  if (
    mode !== "mailpit" ||
    config.environment !== "development" ||
    !["127.0.0.1", "::1"].includes(config.host)
  )
    throw new Error("MAIL_MODE_INVALID");
  return mode;
}
const from = "no-reply@hacienda.example.test";
function content(message: AccountMail) {
  if (message.kind === "PASSWORD_RESET_NOTICE")
    return {
      subject: "Hacienda - Clave restablecida",
      text: "La contraseña de tu cuenta fue restablecida. Si no fuiste vos, comunicate con el responsable de la instalación. No respondas este correo.",
    };
  const subject = {
    INVITATION: "Hacienda - Invitación",
    VERIFY_EMAIL: "Hacienda - Verificación de correo",
    RESET_PASSWORD: "Hacienda - Recuperación de cuenta",
  }[message.kind];
  if (!/^[A-Za-z0-9_-]{43}$/.test(message.token))
    throw new Error("MAIL_TOKEN_INVALID");
  return {
    subject,
    text: [
      subject,
      "Código de un solo uso:",
      message.token,
      "Vence: " + message.expiresAt.toISOString(),
      "Ingresalo en el flujo correspondiente de la aplicación. No compartas el código. Si no lo solicitaste, ignorá el mensaje.",
    ].join("\n"),
  };
}

// Adaptador exclusivamente local. Sin host, credenciales ni remitente
// controlables por cliente. Sin relay, sin archivos/URLs, sin log de SMTP.
export function createMailpitMailer(
  logFailure: (event: {
    event: "account_mail_not_confirmed";
    kind: AccountMail["kind"];
  }) => void,
  port = 1026, // inyección de puerto efímero en tests; composición usa 1026
): AccountMailer {
  const transport = nodemailer.createTransport({
    host: "127.0.0.1",
    port,
    secure: false,
    ignoreTLS: true,
    connectionTimeout: 3000,
    greetingTimeout: 3000,
    socketTimeout: 5000,
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
    debug: false,
  });
  let inFlight = 0;
  return {
    async send(message) {
      const failure = () => {
        logFailure({ event: "account_mail_not_confirmed", kind: message.kind });
        return "NOT_CONFIRMED" as const;
      };
      if (inFlight >= 4) return failure();
      inFlight++;
      try {
        const to = normalizeEmail(message.to);
        const info = await transport.sendMail({
          from,
          to: { name: "", address: to },
          envelope: { from, to: [to] },
          ...content(message),
        });
        return info.accepted.length === 1 && info.rejected.length === 0
          ? "ACCEPTED"
          : failure();
      } catch {
        return failure();
      } finally {
        inFlight--;
      }
    },
  };
}
