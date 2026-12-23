// Node 24+, Docker Desktop (Linux containers). Only use your own trusted Discloud dump.
import {spawnSync} from 'node:child_process'
import {readFileSync,statSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {createHash,randomUUID} from 'node:crypto'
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
// Optional rehearsal uses the exact approved DDL, with only the last COMMIT replaced.
let rehearsal=''
if(process.argv[3]){
 let ddl
 try{ddl=readFileSync(process.argv[3],'utf8').replaceAll('\r\n','\n')}
 catch{die('Arquivo da proposta SQL indisponível.')}
 if(createHash('sha256').update(ddl).digest('hex')!=='9da37e2d2c4dc563b3988a5d742a1ed9ae0f2d63ff407ebf42dee6e98442376a')
   die('A proposta não corresponde à versão revisada.')
 if(!ddl.trimEnd().endsWith('COMMIT;'))die('Proposta inválida.')
 rehearsal=`export PGDATABASE="$matched"
psql -X -v ON_ERROR_STOP=1 -Atq > /tmp/result 2>/tmp/ddl-errors <<'CHECK_SQL' || exit 43
SET search_path = public;
CREATE TEMP TABLE before_history AS SELECT * FROM public.monitor_history;
CREATE TEMP TABLE before_chapters AS SELECT * FROM public.detected_chapters;
${ddl.slice(0,ddl.lastIndexOf('COMMIT;'))}
SELECT 'created' WHERE to_regclass('public.monitor_external_pending') IS NOT NULL
 AND NOT EXISTS (SELECT FROM public.monitor_external_deliveries);
ROLLBACK;
SELECT 'reverted' WHERE to_regclass('public.monitor_external_pending') IS NULL
 AND to_regclass('public.monitor_external_deliveries') IS NULL
 AND NOT EXISTS ((TABLE before_history EXCEPT ALL TABLE public.monitor_history)
 UNION ALL (TABLE public.monitor_history EXCEPT ALL TABLE before_history)
)
 AND NOT EXISTS ((TABLE before_chapters EXCEPT ALL TABLE public.detected_chapters)
 UNION ALL (TABLE public.detected_chapters EXCEPT ALL TABLE before_chapters));
CHECK_SQL
[ "$(cat /tmp/result)" = "created
reverted" ] || exit 43`
}
const cmd=`set -eu
export PGHOST=/tmp PGDATA=/tmp/data PGUSER=postgres PGDATABASE=postgres
initdb --auth-local=trust --auth-host=reject --encoding=UTF8 --locale=C >/dev/null </dev/null
pg_ctl -o "-k /tmp -c listen_addresses='' -c shared_buffers=32MB" -l /tmp/pg.log -w start >/dev/null </dev/null
psql -X -v ON_ERROR_STOP=1 -f - >/dev/null 2>/tmp/errors || exit 41
# A cluster dump may switch databases. Never use a database name as a connection URI.
psql -X -v ON_ERROR_STOP=1 -Atq -c "SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate AND datname ~ '^[a-zA-Z0-9_.-]+$'" >/tmp/catalog || exit 42
matches=0
while IFS= read -r db; do
export PGDATABASE="$db"
tables=$(psql -X -v ON_ERROR_STOP=1 -Atq -c "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename IN ('monitored_works','monitor_history','detected_chapters','monitor_config')") || exit 42
[ "$tables" = 4 ] || continue
checked=$(psql -X -v ON_ERROR_STOP=1 -Atq -c "
BEGIN READ ONLY;
SELECT 'verified' WHERE
 EXISTS(SELECT 1 FROM public.monitored_works WHERE id=1 AND platform='toomics')
 AND EXISTS(SELECT 1 FROM public.monitor_history WHERE work_id=1)
 AND EXISTS(SELECT 1 FROM public.detected_chapters WHERE work_id=1)
 AND EXISTS(SELECT 1 FROM public.monitor_config WHERE id=1);
ROLLBACK;") || exit 42
if [ "$checked" = verified ]; then matched="$db"; matches=$((matches+1)); fi
done </tmp/catalog
[ "$matches" = 1 ] || exit 42
${rehearsal}
echo verified`
const result=docker(['run','--pull=never','--rm','-i','--name',name,'--network=none','--read-only',
 '--user=postgres','--cap-drop=ALL','--security-opt=no-new-privileges','--memory=768m','--pids-limit=100',
 '--tmpfs','/tmp:rw,nosuid,nodev,size=512m,mode=1777','--tmpfs','/var/lib/postgresql/data:rw,size=1m',
 '--entrypoint','sh',image,'-c',cmd],{input:sql})
if(result.error){docker(['rm','-f',name]);die('Falha ou tempo excedido. Verifique os contêineres locais.')}
if(result.status===41)die('Restauração SQL incompleta. Verificar dependências, funções e proprietários do dump.')
if(result.status===42||result.status===0&&!result.stdout.split(/\r?\n/).includes('verified'))die('Estrutura ou histórico da obra 1 não confirmado.')
if(result.status===43)die('Restauração concluída, mas o ensaio da tabela ou a reversão falhou.')
if(result.status!==0)die('Falha no ambiente local de teste.')
console.log('PASS — SQL restaurado no PostgreSQL 17 isolado. Obra, configuração e histórico encontrados.')
if(rehearsal)console.log('PASS — tabela e índice criados e revertidos na cópia. Histórico e capítulos idênticos.')
