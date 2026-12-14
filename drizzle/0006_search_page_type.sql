-- Recreates the search_index view for Phase 10. Hand-written, like 0001_search.sql.
--
-- Changes from 0001_search.sql:
--   * pages are no longer filtered on "status": the app shows every page, so
--     search does too (step one of dropping pages.status; the column and the
--     content_status enum are dropped in a later migration)
--   * a new "entity_subtype" column holds a page's page_type (null for other
--     records), so a result can be linked to /policies or /guidance
--
-- The view has no dependants, so it is dropped and created again.

DROP VIEW "search_index";
--> statement-breakpoint

CREATE VIEW "search_index" AS
  SELECT 'vendor'::text AS "entity_type", "id" AS "entity_id", "slug", "name" AS "title",
         "description" AS "summary", coalesce("description", '') AS "snippet_source",
         "search_vector", "updated_at", NULL::text AS "entity_subtype"
    FROM "vendors"
  UNION ALL
  SELECT 'tool'::text, "id", "slug", "name", "description", coalesce("description", ''),
         "search_vector", "updated_at", NULL::text
    FROM "tools"
  UNION ALL
  SELECT 'instance'::text, "id", "slug", "name", "description",
         concat_ws(' ', "description", "getting_access", "management", "support"),
         "search_vector", "updated_at", NULL::text
    FROM "instances"
  UNION ALL
  SELECT 'capability'::text, "id", "key", "name", "description",
         concat_ws(' ', "description", "comment"),
         "search_vector", "updated_at", NULL::text
    FROM "capabilities"
  UNION ALL
  SELECT 'product_team_service'::text, "id", "slug", "name", "purpose", coalesce("purpose", ''),
         "search_vector", "updated_at", NULL::text
    FROM "product_team_services"
  UNION ALL
  SELECT 'business_unit'::text, "id", "key", "name", "description", coalesce("description", ''),
         "search_vector", "updated_at", NULL::text
    FROM "business_units"
  UNION ALL
  SELECT 'ownership_level'::text, "id", "key", "name", "definition",
         concat_ws(' ', "definition", "description", "target_state"),
         "search_vector", "updated_at", NULL::text
    FROM "ownership_levels"
  UNION ALL
  SELECT 'page'::text, "id", "slug"::text, "title"::text, "summary",
         concat_ws(' ', "summary", "body_markdown"),
         "search_vector", "updated_at", "page_type"::text
    FROM "pages";
