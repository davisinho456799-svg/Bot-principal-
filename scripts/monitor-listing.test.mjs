import { test } from "node:test";
import assert from "node:assert/strict";
import { failedCheck, fetchPageHtml, ListingHttpError, pendingLinkStatus, waitingForRetry } from "../artifacts/api-server/src/services/monitor-listing.ts";

for (const status of [403, 404, 429, 503]) {
  test(`HTTP ${status} preserves the last successful check`, async t => {
    const request = t.mock.method(globalThis, "fetch", async () => new Response("", { status }));
    await assert.rejects(fetchPageHtml("https://example.invalid", "toomics"), error => {
      assert.ok(error instanceof ListingHttpError);
      assert.equal(error.status, status);
      const patch = failedCheck(error, "ok");
      assert.ok(!("lastCheckedAt" in patch));
      assert.ok(waitingForRetry(patch.lastStatus, error.retryAt - 1));
      assert.ok(!waitingForRetry(patch.lastStatus, error.retryAt));
      return true;
    });
    assert.equal(request.mock.callCount(), 1);
  });
}

test("Retry-After accepts seconds and HTTP dates", () => {
  for (const value of ["7200", new Date(7200000).toUTCString()]) {
    const response = new Response(null, { status: 429, headers: { "Retry-After": value } });
    assert.equal(new ListingHttpError("toomics", response, 0).retryAt, 7200000);
  }
});

test("network failure retains pending link comparison and previous cutoff", () => {
  const lastStatus = pendingLinkStatus + "|previous=old";
  const updatedAt = new Date();
  assert.deepEqual(failedCheck(new Error("timeout"), lastStatus, updatedAt), { lastStatus, updatedAt });
});

test("a successful response yields the document", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response("<main/>"));
  assert.equal(await fetchPageHtml("https://example.invalid", "lezhin"), "<main/>");
});
