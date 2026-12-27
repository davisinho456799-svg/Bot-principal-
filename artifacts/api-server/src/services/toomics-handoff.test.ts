import { afterEach, expect, it, vi } from "vitest";
import { acquireLookup, guardedLookup, guardedArtifactLookup, ListingPausedError } from "./monitor-listing";
const store = vi.hoisted(() => ({ preflight: vi.fn(), deadline: vi.fn(async () => 0) }));
vi.mock("./toomics-pause", () => ({pauseStore: store, PauseStorageError: class extends Error {}}));
const work = { platform:"toomics", id:1, lastStatus:"ok" };
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
it.each(["preview","deliver"])("isolates local and signed routes in %s", async mode => {
  vi.stubEnv("TOOMICS_ARTIFACT_MODE",mode);
  const open = vi.fn(async () => "opened");
  await expect(acquireLookup(work)).rejects.toMatchObject({reason:"paused"});
  await expect(guardedLookup(work,open)).rejects.toBeInstanceOf(ListingPausedError);
  expect(store.preflight).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  await expect(guardedArtifactLookup(work,async () => {
    await expect(guardedArtifactLookup(work,open)).rejects.toMatchObject({reason:"busy"});
    throw Error("simulated");
  })).rejects.toThrow("simulated");
  store.deadline.mockResolvedValueOnce(Date.now()+86400000);
  await expect(guardedArtifactLookup(work,open)).rejects.toMatchObject({reason:"paused"});
  expect(open).not.toHaveBeenCalled();
  expect(await guardedArtifactLookup(work,open)).toBe("opened");
  for (const other of [{...work,id:2},{...work,platform:"toptoon"},{...work,platform:"lezhin"}]) {
    await expect(guardedArtifactLookup(other,open)).rejects.toBeInstanceOf(ListingPausedError);
    expect(await guardedLookup(other,open)).toBe("opened");
  }
});
it("retains local checks when external mode is off",async()=>{
  vi.stubEnv("TOOMICS_ARTIFACT_MODE","off");
  expect(await guardedLookup(work,async()=>"local")).toBe("local");
});
