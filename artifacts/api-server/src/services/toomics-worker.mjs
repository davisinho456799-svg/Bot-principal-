import {guardedArtifactLookup,ListingHttpError} from './monitor-listing.ts'
import {createPublicKey} from 'node:crypto'
import {consumer,imageURL} from './toomics-artifact.mjs'
import {deliveries,previewBatch} from './toomics-deliveries.mjs'
import {loadMonitorDependency} from '../lib/monitor-dependencies.ts'

export async function thumbnail(url,request,lease){
  if(!imageURL(url))throw Error('invalid image')
  const res=await request(url,{redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(12000)})
  const type=res.headers.get('content-type')?.split(';')[0]
  if(res.status!==200||!['image/jpeg','image/png','image/webp','image/avif'].includes(type)
      ||Number(res.headers.get('content-length'))>3000000){
    if([401,403,429].includes(res.status))lease?.observe(new ListingHttpError("toomics",res))
    await res.body?.cancel().catch(()=>{})
    throw Object.assign(Error('image unavailable'),{refusal:![502,503,504].includes(res.status)})
  }
  const chunks=[]
  let n=0
  for await(const part of res.body){
    if((n+=part.length)>3000000)throw Error('size')
    chunks.push(part)
  }
  return Buffer.concat(chunks)
}

// A single approved run per startup. No timer or fallback to public posting.
export async function startDelivery(pool,logger,client,env=process.env,request=fetch,renderer){
  if(env.TOOMICS_ARTIFACT_MODE!=='deliver')return
  try{
    const sha=env.TOOMICS_RESULT_SHA
    const channel=env.TOOMICS_DELIVERY_CHANNEL
    const key=createPublicKey(env.TOOMICS_SIGNING_PUBLIC_KEY)
    if(env.TOOMICS_HANDOFF!=='exclusive-v1'||!client.isReady()||
       !/^[a-f0-9]{40}$/.test(sha)||key.asymmetricKeyType!=='ed25519'||
       env.TOOMICS_RESULT_WORKFLOW!=='462898346')throw Error('configuration')
    const dest=async()=>{
      const c=await client.channels.fetch(channel)
      if(c.id!==channel||c.type!==0||!c.guildId)throw Error('channel')
      return c
    }
    const file=id=>'toomics-'+id+'.png'
    const receipt=(m,id)=>m.attachments.some(a=>a.name===file(id))?
      {id:m.id,authorId:m.author.id,channelId:m.channelId,batchId:id}:null
    let lease
    const {processSigned,recoverReceipt}=deliveries({pool,channel,bot:client.user.id,
      sharp:renderer??(await loadMonitorDependency('sharp')).default,
      loadImages:url=>thumbnail(url,request,lease),
      async send({batchId:id,png,title,chapters}){
        const message=await (await dest()).send({content:'**'+title+'** · '+chapters.length+(chapters.length===1?' capítulo novo · capítulo ':' capítulos novos · capítulos ')+chapters.join(', '),
          allowedMentions:{parse:[]},nonce:id.replaceAll('-','').slice(0,24),enforceNonce:true,
          files:[{name:file(id),attachment:png}]})
        return receipt(message,id)
      },
      async find(_,id){
        const messages=await (await dest()).messages.fetch({limit:100})
        return messages.map(m=>receipt(m,id))
      }})
    const scan=consumer({request,token:env.GITHUB_ARTIFACT_TOKEN,workflow:462898346,
      runId:Number(env.TOOMICS_RESULT_RUN),sha,key,follow:env.TOOMICS_FOLLOW_SIGNED==="true",
      inspect:(payload,id)=>guardedArtifactLookup({platform:'toomics',id:payload.id,lastStatus:''},async guard=>{
        lease=guard
        return processSigned(payload,id)
      })})
    const status=(await recoverReceipt())??(await scan())
    logger.info({status},'Toomics: entrega de artefato')
    return status
  }catch{
    logger.warn('Toomics: entrega inconclusiva. Verifique a reserva antes de repetir.')
  }
}

// Only poll GitHub. Never dispatch a workflow or retry a refused delivery.
const running=new WeakSet()
export async function watchDelivery(pool,logger,client,env=process.env,tick=startDelivery,schedule=setTimeout){
  if(env.TOOMICS_ARTIFACT_MODE!=='deliver'||running.has(client))return
  if(env.TOOMICS_FOLLOW_SIGNED!=='true')return tick(pool,logger,client,env)
  running.add(client)
  async function next(){
    try{
      if(!client.isReady()||env.TOOMICS_ARTIFACT_MODE!=='deliver'||env.TOOMICS_FOLLOW_SIGNED!=='true')return
      const status=await tick(pool,logger,client,env)
      if(!['empty','waiting','sent','known'].includes(status)){
        logger.warn('Toomics: acompanhamento suspenso para revisão.')
        return
      }
      schedule(next,15*60*1000).unref()
    }catch{
      logger.warn('Toomics: acompanhamento interrompido.')
    }
  }
  return next()
}

// The caller must already have deferred a private reply in the configured channel.
export async function privateArtifactPreview(pool,work,channel,env=process.env,request=fetch,renderer){
  if(env.TOOMICS_ARTIFACT_MODE!=='preview'||env.TOOMICS_RESULT_WORKFLOW!=='462898346'||
     work.id!==1||work.platform!=='toomics'||typeof work.lastStatus!=='string'||
     channel!==env.TOOMICS_DELIVERY_CHANNEL||!/^\d{17,20}$/.test(channel))throw Error('configuration')
  return guardedArtifactLookup(work,async lease=>{
    const key=createPublicKey(env.TOOMICS_SIGNING_PUBLIC_KEY)
    const scan=consumer({request,token:env.GITHUB_ARTIFACT_TOKEN,workflow:462898346,
      runId:Number(env.TOOMICS_RESULT_RUN),sha:env.TOOMICS_RESULT_SHA,key,
      inspect:async payload=>previewBatch(pool,payload,channel,
        renderer??(await loadMonitorDependency('sharp')).default,
        url=>thumbnail(url,request,lease))})
    return scan()
  })
}
