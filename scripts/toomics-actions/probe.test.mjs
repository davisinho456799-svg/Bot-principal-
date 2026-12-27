import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { allowed, authorize, loadState, locateState, nextState, predecessor, singleRequest, validState } from "./gate.mjs";
import { probe, retryDeadline, summary, work } from "./probe.mjs";

let browser;
before(async () => {
  browser = await chromium.launch({executablePath:process.env.CHROME_PATH});
});
after(async () => { await browser?.close(); });

function card(n, source = "/image-" + n + ".jpg", attrs = "", id = "7189") {
  const episode = Number(n) === 123 ? "123456" : String(Math.round(Number(n)*10000));
  return '<li class="eps__li"><a href="/webtoon/detail/code/' + episode + '/ep/' + n + '/toon/' + id +
    '" ' + attrs + '><img data-src="' + source + '"><div class="ep__episode">' + n + '</div></a></li>';
}
async function fixture(html, baseline = "122") {
  const result = await probe({
    baseline, request: async () => new Response(html,{headers:{"content-type":"text/html"}}),
    launch: async () => ({newContext: opts => browser.newContext(opts), close: async () => {}}),
  });
  assert.equal(browser.contexts().length,0);
  return result;
}

test("offline DOM, existing parser, numeric order, stable identifiers and duplicate elimination",async () => {
  const report = await fixture(card("125")+card("122")+card("123.5")+card("125")+card("124"));
  assert.equal(report.status,200);
  assert.equal(report.result,"listing");
  assert.equal(report.chapters,4);
  assert.deepEqual(report.payload.chapters.map(c => c.chapter),["123.5","124","125"]);
  assert.equal(report.payload.chapters[0].episode,"1235000");
  assert.equal(report.payload.chapters[0].images[0],"https://www.toomics.com/image-123.5.jpg");
  assert.equal(new Set(report.payload.chapters.map(c => c.key)).size,3);
  assert.doesNotMatch(JSON.stringify(summary(report)),/http|payload|123456|jpg/);
});
test("numbered public thumbnails remain in slot order",async () => {
  const report = await fixture(card("123","/placeholder.jpg",
    'data-ep_thumb3="/c.jpg" data-ep_thumb1="/a.jpg" data-ep_thumb2="/b.jpg"'));
  assert.deepEqual(report.payload.chapters[0].images.map(x => new URL(x).pathname),["/a.jpg","/b.jpg","/c.jpg"]);
});
test("no baseline does not mark old releases new",async () => {
  const result = await fixture(card("123"),"");
  assert.equal(result.candidates,null);
  assert.equal(result.payload.chapters.length,0);
});
test("ambiguous numbers, untrusted URLs and another work fail closed",async () => {
  assert.equal((await fixture(card("123")+card("123","/other.png"))).result,"ambiguous");
  for (const src of ["https://example.invalid/a.png","http://thumb.toomics.com/a.png",
    "/image.jpg?token=FAKE","https://me:FAKE@www.toomics.com/x.jpg"]) {
    assert.equal((await fixture(card("123",src))).result,"inconclusive");
  }
  assert.equal((await fixture(card("123","/x.png","","777"))).result,"inconclusive");
});
test("200 alone is insufficient, challenge and login stop processing",async () => {
  for (const html of ['<title>Attention Required! | Cloudflare</title>', '<input type=password>', '<form id=challenge-form></form>']) {
    assert.equal((await fixture(html+card("124"))).result,"restricted");
  }
  assert.equal((await fixture("<main>nothing</main>")).result,"inconclusive");
});
for (const status of [401,403,429,451,302,503,200]) test("single anonymous request, stop before rendering: "+status,async () => {
  let calls = 0, starts = 0;
  const result = await probe({
    request: async (url,options) => {
      calls++;
      assert.equal(url,work.listingUrl);
      assert.equal(options.credentials,"omit");
      assert.equal(options.redirect,"manual");
      assert.deepEqual(Object.keys(options.headers),["Accept"]);
      return new Response("FAKE_SECRET", {status,headers:{"retry-after":"7200","cf-mitigated":status===200?"challenge":""}});
    },
    launch: async () => { starts++; throw Error("unexpected"); },
  });
  assert.equal(calls,1);
  assert.equal(starts,0);
  assert.equal(result.status,status);
  if (status===403) assert.ok(result.retryAt>Date.now()+7100000);
  assert.doesNotMatch(JSON.stringify(summary(result)),/FAKE/);
});
test("transport exception never returns raw error data",async () => {
  const report = await probe({request:async () => {throw Error("Cookie: FAKE");}});
  assert.equal(report.result,"network_error");
  assert.doesNotMatch(JSON.stringify(summary(report)),/FAKE/);
});

