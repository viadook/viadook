#!/bin/sh
# Отдельная роль и база обработчика; работает и с уже существующим томом PostgreSQL.
set -eu
: "${PROCESSING_DB_PASSWORD:?set PROCESSING_DB_PASSWORD}"
psql -X -v ON_ERROR_STOP=1 --dbname=postgres -v processing_password="$PROCESSING_DB_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE processing LOGIN PASSWORD %L', :'processing_password')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'processing')
\gexec
SELECT format('ALTER ROLE processing PASSWORD %L', :'processing_password')
\gexec
SELECT 'CREATE DATABASE processing OWNER processing'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'processing')
\gexec
REVOKE ALL ON DATABASE processing FROM PUBLIC;
SQL
