import { randomUUID } from "node:crypto";
import { logger } from "../lib/logger";

type TimingLog = { info(fields: Record<string, unknown>, message: string): void };
type TimingOptions = { log?: TimingLog; now?: () => number; roundId?: string };
type Skip = "paused" | "busy" | "ignored";
export type ImageMonitorTiming = {
  counts: { worksChecked: number; worksFailed: number; paused: number; busy: number; ignored: number };
  startWork(workId: number, title: string): {
    skip(reason: Skip): void;
    fail(error: unknown): void;
    finish(): void;
  };
};

/** Measure elapsed time with a monotonic clock, including browser cleanup. */
export async function measureImageMonitorRound<T>(
  operation: (timing: ImageMonitorTiming) => Promise<T>,
  { log = logger, now = () => performance.now(), roundId = randomUUID() }: TimingOptions = {},
): Promise<T> {
  const started = now();
  const context = { monitorType: "image", roundId };
  const counts = { worksChecked: 0, worksFailed: 0, paused: 0, busy: 0, ignored: 0 };
  let failed = false;
  const duration = (since: number) => {
    const durationMs = Math.max(0, Math.round(now() - since));
    return { durationMs, durationSeconds: durationMs / 1000 };
  };
  log.info({ ...context, event: "image_monitor_round_started" }, "Verificação do monitor de imagens iniciada");
  const timing: ImageMonitorTiming = {
    counts,
    startWork(workId, title) {
      let skipped: Skip | undefined;
      const workStarted = now();
      let errorName: string | undefined;
      let workFailed = false;
      let finished = false;
      const work = { ...context, workId, title };
      log.info({ ...work, event: "image_monitor_work_started" }, "Verificação de obra do monitor de imagens iniciada");
      return {
        skip(reason) { skipped = reason; },
        fail(error) {
          workFailed = true;
          const name = error instanceof Error ? error.name : "Error";
          errorName = /^[\w.-]{1,100}$/.test(name) ? name : "Error";
        },
        finish() {
          if (finished) return;
          finished = true;
          if (workFailed) counts.worksFailed++;
          else if (skipped) counts[skipped]++;
          else counts.worksChecked++;
          log.info({
            ...work, event: "image_monitor_work_completed",
            status: workFailed ? "failed" : skipped ?? "completed", errorName,
            ...duration(workStarted),
          }, "Verificação de obra do monitor de imagens concluída");
        },
      };
    },
  };
  try {
    return await operation(timing);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    log.info({
      ...context, event: "image_monitor_round_completed",
      status: failed ? "failed" : (counts.worksFailed || counts.busy || counts.paused || counts.ignored) ? "partial" : "completed",
      ...counts, ...duration(started),
    }, "Verificação do monitor de imagens concluída");
  }
}