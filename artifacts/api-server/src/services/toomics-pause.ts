import { link, lstat, mkdir, readFile, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

export class PauseStorageError extends Error {
  constructor() { super("Armazenamento de pausas indisponível ou pausa ilegível. Consulta suspensa."); }
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

// Publish immutable deadlines. Concurrent writers cannot replace a longer deadline.
export class PauseStore {
  private readonly pending = new Map<number, number>();
  private readonly directory: string;
  constructor(directory: string) { this.directory = resolve(directory); }

  private prefix(id: number) {
    if (!Number.isSafeInteger(id) || id <= 0) throw new PauseStorageError();
    return id + ".";
  }

  private async validate() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const stat = await lstat(this.directory);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700 ||
        await realpath(this.directory) !== this.directory) throw new PauseStorageError();
  }

  async preflight() {
    try {
      await this.validate();
      for (const name of await readdir(this.directory)) {
        if (!/^(?:probe|\d+\.retry)\.[a-f0-9-]{36}$/.test(name)) continue;
        const file = join(this.directory, name);
        const info = await lstat(file).catch(error => { if (!missing(error)) throw error; });
        if (info?.isFile() && info.mtimeMs < Date.now() - 86400000) {
          await unlink(file).catch(error => { if (!missing(error)) throw error; });
        }
      }
      const probe = join(this.directory, "probe." + randomUUID());
      const target = join(this.directory, "probe." + randomUUID());
      await writeFile(probe, "0", { flag: "wx", mode: 0o600, flush: true });
      try {
        await link(probe, target);
        await unlink(target);
      } finally { await unlink(probe); }
    } catch { throw new PauseStorageError(); }
  }

  async deadline(id: number) {
    let saved = this.pending.get(id) ?? 0;
    try {
      await this.validate();
      const prefix = this.prefix(id);
      for (const name of await readdir(this.directory)) {
        if (!name.startsWith(prefix) || !name.endsWith(".retry")) continue;
        const path = join(this.directory, name);
        try {
          const info = await lstat(path);
          if (!info.isFile() || info.size > 16 || (info.mode & 0o077) || info.uid !== process.getuid?.()) throw new PauseStorageError();
          const value = await readFile(path, "utf8");
          const until = Number(value);
          if (!/^\d+$/.test(value) || !Number.isSafeInteger(until) ||
              (name !== prefix + "retry" && name !== prefix + value + ".retry")) throw new PauseStorageError();
          if (until <= Date.now() && name !== prefix + "retry") await unlink(path);
          saved = Math.max(saved, until);
        } catch (error) { if (!missing(error)) throw error; }
      }
      return saved;
    } catch { throw new PauseStorageError(); }
  }

  async save(id: number, until: number) {
    if (!Number.isSafeInteger(until) || until <= 0) throw new PauseStorageError();
    this.pending.set(id, Math.max(until, this.pending.get(id) ?? 0));
    const deadline = await this.deadline(id);
    const base = join(this.directory, this.prefix(id) + "retry");
    const temporary = base + "." + randomUUID();
    try {
      await writeFile(temporary, String(deadline), { flag: "wx", mode: 0o600, flush: true });
      try {
        await link(temporary, base).catch(async error => {
          if (error.code !== "EEXIST") throw error;
          const target = join(this.directory, id + "." + deadline + ".retry");
          await link(temporary, target).catch(e => { if (e.code !== "EEXIST") throw e; });
        });
      } finally { await unlink(temporary); }
      if ((this.pending.get(id) ?? 0) <= deadline) this.pending.delete(id);
    } catch { throw new PauseStorageError(); }
  }
}

export const pauseStore = new PauseStore(process.env.VITEST
  ? mkdtempSync(join(tmpdir(), "monitor-test-"))
  : resolve(process.env.TOOMICS_PAUSE_DIR || ".local/toomics-pauses"));