test("declines a broken image sequence and a body over the bound",async () => {
  const result = await fixture(card("123","/placeholder.jpg",'data-ep_thumb1="/1.jpg" data-ep_thumb3="/3.jpg"'));
  assert.equal(result.result,"inconclusive");
  const oversized = await probe({request:async () => new Response("small",{
    headers:{"content-length":"9999999","content-type":"text/html"}})});
  assert.equal(oversized.result,"inspection_error");
});

const hour = 3600000, now = Date.now();
const env = {
  GITHUB_ACTIONS:"true", GITHUB_SHA:"a".repeat(40), TOOMICS_APPROVED_SHA:"a".repeat(40),
  GITHUB_RUN_ATTEMPT:"1", GITHUB_RUN_ID:"20", GITHUB_RUN_NUMBER:"2",
  GITHUB_EVENT_NAME:"workflow_dispatch", PROBE_APPROVED:"true", APPROVED_RUN:"20", PREVIOUS:"19",
  TOOMICS_CLEAR_UNTIL:new Date(now+hour).toISOString(), TOOMICS_REVIEWED_RUN:"19",
};
const scheduled = {...env,GITHUB_EVENT_NAME:"schedule",TOOMICS_PERIODIC:"true"};
const success = nextState({...env,GITHUB_RUN_ID:"19"},null,{result:"listing"},now-4*hour);
const prior = {head_sha:env.GITHUB_SHA,id:19,run_number:1,status:"completed",conclusion:"success",run_attempt:1};
const active = {id:20,run_number:2,status:"in_progress",head_sha:env.GITHUB_SHA,event:env.GITHUB_EVENT_NAME,
  workflow_id:17,run_attempt:1,path:".github/workflows/toomics-public.yml"};
function api(runs = [active,prior], current = active, steps = [{name:"Consultar uma listagem pública",status:"completed",conclusion:"success",
  started_at:new Date(success.lastQuery-1000).toISOString(), completed_at:new Date(success.lastQuery+1000).toISOString()}]) {
  return async path => {
    if (path === "runs/20") return current;
    if (path === "workflows/17/runs?per_page=100") return {workflow_runs:runs};
    if (/^runs\/\d+\/attempts\/1\/jobs/.test(path)) return {jobs:[{name:"toomics-listing",steps}]};
    throw Error("unexpected API path");
  };
}
function policy(values = env) {
  const variables = Object.entries(values).filter(([k])=>k.startsWith("TOOMICS_")).map(([name,value])=>({name,value}));
  return async () => ({variables,total_count:variables.length});
}

test("initial authorization, no automatic bootstrap and strict 3 to 72 hours", () => {
  assert.ok(allowed(env,"0",null,now));
  assert.ok(!allowed(scheduled,"0",null,now));
  for (const change of [{TOOMICS_CLEAR_UNTIL:""},{TOOMICS_APPROVED_SHA:""},{GITHUB_RUN_ATTEMPT:"2"},
    {TOOMICS_INTERVAL_HOURS:"2"},{TOOMICS_INTERVAL_HOURS:"73"},{TOOMICS_INTERVAL_HOURS:"3.5"}]) {
    assert.equal(allowed({...env,...change},"0",null,now),false);
  }
  assert.ok(allowed(scheduled,"19",success,now));
  assert.ok(!allowed({...scheduled,TOOMICS_PERIODIC:"false"},"19",success,now));
  assert.ok(!allowed(scheduled,"19",{...success,sha:"b".repeat(40)},now));
});

