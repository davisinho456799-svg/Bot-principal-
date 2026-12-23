import type { BrowserContext, Page } from "playwright";

// A failed close stays associated with its original context until recovery.
// Never sweep context.pages(): another platform may be working there.
const orphans = new WeakMap<BrowserContext, Set<Page>>();
const closing = new WeakMap<Page, Promise<void>>();

function closePage(page: Page) {
  const existing = closing.get(page);
  if (existing) return existing;
  const task = (async () => {
    for (let attempt = 0; attempt < 2 && !page.isClosed(); attempt++) {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          page.close(),
          new Promise<void>(resolve => { timeout = setTimeout(resolve, 2000); }),
        ]);
      } catch { /* verify isClosed after rejection */ }
      finally { clearTimeout(timeout); }
    }
  })().finally(() => closing.delete(page));
  closing.set(page, task);
  return task;
}

export async function recoverPages(context: BrowserContext) {
  const pending = orphans.get(context);
  if (!pending) return 0;
  await Promise.all([...pending].map(async page => {
    await closePage(page);
    if (page.isClosed()) pending.delete(page);
  }));
  return pending.size;
}

export class CapturePages {
  private readonly owned = new Set<Page>();
  private stopped = false;
  private abortTimer?: ReturnType<typeof setTimeout>;
  private readonly signal?: AbortSignal;
  constructor(signal?: AbortSignal) {
    this.signal = signal;
    signal?.addEventListener("abort", this.abort, { once: true });
    if (signal?.aborted) this.abort();
  }
  readonly track = (page: Page) => {
    if (!this.owned.has(page)) {
      this.owned.add(page);
      page.on("popup", this.track);
    }
    if (this.stopped) void this.closeOne(page);
    return page;
  };
  private readonly abort = () => {
    this.stopped = true;
    // Closing from a response callback can race Chromium's navigation commit.
    // Let the normal finally dispose first, interrupt stuck operations shortly after.
    this.abortTimer = setTimeout(() => {
      for (const page of this.owned) void this.closeOne(page);
    }, 200);
  };
  private async closeOne(page: Page) {
    await closePage(page);
    if (page.isClosed()) {
      page.off("popup", this.track);
      this.owned.delete(page);
      return;
    }
    // Keep the popup listener until the page is actually closed.
    const context = page.context?.();
    if (context) {
      let pending = orphans.get(context);
      if (!pending) orphans.set(context, pending = new Set());
      if (!pending.has(page)) {
        pending.add(page);
        page.once("close", () => {
          pending.delete(page);
          page.off("popup", this.track);
          this.owned.delete(page);
        });
      }
    }
  }
  async dispose() {
    this.signal?.removeEventListener("abort", this.abort);
    clearTimeout(this.abortTimer);
    this.stopped = true;
    const attempted = new Set<Page>();
    while (true) {
      const next = [...this.owned].filter(page => !attempted.has(page));
      if (!next.length) break;
      for (const page of next) attempted.add(page);
      await Promise.all(next.map(page => this.closeOne(page)));
    }
    return this.owned.size;
  }
}
