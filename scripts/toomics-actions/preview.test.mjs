import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createHash,generateKeyPairSync} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {signedResult} from './result.mjs'
import {startArtifactCheck} from '../../artifacts/api-server/src/services/toomics-artifact.mjs'

const {privateKey,publicKey}=generateKeyPairSync('ed25519')
const repo='davisinho456799-svg/Bot-principal-',sha='a'.repeat(40)
const env={TOOMICS_ARTIFACT_MODE:'preview',TOOMICS_RESULT_WORKFLOW:'123',TOOMICS_RESULT_RUN:'456',
 TOOMICS_RESULT_SHA:sha,TOOMICS_SIGNING_PUBLIC_KEY:publicKey.export({type:'spki',format:'pem'}),GITHUB_ARTIFACT_TOKEN:'example'}
const payload={platform:'toomics',id:1,toonId:'7189',title:'Someone Stop Her!',listingUrl:'https://www.toomics.com/uplmscg/episode/toon/7189',
 chapters:['123','135.5','136'].map((chapter,i)=>({chapter,key:'toomics|someone stop her|'+chapter,episode:String(i+1),images:['https://thumb.toomics.com/a.jpg']}))}
const data=signedResult(payload,{GITHUB_REPOSITORY:repo,GITHUB_REF:'refs/heads/dev/toomics-actions',GITHUB_EVENT_NAME:'workflow_dispatch',
 GITHUB_RUN_ATTEMPT:'1',GITHUB_RUN_ID:'456',RESULT_WORKFLOW_ID:'123',GITHUB_SHA:sha,TOOMICS_APPROVED_SHA:sha},privateKey)
const zip=execFileSync('python3',['-B','-c','import sys,zipfile,io; b=io.BytesIO(); z=zipfile.ZipFile(b,"w",zipfile.ZIP_DEFLATED); z.writestr("result.json",sys.stdin.buffer.read()); z.close();sys.stdout.buffer.write(b.getvalue())'],{input:data})
const run={id:456,path:'.github/workflows/toomics-public.yml',head_branch:'dev/toomics-actions',head_sha:sha,
 workflow_id:123,event:'workflow_dispatch',head_repository:{full_name:repo},created_at:new Date().toISOString(),status:'completed',conclusion:'success',run_attempt:1}
