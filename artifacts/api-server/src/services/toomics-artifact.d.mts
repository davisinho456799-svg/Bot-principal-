import type { pool } from "@workspace/db";
import type { logger } from "../lib/logger";
export function startArtifactCheck(db: typeof pool, log: typeof logger): Promise<unknown> | undefined;
