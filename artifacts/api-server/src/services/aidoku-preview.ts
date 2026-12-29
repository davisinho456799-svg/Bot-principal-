import { PermissionFlagsBits, type ChatInputCommandInteraction } from "discord.js";
import { loadMonitorDependency } from "../lib/monitor-dependencies";
import { renderMonitorStrip } from "./render-monitor-strip";

// WEBTOON episode metadata as modelled by Aidoku-Community/sources.
// Only accept public thumbnail paths on the dedicated image host.
const origin = "https://webtoon-phinf.pstatic.net";
export function episodes(input: unknown) {
  const list: unknown = (input as { result?: { episodeList?: unknown } })?.result?.episodeList;
  if (!Array.isArray(list) || !list.length || list.length > 10) throw Error();
  const rows = new Map<number, string>();
  for (const item of list) {
    const { episodeNo, thumbnail } = item;
    if (typeof episodeNo !== "number" || !/^\d{1,6}(\.\d{1,4})?$/.test(String(episodeNo)) ||
        typeof thumbnail !== "string" || thumbnail.length > 1024 ||
        !(thumbnail.startsWith(origin + "/") || /^\/[^/]/.test(thumbnail))) throw Error();
    const url = new URL(thumbnail, origin);
    if (url.origin !== origin || url.username || url.password || url.hash ||
        !/^\/[\w./-]+\.(png|jpe?g|webp)$/i.test(url.pathname) ||
        (url.search && !/^\?type=[\w-]+$/.test(url.search))) throw Error();
    if (rows.has(episodeNo) && rows.get(episodeNo) !== url.href) throw Error();
    rows.set(episodeNo, url.href);
  }
  return [...rows].sort(([a], [b]) => a-b).map(([n, thumbnailUrl]) => ({ number:String(n), thumbnailUrl }));
}

async function read(url: string, limit: number, json = false) {
  const res = await fetch(url, { redirect:"error", credentials:"omit", signal:AbortSignal.timeout(10000) });
  if (res.status !== 200 || !res.body || Number(res.headers.get("content-length")) > limit ||
      (!json && !/^image\/(jpeg|png|webp)(;|$)/i.test(res.headers.get("content-type") ?? ""))) {
    await res.body?.cancel();
    throw Error();
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      if ((size += value.length) > limit) throw Error();
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  return Buffer.concat(chunks);
}

let busy = false;
export async function previewThumbnails(interaction: ChatInputCommandInteraction) {
  const reply = (content: string, png?: Buffer) => interaction.editReply({
    content, allowedMentions: { parse: [] },
    files: png ? [{ attachment: png, name: "miniaturas.png" }] : [],
  });
  if (!interaction.guildId || !interaction.memberPermissions?.has([PermissionFlagsBits.ManageGuild,PermissionFlagsBits.ViewChannel]) ||
      !interaction.appPermissions?.has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.AttachFiles])) {
    await reply("É preciso gerenciar o servidor e permitir anexos do bot neste canal.");
    return;
  }
  if (busy) { await reply("Já existe uma prévia em andamento."); return; }
  busy = true;
  try {
    const title = interaction.options.getString("titulo",true).trim();
    const file = interaction.options.getAttachment("arquivo",true);
    const chapter = interaction.options.getNumber("capitulo");
    const url = new URL(file.url);
    if (!title || url.origin !== "https://cdn.discordapp.com" || !url.pathname.startsWith("/attachments/") ||
        url.username || url.password) throw Error();
    const json = /\.json$/i.test(file.name);
    if (json !== (chapter === null)) throw Error();
    const rows = json ? episodes(JSON.parse((await read(url.href,65536,true)).toString("utf8"))) :
      [{number:String(chapter),thumbnailUrl:url.href}];
    const sharp = (await loadMonitorDependency("sharp") as typeof import("sharp")).default;
    const images = [];
    for (const row of rows) {
      const data = await read(row.thumbnailUrl, 3000000);
      const image = sharp(data,{ limitInputPixels:8000000 });
      if (!["png","jpeg","webp"].includes((await image.metadata()).format ?? "")) throw Error();
      images.push({ chapter:row, data:await image.resize(240,140,{fit:"contain",background:"#202122"}).png().toBuffer() });
    }
    const png = await renderMonitorStrip(sharp,title,images);
    await reply("Prévia privada de miniaturas. Histórico preservado.",png);
  } catch {
    await reply("Não foi possível montar a prévia. Envie uma imagem com o capítulo ou um JSON WEBTOON sem o campo capítulo.");
  } finally { busy = false; }
}
