import {createHash,verify,createPublicKey} from 'node:crypto'
import {inflateRawSync} from 'node:zlib'
const fields=(obj,names)=>obj && Object.keys(obj).sort().join(',')===names
export function imageURL(s){
  if(typeof s!=='string'||s.length>1024)return false
  try {
    const u=new URL(s)
    return u.href===s && /^https:\/\/(?:www\.|thumb\.)?toomics\.com\/[a-zA-Z0-9_./-]+\.(?:jpg|jpeg|webp|avif|png)$/i.test(s)
  }catch{return false}
}
export function valid(p){
  if(!fields(p,'chapters,id,listingUrl,platform,title,toonId')||p.platform!=='toomics'||
    p.id!==1||p.toonId!=='7189'||p.title!=='Someone Stop Her!'||
    p.listingUrl!=='https://www.toomics.com/uplmscg/episode/toon/7189'||
    !Array.isArray(p.chapters)||!p.chapters.length||p.chapters.length>10)return false
  const episodes=new Set()
  for(const [i,c] of p.chapters.entries()){
    if(String(+c.chapter)!==c.chapter||!fields(c,'chapter,episode,images,key')||typeof c.chapter!=='string'||
      !/^(0|[1-9]\d{0,5})(\.\d{1,4})?$/.test(c.chapter)||
      (i && +c.chapter<=+p.chapters[i-1].chapter)||
      c.key!=="toomics|someone stop her|"+String(+c.chapter)||
      typeof c.episode!=='string'||!/^[1-9]\d{0,17}$/.test(c.episode)||episodes.has(c.episode)||
      !Array.isArray(c.images)||c.images.length<1||c.images.length>3||
      !c.images.every(imageURL)||new Set(c.images).size!==c.images.length)return false
    episodes.add(c.episode)
  }
  return true
}


