import type { Client } from "discord.js";
import { logger } from "../lib/logger";
import { loadMonitorDependency } from "../lib/monitor-dependencies";
import { fetchThumbnailBytes } from "../services/monitor-thumbnail-download";
import { renderMonitorStrip } from "../services/render-monitor-strip";

type Config = { channel: string; webhook: string };
export function imageTestConfig(): Config | undefined {
  const channel = "1584241179250393160";
  const webhook = "1584242024658370592";
  if (process.env.DISCORD_TEST_DISABLED !== "true") return { channel, webhook };
  return undefined;
}

export function registerImageTest(client: Client, test: Config) {
  let busy = false;
  client.on("messageCreate", async message => {
    if (busy || client.user?.id !== "1506055502692618340" || !message.inGuild() || message.channelId !== test.channel ||
        message.webhookId !== test.webhook || message.attachments.size !== 3 ||
        message.content !== `<@${client.user.id}> teste-imagem-v1`) return;
    busy = true;
    const allowedMentions = { parse: [] as never[], repliedUser: false };
    try {
      const sharp = (await loadMonitorDependency("sharp") as typeof import("sharp")).default;
      const images = [];
      for (const number of ["41", "42", "43"]) {
        const file = message.attachments.find(item => item.name === `cap-${number}.png`);
        if (!file || file.size > 1024 * 1024 || file.contentType !== "image/png") throw new Error();
        const url = new URL(file.url);
        if (url.origin !== "https://cdn.discordapp.com" ||
            !url.pathname.startsWith(`/attachments/${test.channel}/${file.id}/`)) throw new Error();
        const data = await fetchThumbnailBytes(file.url, {
          maxBytes: 1024 * 1024,
          fetcher: (input, init) => fetch(input, { ...init, redirect: "error" }),
        });
        if (!data || data.length !== file.size || data.toString("hex", 0, 8) !== "89504e470d0a1a0a") throw new Error();
        const meta = await sharp(data, { limitInputPixels: 1000000 }).metadata();
        if (meta.format !== "png" || meta.width !== 480 || meta.height !== 280) throw new Error();
        images.push({ chapter: { number, thumbnailUrl: file.url }, data });
      }
      const attachment = await renderMonitorStrip(sharp, "Obra de teste", images);
      await message.reply({ content: "🧪 Prévia de teste · capítulos fictícios", allowedMentions,
        files: [{ attachment, name: "montagem.png" }] });
      // Optional receipt for the sender. Missing reaction permission must not fail delivery.
      if (typeof message.react === "function") await message.react("✅").catch(() => {});
    } catch {
      logger.warn("Falha ao montar ou enviar a prévia de teste do Discord");
      await message.reply({ content: "Falha no teste. Confira os três PNGs, o Sharp e as permissões do canal.", allowedMentions }).catch(() => {});
    } finally {
      busy = false;
    }
  });
}
