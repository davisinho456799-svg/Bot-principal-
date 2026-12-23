import { expect, it, vi } from "vitest";
import { chromium, type Response as BrowserResponse, type Route } from "playwright";
import { db } from "@workspace/db";
import { openBrowserListing } from "./browser-chapter-capture";
import { runTestNotification } from "./monitor-service";
import { authState, signedIn, trustedOrigin } from "./toomics-auth";
import { forbiddenResponse, guardedLookup, ListingPausedError } from "./monitor-listing";
import { countSessionCookies, traceLookup } from "./monitor-access-trace";

const launcher = vi.hoisted(() => vi.fn());
vi.mock("../lib/monitor-dependencies", async importOriginal => ({
  ...await importOriginal<typeof import("../lib/monitor-dependencies")>(),
  loadMonitorDependency: async () => ({ chromium: { launch: launcher } }),
}));

it("requires positive account evidence and distinguishes rejection", () => {
  const hidden = "campo-de-senha-oculto-sem-erro";
  expect(authState(hidden, false, false)).toBe("unknown");
  expect(authState(hidden, false, true)).toBe("confirmed");
  expect(authState(hidden, true, true)).toBe("unknown");
  expect(authState("mensagem-de-erro-detectada", false, false)).toBe("rejected");
  expect(authState("captcha-detectado", false, true)).toBe("manual_verification");
});

it("only accepts trusted HTTPS origins", () => {
  for (const url of ["http://www.toomics.com", "https://www.toomics.com.bad.invalid",
    "https://www.toomics.com:1234", "https://x@toomics.com", "about:blank"]) {
    expect(trustedOrigin(url)).toBe(false);
  }
  expect(trustedOrigin("https://global.toomics.com/por/login")).toBe(true);
});

it("respects saved pauses for Toomics only", async () => {
  const work = { id: 812, lastStatus: "Check failed: HTTP 403 |retry=" + (Date.now()+60000) };
  const run = vi.fn(async () => 1);
  await expect(guardedLookup({ ...work, platform: "toomics" }, run)).rejects.toBeInstanceOf(ListingPausedError);
  expect(run).not.toHaveBeenCalled();
  for (const platform of ["lezhin", "toptoon"]) expect(await guardedLookup({ ...work, platform }, run)).toBe(1);
});

it("honors Retry-After and rejects simultaneous lookups", async () => {
  const work = { id: 810, platform: "toomics", lastStatus: "" };
  const start = Date.now();
  expect(forbiddenResponse(403, "7200")!.retryAt).toBeGreaterThanOrEqual(start + 7200000);
  expect(forbiddenResponse(200)).toBeUndefined();
  await guardedLookup(work, async () => {
    await expect(guardedLookup(work, async () => 1)).rejects.toBeInstanceOf(ListingPausedError);
  });
});

