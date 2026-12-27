import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createHash,generateKeyPairSync} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {signedResult} from './result.mjs'
import {startArtifactCheck} from '../../artifacts/api-server/src/services/toomics-artifact.mjs'

const {privateKey,publicKey}=generateKeyPairSync('ed25519')
const repo='davisinho456799-svg/Bot-principal-',sha='a'.repeat(40)
const env={TOOMICS_ARTIFACT_MODE:'deliver',TOOMICS_RESULT_WORKFLOW:'462898346',TOOMICS_RESULT_RUN:'456',
 TOOMICS_RESULT_SHA:sha,TOOMICS_SIGNING_PUBLIC_KEY:publicKey.export({type:'spki',format:'pem'}),GITHUB_ARTIFACT_TOKEN:'example'}
const pair=Number(process.env.LAB_PAIR||0)
const multi=process.env.LAB_MULTI==='1'
const fixture={platform:'toomics',id:1,toonId:'7189',title:'Someone Stop Her!',listingUrl:'https://www.toomics.com/uplmscg/episode/toon/7189',
 chapters:['123','135.5','136',...(multi?['136.5','137']:[])].map((chapter,i)=>({chapter,key:'toomics|someone stop her|'+chapter,episode:String(i+1),images:pair?['main','left','right'].slice(-pair).map(side=>'https://thumb.toomics.com/'+side+'/'+chapter+'.jpg'):['https://thumb.toomics.com/'+chapter+'.jpg']}))}
// Optional contract check against a trusted local checkout of dev/toomics-actions.
async function parsedFixture(root){
  const {pathToFileURL}=await import('node:url')
  const {resolve}=await import('node:path')
  const entry=file=>pathToFileURL(resolve(root,'scripts/toomics-actions',file)).href
  const {probe}=await import(entry('probe.mjs'))
  const {select,signedResult:sign}=await import(entry('result.mjs'))
  const attrs=n=>pair?['main','left','right'].slice(-pair).map((side,i)=>
    `data-ep_thumb${i+1}="https://thumb.toomics.com/${side}/${Number(n)}.jpg"`).join(' '):''
  const card=n=>`<li class="eps__li" ${attrs(n)}><a href="/webtoon/detail/code/${Number(n)*10000}/ep/${n}/toon/7189"><img data-src="https://thumb.toomics.com/${Number(n)}.jpg"><div class="ep__episode">${n}</div></a></li>`
  const numbers=multi?['137','136.50','136','136.5','135.50']:['136','135.50']
  let calls=0
  const result=await probe({baseline:'135.50',request:async(url,options)=>{
    calls++
    assert.equal(url,fixture.listingUrl)
    assert.equal(options.credentials,'omit')
    return new Response(numbers.map(card).join(''),{headers:{'content-type':'text/html'}})
  }})
  assert.equal(calls,1)
  assert.equal(result.result,'listing')
  const payload=select(result)
  assert.deepEqual(payload.chapters.map(c=>c.chapter),multi?['136','136.5','137']:['136'])
  return {payload,sign}
}
const {payload,sign}=process.env.LAB_PRODUCER_ROOT?
  await parsedFixture(process.env.LAB_PRODUCER_ROOT):{payload:fixture,sign:signedResult}
const data=sign(payload,{GITHUB_REPOSITORY:repo,GITHUB_REF:'refs/heads/dev/toomics-actions',GITHUB_EVENT_NAME:'workflow_dispatch',
 GITHUB_RUN_ATTEMPT:'1',GITHUB_RUN_ID:'456',RESULT_WORKFLOW_ID:'462898346',GITHUB_SHA:sha,TOOMICS_APPROVED_SHA:sha},privateKey)
const zip=execFileSync('python3',['-B','-c','import sys,zipfile,io; b=io.BytesIO(); z=zipfile.ZipFile(b,"w",zipfile.ZIP_DEFLATED); z.writestr("result.json",sys.stdin.buffer.read()); z.close();sys.stdout.buffer.write(b.getvalue())'],{input:data})
const run={id:456,path:'.github/workflows/toomics-public.yml',head_branch:'dev/toomics-actions',head_sha:sha,
 workflow_id:462898346,event:'workflow_dispatch',head_repository:{full_name:repo},created_at:new Date().toISOString(),status:'completed',conclusion:'success',run_attempt:1}
