import { expect, it, vi, afterEach } from "vitest";
import type { ChatInputCommandInteraction } from "discord.js";
const mock = vi.hoisted(() => ({ preview: vi.fn(), notification: vi.fn() }));
vi.mock("@workspace/db", () => ({ pool: {}, db: {} }));
vi.mock("./monitor-work-list.js", () => ({
  getActiveNumberedMonitorWorks: async () => [{ id: 1, displayNumber: 1, platform: "toomics", lastStatus: "ok" }],
}));
vi.mock("./monitor-service.js", () => ({ runTestNotification: mock.notification }));
vi.mock("./monitor-diagnostic.js", () => ({}));
vi.mock("./toomics-worker.mjs", () => ({ privateArtifactPreview: mock.preview }));
import { executeManhwaCommand } from "./discord-command-service.js";
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });
it.each(["image", "empty", "upload failure", "missing permission", "invalid signature"])("private external %s", async scenario => {
  vi.stubEnv("TOOMICS_ARTIFACT_MODE", "preview");
  const png = Buffer.from("fixture");
  const editReply = vi.fn().mockResolvedValue({});
  if (scenario === "upload failure") editReply.mockRejectedValueOnce(Error("secret-example"));
  if (scenario === "invalid signature") mock.preview.mockRejectedValueOnce(Error("secret-example"));
  else mock.preview.mockResolvedValueOnce(scenario === "empty" ? null : png);
  const command = {
    guildId: "guild", channelId: "channel", deferred: true, deferReply: vi.fn(), editReply,
    memberPermissions: { has: () => scenario !== "missing permission" },
    appPermissions: { has: () => true },
    options: { getSubcommand: () => "teste", getString: () => "privado", getInteger: () => 1 },
  };
  await executeManhwaCommand(command as unknown as ChatInputCommandInteraction);
  expect(command.deferReply).toHaveBeenCalledWith({ ephemeral: true });
  expect(mock.notification).not.toHaveBeenCalled();
  expect(mock.preview).toHaveBeenCalledTimes(scenario === "missing permission" ? 0 : 1);
  const last = editReply.mock.calls.at(-1)![0];
  expect(JSON.stringify(last)).not.toContain("secret-example");
  if (scenario === "image") expect(last.files[0].attachment).toBe(png);
  else expect(last.files?.length ?? 0).toBe(0);
});
