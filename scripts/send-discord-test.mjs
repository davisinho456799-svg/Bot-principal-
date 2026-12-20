import { readFileSync } from "node:fs";
const webhook = process.env.DISCORD_TEST_WEBHOOK ?? "";
const bot = process.env.DISCORD_TEST_BOT_ID ?? "";
const channel = process.env.DISCORD_TEST_CHANNEL_ID ?? "";
if (!/^https:\/\/discord\.com\/api\/webhooks\/\d{17,20}\/[\w.-]+$/.test(webhook) ||
    ![bot, channel].every(id => /^\d{17,20}$/.test(id))) throw new Error("Confira a configuração do teste.");
if (new URL(webhook).pathname.split("/")[3] !== "1584242024658370592" ||
    channel !== "1584241179250393160" || bot !== "1506055502692618340") {
  throw new Error("Webhook ou destino diferente do teste autorizado.");
}

try {
  let info;
  for (let attempt = 1; attempt <= 3; attempt++) {
    info = await fetch(webhook, {redirect: "error", signal: AbortSignal.timeout(15000)});
    console.log("Validação HTTP", info.status);
    if (info.ok || attempt === 3 || (info.status !== 429 && info.status < 500)) break;
    const delay = Number(info.headers.get("retry-after") || 15);
    if (!Number.isFinite(delay) || delay > 60) break;
    await new Promise(resolve => setTimeout(resolve, Math.max(5, delay) * 1000));
  }
  if (!info.ok) throw new Error();
  const destination = await info.json();
  console.log("ID confere", destination.id === "1584242024658370592", "canal confere", destination.channel_id === channel);
  if (destination.id !== "1584242024658370592" || destination.channel_id !== channel) throw new Error();
  if (process.argv.includes("--check")) {
    console.log("Webhook novo e canal de teste conferidos. Nenhuma mensagem enviada.");
    process.exit(0);
  }
  const form = new FormData();
  form.set("payload_json", JSON.stringify({
    content: '<@' + bot + '> teste-imagem-v1',
    allowed_mentions: { parse: [], users: [bot] },
  }));
  for (const [i, name] of ["cap-41.png", "cap-42.png", "cap-43.png"].entries()) {
    form.set("files[" + i + "]", new Blob([readFileSync(name)], { type: "image/png" }), name);
  }
  const sent = await fetch(webhook + "?wait=true", { redirect: "error", signal: AbortSignal.timeout(20000), method: "POST", body: form });
  console.log("Envio HTTP", sent.status);
  if (!sent.ok) throw new Error();
  const delivered = await sent.json();
  if (delivered.attachments.length !== 3 || delivered.channel_id !== channel) throw new Error();
  console.log("Discord recebeu os três PNGs, mensagem " + delivered.id);
  console.log("https://discord.com/channels/" + destination.guild_id + "/" + channel + "/" + delivered.id);
  for (let i = 0; i < 12; i++) {
    await new Promise(resolve => setTimeout(resolve, 4000));
    try {
      const check = await fetch(webhook + "/messages/" + delivered.id, {
        redirect: "error", signal: AbortSignal.timeout(5000),
      });
      if (!check.ok) break;
      const receipt = await check.json();
      if (receipt.reactions?.some(r => r.emoji.name === "✅" && r.count > 0)) {
        console.log("Reação de confirmação observada na mensagem de teste.");
        process.exit(0);
      }
    } catch { break; }
  }
  console.log("Três imagens enviadas. Confira a resposta do bot no canal privado.");
} catch {
  throw new Error("Falha ao verificar o canal ou enviar imagens. Confira o webhook e as permissões.");
}
