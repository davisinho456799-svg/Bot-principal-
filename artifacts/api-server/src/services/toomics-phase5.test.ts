import { afterEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import type { BrowserContext, Page } from "playwright";
import { logFields, logger } from "../lib/logger";
import { safeText, sanitize } from "../lib/sanitize";
import { CapturePages, recoverPages } from "./capture-pages";
import { forbiddenResponse, guardedLookup, ListingPausedError } from "./monitor-listing";
import { pauseStore } from "./toomics-pause";

afterEach(() => { vi.restoreAllMocks(); });

it.each(["setCookie", "set_cookie", "Set-Cookie", "COOKIE", "Proxy-Authorization", "Authorization"])(
  "filters %s in text, arrays, HTTP headers and error causes", name => {
    const field = name + "=FAKE; session=FAKE status=403 durationMs=73; other=FAKE";
    expect(safeText(field)).toBe("[REDACTED] status=403 durationMs=73");
    const fields = logFields({
      headers: [[name, "FAKE"], ["type", "json"]], nested: [{ name, value:"FAKE" }],
      rawHeaders: [name, "FAKE"], err: new Error("request failed", {cause: new Error(field)}),
      response: {status:403,data:"FAKE"}, request: {body:"FAKE"}, [name]: "FAKE",
    });
    expect(fields.response).toEqual({status:403});
    expect(JSON.stringify(logFields([name, "FAKE"] as unknown as Record<string, unknown>))).not.toContain("FAKE");
    expect(JSON.stringify(fields)).not.toContain("FAKE");
    expect(JSON.stringify(fields)).toContain("json");
  });

it("preserves operational fields without Playwright call logs", () => {
  expect(safeText("Bot iniciado")).toBe("Bot iniciado");
  for (const message of ['locator.fill: filling "FAKE"', 'elementHandle.fill: timeout\n - fill("FAKE")',
    '  - filling with "FAKE"', 'Authorization: Bot FAKE', 'Bearer FAKE']) {
    const details = {status:403, durationMs:72, platform:"toomics", stage:"login", authState:"rejected"};
    const result = sanitize(Object.assign(new Error(message), details));
    expect(result).toMatchObject({...details, type:"Error"});
    expect(JSON.stringify(result)).not.toContain("FAKE");
  }
});

function page(context: BrowserContext, failures = 0) {
  let closed = false;
  const target = Object.assign(new EventEmitter(), {
    context: () => context, isClosed: () => closed,
    close: vi.fn(async () => {
      if (failures-- > 0) throw new Error("simulated close failure");
      closed = true;
      target.emit("close");
    }),
  });
  return target as unknown as Page;
}

it("recovers only the orphan in a shared Lezhin/Toptoon context under concurrent reuse", async () => {
  const shared = {} as BrowserContext;
  const lezhin = new CapturePages(), toptoon = new CapturePages();
  const root = lezhin.track(page(shared, 2));
  const sibling = toptoon.track(page(shared));
  expect(await lezhin.dispose()).toBe(1);
  expect(root.isClosed()).toBe(false);
  expect(await recoverPages({} as BrowserContext)).toBe(0);
  expect(await Promise.all([recoverPages(shared), recoverPages(shared)])).toEqual([0,0]);
  expect(root.close).toHaveBeenCalledTimes(3);
  expect(sibling.close).not.toHaveBeenCalled();
  expect(await toptoon.dispose()).toBe(0);
});

it.each(["before", "simultaneous", "cancel-only", "capture", "disk"] as const)(
  "drains observed refusals and releases owned pages on %s", async scenario => {
    const work = {id: 5100 + ["before","simultaneous","cancel-only","capture","disk"].indexOf(scenario),
      platform:"toomics",lastStatus:""};
    const controller = new AbortController();
    const pages = new CapturePages(controller.signal);
    const context = {} as BrowserContext;
    const root = pages.track(page(context)), popup = page(context);
    (root as unknown as EventEmitter).emit("popup", popup);
    const denied = forbiddenResponse(403,"7200")!;
    if (scenario === "disk") {
      vi.spyOn(logger,"error").mockImplementation(() => {});
    }
    const operation = guardedLookup(work, async lease => {
      try {
        if (scenario === "disk") vi.spyOn(pauseStore,"deadline").mockRejectedValueOnce(new Error("disk"));
        if (scenario === "simultaneous") controller.abort();
        if (scenario !== "cancel-only") lease!.observe(denied);
        if (scenario === "before") await Promise.resolve();
        if (scenario === "capture") throw new Error("screenshot failed");
        controller.abort();
        controller.signal.throwIfAborted();
      } finally { await pages.dispose(); }
    });
    if (scenario === "cancel-only") {
      await expect(operation).rejects.toMatchObject({name:"AbortError"});
      await expect(guardedLookup(work,async () => true)).resolves.toBe(true);
    } else {
      await expect(operation).rejects.toBe(denied);
      expect(await pauseStore.deadline(work.id)).toBe(denied.retryAt);
      await expect(guardedLookup(work,async () => true)).rejects.toBeInstanceOf(ListingPausedError);
      if (scenario === "disk") expect(logger.error).toHaveBeenCalledOnce();
    }
    expect(root.isClosed() && popup.isClosed()).toBe(true);
  });

it("bounds a hung close and retries without closing a sibling", async () => {
  vi.useFakeTimers();
  try {
    const context = {} as BrowserContext;
    const pages = new CapturePages();
    const stuck = pages.track(page(context)), sibling = page(context);
    vi.mocked(stuck.close).mockImplementationOnce(() => new Promise<void>(() => {}));
    const done = pages.dispose();
    await vi.advanceTimersByTimeAsync(2001);
    expect(await done).toBe(0);
    expect(stuck.close).toHaveBeenCalledTimes(2);
    expect(sibling.isClosed()).toBe(false);
  } finally { vi.useRealTimers(); }
});
