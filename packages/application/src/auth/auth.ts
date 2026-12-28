import {
  hasPermission,
  normalizeEmail,
  permissionCatalog,
  validatePassword,
  type PermissionCode,
  type PermissionGrant,
  type Role,
  type UserStatus,
} from "@hacienda/domain";
import type { PasswordHasher } from "../identity/bootstrap.js";

export type AuthErrorCode =
  "INVALID_CREDENTIALS" | "INVALID_SESSION" | "INVALID_CHALLENGE";
export class AuthError extends Error {
  constructor(public readonly code: AuthErrorCode) {
    super(code);
    this.name = "AuthError";
  }
}

export interface AuthCredentials {
  readonly userId: string;
  readonly revision: number;
  readonly passwordHash: string | null;
  readonly status: UserStatus;
}
export interface SessionUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly status: UserStatus;
  readonly isOwner: boolean;
  readonly grants: readonly PermissionGrant[];
}
export interface SessionView {
  readonly sessionId: string;
  readonly expiresAt: Date;
  readonly user: SessionUser;
}
export interface Principal {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly isOwner: boolean;
  readonly permissions: readonly PermissionCode[];
}
export interface SessionSeed {
  readonly sessionId: string;
  readonly refreshHash: string;
  readonly requestId: string;
}
export type LoginOutcome =
  | { readonly kind: "session"; readonly session: SessionView }
  | { readonly kind: "challenge"; readonly expiresAt: Date }
  | { readonly kind: "invalid" };
export type SessionOutcome =
  | { readonly kind: "session"; readonly session: SessionView }
  | { readonly kind: "invalid" };

// Cada mutación es un puerto atómico, no una secuencia de repositorios
// que el caso de uso deba coordinar sin una transacción compartida.
export interface AuthRepository {
  credentials(email: string): Promise<AuthCredentials | undefined>;
  login(
    input: SessionSeed & {
      readonly userId: string;
      readonly revision: number;
      readonly passwordHash: string;
      readonly challengeHash: string;
    },
  ): Promise<LoginOutcome>;
  replace(
    input: SessionSeed & { readonly challengeHash: string },
  ): Promise<SessionOutcome>;
  rotate(input: {
    readonly presentedHash: string;
    readonly refreshHash: string;
    readonly requestId: string;
  }): Promise<SessionOutcome>;
  session(sessionId: string, userId: string): Promise<SessionView | undefined>;
  logout(
    sessionId: string,
    userId: string,
    requestId: string,
  ): Promise<boolean>;
}
export interface AccessTokenCodec {
  issue(
    sessionId: string,
    userId: string,
    sessionExpiresAt: Date,
  ): Promise<string>;
  verify(
    token: string,
  ): Promise<{ sessionId: string; userId: string } | undefined>;
}
export interface TokenMaterial {
  random(): string;
  digest(token: string): string;
  valid(token: string): boolean;
}
export interface AuthDependencies {
  readonly repository: AuthRepository;
  readonly passwords: PasswordHasher;
  readonly dummyHash: string;
  readonly tokens: TokenMaterial;
  readonly access: AccessTokenCodec;
  readonly newId: () => string;
}
export interface AuthenticatedSession {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly tokenType: "Bearer";
  readonly sessionExpiresAt: string;
  readonly user: Principal;
}
export type LoginResult =
  | { readonly kind: "authenticated"; readonly session: AuthenticatedSession }
  | {
      readonly kind: "challenge";
      readonly challengeToken: string;
      readonly expiresAt: string;
    };

export function principal(user: SessionUser): Principal {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    isOwner: user.isOwner,
    permissions: permissionCatalog
      .filter(({ code }) => hasPermission(user, code))
      .map(({ code }) => code),
  };
}

export function createAuthService(deps: AuthDependencies) {
  const { repository, passwords, tokens, access, newId } = deps;
  async function issue(
    session: SessionView,
    refreshToken: string,
  ): Promise<AuthenticatedSession> {
    // Solo tras confirmación de la transacción de persistencia.
    return {
      accessToken: await access.issue(
        session.sessionId,
        session.user.id,
        session.expiresAt,
      ),
      refreshToken,
      tokenType: "Bearer",
      sessionExpiresAt: session.expiresAt.toISOString(),
      user: principal(session.user),
    };
  }
  async function authenticate(
    token: string,
  ): Promise<{ sessionId: string; user: Principal }> {
    const claims = await access.verify(token);
    if (!claims) throw new AuthError("INVALID_SESSION");
    // El JWT no es autoridad sobre status, rol ni permisos. Siempre consultar DB.
    const session = await repository.session(claims.sessionId, claims.userId);
    if (!session || session.user.status !== "ACTIVE")
      throw new AuthError("INVALID_SESSION");
    return { sessionId: session.sessionId, user: principal(session.user) };
  }

  return {
    async login(
      input: { email: string; password: string },
      requestId: string,
    ): Promise<LoginResult> {
      let email: string;
      let password: string;
      try {
        email = normalizeEmail(input.email);
        password = validatePassword(input.password);
      } catch {
        throw new AuthError("INVALID_CREDENTIALS");
      }
      const credentials = await repository.credentials(email);
      const hash =
        credentials?.status === "ACTIVE" ? credentials.passwordHash : null;
      const matches = await passwords.verify(password, hash ?? deps.dummyHash);
      if (!credentials || !hash || !matches)
        throw new AuthError("INVALID_CREDENTIALS");
      const refreshToken = tokens.random();
      const challengeToken = tokens.random();
      const result = await repository.login({
        userId: credentials.userId,
        revision: credentials.revision,
        passwordHash: hash,
        sessionId: newId(),
        refreshHash: tokens.digest(refreshToken),
        challengeHash: tokens.digest(challengeToken),
        requestId,
      });
      if (result.kind === "invalid") throw new AuthError("INVALID_CREDENTIALS");
      if (result.kind === "challenge") {
        return {
          kind: "challenge",
          challengeToken,
          expiresAt: result.expiresAt.toISOString(),
        };
      }
      return {
        kind: "authenticated",
        session: await issue(result.session, refreshToken),
      };
    },
    async replace(challengeToken: string, requestId: string) {
      if (!tokens.valid(challengeToken))
        throw new AuthError("INVALID_CHALLENGE");
      const refreshToken = tokens.random();
      const result = await repository.replace({
        challengeHash: tokens.digest(challengeToken),
        sessionId: newId(),
        refreshHash: tokens.digest(refreshToken),
        requestId,
      });
      if (result.kind !== "session") throw new AuthError("INVALID_CHALLENGE");
      return issue(result.session, refreshToken);
    },
    async refresh(refreshToken: string, requestId: string) {
      if (!tokens.valid(refreshToken)) throw new AuthError("INVALID_SESSION");
      const next = tokens.random();
      const result = await repository.rotate({
        presentedHash: tokens.digest(refreshToken),
        refreshHash: tokens.digest(next),
        requestId,
      });
      if (result.kind !== "session") throw new AuthError("INVALID_SESSION");
      return issue(result.session, next);
    },
    authenticate,
    async logout(token: string, requestId: string) {
      const session = await authenticate(token);
      if (
        !(await repository.logout(
          session.sessionId,
          session.user.id,
          requestId,
        ))
      ) {
        throw new AuthError("INVALID_SESSION");
      }
    },
  };
}
export type AuthService = ReturnType<typeof createAuthService>;
