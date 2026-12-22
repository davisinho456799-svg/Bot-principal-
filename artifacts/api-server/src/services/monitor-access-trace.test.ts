import { describeLoginResult } from "./browser-chapter-capture";
import { expect, it, vi } from "vitest";
import { chromium, type BrowserContext } from "playwright";
import { countSessionCookies, failureKind, httpEvidence, observeDocuments, traceAccess, traceLookup } from "./monitor-access-trace";
import { fetchPageHtml } from "./monitor-listing";

const work = { id: 1, platform: "toomics" };
it("does not infer IP blocks or invalid credentials from status or a Ray ID", () => {
  expect(httpEvidence(403, false, true).evidence).toBe("forbidden_unknown_cause");
  expect(httpEvidence(403, true, true).evidence).toBe("cloudflare_challenge");
  expect(httpEvidence(401, false, false).evidence).toBe("authentication_required");
  expect(httpEvidence(429, false, false).evidence).toBe("rate_limited");
  expect(failureKind(new Error("Executable doesn't exist at /private/path"))).toBe("missing_executable");
  expect(failureKind(new Error("Target page, context or browser has been closed"))).toBe("browser_closed");
});

it("isolates concurrent lookups and does not log unrelated platforms", async () => {
  const write = vi.fn();
  await Promise.all(["toomics", "toomics", "lezhin"].map((platform, id) =>
    traceLookup({ id, platform }, write, async () => {
      await Promise.resolve();
      traceAccess("test", { id });
    })));
  expect(write).toHaveBeenCalledTimes(2);
  expect(new Set(write.mock.calls.map(([row]) => row.lookupId)).size).toBe(2);
  for (const [row] of write.mock.calls) expect(row.workId).toBe(row.id);
});

it("does not interrupt a lookup when a cookie count or the logger fails", async () => {
  const writer = vi.fn(() => { throw new Error("logger unavailable"); });
  await traceLookup(work, writer, () => countSessionCookies({
    cookies: async () => { throw new Error("closed"); },
  } as unknown as BrowserContext, "https://fixture.invalid", "initial"));
  expect(writer).toHaveBeenCalledOnce();
});

it("records browser stages and cookie counts separately from a denied Node response", async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH });
  const write = vi.fn();
  const origin = "https://fixture.invalid";
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    await page.route("**/*", route => route.fulfill({
      status: 403, headers: { "cf-mitigated": "challenge", "cf-ray": "private-ray", "content-type": "text/html" },
      body: "<title>Attention Required! | Cloudflare</title>private-body",
    }));
    await traceLookup(work, write, async () => {
      let stage = "listing_initial";
      observeDocuments(page, () => stage);
      await page.goto(origin + "?token=private-url");
      await context.addCookies([{ name: "private-name", value: "private-cookie", url: origin }]);
      await countSessionCookies(context, origin, "cookies_after_login");
      stage = "listing_after_login";
      await page.goto(origin + "/again");
      vi.stubGlobal("fetch", vi.fn(async (_url, options) => {
        expect(new Headers(options.headers).has("cookie")).toBe(false);
        return new Response(null, { status: 403 });
      }));
      await expect(fetchPageHtml(origin, "toomics", response =>
        traceAccess("html_fetch", httpEvidence(response.status, false, false)))).rejects.toMatchObject({ status: 403 });
    });
    const events = write.mock.calls.map(([row]) => row);
    expect(events.map(e => e.stage)).toEqual(["listing_initial", "cookies_after_login", "listing_after_login", "html_fetch"]);
    expect(events[0]).toMatchObject({ status: 403, evidence: "cloudflare_challenge" });
    expect(events[1]).toMatchObject({ applicableCookies: 1, sessionCookies: 1 });
    expect(events[3].evidence).toBe("forbidden_unknown_cause");
    expect(JSON.stringify(events)).not.toContain("private-");
    expect(new Set(events.map(e => e.lookupId)).size).toBe(1);
  } finally {
    vi.unstubAllGlobals();
    await browser.close();
  }
});

it("does not infer login success from a hidden form or ignored click failure", () => {
  expect(describeLoginResult("campo-de-senha-oculto-sem-erro", false)).toBe("login não confirmado");
  expect(describeLoginResult("campo-de-senha-oculto-sem-erro", true)).toBe("envio do login não confirmado");
  expect(describeLoginResult("captcha-detectado", false)).toBe("verificação manual detectada");
});