const a={id:22,name:'toomics-result-456',size_in_bytes:zip.length,digest:'sha256:'+createHash('sha256').update(zip).digest('hex'),expired:false,workflow_run:{id:456,head_sha:sha}}
import {startDelivery,thumbnail,privateArtifactPreview} from '../../artifacts/api-server/src/services/toomics-worker.mjs'
import pg from 'pg'
import fs from 'node:fs'
import sharp from 'sharp'
globalThis.fetch=()=>{throw Error('offline')}
const [host]=process.argv.slice(2)
assert.match(host,/^\/tmp\/receiver-pg\.[a-zA-Z0-9]{8}$/)
const pool=new pg.Pool({host,user:'lab',database:'postgres',port:5432,ssl:false,max:10})
const query=(sql,args)=>pool.query(sql,args).then(x=>x.rows)
const [server]=await query("SELECT version(),inet_server_addr() addr,current_setting('data_directory') dir")
assert.equal(server.addr,null)
assert.equal(server.dir,host+'/data')
console.log(server.version.split(' on ')[0])
const channel='100000000000000001',bot='100000000000000002'
const title='Someone Stop Her!',listingUrl='https://www.toomics.com/uplmscg/episode/toon/7189'
const img=await sharp({create:{width:240,height:140,channels:3,background:'#147795'}}).png().toBuffer()
 await pool.query(`CREATE TABLE monitored_works(id int primary key,title text,platform text,listing_url text,active boolean,chapters_seen int default 0,last_published_at timestamptz,updated_at timestamptz);
 CREATE TABLE monitor_history(work_id int, chapter_number text,notified_at timestamptz);
 CREATE TABLE detected_chapters(work_id int,chapter_number text,chapter_key text,thumbnail_url text,published_at timestamptz,delivery_pending boolean,unique(work_id,chapter_key));
 INSERT INTO monitor_history VALUES(1,'123.0');
 INSERT INTO detected_chapters VALUES(1,'135.50');`)
 await query("INSERT INTO monitored_works VALUES(1,$1,'toomics',$2,true)",[title,listingUrl])
 await pool.query(fs.readFileSync('docs/toomics-deliveries.proposal.sql','utf8'))
await pool.query("ALTER TABLE monitored_works ADD COLUMN last_status text default 'ok'; CREATE TABLE monitor_config(id int,discord_channel_id text); INSERT INTO monitor_config VALUES(1,'100000000000000001')")
Object.assign(env,{TOOMICS_DELIVERY_CHANNEL:channel,TOOMICS_HANDOFF:'exclusive-v1'})
const messages=[]
let images=0
const client={isReady:()=>true,user:{id:bot},channels:{fetch:async()=>({
 id:channel,type:0,guildId:'lab',messages:{fetch:async()=>messages},
 send:async m=>{
   assert.match(m.content,multi?/3 capítulos novos · capítulos 136, 136.5, 137$/:/capítulo 136$/)
   if(pair){
     const {data,info}=await sharp(m.files[0].attachment).removeAlpha().raw().toBuffer({resolveWithObject:true})
     assert.equal(info.width,1024)
     assert.equal(info.height,multi?570:246)
     const sample=(x,y)=>data.subarray((y*1024+x)*3,(y*1024+x)*3+3).toString('hex')
     assert.equal(sample(0,0),'fffaf3')
     for(const [i,color] of ['147795','d58b09','9837a1'].slice(0,multi?3:1).entries()){
       const y=84+i*162+81
       assert.equal(sample(62,y),color)
       assert.equal(sample(116,y),'202122')
       assert.equal(sample(170,y),'ff0055')
     }
   }else if(multi){
     const {data,info}=await sharp(m.files[0].attachment).removeAlpha().raw().toBuffer({resolveWithObject:true})
     for(const [index,color] of ['147795','d58b09','9837a1'].slice(0,multi?3:1).entries()){
       const pos=((info.height-70-(2-index)*148)*info.width+120)*3
       assert.equal(data.subarray(pos,pos+3).toString('hex'),color)
     }
   }
   assert.equal((await sharp(m.files[0].attachment).metadata()).width,pair?1024:920)
   messages.push({id:'100000000000000003',author:{id:bot},channelId:channel,attachments:m.files})
   throw Error('lost ack')
 }})}}
