import {renderToptoonPairCard} from './toptoon-pair-render.ts'
import {buildReleaseBannerSvg,RELEASE_BANNER_HEIGHT} from './release-banner.ts'
import {TOPTOON_PAIR_LAYOUT} from './toptoon-pair-layout.ts'
import {renderMonitorStrip} from './render-monitor-strip.ts'
import {isAbsurdChapterOutlier} from './monitor-chapter-guard.ts'
import {valid,imageURL} from './toomics-artifact.mjs'
const table='monitor_external_deliveries'
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const snowflake=s=>typeof s==='string' && /^\d{17,20}$/.test(s)
async function transaction(pool,fn){
  const db=await pool.connect()
  try{
    await db.query('BEGIN')
    await db.query("SET LOCAL lock_timeout='3s'")
    const result=await fn(db)
    await db.query('COMMIT')
    return result
  }catch(e){await db.query('ROLLBACK');throw e}
  finally{db.release()}
}
async function existing(db,id,numbers){
  return (await db.query(`SELECT 1 FROM (
    SELECT chapter_number FROM detected_chapters WHERE work_id=$1
    UNION ALL SELECT chapter_number FROM monitor_history WHERE work_id=$1
    ) h WHERE CASE WHEN trim(chapter_number) ~ '^[0-9]+([.][0-9]+)?$'
    THEN trim(chapter_number)::numeric=ANY($2::numeric[]) ELSE true END LIMIT 1`,[id,numbers])).rowCount
}

async function eligible(db,p,channel,lock=true){
  const work=await db.query(`SELECT w.id FROM monitored_works w JOIN monitor_config c ON c.id=1
    WHERE w.id=$1 AND w.title=$2 AND w.platform='toomics' AND w.listing_url=$3 AND w.active
    AND w.last_status NOT LIKE 'Link atualizado%' AND w.last_status NOT LIKE 'Check failed:%' AND c.discord_channel_id=$4 ${lock?'FOR UPDATE OF w,c':''}`,
    [p.id,p.title,p.listingUrl,channel])
  if(work.rowCount!==1)return null
  const {rows}=await db.query(`SELECT chapter_number FROM detected_chapters WHERE work_id=$1
    UNION ALL SELECT chapter_number FROM monitor_history WHERE work_id=$1`,[p.id])
  if(!rows.length||rows.some(r=>!/^\d{1,6}(?:\.\d{1,4})?$/.test(r.chapter_number.trim())))return null
  return rows.reduce((n,r)=>Math.max(n,Number(r.chapter_number)),0)
}

