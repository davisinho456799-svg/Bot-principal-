import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { BrowserContext, Page } from "playwright";

type Fields = Record<string, number | string | boolean | null>;
const traces = new AsyncLocalStorage<(stage: string, fields: Fields) => void>();

// One trace per lookup, even when more than one page uses the same context.
export function traceLookup<T>(work: { id: number; platform: string }, write: (event: Fields) => void, run: () => T): T {
  if (work.platform !== "toomics") return run();
  const lookupId = randomUUID();
  const start = performance.now();
  return traces.run((stage, fields) => {
    try {
      write({ event: "monitor_access", lookupId, workId: work.id, platform: work.platform,
        stage, elapsedMs: Math.round(performance.now() - start), ...fields });
    } catch { /* Logging must not interrupt the listing. */ }
  }, run);
}

export function traceAccess(stage: string, fields: Fields) {
  traces.getStore()?.(stage, fields);
}

export function failureKind(error: unknown) {
  const text = error instanceof Error ? error.message : "";
  if (/executable doesn't exist|enoent/i.test(text)) return "missing_executable";
  if (/eacces|permission denied/i.test(text)) return "permission";
  if (/target .*closed|page crashed|browser has been closed/i.test(text)) return "browser_closed";
  if (/timeout|timed out/i.test(text) || (error instanceof Error && error.name === "TimeoutError")) return "timeout";
  if (/net::err_|econn|enotfound|fetch failed/i.test(text)) return "network";
  return "unknown";
}

export function httpEvidence(status: number, challenge: boolean, rayPresent: boolean) {
  // A Ray ID alone only indicates that the request passed through Cloudflare.
  const evidence = challenge ? "cloudflare_challenge" : status === 401 ? "authentication_required"
    : status === 403 ? "forbidden_unknown_cause" : status === 429 ? "rate_limited"
    : status >= 400 ? "http_error" : "response";
  return { status, challenge, rayPresent, evidence };
}

export function observeDocuments(page: Page, getStage: () => string) {
  // Playwright events may arrive outside the caller's async context.
  const emit = traces.getStore();
  if (!emit) return;
  page.on("response", response => {
    try {
      const req = response.request();
      const stage = getStage();
      const document = req.isNavigationRequest() && req.frame() === page.mainFrame();
      const loginRequest = stage === "login_document" && ["fetch", "xhr"].includes(req.resourceType())
        && req.method() === "POST" && new URL(req.url()).origin === new URL(page.url()).origin;
      if (!document && !loginRequest) return;
      const headers = response.headers();
      emit(document ? stage : "login_page_post", { ...httpEvidence(response.status(), headers["cf-mitigated"] === "challenge",
        Boolean(headers["cf-ray"])), redirected: Boolean(req.redirectedFrom()) });
    } catch { /* A detached frame can disappear during navigation. */ }
  });
}

export async function countSessionCookies(context: BrowserContext, url: string, stage: string) {
  if (!traces.getStore()) return;
  try {
    const cookies = await context.cookies(url);
    traceAccess(stage, { applicableCookies: cookies.length,
      secureCookies: cookies.filter(c => c.secure).length,
      httpOnlyCookies: cookies.filter(c => c.httpOnly).length,
      persistentCookies: cookies.filter(c => c.expires > 0).length,
      sessionCookies: cookies.filter(c => c.expires === -1).length });
  } catch { traceAccess(stage, { applicableCookies: null }); }
}