const a={id:22,name:'toomics-result-456',size_in_bytes:zip.length,digest:'sha256:'+createHash('sha256').update(zip).digest('hex'),expired:false,workflow_run:{id:456,head_sha:sha}}
async function trial({fault,config={},metadata={},job={},rows=[{total:2,invalid:0,latest:'135.50'}],location='https://x.blob.core.windows.net/zip'}={}){
 const logs=[],calls=[],sql=[]
 const logger={warn:m=>logs.push(m),info:m=>logs.push(m)}
 const request=async(url,opts)=>{
  calls.push([url,opts])
  if(fault==='api-denied')return new Response(null,{status:403})
  if(url===location){
   if(fault==='timeout')throw Error('example signed URL')
   if(fault==='truncated')return new Response(zip.subarray(0,20))
   if(fault==='storage-denied')return new Response(null,{status:403})
   if(fault==='storage-down')return new Response(null,{status:503})
   return new Response(zip)
  }
  if(url.endsWith('/zip'))return new Response(null,{status:302,headers:{location}})
  if(url.includes('/artifacts?'))return Response.json({total_count:1,artifacts:[{...a,...metadata}]})
  return Response.json({workflow_runs:[{...run,...job}]})
 }
 const counts=await startArtifactCheck({query:q=>{sql.push(q);if(fault==='db')throw Error('example database');return {rows}}},logger,{...env,...config},request)
 assert.ok(!JSON.stringify(logs).includes('example'))
 return {counts,logs,calls,sql}
}
test('off by default',async()=>assert.equal((await trial({config:{TOOMICS_ARTIFACT_MODE:undefined}})).calls.length,0))
test('signed result, single read, no credentials on storage',async()=>{
 const {counts,calls,sql}=await trial()
 assert.deepEqual(counts,{received:3,aboveHistory:1})
 assert.equal(calls.length,5)
 assert.equal(calls.at(-2)[1].headers,undefined)
 assert.equal(sql.length,1)
 assert.doesNotMatch(sql[0].text,/insert|update|delete/i)
})
for(const [name,options] of Object.entries({
 rerun:{job:{run_attempt:2}},branch:{job:{head_branch:'bot'}},path:{job:{path:'other'}},
 wrongRun:{metadata:{workflow_run:{id:1}}},expired:{metadata:{expired:true}},digest:{metadata:{digest:'bad'}},
 redirect:{location:'https://example.invalid/'},missingKey:{config:{TOOMICS_SIGNING_PUBLIC_KEY:''}}
}))test(name,async()=>{const t=await trial(options);assert.equal(t.sql.length,0);assert.equal(t.counts,undefined);assert.equal(t.logs.length,1)})
test('absent work or ambiguous history fails closed',async()=>{
 for(const rows of [[],[{total:1,invalid:1,latest:'1'}],[{total:0,invalid:0,latest:null}]])
   assert.equal((await trial({rows})).counts,undefined)
})
for(const fault of ['api-denied','storage-denied','storage-down','timeout','truncated','db']){
 test('preview fails safely on '+fault,async()=>{
  const t=await trial({fault})
  assert.equal(t.counts,undefined)
  assert.equal(t.sql.length,fault==='db'?1:0)
  assert.equal(t.calls.length,fault==='api-denied'?1:fault==='db'?5:4)
  assert.equal(t.logs.length,1)
  assert.match(t.logs[0],/inconclusivo/)
  if(t.calls.length===4){
   const [,options]=t.calls.at(-1)
   assert.equal(options.credentials,'omit')
   assert.equal(options.redirect,'error')
   assert.equal(options.headers,undefined)
  }
 })
}
for(const [name,options] of Object.entries({
 stale:{job:{created_at:new Date(Date.now()-25*3600000).toISOString()}},
 foreignRepo:{job:{head_repository:{full_name:'untrusted/repo'}}},
 wrongSHA:{job:{head_sha:'b'.repeat(40)}},
 scheduled:{job:{event:'schedule'}},
 simulated:{metadata:{name:'simulated-result-456'}},
 oversized:{metadata:{size_in_bytes:400000}},
 badKey:{config:{TOOMICS_SIGNING_PUBLIC_KEY:generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'})}},
 missingToken:{config:{GITHUB_ARTIFACT_TOKEN:''}}
}))test('reject '+name+' before database access',async()=>{
 const t=await trial(options)
 assert.equal(t.counts,undefined)
 assert.equal(t.sql.length,0)
 assert.equal(t.logs.length,1)
})

import {consumer} from '../../artifacts/api-server/src/services/toomics-artifact.mjs'
for(const [name,change,expected] of [
 ['signed latest',{},'sent'],['failure',{conclusion:'failure'}],['isolated rerun',{run_attempt:2}],
 ['other hash',{head_sha:'b'.repeat(40)}],['before floor',{id:440}],['queue',{status:'queued'},'waiting'],
 ['race',{}],['no artifact',{},'empty'],['expired',{ }]
])test('follow '+name,async()=>{
 let calls=0, accepted=0
 const request=async url=>{
   calls++
   if(url.endsWith('/zip'))return new Response(null,{status:302,headers:{location:'https://x.blob.core.windows.net/a'}})
   if(url.endsWith('/a'))return new Response(zip)
   if(url.includes('/artifacts?'))return Response.json(name==='no artifact'?{total_count:0,artifacts:[]}:
     {total_count:1,artifacts:[{...a,expired:name==='expired'}]})
   const update=name==='race'&&calls>1?{id:457}:change
   return Response.json({workflow_runs:[{...run,...update},run]})
 }
 const scan=consumer({request,token:'example',workflow:123,sha,key:publicKey,runId:450,follow:true,
   inspect:()=>{accepted++;return 'sent'}})
 if(expected)assert.equal(await scan(),expected)
 else await assert.rejects(scan())
 assert.equal(accepted,name==='signed latest'?1:0)
})

for(const phase of ['before','during','rerun','changed branch'])test('pinned run refuses superseded results '+phase,async()=>{
  let reads=0, downloads=0, accepted=false
  const request=async url=>{
    if(url.endsWith('/zip'))return new Response(null,{status:302,headers:{location:'https://x.blob.core.windows.net/a'}})
    if(url.endsWith('/a')){downloads++;return new Response(zip)}
    if(url.includes('/artifacts?'))return Response.json({total_count:1,artifacts:[a]})
    reads++
    const update=phase==='rerun'?{run_attempt:2}:phase==='changed branch'?{head_branch:'bot'}:{id:457,conclusion:'failure'}
    return Response.json({workflow_runs:reads===1&&phase!=='before'?[run]:[{...run,...update},run]})
  }
  const scan=consumer({request,token:'example',workflow:123,sha,key:publicKey,runId:456,
    inspect:()=>{accepted=true}})
  await assert.rejects(scan())
  assert.equal(downloads,phase==='before'?0:1)
  assert.equal(accepted,false)
})
