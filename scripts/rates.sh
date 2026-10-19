#!/bin/bash
# A failure rate to put next to an error spike: how many attempts there were and how many
# failed, per key (a payment provider, say), from your own SQL (config `rates`). The page
# matches a key to the values of a spike's split tag (sentry.splitTags) and says
# "Acme: 39 of 39 checkouts failed (100%)".
#
# Read-only by construction:
#   - the query runs inside BEGIN READ ONLY with SET LOCAL statement_timeout, so nothing it
#     sets outlives the transaction (never a session-level setting on a pooled connection);
#   - with rates.requireReplica (the default) it runs only when pg_is_in_recovery() is true;
#   - the SQL must be one statement: no ";" inside it and no psql "\" commands.
# Use a read-only account, straight to a read replica, not the app's pooler.
#
# config rates: {sql, db: {host, port, dbname, user, sslmode, keychainService, keychainAccount},
#   requireReplica (true), timeoutSeconds (10), psql (else dbProxy.psql, else psql),
#   splitTag (the Sentry tag whose values are the keys), noun ("attempts")}
# The SQL returns rows of: bucket start (epoch seconds), key, attempts, failed.
. "$(dirname "$0")/lib.sh"; tmpdir

SQL=$(cfg '.rates.sql')
[ -z "$SQL" ] && { echo '{"rows":[]}'; exit 0; }
keep_last_if_offline
SQL=$(printf '%s' "$SQL" | sed -E 's/[[:space:];]+$//')
case "$SQL" in *';'*|*'\'*) err_json "rates.sql must be one SQL statement, without ; or \\ commands"; exit 0 ;; esac

PSQL=$(cfg '.rates.psql'); PSQL=${PSQL:-$(cfg '.dbProxy.psql')}; PSQL=$(expand_path "${PSQL:-psql}")
have "$PSQL" || [ -x "$PSQL" ] || { err_json "psql not found — set rates.psql"; exit 0; }
HOST=$(cfg '.rates.db.host'); PORT=$(cfg '.rates.db.port'); DB=$(cfg '.rates.db.dbname'); USR=$(cfg '.rates.db.user')
SSL=$(cfg '.rates.db.sslmode'); SSL=${SSL:-prefer}
TO=$(cfg '.rates.timeoutSeconds'); [[ "$TO" =~ ^[0-9]+$ ]] || TO=10
REPLICA=$(cfgj '.rates.requireReplica != false')
PW=$(security find-generic-password -s "$(cfg '.rates.db.keychainService')" -a "$(cfg '.rates.db.keychainAccount')" -w 2>/dev/null)
[ -z "$PW" ] && { err_json "no password in the Keychain for rates.db (keychainService / keychainAccount)"; exit 0; }

{
  echo "BEGIN READ ONLY;"
  echo "SET LOCAL statement_timeout = '${TO}s';"
  echo "SELECT pg_is_in_recovery() AS on_replica \\gset"
  if [ "$REPLICA" = true ]; then
    echo "\\if :on_replica"; printf '%s;\n' "$SQL"; echo "\\else"; echo "\\echo NOT_A_REPLICA"; echo "\\endif"
  else printf '%s;\n' "$SQL"; fi
  echo "COMMIT;"
} >"$WD_TMP/q.sql"

PGPASSWORD="$PW" PGCONNECT_TIMEOUT=5 PGAPPNAME=manara-rates "$PSQL" \
  "host=$HOST port=$PORT dbname=$DB user=$USR sslmode=$SSL" \
  -X -q -At -F $'\t' -v ON_ERROR_STOP=1 -f "$WD_TMP/q.sql" >"$WD_TMP/out" 2>"$WD_TMP/err"
RC=$?; unset PW
if [ $RC -ne 0 ]; then err_json "rates: $(grep -m1 -E 'ERROR|FATAL|error' "$WD_TMP/err" || head -1 "$WD_TMP/err")"; exit 0; fi
grep -q '^NOT_A_REPLICA$' "$WD_TMP/out" && { err_json "rates: that database is not a read replica, so nothing was read (rates.requireReplica)"; exit 0; }

jq -R -s -c '{checkedAt: (now | todate),
  rows: [split("\n")[] | select(length > 0) | split("\t") | select(length >= 4)
         | [(.[0] | tonumber? // empty), .[1], (.[2] | tonumber? // 0), (.[3] | tonumber? // 0)]]}' "$WD_TMP/out"
