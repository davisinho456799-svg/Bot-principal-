import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { appendFileSync } from 'node:fs';
import { buildReleaseBannerSvg } from '../artifacts/api-server/src/services/release-banner.ts';
import { fetchPageHtml, failedCheck, waitingForRetry } from '../artifacts/api-server/src/services/monitor-listing.ts';

// Resolve the project's extensionless TS imports without installing the workspace.
registerHooks({
  resolve(id, context, next) {
    if (id.startsWith('.') && !id.endsWith('.ts') && context.parentURL?.endsWith('.ts')) {
      return next(id + '.ts', context);
    }
    return next(id, context);
  }
});
const { ToomicsParser } = await import('../artifacts/api-server/src/services/parsers/toomics-parser.ts');
const { GenericParser } = await import('../artifacts/api-server/src/services/parsers/generic-parser.ts');
const { chromium } = createRequire(import.meta.url)('playwright-core');
const start = performance.now();
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' });
  const listingUrl = 'https://fixture.invalid/list';
  await page.setContent('<a data-episode="42" href="/chapter/42"><img data-src="/42.jpg" alt="Chapter 42">Chapter 42</a>');
  const context = { listingUrl, platform: 'toomics', workTitle: 'Obra de teste', html: await page.content() };
  globalThis.fetch = async () => { throw new Error('Consulta externa inesperada'); };
  for (const parser of [new ToomicsParser(), new GenericParser()]) {
    const cards = await parser.parse(context);
    assert.deepEqual(cards.map(c => c.number), ['42']);
    assert.equal(cards[0].thumbnailUrl, 'https://fixture.invalid/42.jpg');
    console.log(parser.name, 'OK');
  }
  await page.setContent(buildReleaseBannerSvg(920, context.workTitle, ['42'], 'dark'));
  const banner = page.locator('svg');
  assert.match(await banner.innerText().catch(() => banner.textContent()), /CAP\. 42/);
  const png = await banner.screenshot({ path: 'notificacao.png' });
  assert.equal(png.readUInt32BE(16), 920);
  assert.equal(png.readUInt32BE(20), 84);
  globalThis.fetch = async () => new Response(null, { status: 403 });
  await assert.rejects(fetchPageHtml(listingUrl, 'toomics'), error => {
    assert.equal(error.status, 403);
    const update = failedCheck(error, 'ok');
    assert.ok(!('lastCheckedAt' in update));
    assert.ok(waitingForRetry(update.lastStatus));
    return true;
  });
  const result = 'Chromium ' + browser.version() + ' | Toomics e genérico OK | PNG 920×84 OK | 403 simulado OK | ' +
    Math.round(performance.now() - start) + ' ms | Pico de memória do Node ' +
    Math.ceil(process.resourceUsage().maxRSS / 1024) + ' MiB';
  console.log(result);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, result + '\n');
} finally {
  await browser.close();
}
