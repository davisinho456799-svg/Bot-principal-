import { chromium } from "playwright-core";
import { parsePlatformChapterHtml, buildChapterKey } from "../../artifacts/api-server/src/services/parsers/parser-utils.ts";
import { chapterNumberIdentity, isAbsurdChapterOutlier } from "../../artifacts/api-server/src/services/monitor-chapter-guard.ts";
import { isMonitorPlatformEnabled } from "../../artifacts/api-server/src/services/monitor-platform-settings.ts";

// A snapshot from the supplied registration, never a database cursor.
export const work = Object.freeze({
  id: 1, toonId: "7189", title: "Someone Stop Her!",
  listingUrl: "https://www.toomics.com/uplmscg/episode/toon/7189",
});
const limit = 3 * 1024 * 1024;
const number = /^\d{1,6}(?:\.\d{1,4})?$/;
const imageHosts = new Set(["thumb.toomics.com", "www.toomics.com", "toomics.com"]);

function canonical(value) {
  if (typeof value !== "string" || !number.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const remainder = fraction.replace(/0+$/, "");
  return chapterNumberIdentity(whole) + (remainder ? "." + remainder : "");
}

// Only compare historical keys within this registration and its exact key namespace.
function baselineNumber(value) {
  if (value == null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const prefix = buildChapterKey("toomics", work.title, "");
  const raw = value.startsWith(prefix) ? value.slice(prefix.length) : value;
  const normalized = canonical(raw);
  return normalized === null ? undefined : Number(normalized);
}

// Accept explicit, same-origin chapter routes only. Never execute onclick.
function episodeReference(row) {
  if (!row.href || row.onclick || /[\s\\]/.test(row.href)) return;
  let link;
  try { link = new URL(row.href, work.listingUrl); } catch { return; }
  if (link.origin !== new URL(work.listingUrl).origin || link.username || link.password ||
      link.search || link.hash) return;
  const detail = link.pathname.match(/^\/(?:webtoon|uplmscg|uplms)\/detail\/code\/(\d{1,18})\/ep\/(\d+(?:\.\d+)?)\/toon\/(\d+)\/?$/);
  if (!detail) return;
  const [, episode, numberText, toon] = detail;
  const conflict = { conflict: "card_identity" };
  if (row.works.some(id => id !== toon)) return conflict;
  if (toon !== work.toonId) return;
  if (!/^[1-9]/.test(episode) || row.episodes.some(id => id !== episode)) return conflict;
  const chapter = canonical(row.label);
  if (!chapter || chapter !== canonical(numberText) ||
      row.numbers.some(n => canonical(n) !== chapter)) return conflict;
  return { chapter, episode: detail[1] };
}

export function retryDeadline(value, now = Date.now()) {
  if (value == null) return null;
  const text = value.trim();
  const until = /^\d+$/.test(text) ? now + Number(text)*1000 :
    /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(text)
      ? Date.parse(text) : NaN;
  // An invalid or unrepresentable pause must not become permission to retry.
  return Number.isSafeInteger(until) ? Math.max(now, until) : Number.MAX_SAFE_INTEGER;
}

function publicImage(raw) {
  try {
    if (!raw || /[\s\\]/.test(raw)) return;
    const url = new URL(raw, work.listingUrl);
    if (url.protocol !== "https:" || !imageHosts.has(url.hostname) || url.port ||
        url.username || url.password || url.search || url.hash ||
        !/\.(?:jpe?g|png|webp|avif)$/i.test(url.pathname)) return;
    return url.href;
  } catch { return; }
}

async function readHtml(response) {
  if (!response.body || Number(response.headers.get("content-length")) > limit) throw Error();
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    if ((size += part.byteLength) > limit) throw Error();
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

// The runner makes ONE anonymous HTTP request. The browser only parses inert HTML.
// No site scripts, embedded frames, external resources or credentials are required.
export async function inspect(html, browser) {
  const context = await browser.newContext({ offline: true, javaScriptEnabled: false, serviceWorkers: "block" });
  try {
    const page = await context.newPage();
    const rows = await page.evaluate(source => {
      const doc = new DOMParser().parseFromString(source, "text/html");
      function hidden(node) {
        for (let el = node; el; el = el.parentElement) {
          if (el.matches('[hidden],template,dialog:not([open])') ||
              el.style?.display === 'none' || el.style?.visibility === 'hidden') return true;
        }
        return false;
      }
      const login = [...doc.querySelectorAll('input[type="password"]')];
      const styled = doc.querySelector('link[rel~="stylesheet" i],style');
      const uncertain = styled && login.some(input => !hidden(input));
      const visibleLogin = !styled && login.some(input => !hidden(input));
      if (visibleLogin || (!uncertain && login.length && !doc.querySelector(".ep__episode")) ||
          /just a moment|attention required|access denied|captcha|cloudflare|forbidden|sign in|login/i.test(doc.title) ||
          doc.querySelector('form#challenge-form, #cf-challenge-running, iframe[src*="captcha"], iframe[src*="challenges.cloudflare.com"],meta[http-equiv="refresh" i]') ||
          /verify you are human|checking your browser|access denied|verifique que você é humano/i.test(doc.body?.textContent ?? "")) return null;
      if (uncertain) return { unknown: true };
      const cards = [];
      for (const label of doc.querySelectorAll(".ep__episode")) {
        if (hidden(label) || label.closest('[aria-hidden=true],aside,nav,[class*="recommend" i],[id*="recommend" i],[class*="related" i]')) continue;
        const card = label.closest("a, .ep, .eps__li, [data-episode-id]");
        if (!card || card.querySelectorAll(".ep__episode").length !== 1) continue;
        const link = card.matches("a") ? card : card.querySelector("a");
        if (!link || card.querySelectorAll("a").length > 1 || doc.querySelector("base[href]")) continue;
        const wrapper = card.closest(".ep, .eps__li, [data-episode-id]");
        const scope = wrapper && wrapper.querySelectorAll(".ep__episode").length === 1 &&
          wrapper.querySelectorAll("a").length === 1 ? wrapper : card;
        const images = [1,2,3].map(index => {
          const key = "data-ep_thumb" + index;
          const nodes = [scope, ...scope.querySelectorAll("[" + key + "]")];
          const urls = new Set(nodes.filter(el => el.hasAttribute(key)).map(el => el.getAttribute(key)));
          return urls.size > 1 ? false : [...urls][0];
        });
        // An inner anchor must not eclipse identity evidence on its enclosing card.
        const ancestors = new Set();
        for (const start of [label, link]) {
          for (let el = start; el; el = el.parentElement) ancestors.add(el);
        }
        const values = (...names) => [...ancestors].flatMap(el =>
          names.filter(name => el.hasAttribute(name)).map(name => el.getAttribute(name).trim()));
        cards.push({
          markup: card.outerHTML, label: label.textContent.trim(), href:link.getAttribute("href"), onclick:!!link.closest("[onclick]"), images,
          works: values("data-toon-id","data-toon","data-work-id","data-toon_id","data-toonid"),
          episodes: values("data-episode-id","data-episode_id","data-episodeid","data-ep-id"),
          numbers: values("data-chapter-number","data-episode-number","data-ep-number"),
        });
        if (cards.length > 1000) throw Error();
      }
      return cards;
    }, html);
    if (!rows) return { result: "restricted" };
    if (rows.unknown) return { result: "inconclusive", reason: "login_visibility" };
    const chapters = new Map();
    const episodes = new Map(), numbers = new Map();
    const conflict = reason => ({result:"inconclusive", reason, cards:rows.length});
    let ignored = 0;
    for (const row of rows) {
      const ref = episodeReference(row);
      if (!ref) { ignored++; continue; }
      if (ref.conflict) return conflict(ref.conflict);
      if (row.images.includes(false)) return conflict("thumbnail_conflict");
      const { chapter, episode } = ref;
      if (episodes.has(episode) && episodes.get(episode) !== chapter) return conflict("episode_reused");
      if (numbers.has(chapter) && numbers.get(chapter) !== episode) return conflict("chapter_reassigned");
      episodes.set(episode, chapter);
      numbers.set(chapter, episode);
      const parsed = parsePlatformChapterHtml("<a>" + row.markup + "</a>", work.listingUrl, "toomics")
        .find(item => canonical(item.number) === chapter);
      const explicit = row.images.filter(Boolean);
      if (explicit.some((url, i) => url !== row.images[i])) { ignored++; continue; }
      const raw = explicit.length ? explicit : [parsed?.thumbnailUrl];
      const images = [...new Set(raw.map(publicImage))];
      if (!images.length || images.includes(undefined)) { ignored++; continue; }
      const entry = { key: buildChapterKey("toomics", work.title, chapter), chapter, episode, images };
      const previous = chapters.get(Number(chapter));
      if (previous && JSON.stringify(previous) !== JSON.stringify(entry)) return { result: "ambiguous" };
      chapters.set(Number(chapter), entry);
    }
    const sorted = [...chapters.values()].sort((a,b) => Number(a.chapter) - Number(b.chapter));
    return { result: sorted.length ? "listing" : "inconclusive", sorted, ignored, cards: rows.length };
  } finally { await context.close(); }
}

export async function probe({ baseline, secretBaseline, requireBaseline = false, request, inspectHtml = inspect, launch = () =>
  chromium.launch({ executablePath: process.env.CHROME_PATH }) } = {}) {
  if (!isMonitorPlatformEnabled("toomics")) return { result: "paused" };
  const configured = baselineNumber(baseline);
  const saved = baselineNumber(secretBaseline);
  const previous = configured ?? saved;
  if (configured === undefined || saved === undefined ||
      (configured !== null && saved !== null && configured !== saved) ||
      (requireBaseline && previous === null)) {
    return { result: "inconclusive", reason: "history_identity" };
  }
  let status, retryAt = null;
  let response;
  let browser;
  try {
    response = await request(work.listingUrl, {
      redirect: "manual", credentials: "omit", signal: AbortSignal.timeout(15000),
      headers: { Accept: "text/html" },
    });
    status = response.status;
    retryAt = retryDeadline(response.headers.get("retry-after"));
    if (status === 401 || status === 403 || status === 429 || status === 451 ||
        response.headers.get("cf-mitigated") === "challenge") {
      return { result: "refused", status, retryAt };
    }
    if (status !== 200) return { result: status >= 300 && status < 400 ? "redirect" : "http_error", status, retryAt };
    if (!/^text\/html\b/i.test(response.headers.get("content-type") ?? "")) return { result:"inconclusive", status, retryAt };
    const html = await readHtml(response);
    browser = await launch();
    const { result, sorted, ignored, cards, reason } = await inspectHtml(html, browser);
    if (result !== "listing") return { result, status, retryAt, cards, ignored, reason };
    const candidates = previous === null ? [] : sorted.filter(item =>
      Number(item.chapter) > previous && !isAbsurdChapterOutlier(item.chapter, previous));
    return {
      result, status, retryAt, cards, ignored, chapters: sorted.length,
      images: sorted.reduce((total, item) => total + item.images.length, 0),
      latest: sorted.at(-1).chapter, candidates: previous === null ? null : candidates.length,
      // Only the optional signing step may export validated public candidates.
      payload: { ...work, platform: "toomics", chapters: candidates },
    };
  } catch {
    return { result: status === undefined ? "network_error" : "inspection_error", status, retryAt };
  } finally {
    await response?.body?.cancel().catch(() => {});
    await browser?.close().catch(() => {});
  }
}

export function summary(report) {
  const { result, status, retryAt, cards, ignored, chapters, images, latest, candidates, reason } = report;
  return { workId: work.id, result, status, retryAt, cards, ignored, chapters, images, latest, candidates, reason };
}
