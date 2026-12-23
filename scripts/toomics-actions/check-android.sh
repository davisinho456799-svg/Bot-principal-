# Execute com bash. Use somente o seu dump confiável da Discloud.
# Um arquivo SQL pode conter comandos. Desligue a rede antes de iniciar.
set -euo pipefail
umask 077
fail(){ printf '%s\n' "$1" >&2; exit 1; }
for tool in gzip initdb pg_ctl psql mktemp; do
  command -v "$tool" >/dev/null || fail "Falta instalar $tool"
done
if (( $# == 0 )); then
  shopt -s nullglob
  files=("$HOME"/storage/downloads/*.sql.gz)
  (( ${#files[@]} )) || fail 'Nenhum .sql.gz em Downloads. Confira a permissão de armazenamento.'
  echo 'Escolha o backup pelo número. Não compartilhe a tela.'
  select selected in "${files[@]}"; do
    [[ -n "$selected" ]] || fail 'Seleção inválida'
    break
  done
else
  selected=$1
fi
[[ -f "${selected:-}" && -r "$selected" ]] || fail 'Arquivo indisponível'
gzip -t <"$selected" 2>/dev/null || fail 'GZIP_INVALIDO'
unset DATABASE_URL PGHOSTADDR PGDATABASE PGUSER PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGPASSFILE PGPORT PGDATA PGHOST PSQLRC
base=${TMPDIR:-/tmp}
[[ "$base" == /* && -d "$base" && "$base" != *" "* ]] || fail 'Pasta temporária inválida'
d=$(mktemp -d "$base/pgcheck.XXXXXXXX")
cleanup(){
  if [[ -s "$d/db/postmaster.pid" ]]; then
    pg_ctl -D "$d/db" -m fast -w stop >/dev/null 2>&1 || { echo 'Falha ao parar o banco de teste.' >&2; exit 1; }
  fi
  rm -rf -- "$d"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
export PGHOST="$d" PGUSER=postgres PGDATABASE=postgres PGPORT=5432
initdb -D "$d/db" -U postgres --no-locale -E UTF8 --auth-local=trust --auth-host=reject >"$d/init" 2>&1 || fail 'INIT_FALHOU'
pg_ctl -D "$d/db" -l "$d/log" -o "-k $d -c listen_addresses='' -c shared_buffers=16MB -c max_connections=10" -w start >/dev/null 2>&1 || fail 'INICIO_FALHOU'
query(){ psql -X -w -v ON_ERROR_STOP=1 -Atq -c "$1" 2>/dev/null; }
[[ $(query "SELECT current_setting('data_directory') WHERE inet_server_addr() IS NULL AND current_setting('listen_addresses')=''") == "$d/db" ]] || fail 'ISOLAMENTO_FALHOU'
echo 'Restaurando apenas na instância temporária...'
# Never print dump contents, object identifiers or raw diagnostics.
export LC_ALL=C
version=$(query "SELECT current_setting('server_version_num')::int/10000")
[[ $version =~ ^[0-9]{1,3}$ ]] || fail 'VERSAO_INDISPONIVEL'
echo "PostgreSQL local $version"
# Adapt only the failing CREATE DATABASE in the disposable replay, never the archive.
stream_dump(){
  if [[ -z ${LOCAL_COLLATE_LINE:-} ]]; then
    gzip -dc <"$selected"
  else
    local rule='' n
    for n in $LOCAL_COLLATE_LINE; do
      [[ $n =~ ^[1-9][0-9]{0,8}$ ]] || return 1
      rule+="${n}{ /^CREATE DATABASE /s/ (LOCALE|LC_COLLATE|LC_CTYPE) = '[A-Za-z0-9_.@-]+'/ \\1 = 'C'/g; };"
    done
    gzip -dc <"$selected" | sed -E "$rule"
  fi
}
if ! stream_dump 2>"$d/gzip" | psql -X -w -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -f - >/dev/null 2>"$d/restore"; then
  codes=("${PIPESTATUS[@]}")
  reason=INDEFINIDO
  state=NA
  line=0
  while IFS= read -r msg; do
    if [[ "$msg" =~ ^psql:(stdin|.stdin.|-):([0-9]{1,10}):[[:space:]]+(ERROR|FATAL|PANIC):[[:space:]]+([A-Z0-9]{5}): ]]; then
      line=${BASH_REMATCH[2]}
      state=${BASH_REMATCH[4]}
      case "$msg" in
        *'role "'*'does not exist'*) reason=PERFIL_AUSENTE ;;
        *'extension "'*'not available'*) reason=EXTENSAO_AUSENTE ;;
        *'unrecognized configuration parameter'*) reason=CONFIGURACAO ;;
        *'collation "'*) reason=ORDENACAO ;;
        *'permission denied'*) reason=PERMISSAO ;;
        *'No space left'*) reason=SEM_ESPACO ;;
        *'syntax error'*) reason=SINTAXE ;;
        *) reason=ERRO_SQL ;;
      esac
      break
    fi
    case "$msg" in
      *'custom-format'*) reason=FORMATO_PG_RESTORE ;;
      *'invalid command'*) reason=COMANDO_PSQL ;;
      *'connection '*|*'connect to server'*) reason=CONEXAO_LOCAL ;;
    esac
  done <"$d/restore"
  if [[ $state == 42809 ]]; then
    reason=TIPO_INCOMPATIVEL
    case "$msg" in
      *'is not a sequence'*) reason=NAO_SEQUENCIA ;;
      *'is not a view'*) reason=NAO_VIEW ;;
      *'is not a table'*) reason=NAO_TABELA ;;
      *'is not an index'*) reason=NAO_INDICE ;;
      *'is not a function'*) reason=NAO_FUNCAO ;;
      *'is not a procedure'*) reason=NAO_PROCEDIMENTO ;;
      *'is an aggregate function'*) reason=AGREGACAO ;;
      *'is not a materialized view'*) reason=NAO_VIEW_MATERIALIZADA ;;
      *'is not a partition'*) reason=NAO_PARTICAO ;;
      *'is not owned by'*) reason=PROPRIETARIO ;;
    esac
    # Only report fixed SQL keywords, never object names, literals or free text.
    op=OUTRO
    location=0
    n=0
    while IFS= read -r sql; do
      ((++n))
      if [[ $sql =~ ^(CREATE|ALTER|DROP|COMMENT[[:space:]]ON)[[:space:]](TABLE|INDEX|VIEW|MATERIALIZED[[:space:]]VIEW|SEQUENCE|SCHEMA|TYPE|DOMAIN|DATABASE|EXTENSION|FUNCTION|PROCEDURE|TRIGGER|ROLE|CONSTRAINT|AGGREGATE|POLICY|RULE|PUBLICATION)([[:space:]]|$) ]]; then
        op="${BASH_REMATCH[1]}_${BASH_REMATCH[2]}"
        location=$n
      elif [[ $sql =~ ^(COPY|GRANT|REVOKE|SET|INSERT|SELECT|UPDATE|CALL|DO|DELETE|RESET|TRUNCATE)[[:space:]] ]]; then
        op=${BASH_REMATCH[1]}
        location=$n
      fi
      (( n >= line )) && break
    done < <(gzip -dc <"$selected" 2>/dev/null)
    if [[ $op == CREATE_DATABASE && $location == "$line" ]]; then
      case "$msg" in
        *'invalid LC_COLLATE locale name'*|*'invalid LC_CTYPE locale name'*|*'invalid locale name'*)
          prior=${LOCAL_COLLATE_LINE:-}
          [[ "$line" =~ ^[1-9][0-9]{0,8}$ ]] || fail 'LINHA_INVALIDA'
          [[ -z "$prior" || $line -gt ${prior##* } ]] || fail "IDIOMA_NAO_ADAPTADO linha=$line"
          read -ra previous <<<"$prior"
          (( ${#previous[@]} < 12 )) || fail 'LIMITE_ADAPTACOES'
          echo "IDIOMA_INDISPONIVEL linha=$line — reiniciando o teste local com ordenação C."
          cleanup
          trap - EXIT
          export LOCAL_COLLATE_LINE="${prior:+$prior }$line"
          exec bash "$0" "$selected"
          ;;
      esac
    fi
    echo "Indicio=${op//[[:space:]]/_} inicio=$location"
  fi
  if [[ ${codes[1]} == 0 ]]; then reason=DESCOMPRESSAO; fi
  fail "SQL_INCOMPLETO motivo=$reason SQLSTATE=$state linha=$line psql=${codes[1]}"
fi
# A cluster dump can create databases and switch connections with psql.
names=$(query "SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate
  AND datname ~ '^[a-zA-Z0-9_.-]+$' ORDER BY oid") || fail 'CATALOGO_INDISPONIVEL'
matches=0
found=0
while IFS= read -r dbname; do
  [[ $dbname =~ ^[a-zA-Z0-9_.-]+$ ]] || continue
  export PGDATABASE="$dbname"
  tables=$(query "SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname='public'
    AND tablename IN ('monitored_works','monitor_history','detected_chapters','monitor_config')") || fail 'CATALOGO_INDISPONIVEL'
  [[ $tables == 4 ]] || continue
  ((++found))
  result=$(query "BEGIN READ ONLY;
 SELECT 'OK' WHERE
 EXISTS(SELECT FROM public.monitored_works WHERE id=1 AND platform='toomics')
 AND EXISTS(SELECT FROM public.monitor_history WHERE work_id=1)
 AND EXISTS(SELECT FROM public.detected_chapters WHERE work_id=1)
 AND EXISTS(SELECT FROM public.monitor_config WHERE id=1);
 ROLLBACK;") || fail 'ESTRUTURA_INCOMPLETA'
  if [[ "$result" == OK ]]; then ((++matches)); fi
done <<<"$names"
(( found > 0 )) || fail 'ESTRUTURA_INCOMPLETA'
(( matches > 0 )) || fail 'HISTORICO_INCOMPLETO'
(( matches == 1 )) || fail 'MULTIPLOS_BANCOS'
version=$(query "SELECT current_setting('server_version_num')::int/10000")
cleanup
trap - EXIT
if [[ -n ${LOCAL_COLLATE_LINE:-} ]]; then
  echo "PARCIAL PostgreSQL $version — histórico encontrado com ordenação adaptada. Restauração exata pendente."
  exit 2
fi
echo "PASS PostgreSQL $version — restauração, obra, configuração e histórico verificados. Banco de teste removido."
