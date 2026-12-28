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
