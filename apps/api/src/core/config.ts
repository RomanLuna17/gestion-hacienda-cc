// Solo se validan las variables consumidas por esta etapa.
// No se aceptan hosts arbitrarios ni puertos ambiguos.
import { z } from "zod";

const configSchema = z.object({
  API_HOST: z.enum(["127.0.0.1", "::1", "0.0.0.0", "::"]).default("127.0.0.1"),
  API_PORT: z
    .string()
    .regex(/^[1-9][0-9]{0,4}$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(65535))
    .default(3000),
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
});

export type ApiConfig = {
  readonly host: string;
  readonly port: number;
  readonly environment: "development" | "test" | "production";
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const result = configSchema.safeParse({
    API_HOST: env.API_HOST,
    API_PORT: env.API_PORT,
    NODE_ENV: env.NODE_ENV,
  });
  if (!result.success) {
    // No imprimir valores del entorno ni el objeto de error original.
    const fields = [
      ...new Set(result.error.issues.map((issue) => issue.path.join("."))),
    ];
    throw new Error(`Configuración inválida: ${fields.join(", ")}`);
  }
  return Object.freeze({
    host: result.data.API_HOST,
    port: result.data.API_PORT,
    environment: result.data.NODE_ENV,
  });
}
