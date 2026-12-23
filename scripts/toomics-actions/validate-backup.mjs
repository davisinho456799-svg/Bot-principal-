// Node 24+, Docker Desktop (Linux containers). Only use your own trusted Discloud dump.
import {spawnSync} from 'node:child_process'
import {readFileSync,statSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {randomUUID} from 'node:crypto'
const image='postgres:17-alpine'
const file=process.argv[2]
const die=message=>{console.error(message);process.exit(1)}
if(!file||!file.endsWith('.sql.gz'))die('Selecione um arquivo .sql.gz')
let sql
try{
 if(statSync(file).size>16000000)throw Error()
 sql=gunzipSync(readFileSync(file),{maxOutputLength:64000000})
 if(!sql.length||sql.includes(0))throw Error()
}catch{die('Gzip inválido, ilegível ou acima do limite local.')}
const docker=(args,options={})=>spawnSync('docker',args,{timeout:120000,windowsHide:true,encoding:'utf8',...options})
const target=docker(['context','inspect','--format','{{.Endpoints.docker.Host}}']).stdout?.trim()
if(process.env.DOCKER_HOST||!target||! /^(npipe:\/\/|unix:\/\/)/.test(target))die('Selecione um Docker local com socket ou pipe local.')
if(docker(['image','inspect',image,'--format','{{.Id}}']).status!==0)die('Primeiro execute docker pull postgres:17-alpine')
const name='pg-check-'+randomUUID()
const cmd=`set -eu
export PGHOST=/tmp PGDATA=/tmp/data PGUSER=postgres PGDATABASE=postgres
initdb --auth-local=trust --auth-host=reject --encoding=UTF8 --locale=C >/dev/null </dev/null
pg_ctl -o "-k /tmp -c listen_addresses='' -c shared_buffers=32MB" -l /tmp/pg.log -w start >/dev/null </dev/null
psql -X -v ON_ERROR_STOP=1 -f - >/dev/null 2>/tmp/errors || exit 41
psql -X -v ON_ERROR_STOP=1 -At -c "
BEGIN READ ONLY;
SELECT 'verified' WHERE
 EXISTS(SELECT 1 FROM public.monitored_works WHERE id=1 AND platform='toomics')
 AND EXISTS(SELECT 1 FROM public.monitor_history WHERE work_id=1)
 AND EXISTS(SELECT 1 FROM public.detected_chapters WHERE work_id=1)
 AND EXISTS(SELECT 1 FROM public.monitor_config WHERE id=1);
ROLLBACK;" || exit 42`
const result=docker(['run','--pull=never','--rm','-i','--name',name,'--network=none','--read-only',
 '--user=postgres','--cap-drop=ALL','--security-opt=no-new-privileges','--memory=768m','--pids-limit=100',
 '--tmpfs','/tmp:rw,nosuid,nodev,size=512m,mode=1777','--tmpfs','/var/lib/postgresql/data:rw,size=1m',
 '--entrypoint','sh',image,'-c',cmd],{input:sql})
if(result.error){docker(['rm','-f',name]);die('Falha ou tempo excedido. Verifique os contêineres locais.')}
if(result.status===41)die('Restauração SQL incompleta. Verificar dependências, funções e proprietários do dump.')
if(result.status===42||result.status===0&&!result.stdout.split(/\r?\n/).includes('verified'))die('Estrutura ou histórico da obra 1 não confirmado.')
if(result.status!==0)die('Falha no ambiente local de teste.')
console.log('PASS — SQL restaurado no PostgreSQL 17 isolado. Obra, configuração e histórico encontrados.')
