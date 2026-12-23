import { it, expect, vi } from "vitest";
import { mkdtemp, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PauseStore } from "./toomics-pause";
import { failedCheck, forbiddenResponse, guardedLookup, ListingPausedError, pendingLinkStatus } from "./monitor-listing";
import { authLabels, requireSession, AuthenticationStopped, type AuthState } from "./toomics-auth";
import { safeAuthenticationStatus } from "./monitor-diagnostic";
import { sanitize, safeText } from "../lib/sanitize";

const work = { id: 476, platform: "toomics", lastStatus: pendingLinkStatus };

it("reloads a pause independently of a pending link and never shortens Retry-After", async () => {
  const path = await mkdtemp(join(tmpdir(), "pause-restart-"));
  const until = Math.ceil(Date.now()/1000)*1000 + 7200000;
  const error = forbiddenResponse(403, new Date(until).toUTCString())!;
  expect(failedCheck(error, work.lastStatus).lastStatus).toBe(pendingLinkStatus);
  await new PauseStore(path).save(work.id, error.retryAt);
  const restarted = new PauseStore(path);
  await restarted.save(work.id, Date.now()+3600000);
  expect(await new PauseStore(path).deadline(work.id)).toBe(until);
  expect(await readFile(join(path, "476.retry"), "utf8")).toBe(String(until));
  await writeFile(join(path, "476.retry"), "bad");
  await expect(restarted.deadline(work.id)).rejects.toThrow("ilegível");
});

it("retains a manual denial for a subsequent automatic operation", async () => {
  await expect(guardedLookup(work, async () => { throw forbiddenResponse(403); })).rejects.toMatchObject({status:403});
  const lookup = vi.fn();
  await expect(guardedLookup(work, lookup)).rejects.toThrow(ListingPausedError);
  expect(lookup).not.toHaveBeenCalled();
});

it("serializes different Toomics works until cleanup and releases after capture failure", async () => {
  const a = { ...work, id: 477 }, b = { ...work, id: 478 };
  const other = vi.fn(async () => true);
  await expect(guardedLookup(a, async () => {
    try {
      await expect(guardedLookup(b, other)).rejects.toThrow(ListingPausedError);
      expect(await guardedLookup({ ...b, platform: "lezhin" }, other)).toBe(true);
      throw new Error("capture failed");
    } finally {
      await expect(guardedLookup(b, other)).rejects.toThrow(ListingPausedError);
    }
  })).rejects.toThrow("capture failed");
  expect(await guardedLookup(b, other)).toBe(true);
});

it.each(Object.keys(authLabels) as AuthState[])("enforces and displays %s", state => {
  expect(safeAuthenticationStatus("other", state)).toBe(authLabels[state]);
  expect(safeAuthenticationStatus(authLabels[state])).toBe(authLabels[state]);
  if (state === "confirmed") expect(() => requireSession(state)).not.toThrow();
  else expect(() => requireSession(state)).toThrow(AuthenticationStopped);
});

it("sanitizes nested data, stack, cause and circular references", () => {
  const error = new Error("password=FAKE_PASS", { cause: new Error("Cookie: id=FAKE_COOKIE; next=FAKE_MORE") });
  error.stack = "https://example.invalid/FAKE_PATH?token=FAKE_QUERY\nAuthorization: Bearer FAKE_BEARER";
  const row: Record<string,unknown> = { err: error, nested: [{ accessToken: "FAKE_ACCESS", sessionId: "FAKE_ID" }] };
  row.loop = row;
  expect(sanitize({sessionCookies: 2, httpOnlyCookies: 1})).toEqual({sessionCookies: 2, httpOnlyCookies: 1});
  expect(JSON.stringify(sanitize(row))).not.toContain("FAKE");
  expect(safeText('{"password":"FAKE"}')).not.toContain("FAKE");
});

it("recovers the saved deadline in a fresh Node process", async () => {
  const { execFileSync } = await import("node:child_process");
  const directory = await mkdtemp(join(tmpdir(), "pause-child-"));
  const until = Date.now() + 7200000;
  await new PauseStore(directory).save(125, until);
  const moduleUrl = new URL("./toomics-pause.ts", import.meta.url).href;
  const output = execFileSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e",
    `import { pauseStore } from "${moduleUrl}"; console.log(await pauseStore.deadline(125));`],
    {env: {TOOMICS_PAUSE_DIR: directory}, encoding: "utf8"});
  expect(Number(output)).toBe(until);
});
