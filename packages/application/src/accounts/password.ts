import { validatePassword } from "@hacienda/domain";
import { AuthError, type AuthCredentials } from "../auth/auth.js";
import type { PasswordHasher } from "../identity/bootstrap.js";

export type AccountActor = {
  readonly userId: string;
  readonly sessionId: string;
};
export type PasswordChange = AccountActor & {
  readonly revision: number;
  readonly priorHash: string;
  readonly nextHash: string;
  readonly requestId: string;
};
export interface AccountRepository {
  credentials(actor: AccountActor): Promise<AuthCredentials | undefined>;
  changePassword(input: PasswordChange): Promise<boolean>;
}
export class AccountError extends Error {
  constructor(public readonly code: "INVALID_PASSWORD_INPUT") {
    super(code);
    this.name = "AccountError";
  }
}
export function createAccountService(deps: {
  repository: AccountRepository;
  passwords: PasswordHasher;
}) {
  return {
    async changePassword(
      actor: AccountActor,
      input: { currentPassword: string; newPassword: string },
      requestId: string,
    ) {
      let current: string;
      let next: string;
      try {
        current = validatePassword(input.currentPassword);
        next = validatePassword(input.newPassword);
      } catch {
        throw new AccountError("INVALID_PASSWORD_INPUT");
      }
      if (current === next) throw new AccountError("INVALID_PASSWORD_INPUT");
      const credentials = await deps.repository.credentials(actor);
      if (
        !credentials ||
        credentials.userId !== actor.userId ||
        credentials.status !== "ACTIVE" ||
        !credentials.passwordHash
      )
        throw new AuthError("INVALID_SESSION");
      if (!(await deps.passwords.verify(current, credentials.passwordHash)))
        throw new AuthError("INVALID_CREDENTIALS");
      const nextHash = await deps.passwords.hash(next);
      if (
        !(await deps.repository.changePassword({
          ...actor,
          revision: credentials.revision,
          priorHash: credentials.passwordHash,
          nextHash,
          requestId,
        }))
      )
        throw new AuthError("INVALID_SESSION");
    },
  };
}
export type AccountService = ReturnType<typeof createAccountService>;
