-- Rehearsal target only: run.sh never runs this against the final target.
-- Wipes everything the migration creates so a rehearsal can start again.
-- Roles survive (cluster-wide); db/bootstrap/pre/01_roles.sql is idempotent.
drop schema if exists public cascade;
drop schema if exists backup cascade;
drop schema if exists legacy_auth cascade;
drop schema if exists auth cascade;
drop schema if exists extensions cascade;
create schema public;
