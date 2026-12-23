import { safeText } from "../lib/sanitize";
import { authLabels, AuthenticationStopped, type AuthState } from "./toomics-auth";
import { acquireLookup, ListingHttpError, ListingPausedError } from "./monitor-listing";
import { traceLookup } from "./monitor-access-trace";
import { db } from "@workspace/db";
import { monitorConfigTable } from "@workspace/db/schema";
import { logger } from "../lib/logger";
import {
  openBrowserListing,
  type BrowserListingSession,
  type ToomicsLoginAttemptDiagnostic,
} from "./browser-chapter-capture";
import type { MonitorPlatform } from "./parsers/index";
import { getActiveNumberedMonitorWorks } from "./monitor-work-list";
import { getMonitorIntervalMinutes } from "./monitor-interval";
import { getMonitorDelayMs } from "./monitor-schedule";
import { monitorExecution, MonitorUnavailableError } from "./monitor-execution";
import { randomUUID } from "node:crypto";

const MINIMUM_FREE_WINDOW_MS = 10 * 60_000;
const MAX_DIAGNOSTIC_MS = 6 * 60_000;

export type WorkDiagnostic = {
  workId: number; number: number; title: string;
  status: "paused" | "busy" | "ignored" | "completed" | "empty" | "failed" | "interrupted";
  durationMs: number; lookupMs: number; captureMs: number; cleanupMs: number;
  authState?: AuthState;
  chaptersFound: number; imageCaptured: boolean;
  browser?: {
    page: string;
    title: string;
    bodyTextLength: number;
    visibleImageCount: number;
    signals: string[];
    authentication: string;
    authenticationFailureStage?: string;
    authenticationAttempts?: ToomicsLoginAttemptDiagnostic[];
  };
  issue?: { stage: "listing" | "capture" | "cleanup"; reason: string };
};

function safeDiagnosticError(error: unknown): string {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const safe = safeText(raw)
    .replace(/\bpostgres(?:ql)?:\/\/[^\s"'<>]+/gi, "[database-url]")
    .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, "[url]")
    .replace(/\b(?:bearer|bot)\s+[A-Za-z0-9._-]{8,}/gi, "[redacted-credential]")
    .replace(/\b(authorization|access[-_ ]?token|refresh[-_ ]?token|token|api[-_ ]?(?:key|token)|password|secret|cookie)\s*[:=]\s*[^\s&,;]+/gi, "$1=[redacted]")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/@(everyone|here)\b/gi, "@\u200b$1")
    .trim()
    .slice(0, 180);
  return safe || "Falha sem detalhe.";
}

