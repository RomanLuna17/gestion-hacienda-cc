import type { ApiConfig } from "../core/config.js";

// No activar el contrato de pruebas Bearer por HTTP fuera de loopback.
// La entrega web deberá implementar HTTPS, cookies/CSRF y proxy confiable.
export function loadAuthConfig(
  config: ApiConfig,
  env: NodeJS.ProcessEnv = process.env,
) {
  const secret = env.JWT_SECRET;
  if (!secret || !/^[0-9a-fA-F]{64}$/.test(secret)) {
    throw new Error(
      "Configuración inválida: JWT_SECRET (64 dígitos hexadecimales)",
    );
  }
  if (
    config.environment === "production" ||
    !["127.0.0.1", "::1"].includes(config.host)
  ) {
    throw new Error("AUTH_NON_LOCAL_NOT_SUPPORTED");
  }
  return { secret };
}
