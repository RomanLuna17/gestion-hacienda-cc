import { normalizeEmail, validatePassword } from "@hacienda/domain";
import {
  AuthError,
  type AuthCredentials,
  type TokenMaterial,
} from "../auth/auth.js";
import type { PasswordHasher } from "../identity/bootstrap.js";
import { AccountError, type AccountActor } from "./password.js";
import { deliverMail, type AccountMailer } from "./mail.js";

export type VerificationCredentials = AuthCredentials & {
  readonly emailVerified: boolean;
};
export interface RecoveryRepository {
  credentials(
    actor: AccountActor,
  ): Promise<VerificationCredentials | undefined>;
  issueVerification(
    input: AccountActor & {
      revision: number;
      priorHash: string;
      tokenHash: string;
      requestId: string;
    },
  ): Promise<{ email: string; expiresAt: Date } | undefined>;
  confirmVerification(
    actor: AccountActor,
    tokenHash: string,
    requestId: string,
  ): Promise<boolean>;
  issueReset(
    email: string,
    tokenHash: string,
    requestId: string,
  ): Promise<{ email: string; expiresAt: Date } | undefined>;
  canReset(tokenHash: string): Promise<boolean>;
  reset(
    tokenHash: string,
    nextHash: string,
    requestId: string,
  ): Promise<string | undefined>;
}

export class RecoveryError extends Error {
  constructor(
    public readonly code:
      "INVALID_ACCOUNT_TOKEN" | "MAIL_DISABLED" | "MAIL_NOT_CONFIRMED",
  ) {
    super(code);
    this.name = "RecoveryError";
  }
}
export function createRecoveryService(deps: {
  repository: RecoveryRepository;
  passwords: PasswordHasher;
  tokens: TokenMaterial;
  mailer?: AccountMailer;
  onForgotFailure?: (requestId: string) => void;
}) {
  const { repository, passwords, tokens } = deps;
  function requireMailer() {
    if (!deps.mailer) throw new RecoveryError("MAIL_DISABLED");
    return deps.mailer;
  }
  async function current(actor: AccountActor) {
    const account = await repository.credentials(actor);
    if (
      !account ||
      account.userId !== actor.userId ||
      account.status !== "ACTIVE" ||
      !account.passwordHash
    )
      throw new AuthError("INVALID_SESSION");
    return account;
  }
  function tokenDigest(token: string) {
    if (!tokens.valid(token)) throw new RecoveryError("INVALID_ACCOUNT_TOKEN");
    return tokens.digest(token);
  }
  return {
    async status(actor: AccountActor) {
      return {
        emailVerified: (await current(actor)).emailVerified,
        mailEnabled: Boolean(deps.mailer),
      };
    },
    async requestVerification(
      actor: AccountActor,
      currentPassword: string,
      requestId: string,
    ) {
      const mailer = requireMailer();
      const account = await current(actor);
      if (
        !account.passwordHash ||
        !(await passwords.verify(currentPassword, account.passwordHash))
      )
        throw new AuthError("INVALID_CREDENTIALS");
      if (account.emailVerified) return;
      const token = tokens.random();
      const result = await repository.issueVerification({
        ...actor,
        revision: account.revision,
        priorHash: account.passwordHash,
        tokenHash: tokens.digest(token),
        requestId,
      });
      if (!result) throw new AuthError("INVALID_SESSION");
      if (
        (await deliverMail(mailer, {
          kind: "VERIFY_EMAIL",
          to: result.email,
          token,
          expiresAt: result.expiresAt,
        })) !== "ACCEPTED"
      )
        throw new RecoveryError("MAIL_NOT_CONFIRMED");
    },
    async confirmVerification(
      actor: AccountActor,
      token: string,
      requestId: string,
    ) {
      requireMailer();
      if (
        !(await repository.confirmVerification(
          actor,
          tokenDigest(token),
          requestId,
        ))
      )
        throw new RecoveryError("INVALID_ACCOUNT_TOKEN");
    },
    async forgot(email: string, requestId: string) {
      // Respuesta uniforme (también con correo deshabilitado o entrada inválida).
      const mailer = deps.mailer;
      if (!mailer) return;
      let normalized: string;
      try {
        normalized = normalizeEmail(email);
      } catch {
        return;
      }
      const token = tokens.random();
      let result;
      try {
        result = await repository.issueReset(
          normalized,
          tokens.digest(token),
          requestId,
        );
      } catch {
        deps.onForgotFailure?.(requestId);
        return;
      }
      // Sin I/O SMTP bajo lock; no esperar SMTP en respuesta pública.
      // Mejor esfuerzo local: no cola durable, no reintento automático.
      if (result)
        void deliverMail(mailer, {
          kind: "RESET_PASSWORD",
          to: result.email,
          token,
          expiresAt: result.expiresAt,
        });
    },
    async reset(token: string, newPassword: string, requestId: string) {
      const mailer = requireMailer();
      const digest = tokenDigest(token);
      let valid: string;
      try {
        valid = validatePassword(newPassword);
      } catch {
        throw new AccountError("INVALID_PASSWORD_INPUT");
      }
      if (!(await repository.canReset(digest)))
        throw new RecoveryError("INVALID_ACCOUNT_TOKEN");
      const hash = await passwords.hash(valid);
      const email = await repository.reset(digest, hash, requestId);
      if (!email) throw new RecoveryError("INVALID_ACCOUNT_TOKEN");
      // Aviso sin código ni contraseña; nunca afirmar que el commit falló por SMTP.
      void deliverMail(mailer, { kind: "PASSWORD_RESET_NOTICE", to: email });
    },
  };
}
export type RecoveryService = ReturnType<typeof createRecoveryService>;
