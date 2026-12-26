import type { ErrorRequestHandler, RequestHandler } from "express";
import { randomUUID } from "node:crypto";

export type ErrorCode = "NOT_FOUND" | "INTERNAL_ERROR";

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
    // No exponer el mensaje, stack, URL, body ni headers de la petición.
    logError({ event: "request_failed", requestId, code: "INTERNAL_ERROR" });
    const body: HttpErrorBody = {
      error: { code: "INTERNAL_ERROR", requestId },
    };
    res.status(500).json(body);
  };
}
