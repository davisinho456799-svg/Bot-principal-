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
if ! gzip -dc <"$selected" 2>"$d/gzip" | psql -X -w -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -f - >/dev/null 2>"$d/restore"; then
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
  if [[ ${codes[1]} == 0 ]]; then reason=DESCOMPRESSAO; fi
  fail "SQL_INCOMPLETO motivo=$reason SQLSTATE=$state linha=$line psql=${codes[1]}"
fi
result=$(query "BEGIN READ ONLY;
 SELECT 'OK' WHERE
 EXISTS(SELECT FROM public.monitored_works WHERE id=1 AND platform='toomics')
 AND EXISTS(SELECT FROM public.monitor_history WHERE work_id=1)
 AND EXISTS(SELECT FROM public.detected_chapters WHERE work_id=1)
 AND EXISTS(SELECT FROM public.monitor_config WHERE id=1);
 ROLLBACK;") || fail 'ESTRUTURA_INCOMPLETA'
[[ "$result" == OK ]] || fail 'HISTORICO_INCOMPLETO'
version=$(query "SELECT current_setting('server_version_num')::int/10000")
cleanup
trap - EXIT
echo "PASS PostgreSQL $version — restauração, obra, configuração e histórico verificados. Banco de teste removido."
