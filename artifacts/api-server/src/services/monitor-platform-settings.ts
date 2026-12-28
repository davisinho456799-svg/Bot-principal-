import type { MonitorPlatform } from "./parsers/index";

// Absolute deadline so restarts do not extend the pause.
export const TOOMICS_RESUME_AT = Date.parse("2026-12-19T20:49:00Z");

export function isMonitorPlatformEnabled(platform: MonitorPlatform): boolean {
  return platform !== "toomics" || Date.now() >= TOOMICS_RESUME_AT;
}

export function assertMonitorPlatformEnabled(platform: MonitorPlatform): void {
  if (!isMonitorPlatformEnabled(platform)) {
    throw new Error("O monitor do Toomics está pausado até 19/12/2026 às 17h49 (Brasília). Nenhuma consulta foi feita.");
  }
}