export const repo='davisinho456799-svg/Bot-principal-'
const root='https://api.github.com/repos/'+repo+'/actions'
const limit=128*1024
const check=ok=>{if(!ok)throw Error('Resultado recusado')}
const hash=b=>createHash('sha256').update(b).digest('hex')
const positive=n=>Number.isSafeInteger(n)&&n>0
function context(c){
  check(positive(c.run)&&positive(c.workflow)&&c.attempt===1&&/^[a-f0-9]{40}$/.test(c.sha))
  return {version:1,repo,workflow:c.workflow,run:c.run,attempt:1,sha:c.sha}
}
export function open(bytes,c,key,now=Date.now()){
  check(bytes.length<=limit&&key.type==='public'&&key.asymmetricKeyType==='ed25519')
  const {data,signature}=JSON.parse(bytes)
  check(typeof data==='string'&&typeof signature==='string'&&verify(null,Buffer.from(data),key,Buffer.from(signature,'base64')))
  const m=JSON.parse(data)
  for(const [k,v] of Object.entries(context(c)))check(m[k]===v)
  check(m.simulation===undefined&&positive(m.issued)&&m.issued<=now+60000&&now-m.issued<86400000&&valid(m.payload))
  return m
}
// Only one bounded ZIP member. No extraction to disk.
export function unpack(b){
  const end=b.length-22
  const u=i=>b.readUInt16LE(i), d=i=>b.readUInt32LE(i)
  check(end>0&&d(end)===0x06054b50&&u(end+20)===0&&u(end+10)===1)
  const p=d(end+16)
  check(d(p)===0x02014b50&&d(p+42)===0&&d(0)===0x04034b50&&!(u(6)&1))
  check(p+46+u(p+28)+u(p+30)+u(p+32)===end)
  check(b.subarray(30,30+u(26)).toString()==='result.json'&&b.subarray(p+46,p+46+u(p+28)).toString()==='result.json')
  const start=30+u(26)+u(28),size=d(p+20)
  check(start+size<=p&&d(p+24)<=limit&&[0,8].includes(u(8))&&u(8)===u(p+10))
  const data=b.subarray(start,start+size)
  const raw=u(8)===0?data:inflateRawSync(data,{maxOutputLength:limit})
  check(raw.length===d(p+24))
  return raw
}
async function bounded(res,max){
  const chunks=[]
  let n=0
  for await(const chunk of res.body){n+=chunk.length;check(n<=max);chunks.push(chunk)}
  return Buffer.concat(chunks)
}
export function consumer({request,token,workflow,sha,key,inspect,runId,follow=false}){
  check(token&&positive(runId)&&positive(workflow)&&typeof request==='function')
  const api=path=>request(root+path,{headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'},redirect:'manual',signal:AbortSignal.timeout(15000)})
  async function json(path){
    const res=await api(path)
    check(res.status===200)
    return JSON.parse(await bounded(res,4194304))
  }
  let active
  async function scan(){

    for(let page=1;page<=10;page++){
      const list=await json('/workflows/'+workflow+'/runs?per_page=100&page='+page)
      check(Array.isArray(list.workflow_runs))
      // Never fall back to a previous success after a refusal or incomplete run.
      const latest=list.workflow_runs[0]
      if(follow){
        check(positive(latest?.id)&&latest.id>=runId)
        if(['queued','in_progress','waiting','pending'].includes(latest.status))return 'waiting'
      }
      for(const r of follow?[latest]:list.workflow_runs){
        if((!follow && r.id!==runId) || r.path!=='.github/workflows/toomics-public.yml' || r.status!=='completed'||r.conclusion!=='success'||r.run_attempt!==1||
           r.head_branch!=='dev/toomics-actions'||r.head_sha!==sha||r.workflow_id!==workflow||
           r.head_repository?.full_name!==repo||r.event!=='workflow_dispatch')continue
        const c=context({run:r.id,workflow,sha,attempt:1})
        const created=Date.parse(r.created_at)
        check(Number.isFinite(created))
        check(created<=Date.now()+60000 && created>=Date.now()-86400000)
        const list=await json('/runs/'+r.id+'/artifacts?per_page=100')
        check(list.total_count===list.artifacts.length)
        const found=list.artifacts.filter(a=>a.name==='toomics-result-'+r.id)

        if(follow && found.length===0)return 'empty'
        const [a]=found
        check(found.length===1&&positive(a.id)&&a.expired===false&&a.size_in_bytes>0&&a.size_in_bytes<=limit*2&&a.workflow_run?.id===r.id&&a.workflow_run.head_sha===sha)
        const redir=await api('/artifacts/'+a.id+'/zip')
        check(redir.status===302)
        const url=new URL(redir.headers.get('location'))
        check(url.protocol==='https:'&&!url.port&&!url.username&&!url.password&&
          (url.hostname.endsWith('.blob.core.windows.net')||url.hostname.endsWith('.actions.githubusercontent.com')))
        const res=await request(url.href,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(15000)})
        check(res.status===200)
        const bytes=await bounded(res,limit*2)
        check(bytes.length===a.size_in_bytes&&a.digest==='sha256:'+hash(bytes))
        const m=open(unpack(bytes),c,key)
        check(m.issued>=created-60000)
        if(follow){
          const head=await json('/workflows/'+workflow+'/runs?per_page=1')
          const current=head.workflow_runs?.[0]
          check(current?.id===r.id&&current.head_sha===sha&&current.run_attempt===1&&
            current.status==='completed'&&current.conclusion==='success')
        }
        return inspect(m.payload,m.id,m.issued)
      }
      if(follow||list.workflow_runs.length<100)break
    }
    throw Error('Histórico incompleto')
  }
  return ()=>active??=scan().finally(()=>{active=undefined})
}

// One explicitly pinned run. No polling, image fetch, Discord send or write.
export async function compareHistory(pool,payload){
  check(valid(payload))
  const {rows}=await pool.query({
    text:`WITH history AS (
      SELECT chapter_number FROM detected_chapters WHERE work_id=$1
      UNION ALL SELECT chapter_number FROM monitor_history WHERE work_id=$1
    )
    SELECT count(h.chapter_number)::int AS total,
      max(CASE WHEN trim(h.chapter_number) ~ '^[0-9]{1,6}([.][0-9]{1,4})?$'
          THEN trim(h.chapter_number)::numeric END) AS latest,
      count(*) FILTER (WHERE h.chapter_number IS NOT NULL AND
        trim(h.chapter_number) !~ '^[0-9]{1,6}([.][0-9]{1,4})?$')::int AS invalid
    FROM monitored_works w LEFT JOIN history h ON true
    WHERE w.id=$1 AND w.active AND w.platform=$2 AND w.title=$3 AND w.listing_url=$4
    GROUP BY w.id`,
    values:[payload.id,payload.platform,payload.title,payload.listingUrl],
    query_timeout:5000
  })
  check(rows.length===1 && rows[0].total>0 && rows[0].invalid===0 && rows[0].latest!=null)
  const latest=Number(rows[0].latest)
  check(Number.isFinite(latest))
  return {received:payload.chapters.length,aboveHistory:payload.chapters.filter(c=>Number(c.chapter)>latest).length}
}

export function startArtifactCheck(pool,logger,env=process.env,request=fetch){
  if(env.TOOMICS_ARTIFACT_MODE!=='preview')return
  return (async()=>{
    try{
      const sha=env.TOOMICS_RESULT_SHA
      check(/^[a-f0-9]{40}$/.test(sha))
      const key=createPublicKey(env.TOOMICS_SIGNING_PUBLIC_KEY)
      check(key.asymmetricKeyType==='ed25519')
      const scan=consumer({request,token:env.GITHUB_ARTIFACT_TOKEN,
        workflow:Number(env.TOOMICS_RESULT_WORKFLOW),runId:Number(env.TOOMICS_RESULT_RUN),
        sha,key,inspect:p=>compareHistory(pool,p)})
      const counts=await scan()
      logger.info(counts,'Toomics: diagnóstico de artefato sem publicação')
      return counts
    }catch{
      logger.warn('Toomics: diagnóstico inconclusivo. Nenhuma entrega iniciada.')
    }
  })()
}