it("stops manual lookup at the first simulated 403, skips HTML and preserves pause", async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH });
  const context = await browser.newContext({ offline: true });
  const url = "https://www.toomics.com/mock";
  const requests: string[] = [];
  const original = context.newPage.bind(context);
  const work = { id: 811, platform: "toomics", title: "mock", listingUrl: url, lastStatus: "" };
  const fetch = vi.fn();
  try {
    const cancel = new AbortController();
    const page = await original();
    await page.route("**/*", (route: Route) => route.fulfill({ contentType: "text/html", body: '<a href="/logout">Logout</a>' }));
    await page.goto(url);
    expect(await signedIn(page)).toBe(true);
    for (const [html, expected] of [
      ['<a href="/logout">Exit</a><input type="password">', false],
      ['<a href="/logout">Exit</a><input type="password" hidden>', true],
      ['<a href="https://other.invalid/logout">Exit</a>', false],
      ['<a href="https://example@www.toomics.com/logout">Exit</a>', false],
      ['<a hidden href="/logout">Exit</a>', false],
    ] as const) {
      await page.setContent(html);
      expect(await signedIn(page)).toBe(expected);
    }
    await context.addCookies([{ name: "sensitive", value: "secret", url, secure: true, httpOnly: true }]);
    const write = vi.fn();
    await traceLookup(work, write, () => countSessionCookies(context, url, "cookies_initial"));
    expect(write.mock.calls[0][0]).toMatchObject({ secureCookies: 1, httpOnlyCookies: 1, persistentCookies: 0 });
    expect(JSON.stringify(write.mock.calls)).not.toMatch(/sensitive|secret/);
    await page.close();
    const filled: string[] = [];
    vi.spyOn(context, "newPage").mockImplementation(async () => {
      const next = await original();
      if (work.id >= 818) next.on("console", message => {
        if (["email-filled", "password-filled"].includes(message.text())) filled.push(message.text());
      });
      if (work.id === 817) next.on("response", (response: BrowserResponse) => {
        if (response.status() === 403) cancel.abort();
      });
      const route = next.route.bind(next);
      vi.spyOn(next, "route").mockImplementation(async () => {
        await route("**/*", (request: Route) => {
          requests.push(request.request().url());
          if (work.id >= 818) {
            if (request.request().url() === url) return request.fulfill({ contentType: "text/html", body: "<main>Listing</main>" });
            if (!request.request().url().endsWith("/por/login")) return request.abort();
            const change = work.id === 818 ? "document.title='Attention Required! | Cloudflare'" :
              work.id === 819 ? "this.form.action='https://other.invalid/session'" : "";
            const target = work.id === 820 ? 'formtarget="_blank"' : "";
            return request.fulfill({ contentType: "text/html", body: `
              <form method="post" action="/session">
              <input id="user_id" type="email" oninput="console.log('email-filled');${change}">
              <input type="password" oninput="console.log('password-filled')">
              <button type="submit" ${target}>Login</button></form>` });
          }
          if (work.id === 815) {
            return request.fulfill({ contentType: "text/html", body: "<title>Attention Required! | Cloudflare</title>" });
          }
          if (work.id === 816 && request.request().url() === url) {
            return request.fulfill({ contentType: "text/html", body: "<main>Listing</main>" });
          }
          if (work.id === 816 && request.request().url().endsWith("/por/login")) {
            return request.fulfill({ contentType: "text/html", body: `
              <form method="post" action="/session" onsubmit="event.preventDefault();fetch('/telemetry',{method:'POST'});this.replaceWith('Incorrect password')">
                <input id="user_id" name="user_id" type="email">
                <input type="password" name="password">
                <button type="submit">Login</button>
              </form>` });
          }
          if (work.id === 813 && requests.length === 2) {
            return request.fulfill({ contentType: "text/html", body: "<main>Listing</main>" });
          }
          if (work.id === 814 && requests.length === 4) {
            return request.fulfill({ contentType: "text/html", body: "<main>Listing</main>" });
          }
          if (work.id === 814 && requests.length === 5) {
            return request.fulfill({ contentType: "text/html", body: `
              <form method="post" action="/mock-submit">
                <input id="user_id" name="user_id" type="email">
                <input type="password" name="password">
                <button type="submit">Login</button>
              </form>` });
          }
          return request.fulfill({ status: 403, contentType: "text/html", body: "Denied" });
        });
      });
      return next;
    });
    launcher.mockResolvedValue({ newContext: async () => context });
    vi.spyOn(db, "select").mockReturnValue({ from: () => ({
      limit: async () => [{ discordChannelId: "test" }], where: async () => [work],
    }) } as never);
    vi.stubEnv("TOOMICS_EMAIL", "test@example.invalid");
    vi.stubEnv("TOOMICS_PASSWORD", "mock");
    vi.stubGlobal("fetch", fetch);
    await expect(runTestNotification(undefined, work.id)).rejects.toMatchObject({ status: 403 });
    await expect(runTestNotification(undefined, work.id)).rejects.toBeInstanceOf(ListingPausedError);
    expect(requests).toEqual([url]);
    expect(fetch).not.toHaveBeenCalled();
    work.id = 813;
    await expect(runTestNotification(undefined, work.id)).rejects.toMatchObject({ status: 403 });
    expect(requests).toEqual([url, url, "https://global.toomics.com/por/login"]);
    expect(fetch).not.toHaveBeenCalled();
    work.id = 814;
    await expect(runTestNotification(undefined, work.id)).rejects.toMatchObject({ status: 403 });
    expect(requests.slice(3)).toEqual([url, "https://global.toomics.com/por/login",
      "https://global.toomics.com/mock-submit"]);
    expect(fetch).not.toHaveBeenCalled();
    work.id = 815;
    await expect(runTestNotification(undefined, work.id)).rejects.toMatchObject({ state: "manual_verification" });
    expect(requests.slice(6)).toEqual([url]);
    work.id = 816;
    await expect(runTestNotification(undefined, work.id)).rejects.toMatchObject({ state: "rejected" });
    expect(requests.slice(7)).toEqual([url, "https://global.toomics.com/por/login", "https://global.toomics.com/telemetry"]);
    expect(fetch).not.toHaveBeenCalled();
    work.id = 817;
    // Exercise the browser catch order itself, without the outer lookup guard.
    await expect(openBrowserListing(url, "toomics", true, cancel.signal)).rejects.toMatchObject({status:403});
    expect(cancel.signal.aborted).toBe(true);
    expect(context.pages()).toHaveLength(0);
    for (const id of [818, 819, 820]) {
      work.id = id;
      const before = requests.length;
      filled.length = 0;
      await expect(runTestNotification(undefined, id)).rejects.toMatchObject({
        state: id === 818 ? "manual_verification" : "unknown",
      });
      expect(filled).toEqual(id === 820 ? [] : ["email-filled"]);
      expect(requests.slice(before)).toEqual([url, "https://global.toomics.com/por/login"]);
      expect(context.pages()).toHaveLength(0);
      expect(fetch).not.toHaveBeenCalled();
    }
    work.id = 811;
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 3600001);
    expect(await guardedLookup(work, async () => "resumed")).toBe("resumed");
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await browser.close();
  }
}, 75000);
