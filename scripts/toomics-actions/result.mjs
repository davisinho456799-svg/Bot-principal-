import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const check = value => { if (!value) throw Error("Resultado inválido"); };
const repo = "davisinho456799-svg/Bot-principal-";
const image = /^https:\/\/(?:(?:www|thumb)\.)?toomics\.com\/[a-zA-Z0-9_./-]+\.(?:jpg|jpeg|webp|avif|png)$/i;

export function select(report) {
  check(report.result === "listing" && report.status === 200);
  const p = report.payload;
  check(p?.platform === "toomics" && p.id === 1 && p.toonId === "7189" &&
    p.title === "Someone Stop Her!" && p.listingUrl === "https://www.toomics.com/uplmscg/episode/toon/7189");
  check(Array.isArray(p.chapters) && p.chapters.length <= 10);
  if (!p.chapters.length) return null;
  const seen = new Set();
  let previous = -1;
  const chapters = p.chapters.map(({chapter, episode, images, key}) => {
    check(typeof chapter === "string" && /^(0|[1-9]\d{0,5})(\.\d{1,4})?$/.test(chapter) &&
      String(+chapter) === chapter && +chapter > previous && key === "toomics|someone stop her|" + chapter);
    check(typeof episode === "string" && /^[1-9]\d{0,17}$/.test(episode) && !seen.has(episode));
    check(Array.isArray(images) && images.length > 0 && images.length <= 3 && new Set(images).size === images.length);
    for (const url of images) check(typeof url === "string" && url.length <= 1024 && image.test(url) && new URL(url).href === url);
    seen.add(episode);
    previous = +chapter;
    return {chapter, episode, images, key};
  });
  const {id, toonId, title, listingUrl, platform} = p;
  return {id, toonId, title, listingUrl, platform, chapters};
}

export function signedResult(payload, env, key) {
  const run = Number(env.GITHUB_RUN_ID), workflow = Number(env.RESULT_WORKFLOW_ID), sha = env.GITHUB_SHA;
  check(env.GITHUB_REPOSITORY === repo && env.GITHUB_REF === "refs/heads/dev/toomics-actions" &&
    env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.GITHUB_RUN_ATTEMPT === "1" &&
    /^[a-f0-9]{40}$/.test(sha) && sha === env.TOOMICS_APPROVED_SHA &&
    [run,workflow].every(n => Number.isSafeInteger(n) && n > 0) &&
    key.type === "private" && key.asymmetricKeyType === "ed25519");
  const clean = select({payload,result:"listing",status:200});
  check(clean);
  const data = JSON.stringify({version:1,repo,workflow,run,attempt:1,sha,issued:Date.now(),id:randomUUID(),payload:clean});
  return JSON.stringify({data,signature:sign(null,Buffer.from(data),key).toString("base64")});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const dir = process.env.RUNNER_TEMP;
    const input = JSON.parse(readFileSync(dir + "/pending-result.json","utf8"));
    const result = signedResult(input,process.env,createPrivateKey(process.env.RESULT_KEY));
    writeFileSync(dir + "/result.json",result,{flag:"wx",mode:0o600});
  } catch {
    console.error("Não foi possível assinar o resultado.");
    process.exitCode = 1;
  }
}
