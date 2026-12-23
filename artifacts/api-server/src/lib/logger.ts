import { format } from "node:util";
import { logFallback, safeText, sanitize } from "./sanitize";
import pino from "pino";

const isProduction = process.env.NODE_ENV === "production";

export function logFields(fields: Record<string, unknown>) {
  try {
    if (Array.isArray(fields)) return { detail: sanitize(fields) };
    const { req, res, ...rest } = fields;
    const clean = sanitize(rest);
    if (!clean || typeof clean !== "object") return { detail: logFallback };
    const output = clean as Record<string, unknown>;
    if (req && typeof req === "object") {
      const request = req as { id?: number; method?: string };
      output.req = sanitize({ id: request.id, method: request.method });
    }
    if (res && typeof res === "object") output.res = sanitize({ statusCode: (res as {statusCode?: number}).statusCode });
    return output;
  } catch { return { detail: logFallback }; }
}

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  formatters: { log: logFields },
  hooks: {
    logMethod(args, method) {
      try {
        const first = args[0];
        if (first && typeof first === "object") {
          args[0] = first instanceof Error ? { err: sanitize(first) } : logFields(first as Record<string,unknown>);
        }
        const index = typeof first === "string" ? 0 : 1;
        if (typeof args[index] === "string") {
          // Format only sanitized arguments, then redact across placeholder boundaries.
          const values = sanitize(args.slice(index + 1));
          const message = Array.isArray(values) ? format(args[index], ...values) : logFallback;
          args.splice(index, args.length - index, safeText(message));
        } else if (args.length > index) {
          args.splice(index, args.length - index, logFallback);
        }
        method.apply(this, args);
      } catch {
        try { method.call(this, logFallback); } catch { /* no raw fallback */ }
      }
    },
  },
  ...(isProduction ? {} : { transport: {
    target: "pino-pretty", options: { colorize: true },
  } }),
});
