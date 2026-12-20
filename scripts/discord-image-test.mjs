import { createRequire, registerHooks } from "node:module";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const sharp = createRequire(import.meta.url)("sharp");
const files = [];
for (const [index, color] of ["#00ccb1", "#ff9352", "#ae87ff"].entries()) {
  const number = String(41 + index);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="280">
    <rect width="480" height="280" fill="${color}"/>
    <circle cx="392" cy="42" r="118" fill="#ffffff" opacity=".3"/>
    <path d="M0 250 L140 135 250 225 360 120 480 235 V280 H0Z" fill="#182540" opacity=".35"/>
    <text x="36" y="125" font-family="sans-serif" font-weight="bold" font-size="106" fill="#142038">${number}</text>
  </svg>`;
  const data = await sharp(Buffer.from(svg)).png().toBuffer();
  const name = 'cap-' + number + '.png';
  writeFileSync(name, data);
  files.push({ number, name, data });
}
const channel = "1584241230945198101";
const webhook = "1584242024658370592";
const id = "1506055502692618340";
const content = '<@' + id + '> teste-imagem-v1';
const attachments = files.map(({ number, name, data }) => ({
  id: number, name, size: data.length, contentType: "image/png",
  url: 'https://cdn.discordapp.com/attachments/' + channel + '/' + number + '/' + name,
}));
// Load the production handler, replacing only logging and dependency discovery.
registerHooks({ resolve(spec, ctx, next) {
  if (spec === "../lib/logger") return { shortCircuit: true, url: "data:text/javascript,export const logger=console" };
  if (spec === "../lib/monitor-dependencies") return { shortCircuit: true,
    url: "data:text/javascript,export const loadMonitorDependency=async()=>({default:globalThis.testSharp})" };
  return next(spec.startsWith(".") && ctx.parentURL?.endsWith(".ts") ? spec + ".ts" : spec, ctx);
}});
globalThis.testSharp = sharp;
let downloads = 0;
globalThis.fetch = async url => {
  downloads++;
  const i = attachments.findIndex(a => a.url === url);
  assert.ok(i >= 0);
  return new Response(files[i].data);
};
const { registerImageTest, imageTestConfig } = await import("../artifacts/api-server/src/bot/image-test.ts");
delete process.env.DISCORD_TEST_DISABLED;
assert.deepEqual(imageTestConfig(), { channel, webhook });
let receive;
registerImageTest({ user: { id }, on(event, fn) { assert.equal(event, "messageCreate"); receive = fn; } }, { channel, webhook });
const replies = [];
const message = { channelId: channel, webhookId: webhook, content, inGuild: () => true,
  attachments: { size: 3, find: fn => attachments.find(fn) }, reply: async value => replies.push(value) };
for (const patch of [{ channelId: "other" }, { webhookId: null }, { webhookId: "1584241788472922272" }, { content: "" }, { attachments: { size: 1 } }]) {
  await receive({ ...message, ...patch });
}
assert.equal(downloads, 0);
assert.equal(replies.length, 0);
await receive(message);
assert.equal(downloads, 3);
assert.equal(replies.length, 1);
const result = replies[0].files[0].attachment;
const meta = await sharp(result).metadata();
assert.deepEqual([meta.width, meta.height], [920, 520]);
writeFileSync("montagem.png", result);
console.log("Simulação OK: três originais, uma resposta, montagem 920×520.");
