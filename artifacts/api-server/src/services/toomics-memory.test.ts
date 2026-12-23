import { it, expect, vi } from "vitest";
import { chromium } from "playwright";
import { readFileSync, readdirSync } from "node:fs";
import { CapturePages, recoverPages } from "./capture-pages";

// Linux RSS sums can double-count shared Chromium pages. Synthetic workload only.
function rss(root: number) {
  const stats = readdirSync("/proc").filter(x=>/^\d+$/.test(x)).flatMap(pid=>{
    try {
      const stat = readFileSync("/proc/"+pid+"/status","utf8");
      return [{pid:+pid,parent:Number(stat.match(/PPid:\s+(\d+)/)?.[1]),kb:Number(stat.match(/VmRSS:\s+(\d+)/)?.[1]??0)}];
    } catch { return []; }
  });
  const sum = (pid:number):number => stats.filter(s=>s.parent===pid).reduce((total,s)=>total+sum(s.pid),stats.find(s=>s.pid===pid)?.kb??0);
  return Math.round(sum(root)/1024);
}

const stress = process.env.PHASE5_STRESS === "1";
it("measures offline Chromium with two contexts and closes only owned popups after cancellation or capture errors", async ()=>{
  const server = await chromium.launchServer({executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH});
  try {
    const browser = await chromium.connect(server.wsEndpoint());
    let primary = await browser.newContext({offline:true});
    const other = await browser.newContext({offline:true});
    const unrelated = await other.newPage();
    const samples: number[][] = [];
    const sample = () => samples.push([primary.pages().length,other.pages().length,rss(server.process().pid!),Math.round(process.memoryUsage().rss/1048576),browser.contexts().length]);
    sample();
    for(let i=0;i<(stress ? 100 : 4);i++){
      const cancel = new AbortController();
      const pages = new CapturePages(cancel.signal);
      const parallel = new CapturePages();
      const failClose = stress && i%5 === 3;
      try {
        const page = pages.track(await primary.newPage());
        const sibling = stress ? parallel.track(await primary.newPage()) : undefined;
        await page.setContent("<h1>Prévia local</h1><canvas width=900 height=600></canvas>");
        await Promise.all([page.waitForEvent("popup"),page.evaluate(()=>{ window.open("about:blank"); })]);
        await Promise.all([page.screenshot(), sibling?.screenshot()]);
        sample();
        if (failClose) {
          vi.spyOn(page, "close").mockRejectedValueOnce(new Error("busy")).mockRejectedValueOnce(new Error("busy"));
        } else if (stress ? i%5 === 1 : i%2) cancel.abort();
        else if (!stress || i%5 === 2) await expect(page.screenshot({clip:{x:0,y:0,width:0,height:0}})).rejects.toThrow();
        expect(await pages.dispose()).toBe(failClose ? 1 : 0);
        if (failClose) {
          expect(await recoverPages(primary)).toBe(0);
          vi.mocked(page.close).mockRestore();
        }
        if (sibling) expect(sibling.isClosed()).toBe(false);
      } finally {
        await pages.dispose();
        expect(await parallel.dispose()).toBe(0);
      }
      expect(primary.pages()).toHaveLength(0);
      if (stress && process.env.PHASE5_KEEP_CONTEXT !== "1" && (i+1)%20 === 0) {
        await primary.close();
        primary = await browser.newContext({offline:true});
      }
      expect(unrelated.isClosed()).toBe(false);
      expect(browser.contexts()).toHaveLength(2);
      sample();
    }
    console.log("PHASE5_RSS",JSON.stringify(samples));
    await primary.close();
    expect(unrelated.isClosed()).toBe(false);
    await other.close();
    await browser.close();
  } finally { await server.kill(); }
}, stress ? 240000 : 45000);
