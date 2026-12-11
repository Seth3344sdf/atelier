import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { ZodError, type ZodType, type ZodTypeDef } from "zod";
import { RateLimitError } from "./rate-limit";

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

export const badRequest = (msg: string) => new HttpError(400, "bad_request", msg);
export const unauthorized = () => new HttpError(401, "unauthorized", "Sign in required");
export const forbidden = (msg = "Forbidden") => new HttpError(403, "forbidden", msg);
export const notFound = (msg = "Not found") => new HttpError(404, "not_found", msg);

export function errorResponse(err: unknown): NextResponse {
  if (err instanceof HttpError) {
    return NextResponse.json({ error: err.code, message: err.message }, { status: err.status });
  }
  if (err instanceof ZodError) {
    return NextResponse.json({ error: "invalid_input", issues: err.issues }, { status: 400 });
  }
  if (err instanceof RateLimitError) {
    return NextResponse.json(
      { error: "rate_limited", message: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(err.retryAfterSeconds) } },
    );
  }
  if (err instanceof Error && /insufficient_credits/.test(err.message)) {
    return NextResponse.json({ error: "insufficient_credits", message: "Not enough credits" }, { status: 402 });
  }
  console.error("[api] unhandled error", err);
  return NextResponse.json({ error: "internal", message: "Something went wrong" }, { status: 500 });
}

type Handler<C> = (req: NextRequest, ctx: C) => Promise<Response>;

/** Wrap a route handler with uniform error handling. */
export function route<C = unknown>(fn: Handler<C>): Handler<C> {
  return async (req, ctx) => {
    try {
      return await fn(req, ctx);
    } catch (err) {
      return errorResponse(err);
    }
  };
}

/** Multipart body, or a 400 (not an unhandled 500) when the request isn't a form. */
export async function parseForm(req: Request): Promise<FormData> {
  try {
    return await req.formData();
  } catch {
    throw badRequest("Body must be multipart/form-data");
  }
}

export async function parseBody<T>(req: Request, schema: ZodType<T, ZodTypeDef, unknown>): Promise<T> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw badRequest("Body must be JSON");
  }
  return schema.parse(body);
}

export function clientIp(req: Request): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown"
  );
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validate a route param as a UUID (404 rather than a Postgres cast error). */
export function uuidParam(v: string | undefined): string {
  if (!v || !UUID_RE.test(v)) throw notFound();
  return v;
}