export function deliveries({pool,channel,bot,sharp,loadImages,send,find}){
  if(!snowflake(channel)||!snowflake(bot))throw Error('configuration')
  async function reserve(p,id){
    if(!valid(p)||!uuid.test(id))return 'invalid'
    return transaction(pool,async db=>{
      const highest=await eligible(db,p,channel)
      if(highest===null)return 'review'
      const old=await db.query(`SELECT * FROM ${table} WHERE batch_id=$1 ORDER BY position_index`,[id])
      if(old.rowCount){
        const same=old.rows.every(row=>row.discord_channel_id===channel&&p.chapters.some(c=>
          +c.chapter===+row.chapter_number&&c.episode===row.episode_id&&JSON.stringify(c.images)===JSON.stringify(row.images)))
        return same?'resume':'review'
      }
      const fresh=[]
      for(const c of p.chapters){
        const prior=await db.query(`SELECT episode_id,chapter_number,status FROM ${table}
          WHERE toon_id=$1 AND (chapter_number=$2 OR episode_id=$3)`,[p.toonId,c.chapter,c.episode])
        if(prior.rows.some(r=>r.episode_id!==c.episode||+r.chapter_number!==+c.chapter||r.status!=='SENT'))return 'review'
        if(isAbsurdChapterOutlier(c.chapter,highest))return 'review'
        if(+c.chapter>highest&&!prior.rowCount)fresh.push(c)
      }
      if(!fresh.length)return 'known'
      if((await db.query(`SELECT 1 FROM ${table} WHERE toon_id=$1 AND status<>'SENT' LIMIT 1`,[p.toonId])).rowCount)return 'review'
        for(const [i,c] of fresh.entries()){
          await db.query(`INSERT INTO ${table}(work_id,platform,toon_id,chapter_number,episode_id,
            discord_channel_id,batch_id,position_index,title,images)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [p.id,p.platform,p.toonId,c.chapter,c.episode,channel,id,i,p.title,c.images])
        }

      return 'reserved'
    })
  }
  const lock=async(db,id)=>(await db.query(`SELECT * FROM ${table} WHERE batch_id=$1 AND discord_channel_id=$2 ORDER BY position_index FOR UPDATE`,[id,channel])).rows
  const mark=(db,id,status)=>db.query(`UPDATE ${table} SET status=$2,updated_at=clock_timestamp() WHERE batch_id=$1 AND status<>'SENT'`,[id,status])
  const receipt=(m,id)=>m && snowflake(m.id)&&m.authorId===bot&&m.channelId===channel&&m.batchId===id
  async function confirm(id,message){
    return transaction(pool,async db=>{
      const rows=await lock(db,id)
      if(!rows.length||!rows.every(r=>['SENDING','UNCERTAIN','REVIEW_REQUIRED'].includes(r.status)))return 'blocked'
      if(!receipt(message,id))return 'blocked'
      const first=rows[0]
      const work=await db.query('SELECT id FROM monitored_works WHERE id=$1 FOR UPDATE',[first.work_id])
      if(!work.rowCount || await existing(db,first.work_id,rows.map(r=>r.chapter_number))){
        await mark(db,id,'REVIEW_REQUIRED')
        return 'review'
      }
      for(const row of rows){
        const n=String(+row.chapter_number)
        await db.query(`INSERT INTO detected_chapters
          (work_id,chapter_key,chapter_number,thumbnail_url,published_at,delivery_pending)
          VALUES($1,$2,$3,$4,now(),false)`,
          [row.work_id,'toomics|someone stop her|'+n,n,row.images[0]])
        await db.query('INSERT INTO monitor_history(work_id,chapter_number,notified_at) VALUES($1,$2,now())',[row.work_id,n])
      }
      await db.query(`UPDATE monitored_works SET chapters_seen=chapters_seen+$2,
        last_published_at=now(),updated_at=now() WHERE id=$1`,[first.work_id,rows.length])
      await db.query(`UPDATE ${table} SET status='SENT',sent_at=now(),updated_at=now(),discord_message_id=$2 WHERE batch_id=$1`,[id,message.id])
      return 'sent'
    })
  }

  async function deliver(id,p){
    const claim=await transaction(pool,async db=>{
      const rows=await lock(db,id)
      if(!rows.length||!rows.every(r=>['VALIDATED','FAILED'].includes(r.status)&&r.attempts<3))return
      const attempt=rows[0].attempts+1
      await db.query(`UPDATE ${table} SET attempts=$2,status='PROCESSING',updated_at=now() WHERE batch_id=$1`,[id,attempt])
      return {rows,attempt}
    })
    if(!claim)return 'blocked'
    const {rows,attempt}=claim
    const first=rows[0]
    let png
    try {
      png=await renderBatch(rows,sharp,loadImages)
    }catch(error){
      const state=error?.refusal||attempt>=3?'REVIEW_REQUIRED':'FAILED'
      await pool.query(`UPDATE ${table} SET status=$2,updated_at=now() WHERE batch_id=$1 AND status='PROCESSING' AND attempts=$3`,[id,state,attempt])
      return state
    }
    const ready=await transaction(pool,async db=>{
      const highest=await eligible(db,p,channel)
      const live=await lock(db,id)
      if(live.length!==rows.length||!live.every(r=>r.status==='PROCESSING'&&r.attempts===attempt))return false
      if(highest===null||rows.some(r=>+r.chapter_number<=highest)){
        await mark(db,id,'REVIEW_REQUIRED')
        return false
      }
      await mark(db,id,'SENDING')
      return true
    })
    if(!ready)return 'blocked'
    const payload={batchId:id,channelId:channel,png,chapters:rows.map(r=>String(+r.chapter_number)),title:first.title}
    try{
      const message=await send(payload)
      if(!receipt(message,id))throw Error()
      return await confirm(id,message)
    }catch{
      await pool.query(`UPDATE ${table} SET status='UNCERTAIN',updated_at=now() WHERE batch_id=$1 AND status='SENDING'`,[id])
      return 'uncertain'
    }
  }
  async function reconcile(id){
    const state=await pool.query(`SELECT status FROM ${table} WHERE batch_id=$1 AND discord_channel_id=$2`,[id,channel])
    if(!state.rowCount||!state.rows.every(r=>['SENDING','UNCERTAIN'].includes(r.status)))return 'blocked'
    const matches=(await find(channel,id)).filter(m=>receipt(m,id))
    if(matches.length===1)return confirm(id,matches[0])
    await pool.query(`UPDATE ${table} SET status='REVIEW_REQUIRED',updated_at=now() WHERE batch_id=$1 AND status IN ('SENDING','UNCERTAIN')`,[id])
    return 'review'
  }

  async function recoverReceipt(){
    // Never send from an expired artifact. Reconcile prior sends from the ledger only.
    const pending=await pool.query(`SELECT DISTINCT batch_id FROM ${table}
      WHERE discord_channel_id=$1 AND toon_id='7189' AND work_id=1 AND
      (status='UNCERTAIN' OR (status='SENDING' AND updated_at<now()-interval '10 minutes')) LIMIT 2`,[channel])
    if(pending.rowCount>1)return 'review'
    if(pending.rowCount)return reconcile(pending.rows[0].batch_id)
  }

  async function processSigned(p,id){
    const result=await reserve(p,id)
    if(!['reserved','resume'].includes(result))return result
    if(result==='resume'){
      const {rows}=await pool.query(`SELECT status,updated_at<now()-interval '10 minutes' AS stale
        FROM ${table} WHERE batch_id=$1 AND discord_channel_id=$2`,[id,channel])
      if(rows.every(r=>r.status==='SENT'))return 'known'
      if(rows.every(r=>r.status==='UNCERTAIN'||(r.status==='SENDING'&&r.stale)))return reconcile(id)
      if(rows.every(r=>r.status==='PROCESSING'&&r.stale)){
        await pool.query(`UPDATE ${table} SET status=CASE WHEN attempts<3 THEN 'FAILED' ELSE 'REVIEW_REQUIRED' END
          WHERE batch_id=$1 AND status='PROCESSING' AND updated_at<now()-interval '10 minutes'`,[id])
      }
    }
    return deliver(id,p)
  }
  return {processSigned,recoverReceipt}
}

async function renderBatch(rows,sharp,loadImages){
  const first=rows[0]
  let png
  const parts=[]
  const paired=rows.every(row=>row.images.length>=2)
  for(const row of rows){
    const previews=[]
    for(const url of paired?row.images.slice(-2):row.images){
      if(!imageURL(url))throw Error()
      const data=await loadImages(url)
      if(!Buffer.isBuffer(data)||data.length>3000000)throw Error()
      const img=sharp(data,{limitInputPixels:8000000})
      if(!['png','jpeg','webp','heif'].includes((await img.metadata()).format))throw Error()
      previews.push(paired?await img.png().toBuffer():await img.resize(240,140,{fit:'contain'}).png().toBuffer())
    }
    if(paired){
      const chapter={number:String(+row.chapter_number),thumbnailUrl:row.images[0]}
      parts.push({chapter,data:await renderToptoonPairCard(chapter,previews)})
      continue
    }
    const data=previews.length===1?previews[0]:await sharp({create:{width:240*previews.length,height:140,channels:3,background:'#202122'}})
      .composite(previews.map((input,i)=>({input,top:0,left:i*240}))).png().toBuffer()
    parts.push({chapter:{number:String(+row.chapter_number),thumbnailUrl:row.images[0]},data})
  }
  if(paired){
    const width=1024, rowHeight=TOPTOON_PAIR_LAYOUT.minCardHeight
    const header=Buffer.from(buildReleaseBannerSvg(width,first.title,parts.map(p=>p.chapter.number),'light'))
    png=await sharp({create:{width,height:RELEASE_BANNER_HEIGHT+rowHeight*parts.length,channels:3,background:'#202122'}})
      .composite([{input:header,top:0,left:0},...parts.map((p,i)=>({input:p.data,left:0,top:RELEASE_BANNER_HEIGHT+i*rowHeight}))]).png().toBuffer()
  }else png=await renderMonitorStrip(sharp,first.title,parts)
  if(png.length>8000000)throw Error()
  return png
}

// No delivery ledger, write transaction or Discord client required.
export async function previewBatch(db,p,channel,sharp,loadImages){
  if(!valid(p)||!snowflake(channel))throw Error('invalid preview')
  const highest=await eligible(db,p,channel,false)
  if(highest===null||p.chapters.some(c=>isAbsurdChapterOutlier(c.chapter,highest)))throw Error('review')
  const rows=p.chapters.filter(c=>+c.chapter>highest).map(c=>({
    chapter_number:c.chapter,title:p.title,images:c.images
  }))
  if(!rows.length)return null
  return renderBatch(rows,sharp,loadImages)
}
