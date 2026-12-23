import { safeText, sanitize } from "../lib/sanitize";
import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { db, errorLogsTable } from "@workspace/db";
import { logger } from "../lib/logger.js";

const RETENTION_DAYS = 30;
const MAX_ERRORS_PER_GUILD = 500;

export type BotErrorInput = {
  source: string;
  errorCode: string;
  error: unknown;
  discordGuildId?: string | null;
  discordUserId?: string | null;
  command?: string | null;
  context?: Record<string, unknown> | null;
};

type ErrorWithHttpStatus = {
  status?: unknown;
  statusCode?: unknown;
  code?: unknown;
  response?: { status?: unknown; statusCode?: unknown };
  cause?: unknown;
};

function asHttpStatus(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599) {
    return value;
  }
  if (typeof value === "string" && /^\d{3}$/.test(value)) {
    const status = Number(value);
    return status >= 100 && status <= 599 ? status : null;
  }
  return null;
}

/**
 * Obtém o status HTTP de erros do fetch, Discord e clientes de API.
 * Também reconhece mensagens antigas como "API error: 504".
 */
export function extractHttpStatus(error: unknown, seen = new WeakSet<object>()): number | null {
  if (error && typeof error === "object") {
    if (seen.has(error)) return null;
    seen.add(error);
    const value = error as ErrorWithHttpStatus;
    const directStatus =
      asHttpStatus(value.status) ??
      asHttpStatus(value.statusCode) ??
      asHttpStatus(value.response?.status) ??
      asHttpStatus(value.response?.statusCode);
    if (directStatus !== null) return directStatus;

    if (value.cause !== undefined) {
      const causeStatus = extractHttpStatus(value.cause, seen);
      if (causeStatus !== null) return causeStatus;
    }
  }

  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  const match = message.match(/\b([1-5]\d{2})\b/);
  return match ? asHttpStatus(match[1]) : null;
}

function describeError(error: unknown): { message: string; stack: string | null } {
  try {
    const clean = sanitize(error);
    if (error instanceof Error && clean && typeof clean === "object") {
      const fields = clean as Record<string, unknown>;
      return { message: typeof fields.message === "string" ? fields.message : "Erro",
        stack: typeof fields.stack === "string" ? fields.stack : null };
    }
    return { message: typeof clean === "string" ? clean : JSON.stringify(clean) ?? "Erro", stack: null };
  } catch { return { message: "Erro não serializável", stack: null }; }
}

/**
 * Persiste um erro no PostgreSQL sem deixar o registro de erro derrubar o bot.
 * A retenção é limitada para o histórico não crescer indefinidamente.
 */
export async function recordBotError(input: BotErrorInput): Promise<number | null> {
  const { message, stack } = describeError(input.error);
  let httpStatus: number | null = null;
  try { httpStatus = extractHttpStatus(input.error); } catch { /* unsafe getter */ }

  try {
    const [created] = await db
      .insert(errorLogsTable)
      .values({
        discordGuildId: input.discordGuildId ?? null,
        discordUserId: input.discordUserId ?? null,
        command: input.command ? safeText(input.command) : null,
        source: safeText(input.source),
        errorCode: safeText(input.errorCode),
        message: safeText(message).slice(0, 4000),
        httpStatus,
        context: {
          ...(sanitize(input.context ?? {}) as Record<string, unknown>),
          stack: stack ? safeText(stack).slice(0, 8000) : null,
        },
      })
      .returning({ id: errorLogsTable.id });

    await db
      .delete(errorLogsTable)
      .where(
        lt(
          errorLogsTable.createdAt,
          new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000),
        ),
      );

    if (created && input.discordGuildId) {
      const oldRows = await db
        .select({ id: errorLogsTable.id })
        .from(errorLogsTable)
        .where(eq(errorLogsTable.discordGuildId, input.discordGuildId))
        .orderBy(desc(errorLogsTable.createdAt))
        .offset(MAX_ERRORS_PER_GUILD);

      if (oldRows.length > 0) {
        await db
          .delete(errorLogsTable)
          .where(inArray(errorLogsTable.id, oldRows.map((row) => row.id)));
      }
    }

    return created?.id ?? null;
  } catch (loggingError) {
    logger.warn({ loggingError, source: input.source }, "Não foi possível salvar histórico de erro");
    return null;
  }
}

export function errorContext(error: unknown): Record<string, unknown> {
  const { stack } = describeError(error);
  return stack ? { stack: safeText(stack).slice(0, 8000) } : {};
}