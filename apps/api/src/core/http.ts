import type { ErrorRequestHandler, RequestHandler } from "express";
import { randomUUID } from "node:crypto";
import {
  AuthError,
  AccountError,
  OwnershipError,
  RecoveryError,
  UserAdminError,
  type UserAdminErrorCode,
} from "@hacienda/application";
import { PgTransactionError } from "@hacienda/persistence-pg";
import { AuthHttpError } from "../auth/router.js";

export type ErrorCode =
  | "NOT_FOUND"
  | "INTERNAL_ERROR"
  | "INVALID_CREDENTIALS"
  | "INVALID_SESSION"
  | "INVALID_CHALLENGE"
  | "INVALID_PASSWORD_INPUT"
  | "TRANSFER_NOT_AVAILABLE"
  | "INVALID_ACCOUNT_TOKEN"
  | "MAIL_NOT_CONFIRMED"
  | "INVALID_INPUT"
  | "FORBIDDEN"
  | "ORIGIN_NOT_ALLOWED"
  | "RATE_LIMITED"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "PAYLOAD_TOO_LARGE"
  | "SERVICE_UNAVAILABLE"
  | UserAdminErrorCode;

export type HttpErrorBody = {
  error: { code: ErrorCode; requestId: string };
};

export type LogError = (event: {
  event: "request_failed";
  requestId: string;
  code: "INTERNAL_ERROR";
}) => void;

export const requestContext: RequestHandler = (_req, res, next) => {
  // No confiar en identificadores aportados por el cliente para los logs.
  const requestId = randomUUID();
  res.locals.requestId = requestId;
  res.set("X-Request-ID", requestId);
  res.set("Cache-Control", "no-store");
  next();
};

export const notFound: RequestHandler = (_req, res) => {
  const requestId = String(res.locals.requestId);
  const body: HttpErrorBody = { error: { code: "NOT_FOUND", requestId } };
  res.status(404).json(body);
};

export function createErrorHandler(logError: LogError): ErrorRequestHandler {
  return (error: unknown, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const requestId = String(res.locals.requestId);
    if (error instanceof AuthError) {
      res.set("WWW-Authenticate", "Bearer");
      res.status(401).json({ error: { code: error.code, requestId } });
      return;
    }
    if (error instanceof OwnershipError) {
      res
        .status(error.code === "FORBIDDEN" ? 403 : 409)
        .json({ error: { code: error.code, requestId } });
      return;
    }
    if (error instanceof AccountError) {
      res.status(400).json({ error: { code: error.code, requestId } });
      return;
    }
    if (error instanceof RecoveryError) {
      res
        .status(error.code === "INVALID_ACCOUNT_TOKEN" ? 401 : 503)
        .json({ error: { code: error.code, requestId } });
      return;
    }
    if (error instanceof UserAdminError) {
      const statuses: Record<UserAdminErrorCode, number> = {
        INVALID_INPUT: 400,
        FORBIDDEN: 403,
        PROTECTED_ACCOUNT: 403,
        SELF_MANAGEMENT_FORBIDDEN: 403,
        USER_NOT_FOUND: 404,
        EMAIL_IN_USE: 409,
        REVISION_CONFLICT: 409,
        INVALID_USER_STATE: 409,
        INVALID_INVITATION: 401,
        MAIL_DISABLED: 503,
      };
      res
        .status(statuses[error.code])
        .json({ error: { code: error.code, requestId } });
      return;
    }
    if (error instanceof AuthHttpError) {
      res.status(error.status).json({ error: { code: error.code, requestId } });
      return;
    }
    if (error instanceof PgTransactionError) {
      logError({ event: "request_failed", requestId, code: "INTERNAL_ERROR" });
      res
        .status(503)
        .json({ error: { code: "SERVICE_UNAVAILABLE", requestId } });
      return;
    }
    if (typeof error === "object" && error !== null && "type" in error) {
      const parseErrors: Record<string, { status: number; code: ErrorCode }> = {
        "entity.parse.failed": { status: 400, code: "INVALID_INPUT" },
        "entity.too.large": { status: 413, code: "PAYLOAD_TOO_LARGE" },
        "encoding.unsupported": { status: 415, code: "UNSUPPORTED_MEDIA_TYPE" },
        "charset.unsupported": { status: 415, code: "UNSUPPORTED_MEDIA_TYPE" },
      };
      const parsed =
        typeof error.type === "string" ? parseErrors[error.type] : undefined;
      if (parsed && Object.hasOwn(parseErrors, String(error.type))) {
        res
          .status(parsed.status)
          .json({ error: { code: parsed.code, requestId } });
        return;
      }
    }
    // No exponer el mensaje, stack, URL, body ni headers de la petición.
    logError({ event: "request_failed", requestId, code: "INTERNAL_ERROR" });
    const body: HttpErrorBody = {
      error: { code: "INTERNAL_ERROR", requestId },
    };
    res.status(500).json(body);
  };
}
