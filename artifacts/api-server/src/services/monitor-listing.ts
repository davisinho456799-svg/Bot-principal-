import { logger } from "../lib/logger";
import { pauseStore, PauseStorageError } from "./toomics-pause";
export const pendingLinkStatus = "Link atualizado — diferença de capítulos pendente";

export class ListingHttpError extends Error {
  status: number;
  retryAt: number;

  constructor(platform: string, response: Response, now = Date.now()) {
    const status = response.status;
    const reason = status === 403 ? "acesso recusado" :
      status === 404 ? "página não encontrada, confira o link" :
      status === 429 ? "limite de requisições" : "falha ao consultar a página";
    super(`${platform} HTTP ${status} — ${reason}`);
    this.name = "ListingHttpError";
    this.status = status;
    const value = response.headers.get("retry-after")?.trim() ?? "";
    const until = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
    const minimum = status === 403 || status === 404 ? 3600000 : 60000;
    this.retryAt = Math.max(now + minimum, Number.isFinite(until) ? until : 0);
  }
}

export async function fetchPageHtml(url: string, platform: string, observe?: (response: Response) => void): Promise<string> {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "ChapterMonitor/1.0 (+public-thumbnail-monitor)",
      Accept: "text/html,application/xhtml+xml",
    },
    signal: AbortSignal.timeout(10_000),
  });
  observe?.(response);
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new ListingHttpError(platform, response);
  }
  return response.text();
}

// Only a successful listing can move the chapter release cutoff.
export function failedCheck(error: unknown, previousStatus = "", updatedAt = new Date()) {
  const lastStatus = previousStatus.startsWith(pendingLinkStatus) ? previousStatus :
    error instanceof ListingHttpError ? `Check failed: ${error.message} |retry=${error.retryAt}` :
    "Check failed";
  return { lastStatus, updatedAt };
}

export function waitingForRetry(status: string, now = Date.now()) {
  const match = /^Check failed: .*\|retry=(\d+)$/.exec(status);
  return !!match && Number(match[1]) > now;
}

// Manual previews must not write to release history or change the automatic schedule.
export class ListingPausedError extends Error {
  readonly reason: "paused" | "busy" | "ignored";
  constructor(reason: "paused" | "busy" | "ignored" = "paused", external = false) {
    super(external ? "Consulta local pausada enquanto o monitor externo está selecionado" : reason === "busy" ? "Consulta em andamento" : reason === "ignored" ?
      "Consulta ignorada por indisponibilidade do armazenamento" : "Consulta em pausa após falha anterior");
    this.reason = reason;
  }
}

type LookupWork = { id: number; platform: string; lastStatus: string };
let occupied = false;

// A response may arrive while the caller is cancelling, capturing or closing.
// Start persistence at observation time and drain it before releasing the lock.
export class LookupLease {
  private pending: Promise<void> = Promise.resolve();
  private deadline = 0;
  private refusal?: ListingHttpError;
  private readonly workId: number;
  constructor(workId: number) { this.workId = workId; }

  observe = (error: ListingHttpError) => {
    if (error.status === 403) this.refusal ??= error;
    if (error.retryAt <= this.deadline) return;
    this.deadline = error.retryAt;
    const write = pauseStore.save(this.workId, error.retryAt).catch(() => {
      logger.error({ workId: this.workId, event: "pause_write_failed", status: error.status },
        "Pausa conservada somente em memória");
    });
    this.pending = Promise.all([this.pending, write]).then(() => undefined);
  };

  get denial() { return this.refusal; }
  check() { if (this.refusal) throw this.refusal; }
  async fail(error: unknown) {
    if (error instanceof ListingHttpError) this.observe(error);
    await this.pending;
  }
  async release() {
    try { await this.pending; } finally { occupied = false; }
  }
}

export async function acquireLookup(work: LookupWork) {
  const mode = process.env.TOOMICS_ARTIFACT_MODE;
  if (work.platform === "toomics" && work.id === 1 && (mode === "preview" || mode === "deliver")) {
    throw new ListingPausedError("paused", true);
  }
  return acquireLease(work);
}

async function acquireLease(work: LookupWork) {
  if (work.platform !== "toomics") return;
  if (occupied) throw new ListingPausedError("busy");
  if (waitingForRetry(work.lastStatus)) throw new ListingPausedError();
  occupied = true;
  try {
    await pauseStore.preflight();
    if (await pauseStore.deadline(work.id) > Date.now()) throw new ListingPausedError();
    return new LookupLease(work.id);
  } catch (error) {
    occupied = false;
    if (error instanceof PauseStorageError) {
      logger.error({ workId: work.id, event: "pause_storage_unavailable" }, error.message);
      throw new ListingPausedError("ignored");
    }
    throw error;
  }
}

export async function guardedLookup<T>(work: LookupWork, run: (lease?: LookupLease) => Promise<T>): Promise<T> {
  if (work.platform !== "toomics") return run();
  return withLease(await acquireLookup(work), run);
}

// Only the signed result consumer may use this path. Retain the same lock and HTTP pauses.
export async function guardedArtifactLookup<T>(work: LookupWork, run: (lease?: LookupLease) => Promise<T>): Promise<T> {
  if (work.platform !== "toomics" || work.id !== 1) throw new ListingPausedError();
  return withLease(await acquireLease(work), run);
}

async function withLease<T>(lease: LookupLease | undefined, run: (lease?: LookupLease) => Promise<T>): Promise<T> {
  try {
    const result = await run(lease);
    lease?.check();
    return result;
  } catch (error) {
    await lease?.fail(error);
    lease?.check();
    throw error;
  } finally {
    await lease?.release();
  }
}

export function forbiddenResponse(status: number, retryAfter?: string) {
  if (status !== 403) return;
  return new ListingHttpError("toomics", new Response(null, {
    status, headers: retryAfter ? { "retry-after": retryAfter } : {},
  }));
}
