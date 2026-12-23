// Run only on a dedicated disposable Unix-socket cluster. No production connection.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import pg from 'pg'
const [, ,host,phase]=process.argv
assert.match(host,/^\/tmp\/receiver-pg\.[A-Za-z0-9]{8}$/)
assert.ok(['seed','migrate','restore'].includes(phase))
assert.ok(!process.env.DATABASE_URL)
const db=new pg.Client({host,user:'lab',database:'postgres',port:5432,ssl:false})
await db.connect()
try {
 const query=(sql)=>db.query(sql)
 const first=async sql=>(await query(sql)).rows[0]
 const server=await first("select inet_server_addr() addr,current_setting('data_directory') dir")
 assert.deepEqual(server,{addr:null,dir:host+'/data'})
 const history=async()=>assert.deepEqual((await query('select * from monitor_history order by work_id')).rows,
  [{work_id:1,chapter_number:'135.50'},{work_id:2,chapter_number:'23'}])
 const empty=async()=>assert.equal((await first("select to_regclass('monitor_external_deliveries') ledger")).ledger,null)
 if(phase==='seed'){
   await query(`create table monitored_works(id int primary key);
     insert into monitored_works values (1),(2);
     create table monitor_history(work_id int,chapter_number text);
     insert into monitor_history values (1,'135.50'),(2,'23')`)
 }
 await history()
 await empty()
 if(phase==='migrate'){
   const migration=await readFile(new URL('../../docs/toomics-deliveries.proposal.sql',import.meta.url),'utf8')
   await query(migration)
   assert.ok((await first("select to_regclass('monitor_external_pending') idx")).idx)
   await query('begin; lock table monitor_external_deliveries in access exclusive mode')
   assert.equal((await first('select count(*) n from monitor_external_deliveries')).n,'0')
   await query('drop table monitor_external_deliveries; commit')
   await empty()
   await history()
   await query(migration)
   await query(`insert into monitor_external_deliveries
    (work_id,platform,toon_id,chapter_number,episode_id,discord_channel_id,batch_id,position_index,title,images)
    values(1,'toomics','7189',136,'100','100000000000000001',gen_random_uuid(),0,'lab',ARRAY['fixture'])`)
   await assert.rejects(query('delete from monitored_works where id=1'),{code:'23503'})
   await assert.rejects(query("update monitor_external_deliveries set status='SENT'"),{code:'23514'})
   await history()
 }
 console.log('PASS',phase)
}finally{await db.end()}
