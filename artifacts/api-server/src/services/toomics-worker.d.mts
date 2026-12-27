import type { pool } from "@workspace/db";
import type { logger } from "../lib/logger";
import type { Client } from "discord.js";
export function startDelivery(db: typeof pool, log: typeof logger, client: Client): Promise<unknown>;
export const watchDelivery: typeof startDelivery;
export function privateArtifactPreview(db: typeof pool, work: {id:number;platform:string;lastStatus:string}, channel:string): Promise<Buffer|null>;
