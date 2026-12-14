-- Adds a "kind" column to the search_index view (Phase 10): what a result is,
-- for the search page's type filter and its counts. Hand-written, like
-- 0006_search_page_type.sql.
--
-- "kind" is the record's entity type, except for a page, where it is the page
-- type (policy, guidance, service_guide, ...). A new column at the end can be
-- added with CREATE OR REPLACE VIEW, and the code that is still running, which
-- names the columns it reads, is not affected.

CREATE OR REPLACE VIEW "search_index" AS
  SELECT 'vendor'::text AS "entity_type", "id" AS "entity_id", "slug", "name" AS "title",
         "description" AS "summary", coalesce("description", '') AS "snippet_source",
         "search_vector", "updated_at", NULL::text AS "entity_subtype", 'vendor'::text AS "kind"
    FROM "vendors"
  UNION ALL
  SELECT 'tool'::text, "id", "slug", "name", "description", coalesce("description", ''),
         "search_vector", "updated_at", NULL::text, 'tool'::text
    FROM "tools"
  UNION ALL
  SELECT 'instance'::text, "id", "slug", "name", "description",
         concat_ws(' ', "description", "getting_access", "management", "support"),
         "search_vector", "updated_at", NULL::text, 'instance'::text
    FROM "instances"
  UNION ALL
  SELECT 'capability'::text, "id", "key", "name", "description",
         concat_ws(' ', "description", "comment"),
         "search_vector", "updated_at", NULL::text, 'capability'::text
    FROM "capabilities"
  UNION ALL
  SELECT 'product_team_service'::text, "id", "slug", "name", "purpose", coalesce("purpose", ''),
         "search_vector", "updated_at", NULL::text, 'product_team_service'::text
    FROM "product_team_services"
  UNION ALL
  SELECT 'business_unit'::text, "id", "key", "name", "description", coalesce("description", ''),
         "search_vector", "updated_at", NULL::text, 'business_unit'::text
    FROM "business_units"
  UNION ALL
  SELECT 'ownership_level'::text, "id", "key", "name", "definition",
         concat_ws(' ', "definition", "description", "target_state"),
         "search_vector", "updated_at", NULL::text, 'ownership_level'::text
    FROM "ownership_levels"
  UNION ALL
  SELECT 'page'::text, "id", "slug"::text, "title"::text, "summary",
         concat_ws(' ', "summary", "body_markdown"),
         "search_vector", "updated_at", "page_type"::text, "page_type"::text
    FROM "pages";
