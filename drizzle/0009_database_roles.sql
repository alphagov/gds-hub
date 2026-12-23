-- Two database users with only the access they need, so the running app and the
-- one-off task that assigns user roles no longer connect as the owner, which
-- can change the schema and the audit log's triggers.
--
--   hub_app                       the web app. Reads and writes the app's tables.
--                                 It can only add to audit_log, never change or
--                                 remove an entry, and can't change the schema.
--   hub_ecs_task_role_assignment  the one-off ECS task that makes someone an
--                                 admin (npm run grant-admin). It can read and
--                                 change `users` and add audit entries, nothing else.
--
-- Hand-written: drizzle-kit does not model roles or privileges. It only adds
-- users and privileges, so it works with the code that is still running during a
-- deploy, which keeps connecting as the owner until the service is updated.
--
-- Neither user has a password. In AWS they sign in with an IAM token (the
-- rds_iam role, which only exists on RDS). Elsewhere they can't be used until
-- someone sets a password, so a local or CI database is unchanged.
--
-- Roles belong to the whole server, not one database. The blocks below ignore a
-- role that already exists, including when two databases are migrated at once.
-- Everything else here applies to this database only, and the owner who runs the
-- migrations needs CREATEROLE (the RDS master user has it).

DO $$
BEGIN
  CREATE ROLE "hub_app" LOGIN;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$;
--> statement-breakpoint
DO $$
BEGIN
  CREATE ROLE "hub_ecs_task_role_assignment" LOGIN;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$;
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam') THEN
    GRANT "rds_iam" TO "hub_app";
    GRANT "rds_iam" TO "hub_ecs_task_role_assignment";
  END IF;
END
$$;
--> statement-breakpoint

GRANT USAGE ON SCHEMA "public" TO "hub_app", "hub_ecs_task_role_assignment";
--> statement-breakpoint

-- The app: read and write every table, including the ones later migrations add.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "public" TO "hub_app";
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA "public" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "hub_app";
--> statement-breakpoint
-- audit_log is append-only. The triggers refuse a change from anyone, and this
-- stops the app from asking.
REVOKE UPDATE, DELETE ON "audit_log" FROM "hub_app";
--> statement-breakpoint
-- search_index is a view over the other tables, only ever read.
REVOKE INSERT, UPDATE, DELETE ON "search_index" FROM "hub_app";
--> statement-breakpoint

-- The role assignment task: change who is a member, and say so in the audit log.
-- It reads audit_log because a change checks who last changed the record.
GRANT SELECT, INSERT, UPDATE ON "users" TO "hub_ecs_task_role_assignment";
--> statement-breakpoint
GRANT SELECT, INSERT ON "audit_log" TO "hub_ecs_task_role_assignment";