test("review after 61 minutes cannot shorten 72 hours, even when configuration changes", () => {
  const previous = nextState({...env,GITHUB_RUN_ID:"19",TOOMICS_INTERVAL_HOURS:"72"},null,
    {result:"network_error"},now-61*60000);
  for (const who of [env,scheduled]) {
    for (const h of ["3","72"]) assert.ok(!allowed({...who,TOOMICS_INTERVAL_HOURS:h},"19",previous,now));
  }
  const later = {...env,TOOMICS_CLEAR_UNTIL:new Date(now+100*hour).toISOString()};
  assert.ok(allowed(later,"19",previous,previous.nextAllowed));
  assert.ok(!allowed({...later,TOOMICS_REVIEWED_RUN:"18"},"19",previous,previous.nextAllowed));
  assert.ok(!allowed({...later,TOOMICS_INTERVAL_HOURS:"72"},"19",success,now));
});

test("24h Retry-After persists through serialization, failure, review and restart",async () => {
  const last = now-4*hour;
  const previous = nextState({...env,GITHUB_RUN_ID:"19"},null,
    {result:"refused",retryAt:retryDeadline("86400",last)},last);
  const {mkdtempSync, mkdirSync, writeFileSync, rmSync} = await import("node:fs");
  const {tmpdir} = await import("node:os");
  const dir = mkdtempSync(tmpdir()+"/state-test-");
  try {
    const runner = {...env,RUNNER_TEMP:dir,TOOMICS_CLEAR_UNTIL:new Date(now+90*hour).toISOString()};
    assert.throws(()=>loadState(runner));
    mkdirSync(dir+"/previous-toomics");
    writeFileSync(dir+"/previous-toomics/state.json",JSON.stringify(previous));
    const stored = loadState(runner);
    assert.equal(stored.retryAt,last+24*hour);
    assert.ok(stored.refused);
    assert.ok(!allowed(runner,"19",stored,stored.retryAt-1));
    assert.ok(allowed(runner,"19",stored,stored.retryAt));
    assert.ok(!allowed({...runner,GITHUB_EVENT_NAME:"schedule",TOOMICS_PERIODIC:"true"},"19",stored,stored.retryAt));
    const later = nextState(runner,stored,{result:"listing"},stored.retryAt);
    assert.equal(later.reviewedRun,"19");
    assert.ok(!validState({...stored,nextAllowed:last+3*hour},"19"));
    assert.ok(!validState(stored,"18"));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test("honors HTTP dates and retains Retry-After on 503, malformed values block", async () => {
  const until = Math.floor((now+24*hour)/1000)*1000;
  const result = await probe({request:async()=>new Response("",{status:503,headers:{"retry-after":new Date(until).toUTCString()}})});
  assert.equal(result.retryAt,until);
  assert.equal(retryDeadline("invalid",now),Number.MAX_SAFE_INTEGER);
  assert.equal(retryDeadline("-1",now),Number.MAX_SAFE_INTEGER);
});

test("authorization expires during preparation, no request is made",async () => {
  let count = 0;
  const expiring = {...env,TOOMICS_CLEAR_UNTIL:new Date(now+5000).toISOString()};
  assert.ok(allowed(expiring,"19",success,now));
  const lock = singleRequest(expiring,api(),policy(expiring),success,()=>count++,()=>now+5001);
  await assert.rejects(lock.request("fixture",{}));
  assert.equal(lock.started,null);
  assert.equal(count,0);
});

test("revalidate approved SHA, new pauses, expiry and interval in live repository policy",async () => {
  await authorize(env,api(),policy(),success,()=>now);
  for (const change of [{TOOMICS_APPROVED_SHA:"b".repeat(40)},{TOOMICS_PAUSE_UNTIL:new Date(now+hour).toISOString()},
    {TOOMICS_CLEAR_UNTIL:new Date(now-100).toISOString()},{TOOMICS_INTERVAL_HOURS:"72"}]) {
    await assert.rejects(authorize(env,api(),policy({...env,...change}),success,()=>now));
  }
  assert.ok(!allowed({...env,TOOMICS_PAUSE_UNTIL:"invalid"},"19",success,now));
});

test("isolated job rerun, wrong attempt, stale id and wrong revision cannot reuse approval",async () => {
  for (const change of [{GITHUB_RUN_ATTEMPT:"2"},{APPROVED_RUN:"19"},{PROBE_APPROVED:"false"},{PREVIOUS:"0"}]) {
    await assert.rejects(authorize({...env,...change},api(),policy(),success,()=>now));
  }
  for (const change of [{run_attempt:2},{id:21},{head_sha:"b".repeat(40)},{run_number:3}]) {
    await assert.rejects(authorize(env,api(undefined,{...active,...change}),policy(),success,()=>now));
  }
});

test("two simultaneous calls share one claim, two active workflow runs block", async () => {
  let calls = 0;
  const lock = singleRequest(env,api(),policy(),success,()=>++calls,()=>now);
  const results = await Promise.allSettled([lock.request("fixture",{}),lock.request("fixture",{})]);
  assert.equal(calls,1);
  assert.equal(results.filter(r=>r.status==="rejected").length,1);
  await assert.rejects(predecessor(env,api([active,{...prior,status:"in_progress"}])));
});

test("a skipped run cannot erase a refusal and missing history fails closed",async () => {
  const current = {...active,run_number:3};
  const runs = [current,{...prior,id:18,run_number:2,conclusion:"skipped"},{...prior,conclusion:"failure"}];
  assert.equal(await predecessor({...env,GITHUB_RUN_NUMBER:"3"},api(runs,current)),"19");
  await assert.rejects(predecessor(env,api([active])));
  await assert.rejects(predecessor(env,api([prior])));
  await assert.rejects(predecessor(env,api(undefined,active,[])));
  assert.ok(!allowed(env,"19",null,now));
});

test("missing work, recommendation and external links containing 7189 are rejected", async () => {
  const source = card("123");
  const route = "/webtoon/detail/code/123456/ep/123/toon/7189";
  for (const replacement of ["", "/chapter/123", "https://example.invalid"+route, "//example.invalid"+route,
    "http://www.toomics.com"+route, "https://www.toomics.com@other.invalid"+route, route+"0", "/other?next="+route]) {
    assert.equal((await fixture(source.replace(route,replacement))).result,"inconclusive");
  }
  assert.equal((await fixture('<aside>'+source+'</aside>')).result,"inconclusive");
  assert.equal((await fixture(card("123","/ok.jpg",'onclick="location.href=other"'))).result,"inconclusive");
  assert.equal((await fixture(source.replace(route,"https://www.toomics.com"+route))).result,"listing");
});

test("135.5 = 135.50 and 123 = 123.0 within and across runs",async () => {
  for (const [short,long] of [["135.5","135.50"],["123","123.0"]]) {
    const a = card(short,"/known.jpg"), b = card(long,"/known.jpg");
    const combined = await fixture(a+b);
    assert.equal(combined.chapters,1);
    assert.equal(combined.payload.chapters[0].chapter,short);
    assert.equal((await fixture(a)).payload.chapters[0].key,(await fixture(b)).payload.chapters[0].key);
    assert.equal((await fixture(b,short)).candidates,0);
  }
});

test("public page with hidden login is accepted, login wall and challenge remain blocked", async () => {
  for (const attr of ["hidden",'style="display:none"','style="visibility:hidden"']) {
    const form = "<form "+attr+"><input type=password></form>";
    assert.equal((await fixture(form+card("123"))).result,"listing");
    assert.equal((await fixture(form)).result,"restricted");
    assert.equal((await fixture(form+card("123")+'<form id="challenge-form"></form>')).result,"restricted");
  }
});

test("artifact from another revision cannot authorize an external request", async () => {
  await assert.rejects(authorize(env, api([active,{...prior,head_sha:"b".repeat(40)}]), policy(), success, ()=>now));
  await assert.rejects(authorize(env, api(undefined, active,
    [{name:"Consultar uma listagem pública",status:"completed",conclusion:"failure"}]), policy(), success, ()=>now));
});

test("authentication expired immediately after the API check also blocks the request",async () => {
  let calls=0, reads=0;
  const lock=singleRequest(env, api(), policy(), success, ()=>calls++, ()=>reads++ ? now+hour : now);
  await assert.rejects(lock.request("fixture",{}));
  assert.equal(calls,0);
});

test("a run explicitly stopped before sending preserves the earlier artifact", async () => {
  const current={...active,run_number:3};
  const skipped={...prior,id:18,run_number:2,conclusion:"failure"};
  const read=api([current,skipped,prior],current);
  const previous=await predecessor({...env,GITHUB_RUN_NUMBER:"3"}, path =>
    path.startsWith("runs/18/") ? {jobs:[{name:"toomics-listing",steps:[
      {name:"Consultar uma listagem pública",status:"completed",conclusion:"failure"},
      {name:"Sem consulta externa",status:"completed",conclusion:"success"},
    ]}]} : read(path));
  assert.equal(previous,"19");
});

test("one episode cannot identify two chapters, including a card missing its image",async()=>{
  for (const src of ["/ok.png",""]) {
    const result=await fixture(card("123")+card("124",src).replace("1240000","123456"));
    assert.equal(result.result,"inconclusive");
    assert.equal(summary(result).reason,"episode_reused");
    assert.equal(result.payload,undefined);
  }
});
test("identical rows deduplicate and a different work has its own episode namespace",async()=>{
  const row=card("123");
  const result=await fixture(row+row+card("124","/x.png","","777").replace("1240000","123456"));
  assert.equal(result.chapters,1);
  assert.equal(result.payload.chapters[0].chapter,"123");
});
test("one chapter cannot have two episode IDs",async()=>{
  const result=await fixture(card("123")+card("123.0").replace("123456","654321"));
  assert.equal(result.reason,"chapter_reassigned");
});
test("outer and inner work, episode and chapter must agree",async()=>{
  const outer=(attr,row=card("123"))=>'<section '+attr+'>'+row+'</section>';
  for(const bad of [outer('data-toon-id="777"'),outer('data-episode-id="999"'),
    outer('data-chapter-number="125"'),outer('data-toon-id="7189"',card("123","/i.jpg","","777")),
    card("123","/i.jpg",'data-work-id="777"'),card("123").replace("/ep/123/","/ep/124/")]){
    assert.equal((await fixture(bad+card("125"))).reason,"card_identity");
  }
  const attrs='data-toon-id="7189" data-episode-id="123456" data-chapter-number="123.0"';
  assert.equal((await fixture(outer(attrs))).result,"listing");
  assert.equal((await fixture(outer(attrs,card("123").replace('href="/','href="https://other.invalid/')))).result,"inconclusive");
});
test("legacy decimal keys use the registered namespace only",async()=>{
  for(const [old,n] of [["135.50","135.5"],["123.0","123"],["00123","123"]]){
    const key=(await fixture(card(n))).payload.chapters[0].key;
    const historical=key.slice(0,key.lastIndexOf("|")+1)+old;
    assert.equal((await fixture(card(n),historical)).candidates,0);
    assert.equal((await fixture(card(n),key)).candidates,0);
    assert.equal((await fixture(card("136"),historical)).candidates,1);
  }
  for(const baseline of ["toomics|other|123","lezhin|someone stop her|123","123|123","123,5"]){
    let calls=0;
    const r=await probe({baseline,request:()=>calls++});
    assert.equal(r.reason,"history_identity");
    assert.equal(calls,0);
  }
});
test("external styles make login visibility uncertain, explicit controls retain priority",async()=>{
  const css='<link rel="stylesheet" href="/site.css">';
  const form='<form class="popup"><input type="password"></form>';
  for(const html of [css+form,css+form+card("123"),'<style>.popup{display:none}</style>'+form+card("123")]){
    const r=await fixture(html);
    assert.equal(r.result,"inconclusive");
    assert.equal(r.reason,"login_visibility");
  }
  assert.equal((await fixture(css+form+'<form id="challenge-form"></form>'+card("123"))).result,"restricted");
  assert.equal((await fixture(css+'<template>'+form+'</template>'+card("123"))).result,"listing");
  assert.equal((await fixture(css+'<div hidden>'+form+'</div>'+card("123"))).result,"listing");
});
test("walk past 100 runs without skipping the required record or accepting gaps",async()=>{
  const current={...active,run_number:102};
  const first=[current,...Array.from({length:99},(_,i)=>({...prior,id:500-i,run_number:101-i,conclusion:"skipped"}))];
  const read=api(first,current);
  const lookup=second=>predecessor({...env,GITHUB_RUN_NUMBER:"102"},path=>
    path.endsWith("&page=2")?{workflow_runs:second}:read(path),success);
  const older={...prior,id:30,run_number:2,conclusion:"skipped"};
  assert.equal(await lookup([older,prior]),"19");
  await assert.rejects(lookup([prior]));
  await assert.rejects(lookup([]));
});
test("expired or unavailable state never falls back to bootstrap or an older run",async()=>{
  const review={...env,TOOMICS_STATE_BACKUP:JSON.stringify(success)};
  for(const state of [null,{...success,retryAt:undefined},{...success,runId:"18"}]){
    const lock=singleRequest(review,api(),policy(review),state,()=>assert.fail("sent"));
    await assert.rejects(lock.request("fixture",{}));
    assert.equal(lock.started,null);
  }
  await assert.rejects(predecessor(env,async()=>{throw Error("unavailable")}));
});
test("independent backup detects inconsistent state and cannot lift a refusal",async()=>{
  const check=saved=>authorize(env,api(),policy({...env,TOOMICS_STATE_BACKUP:JSON.stringify(saved)}),success,()=>now);
  await check(success);
  await assert.rejects(check({...success,requiresReview:true,refused:true}));
  await assert.rejects(check({...success,runId:"17",lastQuery:now-5*hour,nextAllowed:now+hour}));
  await assert.rejects(check({}));
});
test("server timestamps reject stale state or a recent completion",async()=>{
  for(const end of [null,now,success.lastQuery-120000]){
    const step={name:"Consultar uma listagem pública",status:"completed",conclusion:"success",
      started_at:new Date(success.lastQuery-1000).toISOString(),completed_at:end && new Date(end).toISOString()};
    await assert.rejects(authorize(env,api(undefined,active,[step]),policy(),success,()=>now));
  }
});
test("artifact metadata: expiration, deletion, duplicates and wrong run stop recovery",async()=>{
  const item={name:"toomics-state-19",expired:false,expires_at:new Date(now+hour).toISOString(),
    size_in_bytes:230,workflow_run:{id:19}};
  const locate=artifacts=>locateState(env,path=>path==="runs/19/artifacts?name=toomics-state-19"
    ? {total_count:artifacts.length,artifacts}:api()(path));
  assert.equal(await locate([item]),"19");
  for(const list of [[],[item,item],[{...item,expired:true}],[{...item,expires_at:new Date(now-hour).toISOString()}],
    [{...item,workflow_run:{id:18}}],[{...item,size_in_bytes:0}]]) await assert.rejects(locate(list));
});

import {generateKeyPairSync,verify} from "node:crypto";
import {select,signedResult} from "./result.mjs";
const keys = generateKeyPairSync("ed25519");
const context = {GITHUB_RUN_ID:"22",RESULT_WORKFLOW_ID:"17",GITHUB_SHA:"a".repeat(40),
  TOOMICS_APPROVED_SHA:"a".repeat(40),GITHUB_RUN_ATTEMPT:"1",GITHUB_EVENT_NAME:"workflow_dispatch",
  GITHUB_REF:"refs/heads/dev/toomics-actions",GITHUB_REPOSITORY:"davisinho456799-svg/Bot-principal-"};
test("blocked and empty listings produce no export",()=>{
  assert.throws(()=>select({result:"listing",status:403}));
  assert.equal(select({result:"listing",status:200,payload:{...work,platform:"toomics",chapters:[]}}),null);
});
test("offline listing -> signed result, scoped metadata and no extra fields",async()=>{
  const report = await fixture(card("123")+card("124.5"));
  const payload = select(report);
  payload.cookie="redaction-fixture";
  const out=JSON.parse(signedResult(payload,context,keys.privateKey));
  assert.ok(verify(null,Buffer.from(out.data),keys.publicKey,Buffer.from(out.signature,"base64")));
  assert.ok(!out.data.includes("redaction-fixture"));
  assert.deepEqual(JSON.parse(out.data).payload.chapters.map(c=>c.chapter),["123","124.5"]);
  for(const change of [{GITHUB_SHA:"b".repeat(40)},{GITHUB_EVENT_NAME:"push"},{GITHUB_RUN_ATTEMPT:"2"},{GITHUB_REF:"refs/heads/bot"}])
    assert.throws(()=>signedResult(payload,{...context,...change},keys.privateKey));
  payload.chapters[0].images[0]+="?token=fake";
  assert.throws(()=>signedResult(payload,context,keys.privateKey));
});

test("outer card preserves ordered thumbnails and rejects conflicting slots", async () => {
  const wrap = html => html.replace('<li ', '<li data-ep_thumb2="/b.jpg" data-ep_thumb1="/a.jpg" ');
  const report = await fixture(wrap(card("123")));
  assert.deepEqual(report.payload.chapters[0].images.map(x => new URL(x).pathname), ["/a.jpg","/b.jpg"]);
  const conflict = await fixture(wrap(card("123","/placeholder.jpg",'data-ep_thumb1="/other.jpg"')));
  assert.equal(conflict.result,"inconclusive");
  const mixed = await fixture(wrap(card("123","/placeholder.jpg",'data-ep_thumb1="/other.jpg"')) + card("124"));
  assert.equal(mixed.result,"inconclusive");
  assert.equal(mixed.payload,undefined);
});

for (const [name, baseline, secretBaseline, accepted] of [
  ["secret only", "", "122.00", true],
  ["variable only", "122", "", true],
  ["compatible historical key", "122.0", "toomics|someone stop her|122", true],
  ["conflict", "122", "122.5", false],
  ["invalid variable", "invalid", "122", false],
  ["invalid secret", "122", "other|122", false],
  ["missing for export", "", "", false],
]) test("export baseline: " + name, async () => {
  let calls = 0;
  const result = await probe({
    baseline, secretBaseline, requireBaseline: true,
    request: async () => { calls++; return new Response(card("123"), {headers:{"content-type":"text/html"}}); },
    launch: async () => ({newContext: opts => browser.newContext(opts), close: async () => {}}),
  });
  assert.equal(calls, accepted ? 1 : 0);
  if (accepted) assert.deepEqual(result.payload.chapters.map(c=>c.chapter), ["123"]);
  else assert.equal(result.reason, "history_identity");
  assert.doesNotMatch(JSON.stringify(summary(result)), /122|other\|/);
});