async function request(url,options){
 if(url.startsWith('https://thumb.toomics.com/')){
   assert.equal(options.credentials,'omit')
   assert.equal(options.headers,undefined)
   images++
   assert.ok(!url.includes("/main/"))
   const color=url.includes("/right/")?"#ff0055":url.endsWith('/137.jpg')?'#9837a1':url.endsWith('/136.5.jpg')?'#d58b09':null
   const image=color?await sharp({create:{width:240,height:140,channels:3,background:color}}).png().toBuffer():img
   return new Response(image,{headers:{'content-type':'image/png'}})
 }
 if(url==='https://x.blob.core.windows.net/zip')return new Response(zip)
 if(url.endsWith('/zip'))return new Response(null,{status:302,headers:{location:'https://x.blob.core.windows.net/zip'}})
 if(url.includes('/artifacts?'))return Response.json({total_count:1,artifacts:[a]})
 return Response.json({workflow_runs:[run]})
}
const go=()=>startDelivery(pool,console,client,env,request,sharp)
await assert.rejects(thumbnail(payload.chapters[0].images[0],async()=>new Response(null,{status:403})),e=>e.refusal)
await pool.query("UPDATE monitored_works SET last_status='Check failed: denied|retry=9999999999999'")
assert.equal(await go(),'review')
assert.equal(images,0)
await pool.query("UPDATE monitored_works SET last_status='ok'")
const previewEnv={...env,TOOMICS_ARTIFACT_MODE:'preview'}
const selected={platform:'toomics',id:1,lastStatus:'ok'}
const reader=await pool.connect()
let preview
try{
  await reader.query('BEGIN READ ONLY')
  for(const [w,ch,e] of [[selected,channel,env],[selected,'100000000000000009',previewEnv],
    [{...selected,id:2},channel,previewEnv],[{...selected,lastStatus:'Check failed: denied|retry=9999999999999'},channel,previewEnv]]){
    let calls=0
    await assert.rejects(privateArtifactPreview(reader,w,ch,e,async()=>{calls++;throw Error()},sharp))
    assert.equal(calls,0)
  }
  preview=await privateArtifactPreview(reader,selected,channel,previewEnv,request,sharp)
  assert.ok(Buffer.isBuffer(preview))
  assert.equal(messages.length,0)
  assert.equal(images,(pair?2:1)*(multi?3:1))
  images=0
}finally{
  await reader.query('ROLLBACK')
  reader.release()
}
await Promise.all([go(),go()])
assert.equal(messages.length,1)
assert.equal(images,(pair?2:1)*(multi?3:1))
await startDelivery(pool,console,client,env,globalThis.fetch,sharp)
assert.equal(await go(),'known')
assert.deepEqual(preview,messages[0].attachments[0].attachment)
const previous=images
assert.equal(await privateArtifactPreview(pool,selected,channel,previewEnv,request,sharp),null)
assert.equal(images,previous)
console.log('PASS private read-only preview, identical bytes, permissions and already known')
assert.equal(messages.length,1)
assert.deepEqual(await query("SELECT chapter_number FROM monitor_history ORDER BY chapter_number"),[{chapter_number:'123.0'},{chapter_number:'136'},...(multi?[{chapter_number:'136.5'},{chapter_number:'137'}]:[])])
await pool.end()
console.log('PASS signed transfer, concurrent reservation, image, uncertain send, reconciliation and replay')
const {guardedLookup}=await import('../../artifacts/api-server/src/services/monitor-listing.ts')
const {PauseStore}=await import('../../artifacts/api-server/src/services/toomics-pause.ts')
const work={id:1,platform:'toomics',lastStatus:'ok'}
const before=Date.now()
await assert.rejects(guardedLookup(work,lease=>thumbnail(payload.chapters[0].images[0],
 async()=>new Response(null,{status:403,headers:{'retry-after':'86400'}}),lease)),e=>e.status===403)
const reopened=new PauseStore(process.env.TOOMICS_PAUSE_DIR)
assert.ok(await reopened.deadline(1)>=before+86400000)
let touched=false
await assert.rejects(guardedLookup(work,async()=>{touched=true}),e=>e.reason==='paused')
assert.equal(touched,false)
console.log('PASS 403 persisted across store reopening, 24h Retry-After and blocked next call')
const {watchDelivery}=await import('../../artifacts/api-server/src/services/toomics-worker.mjs')
const opts={...env,TOOMICS_FOLLOW_SIGNED:'true'}
const timers=[]
let ticks=0
const poll=()=>watchDelivery(pool,console,client,opts,async()=>++ticks===1?'known':'review',
 (fn,ms)=>{assert.equal(ms,900000); timers.push(fn);return {unref(){}}})
await Promise.all([poll(),poll()])
assert.equal(ticks,1)
await timers.shift()()
assert.equal(ticks,2)
assert.equal(timers.length,0)
console.log('PASS single watcher and stop on review')
