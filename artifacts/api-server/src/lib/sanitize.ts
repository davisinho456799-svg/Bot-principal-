const sensitive = /password|passwd|senha|secret|cookie|authorization|token|api[-_]?key|session|credential|webhook|private[-_]?key/i;
const header = /^(?:set[-_ ]?cookies?|cookies?|(?:proxy[-_ ]?)?authorization|x-api-key)$/i;
const hidden = "[REDACTED]";
export const logFallback = "[detalhe indisponível]";

export function safeText(value: string): string {
  if (typeof value !== "string") return logFallback;
  return value.replace(/\0/g, "")
    .replace(/\b(?:https?|postgres(?:ql)?):\/\/(?!\.(?:\s|$))[^\s"'<>]+/gi, "[url]")
    .replace(/\/(?:api\/)?(?:webhooks?|interactions?|sessions?|tokens?|reset-password)\/[^\s"'<>]+/gi, "[path]")
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+._/=-]+|\bBot\s+[\w-]{6,}\.[\w-]+\.[\w-]+|\b[\w-]{20,}\.[\w-]{6,}\.[\w-]{20,}\b/gi, hidden)
    // Playwright call logs may repeat field contents, including on the next line.
    .replace(/\b(?:(?:locator|elementhandle|page)\.fill\b|fill(?:ing)?(?:\s+with)?\s*["'(])[\s\S]*/gi, "fill [REDACTED]")
    .replace(/(?:\b(?:set[-_ ]?cookies?|cookies?|(?:proxy[-_ ]?)?authorization)|[\w.-]{0,64}(?:password|passwd|senha|secret|credential|session(?:id)?|token|api[-_]?key))["']?\s*[:=,][^\r\n]*/gi,
      line => hidden + (line.match(/\s+(?:status(?:Code)?|httpStatus|durationMs|elapsedMs)\s*[:=]\s*\d+\b/gi) ?? []).join(""))
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, hidden);
}

function operational(key: string, item: unknown) {
  if (/^(?:(?:applicable|secure|httpOnly|persistent|session)Cookies|tokenCount|cookieCount|sessionDuration(?:Ms)?)$/i.test(key))
    return item === null || (typeof item === "number" && Number.isSafeInteger(item) && item >= 0);
  if (/^(?:sessionStatus|authenticationSessionStatus)$/i.test(key))
    return typeof item === "string" && /^(?:active|inactive|expired|unknown|confirmed|rejected|failed|pending)$/i.test(item);
  return /^(?:reusedSession|browserSession|sessionActive)$/i.test(key) && typeof item === "boolean";
}

export function sanitize(input: unknown): unknown {
  const path = new WeakSet<object>();
  let remaining = 1024;
  function visit(value: unknown, depth = 0): unknown {
    if (--remaining < 0 || depth > 8) return hidden;
    if (typeof value === "string") return safeText(value);
    if (typeof value === "bigint") return String(value);
    if (typeof value === "function" || typeof value === "symbol") return hidden;
    if (!value || typeof value !== "object") return value;
    if (path.has(value)) return hidden;
    path.add(value);
    try {
      if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : "[invalid date]";
      if (value instanceof URL || value instanceof URLSearchParams || ArrayBuffer.isView(value) ||
          value instanceof ArrayBuffer || value instanceof Headers) return hidden;
      if (value instanceof Set) return visit([...value], depth + 1);
      if (value instanceof Map) return visit(Object.fromEntries(value), depth + 1);
      if (Array.isArray(value)) {
        const items = value.slice(0, 256);
        return items.map((item, i) =>
          i > 0 && typeof items[i-1] === "string" && header.test(items[i-1].trim())
            ? hidden : visit(item, depth + 1));
      }
      const field = Object.getOwnPropertyDescriptor(value, "name")?.value;
      const secretHeader = typeof field === "string" && header.test(field.trim());
      const keys = value instanceof Error
        ? ["name","message","stack","cause","code","errno","status","statusCode","httpStatus","stage","durationMs","authState","platform"]
        : Object.keys(value).slice(0, 256);
      const output: Record<string,unknown> = Object.create(null);
      for (const key of keys) {
        const label = value instanceof Error && key === "name" ? "type" : safeText(key);
        try {
          const property = Object.getOwnPropertyDescriptor(value, key);
          if (property && !("value" in property) && !(key === "stack" && value instanceof Error)) {
            output[label] = logFallback;
            continue;
          }
          const item = Reflect.get(value, key);
          if (item === undefined) continue;
          if (key === "response" && item && typeof item === "object") {
            const status = Object.getOwnPropertyDescriptor(item, "status")?.value;
            output[label] = Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : hidden;
            continue;
          }
          const redact = (secretHeader && key === "value") ||
            /^(?:rawHeaders|_header|requestBody|responseBody|postData|config|request|response)$/i.test(key) ||
            (sensitive.test(key) && !operational(key, item));
          output[label] = redact ? hidden : visit(item, depth + 1);
        } catch { output[label] = logFallback; }
      }
      return output;
    } catch { return logFallback; }
    finally { path.delete(value); }
  }
  try { return visit(input); } catch { return logFallback; }
}
