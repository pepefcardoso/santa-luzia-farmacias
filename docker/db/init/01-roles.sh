#!/bin/sh
set -eu

# F0-07: Create least-privilege runtime role `app` (DML only).
# `migrator` is the PostgreSQL superuser/owner defined via POSTGRES_USER and runs DDL migrations only.

APP_PASSWORD="${APP_DB_PASSWORD:-dev_app_password}"
DB_NAME="${POSTGRES_DB:-santaluzia}"
MIGRATOR_USER="${POSTGRES_USER:-migrator}"

psql -v ON_ERROR_STOP=1 --username "$MIGRATOR_USER" --dbname "$DB_NAME" \
  -v app_password="$APP_PASSWORD" \
  -v db_name="$DB_NAME" \
  -v migrator_user="$MIGRATOR_USER" <<'EOSQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
    CREATE ROLE app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END
$$;

ALTER ROLE app WITH PASSWORD :'app_password';
ALTER ROLE app SET statement_timeout = '15s';
ALTER ROLE app SET idle_in_transaction_session_timeout = '30s';

-- Prevent non-owner roles (including `app`) from running DDL in public schema
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM app;
GRANT USAGE ON SCHEMA public TO app;

-- Allow `app` to connect and run DML on tables/sequences created by `migrator`
GRANT CONNECT ON DATABASE :"db_name" TO app;
ALTER DEFAULT PRIVILEGES FOR ROLE :"migrator_user" IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app;
ALTER DEFAULT PRIVILEGES FOR ROLE :"migrator_user" IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO app;
EOSQL
