import { it, expect, vi, afterEach } from "vitest";
import { mkdtemp, writeFile, utimes, readdir, chmod } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Page } from "playwright";
import { PauseStore, pauseStore, PauseStorageError } from "./toomics-pause";
import { guardedLookup, forbiddenResponse } from "./monitor-listing";
import { CapturePages } from "./capture-pages";
import { safeText, sanitize, logFallback } from "../lib/sanitize";
import { logFields, logger } from "../lib/logger";
import { measureImageMonitorRound } from "./monitor-timing";

afterEach(() => { vi.restoreAllMocks(); });

it("preserves the 403 and records the storage failure separately", async () => {
  const err = forbiddenResponse(403)!;
  vi.spyOn(pauseStore, "save").mockRejectedValueOnce(new Error("disk"));
  const log = vi.spyOn(logger, "error").mockImplementation(() => {});
  await expect(guardedLookup({platform:"toomics",id:99,lastStatus:""}, async () => {throw err;})).rejects.toBe(err);
  expect(log).toHaveBeenCalledWith(expect.objectContaining({event:"pause_write_failed"}),expect.any(String));
});

it("fails closed before network when the probe fails and releases the lock", async () => {
  const work = {id:90,platform:"toomics",lastStatus:""};
  vi.spyOn(pauseStore,"preflight").mockRejectedValueOnce(new PauseStorageError());
  const op = vi.fn(async () => 7);
  await expect(guardedLookup(work,op)).rejects.toMatchObject({reason:"ignored"});
  expect(op).not.toHaveBeenCalled();
  expect(await guardedLookup(work,op)).toBe(7);
});

it("checks directory permissions, removes only expired scratch files and preserves concurrent maxima", async () => {
  const root = await mkdtemp(join(tmpdir(),"phase4-"));
  const store = new PauseStore(root);
  const old = join(root,"4.retry."+randomUUID());
  await writeFile(old,"temp");
  await utimes(old,0,0);
  await writeFile(join(root,"unrelated"),"keep");
  await store.preflight();
  expect(await readdir(root)).toEqual(["unrelated"]);
  const until = Date.now()+9000000;
  await Promise.all([0,30,70,20].map(n=>new PauseStore(root).save(4,until-n)));
  expect(await store.deadline(4)).toBe(until);
  await chmod(root,0o755);
  await expect(store.preflight()).rejects.toThrow(PauseStorageError);
});

it("survives hostile getters, cycles, invalid dates, special objects and repeated references", () => {
  const shared = {stage:"lookup", tokenCount:8,sessionDuration:50, sessionStatus:"expired"};
  const err = Object.assign(new Error("senha=FAKE status=403"),{code:"EIO",status:403});
  const obj = {a:shared,b:shared,err,invalid:new Date(NaN),map:new Map([["password","FAKE"]]),
    url:new URL("https://example.invalid/FAKE"),get broken():string {throw new Error("FAKE");}};
  expect(sanitize(obj)).toMatchObject({a:shared,b:shared,err:{code:"EIO",status:403},broken:logFallback});
  expect(JSON.stringify(sanitize(obj))).not.toContain("FAKE");
  expect(safeText(err.message)).toContain("status=403");
  const bad = new Proxy({}, {ownKeys(){throw new Error("FAKE");}});
  expect(logFields(bad)).toEqual({detail:logFallback});
  expect(()=>logger.warn(bad,"cookie=FAKE")).not.toThrow();
});

function fakePage(fail = false) {
  let closed = false;
  return Object.assign(new EventEmitter(),{isClosed:()=>closed,close:vi.fn(async()=>{
    if(fail) throw new Error("close failed");
    closed = true;
  })});
}

it("handles cancellation, late popups and a rejected close without closing unrelated pages", async () => {
  const abort = new AbortController();
  const pages = new CapturePages(abort.signal);
  const root=fakePage(), bad=fakePage(true), other=fakePage(), late=fakePage();
  pages.track(root as unknown as Page);
  root.emit("popup",bad);
  abort.abort();
  pages.track(late as unknown as Page);
  expect(await pages.dispose()).toBe(1);
  expect(root.isClosed() && late.isClosed()).toBe(true);
  expect(other.close).not.toHaveBeenCalled();
  expect(bad.close).toHaveBeenCalledTimes(2);
});

it("keeps all five result categories mutually exclusive", async () => {
  const result = await measureImageMonitorRound(async timing => {
    for (const reason of ["paused","busy","ignored"] as const) {
      const work = timing.startWork(1,reason);
      work.skip(reason); work.finish();
    }
    const failed = timing.startWork(2,"failed");
    failed.fail(new Error()); failed.finish();
    timing.startWork(3,"ok").finish();
    return timing.counts;
  },{log:{info(){}}});
  expect(result).toEqual({paused:1,busy:1,ignored:1,worksChecked:1,worksFailed:1});
});