export function safeAuthenticationStatus(value: string, state?: AuthState): string {
  if (state) return authLabels[state];
  if (Object.values(authLabels).includes(value)) return value;
  const knownStatuses = new Set([
    "nÃ£o aplicÃ¡vel",
    "credenciais nÃ£o configuradas",
    "formulÃ¡rio de login nÃ£o encontrado",
    "botÃ£o de login nÃ£o encontrado",
    "captcha ou verificaÃ§Ã£o manual necessÃ¡ria",
    "login rejeitado",
    "não aplicável", "credenciais não configuradas", "formulário de login não encontrado",
    "botão de login não encontrado", "verificação manual detectada", "envio do login não confirmado",
    "mensagem de erro no login", "formulário ainda visível", "login não confirmado",
  ]);
  if (knownStatuses.has(value)) return value;
  if (value.startsWith("erro no login")) {
    const rawDetail = value.slice("erro no login".length);
    const detail = rawDetail.toLowerCase();
    const errorName = rawDetail.match(/^\s*\(?\s*\[([a-z][a-z0-9]{0,39})\]/i)?.[1];
    if (/page crashed|browser crashed|browser has crashed/.test(detail)) {
      return "erro tÃ©cnico no login (navegador travou)";
    }
    if (/target page.*closed|page has been closed|context.*closed|browser has been closed/.test(detail)) {
      return "erro tÃ©cnico no login (pÃ¡gina fechada)";
    }
    if (/timeout|timed out|exceeded/.test(detail)) {
      return "erro tÃ©cnico no login (tempo esgotado)";
    }
    if (/net::err_|enotfound|econn|network|socket/.test(detail)) {
      return "erro tÃ©cnico no login (falha de rede)";
    }
    if (/execution context was destroyed|frame.*detached|navigation interrupted/.test(detail)) {
      return "erro tÃ©cnico no login (navegaÃ§Ã£o interrompida)";
    }
    if (/locator|selector|fill|click|editable|pointer events/.test(detail)) {
      return "erro tÃ©cnico no login (campo ou botÃ£o)";
    }
    if (errorName === "ReferenceError") {
      const missingSymbol = rawDetail.match(
        /\[ReferenceError\]\s*\(\s*(?:([A-Za-z_$][A-Za-z0-9_$]{0,59})\s+is not defined|Can't find variable:\s*([A-Za-z_$][A-Za-z0-9_$]{0,59})|Cannot access ['"]([A-Za-z_$][A-Za-z0-9_$]{0,59})['"] before initialization)/i,
      );
      const symbol = missingSymbol?.[1] ?? missingSymbol?.[2] ?? missingSymbol?.[3];
      if (symbol && !/(token|secret|password|passwd|pwd|email|credential|api.?key|private.?key|signing.?key|cookie|authorization|bearer)/i.test(symbol)) {
        return `erro tÃ©cnico no login (sÃ­mbolo ${symbol} nÃ£o definido)`;
      }
    }
    if (errorName && errorName !== "UnknownError") {
      return errorName === "Error"
        ? "erro tÃ©cnico no login (erro genÃ©rico)"
        : `erro tÃ©cnico no login (tipo ${errorName})`;
    }
    return "erro tÃ©cnico no login (causa nÃ£o classificada)";
  }
  return "estado de autenticaÃ§Ã£o desconhecido";
}

function safePageLabel(finalUrl: string): string {
  try {
    const url = new URL(finalUrl);
    if (url.hostname === "toomics.com" || url.hostname.endsWith(".toomics.com")) {
      return url.hostname + (/^\/(?:[a-z]{2,3}\/)?(?:login|signin)\/?$/i.test(url.pathname) ? url.pathname : "/…");
    }
    return `${url.hostname}${url.pathname}`.slice(0, 160);
  } catch {
    return "pÃ¡gina desconhecida";
  }
}

function safeBrowserTitle(title: string): string {
  return safeDiagnosticError(title).slice(0, 100);
}

function formatBrowserSummary(browser?: WorkDiagnostic["browser"]): string {
  if (!browser) return "";
  const signals = browser.signals.length ? `; sinais=${browser.signals.join(", ")}` : "";
  const loginFailureStage = browser.authenticationFailureStage
    ? `; etapa-login=${browser.authenticationFailureStage}`
    : "";
  const attempts = browser.authenticationAttempts?.length
    ? `\n  Tentativas de login: ${browser.authenticationAttempts.map(attempt => `${attempt.page} [HTTP ${attempt.httpStatus ?? "?"}; links=${attempt.loginLinks}${attempt.loginTarget ? `; alvo=${attempt.loginTarget}` : ""}; clique=${attempt.loginClicked ? "sim" : "nÃ£o"}${attempt.loginNormalClickError ? `; erro-clique-normal=${attempt.loginNormalClickError}` : ""}${attempt.loginClickError ? `; erro-clique=${attempt.loginClickError}` : ""}${attempt.loginClickMode ? `; via=${attempt.loginClickMode}` : ""}${attempt.postClickPage ? `; depois=${attempt.postClickPage}` : ""}; email=${attempt.emailFields}; senha=${attempt.passwordFields}; campos-total=${attempt.emailFieldsAcrossPages ?? attempt.emailFields}/${attempt.passwordFieldsAcrossPages ?? attempt.passwordFields}; quadros=${attempt.frames}${attempt.frameFields?.length ? `; quadros-login=${attempt.frameFields.map(frame => `${frame.page}{forms=${frame.forms}, user_id=${frame.userIdFields}/${frame.visibleUserIdFields}, user_pw=${frame.userPwFields}/${frame.visibleUserPwFields}, email=${frame.emailLikeFields}/${frame.visibleEmailLikeFields}, senha=${frame.passwordFields}/${frame.visiblePasswordFields}}`).join("|")}` : ""}${attempt.trace?.length ? `; passos=${attempt.trace.map(step => `${step.type}:${step.page}${step.httpStatus === undefined ? "" : `(${step.httpStatus ?? "?"})`}${step.result ? `=${step.result}` : ""}${step.emailFields === undefined ? "" : `; campos=${step.emailFields}/${step.passwordFields ?? 0}`}`).join(">")}` : ""}${attempt.otherPages?.length ? `; janelas-extras=${attempt.otherPages.join(", ")}` : ""}${attempt.signals.length ? `; sinais=${attempt.signals.join(", ")}` : ""}]`).join(" Â· ")}`
    : "";
  return `\n  Navegador: pÃ¡gina=${browser.page}; tÃ­tulo="${browser.title || "sem tÃ­tulo"}"; autenticaÃ§Ã£o=${browser.authentication}${loginFailureStage}; imagens=${browser.visibleImageCount}; texto=${browser.bodyTextLength} caracteres${signals}${attempts}`;
}

/** Read-only sampling: one browser card per work; no notification or DB writes. */
export async function runMonitorDiagnostic(workId?: number) {
  return monitorExecution.runDiagnostic(async prioritySignal => {
    const roundId = randomUUID();
    const started = performance.now();
    const works = await getActiveNumberedMonitorWorks();
    const [config] = await db.select().from(monitorConfigTable).limit(1);
    const lastCheck = works.some(w => !w.lastCheckedAt) ? null
      : works.reduce<Date | null>((latest, w) =>
        w.lastCheckedAt && (!latest || w.lastCheckedAt > latest) ? w.lastCheckedAt : latest, null);
    const nextDelay = getMonitorDelayMs(lastCheck, getMonitorIntervalMinutes(config?.intervalMinutes));
    const selected = workId === undefined ? works : works.filter(w => w.id === workId);
    if (workId !== undefined && !selected.length) throw new MonitorUnavailableError("A obra selecionada nÃ£o estÃ¡ mais ativa.");
    if (selected.length && nextDelay < MINIMUM_FREE_WINDOW_MS) {
      throw new MonitorUnavailableError("A rodada automÃ¡tica estÃ¡ prÃ³xima ou pendente. Execute o diagnÃ³stico depois dela para preservar seu horÃ¡rio.");
    }
    const signal = AbortSignal.any([prioritySignal, AbortSignal.timeout(MAX_DIAGNOSTIC_MS)]);
    const deadline = performance.now() + MAX_DIAGNOSTIC_MS;
    const isInterrupted = () => signal.aborted || performance.now() >= deadline;
    const ensureWithinDeadline = () => {
      signal.throwIfAborted();
      if (performance.now() >= deadline) throw new Error("Monitor diagnostic time limit reached");
    };
    const results: WorkDiagnostic[] = [];
    let previewImage: Buffer | undefined;
    logger.info({ event: "image_monitor_diagnostic_started", roundId, works: selected.length }, "DiagnÃ³stico de imagens iniciado (somente leitura)");
    for (const work of selected) {
      if (isInterrupted()) break;
      const workStarted = performance.now();
      let lease: Awaited<ReturnType<typeof acquireLookup>>;
      let session: BrowserListingSession | undefined;
      const row: WorkDiagnostic = {
        workId: work.id, number: work.displayNumber, title: work.title, status: "completed",
        durationMs: 0, lookupMs: 0, captureMs: 0, cleanupMs: 0,
        chaptersFound: 0, imageCaptured: false,
      };
      let phaseStarted = performance.now();
      let phase: "listing" | "capture" = "listing";
      try {
        lease = await acquireLookup(work);
        session = await traceLookup(work, fields => logger.info({ ...fields, roundId }, "Diagnóstico do monitor"),
          () => lease
            ? openBrowserListing(work.listingUrl, work.platform as MonitorPlatform, true, signal, lease)
            : openBrowserListing(work.listingUrl, work.platform as MonitorPlatform, true, signal));
        ensureWithinDeadline();
        row.lookupMs = Math.round(performance.now() - phaseStarted);
        if (session.diagnostics) {
          if (session.diagnostics.authState) row.authState = session.diagnostics.authState;
          row.browser = {
            page: safePageLabel(session.diagnostics.finalUrl),
            title: safeBrowserTitle(session.diagnostics.pageTitle),
            bodyTextLength: session.diagnostics.bodyTextLength,
            visibleImageCount: session.diagnostics.visibleImageCount,
            signals: session.diagnostics.signals.filter(signal =>
              ["login", "captcha", "cloudflare", "access-denied", "korean-font-unavailable"].includes(signal),
            ),
            authentication: safeAuthenticationStatus(session.diagnostics.authentication, row.authState),
            ...(session.diagnostics.authenticationFailureStage
              ? { authenticationFailureStage: session.diagnostics.authenticationFailureStage }
              : {}),
            authenticationAttempts: session.diagnostics.authenticationAttempts,
          };
        }
        row.chaptersFound = session.candidates.length;
        const sample = session.candidates[0];
        if (sample) {
          phase = "capture";
          phaseStarted = performance.now();
          const captured = await session.captureGroups(
            [sample.captureId],
            [],
            work.platform === "toptoon",
          );
          ensureWithinDeadline();
          row.captureMs = Math.round(performance.now() - phaseStarted);
          row.imageCaptured = captured.some(group => group.image.length > 0);
          if (workId !== undefined) {
            previewImage = captured.find(group => group.image.length > 0)?.image;
          }
          if (!row.imageCaptured) {
            row.status = "failed";
            row.issue = { stage: "capture", reason: "A captura nÃ£o retornou uma imagem." };
          }
        } else {
          row.status = "empty";
          row.issue = { stage: "listing", reason: "A listagem nÃ£o encontrou capÃ­tulos utilizÃ¡veis." };
        }
      } catch (error) {
        error = lease?.denial ?? error;
        if (error instanceof AuthenticationStopped) row.authState = error.state;
        await lease?.fail(error);
        const denied = error instanceof ListingHttpError && error.status === 403;
        if (denied && isInterrupted()) logger.info({ workId: work.id, status: 403, cancelled: true }, "Diagnóstico interrompido após recusa");
        row[phase === "listing" ? "lookupMs" : "captureMs"] = Math.round(performance.now() - phaseStarted);
        row.status = denied ? "failed" : isInterrupted() ? "interrupted" : error instanceof ListingPausedError ? error.reason : "failed";
        if (denied || !isInterrupted()) row.issue = { stage: phase, reason: error instanceof ListingPausedError ? error.message : safeDiagnosticError(error) };
      } finally {
        const cleanupStarted = performance.now();
        try { await session?.close(); }
        catch (error) {
          if (!signal.aborted) {
            row.status = "failed";
            row.issue ??= { stage: "cleanup", reason: safeDiagnosticError(error) };
          }
        }
        finally { await lease?.release(); }
        if (lease?.denial) {
          row.status = "failed";
          row.issue = { stage: phase, reason: safeDiagnosticError(lease.denial) };
          row.imageCaptured = false;
          previewImage = undefined;
        }
        row.cleanupMs = Math.round(performance.now() - cleanupStarted);
        row.durationMs = Math.round(performance.now() - workStarted);
        results.push(row);
        logger.info({ event: "image_monitor_diagnostic_work_completed", roundId, ...row, ...(work.platform === "toomics" ? { browser: undefined, issue: row.issue?.stage } : {}) }, "Tempo de diagnÃ³stico por obra");
      }
    }
    const report = {
      roundId, status: isInterrupted() ? "interrupted" : results.some(r => ["failed","paused","busy","ignored"].includes(r.status)) ? "partial" : "completed",
      durationMs: Math.round(performance.now() - started),
      worksSkipped: selected.length - results.filter(row => !["paused","busy","ignored"].includes(row.status)).length,
      results: results.sort((a, b) => b.durationMs - a.durationMs),
      ...(previewImage ? { previewImage } : {}),
    };
    logger.info({ event: "image_monitor_diagnostic_completed", ...report, results: undefined, previewImage: undefined }, "DiagnÃ³stico de imagens concluÃ­do (sem publicaÃ§Ãµes)");
    return report;
  });
}

export function formatMonitorDiagnostic(report: Awaited<ReturnType<typeof runMonitorDiagnostic>>) {
  const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
  const status = { paused: "pausada", busy: "ocupada", ignored: "ignorada", completed: "ok", empty: "sem capÃ­tulos", failed: "falha", interrupted: "interrompida" };
  const stage = { listing: "listagem", capture: "captura", cleanup: "fechamento" };
  return [
    "**DiagnÃ³stico â da obra mais lenta para a mais rÃ¡pida**",
    "Consulta pelo navegador + captura do formato usado pelo monitor (Toptoon: imagens 2 e 3; demais: miniatura principal). Sem envio ao canal, fallback HTML ou alteraÃ§Ã£o do banco/agendamento.",
    ...report.results.map(w => `NÂº ${w.number} â ${w.title.replace(/[\r\n]/g, " ")}: **${seconds(w.durationMs)}** (${status[w.status]})\n  Consulta: ${seconds(w.lookupMs)} Â· captura: ${seconds(w.captureMs)} Â· fechamento: ${seconds(w.cleanupMs)} Â· capÃ­tulos: ${w.chaptersFound}${formatBrowserSummary(w.browser)}${w.issue ? `\n  Etapa: ${stage[w.issue.stage]} Â· motivo: ${w.issue.reason}` : ""}`),
    `Total: ${seconds(report.durationMs)} Â· nÃ£o verificadas: ${report.worksSkipped}`,
    report.status === "interrupted" ? "DiagnÃ³stico interrompido pelo limite de tempo ou para dar prioridade Ã  verificaÃ§Ã£o normal." : "",
  ].filter(Boolean).join("\n");
}