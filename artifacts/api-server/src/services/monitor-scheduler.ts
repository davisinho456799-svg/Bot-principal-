import { TOOMICS_RESUME_AT } from "./monitor-platform-settings.js";
import { pendingLinkStatus } from "./monitor-listing";
import { db } from "@workspace/db";
import type { Client } from "discord.js";
import { and, eq, ne, sql } from "drizzle-orm";
import { monitorConfigTable, monitoredWorksTable } from "@workspace/db/schema";
import { logger } from "../lib/logger.js";
import { runMonitor } from "./monitor-service.js";
import { getMonitorIntervalMinutes } from "./monitor-interval.js";
import { getMonitorDelayMs } from "./monitor-schedule.js";

const RETRY_DELAY_MS = 60_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;
let enabled = false;
let generation = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;
let discordClient: Client | undefined;

function isCurrent(currentGeneration: number) {
  return enabled && currentGeneration === generation;
}

async function readSchedule() {
  // Failed attempts consume a schedule slot without advancing the release cutoff.
  const attemptedAt = sql`case when ${monitoredWorksTable.lastStatus} like 'Check failed%'
    or ${monitoredWorksTable.lastStatus} like ${pendingLinkStatus + "%"}
    then ${monitoredWorksTable.updatedAt} else ${monitoredWorksTable.lastCheckedAt} end`;
  const paused = Date.now() < TOOMICS_RESUME_AT;
  const [[config], [summary]] = await Promise.all([
    db.select().from(monitorConfigTable).limit(1),
    db.select({
      lastCheckedAt: sql<Date | string | null>`max(${attemptedAt})`,
      // A zero from any available work keeps the regular schedule active.
      earliestRetry: sql<string>`min(coalesce(substring(${monitoredWorksTable.lastStatus}
        from '^Check failed: .*[|]retry=([0-9]+)$')::numeric, 0))`,
      activeWorks: sql<number>`count(*)::integer`,
      uncheckedWorks: sql<number>`count(*) filter (where ${attemptedAt} is null)::integer`,
    }).from(monitoredWorksTable).where(and(
      eq(monitoredWorksTable.active, true),
      paused ? ne(monitoredWorksTable.platform, "toomics") : undefined,
    )),
  ]);
  if (!summary) throw new Error("Image monitor schedule summary is missing");
  const intervalMinutes = getMonitorIntervalMinutes(config?.intervalMinutes);
  const delayMs = getMonitorDelayMs(
    summary.uncheckedWorks > 0 ? null : summary.lastCheckedAt,
    intervalMinutes,
  );
  const nextDelay = summary.activeWorks > 0
    ? Math.max(delayMs, Number(summary.earliestRetry ?? 0) - Date.now())
    : intervalMinutes * 60_000;
  return {
    activeWorks: summary.activeWorks,
    delayMs: paused ? Math.min(nextDelay, Math.max(0, TOOMICS_RESUME_AT - Date.now())) : nextDelay,
  };
}

function armTimer(delayMs: number, currentGeneration: number) {
  if (!isCurrent(currentGeneration)) return;
  if (timer !== undefined) clearTimeout(timer);
  const boundedDelay = Math.min(MAX_TIMER_DELAY_MS, Math.max(0, delayMs));
  timer = setTimeout(() => {
    timer = undefined;
    void runWhenDue(currentGeneration);
  }, boundedDelay);
  const nextCheck = new Date(Date.now() + boundedDelay);
  logger.info({
    event: "image_monitor_next_check_scheduled",
    nextCheckAt: nextCheck.toISOString(),
    nextCheckBrasilia: nextCheck.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }),
  }, "Próxima verificação de imagens agendada");
}

async function scheduleNext(currentGeneration: number, minimumDelay = 0): Promise<void> {
  if (!isCurrent(currentGeneration)) return;
  try {
    const schedule = await readSchedule();
    armTimer(Math.max(minimumDelay, schedule.delayMs), currentGeneration);
  } catch (error) {
    if (!isCurrent(currentGeneration)) return;
    logger.error({ err: error }, "Não foi possível consultar o agendamento do monitor de imagens; nova tentativa em 1 minuto");
    armTimer(RETRY_DELAY_MS, currentGeneration);
  }
}

async function runWhenDue(currentGeneration: number): Promise<void> {
  if (!isCurrent(currentGeneration)) return;
  if (running) {
    await scheduleNext(currentGeneration, RETRY_DELAY_MS);
    return;
  }
  try {
    // A manual check or another process may have updated the saved timestamps.
    const schedule = await readSchedule();
    if (!isCurrent(currentGeneration)) return;
    if (schedule.delayMs > 0 || schedule.activeWorks === 0) {
      armTimer(schedule.delayMs, currentGeneration);
      return;
    }
  } catch (error) {
    if (!isCurrent(currentGeneration)) return;
    logger.error({ err: error }, "Falha ao consultar a próxima verificação do monitor de imagens");
    armTimer(RETRY_DELAY_MS, currentGeneration);
    return;
  }

  running = true;
  try {
    await runMonitor(discordClient);
  } catch (error) {
    logger.error({ err: error }, "Scheduled monitor run failed");
  } finally {
    running = false;
    // Back off if a failed/incomplete check left timestamps unchanged.
    await scheduleNext(currentGeneration, RETRY_DELAY_MS);
  }
}

export async function startMonitorScheduler(client?: Client): Promise<void> {
  if (enabled) return;
  discordClient = client;
  enabled = true;
  generation++;
  await scheduleNext(generation);
}

export function stopMonitorScheduler(): void {
  enabled = false;
  discordClient = undefined;
  generation++;
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
}
