-- Fuzzy search on names and titles (Phase 10): the pg_trgm extension, which
-- ships with PostgreSQL, and a trigram index on each searchable name or title.
-- Hand-written, like 0001_search.sql: drizzle-kit does not model extensions or
-- operator classes. It only adds an extension and indexes, so it works with the
-- code that is still running during a deploy.
--
-- CREATE EXTENSION needs a role that may create trusted extensions, such as
-- the database owner. pg_trgm is a trusted extension from PostgreSQL 13.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint

CREATE INDEX "vendors_name_trgm_idx" ON "vendors" USING gin ("name" gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "tools_name_trgm_idx" ON "tools" USING gin ("name" gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "instances_name_trgm_idx" ON "instances" USING gin ("name" gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "capabilities_name_trgm_idx" ON "capabilities" USING gin ("name" gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "product_team_services_name_trgm_idx" ON "product_team_services" USING gin ("name" gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "business_units_name_trgm_idx" ON "business_units" USING gin ("name" gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "pages_title_trgm_idx" ON "pages" USING gin ("title" gin_trgm_ops);
