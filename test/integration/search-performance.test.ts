import { RESULTS_PER_PAGE } from "../../src/services/search/search-service.js";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createRepositories, type Repositories } from "../../src/repositories/index.js";
import { createMigratedTestDatabase, type TestDatabase } from "./test-database.js";

// How long a search takes against 3,000 pages. The data is made up by
// the database: no real content. No query matches more than a quarter of the pages. The limit is the Phase 10 target (p95
// under 200 ms); the developer also measures against migrated data on the host.

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const PAGES = 3000;
const RUNS_PER_QUERY = 20;
const P95_LIMIT_MS = 200;

let testDatabase: TestDatabase | undefined;
let repos: Repositories;

beforeAll(async () => {
  const created = await createMigratedTestDatabase();
  testDatabase = created;
  repos = createRepositories(created.db);
  // Each body is about 150 words made of hashes. A few words are added to a
  // share of the pages, so every query below matches some pages but never more
  // than a quarter of them (checked in the test): "guide" 1 in 5, "pipeline"
  // about 1 in 6, "approval" 1 in 16, "summary" 1 in 6.
  await created.db.execute(sql`
    INSERT INTO pages (slug, page_type, title, summary, body_markdown)
    SELECT
      'bench-' || g,
      CASE g % 3 WHEN 0 THEN 'policy' WHEN 1 THEN 'guidance' ELSE 'service_guide' END::page_type,
      'Page ' || g || ' '
        || (ARRAY['onboarding','billing','releases','security','testing','tooling','hosting','training','monitoring','backups'])[g % 10 + 1]
        || CASE WHEN g % 5 = 0 THEN ' guide' ELSE '' END
        || CASE WHEN g % 10 = 0 THEN ' for the pipeline' ELSE '' END,
      CASE WHEN g % 6 = 0 THEN 'Summary of ' ELSE 'Notes on ' END || md5(g::text),
      (SELECT string_agg(md5(g::text || w::text), ' ') FROM generate_series(1, 150) w)
        || CASE WHEN g % 12 = 0 THEN ' the build pipeline runs on every change' ELSE '' END
        || CASE WHEN g % 16 = 0 THEN ' approval of software is needed' ELSE '' END
    FROM generate_series(1, ${PAGES}) g
  `);
  await created.db.execute(sql`ANALYZE pages`);
});

afterAll(async () => {
  await testDatabase?.drop();
});

describe("search speed", () => {
  it(`has a 95th percentile under ${P95_LIMIT_MS} ms with ${PAGES} pages`, async () => {
    const queries = [
      "pipeline",
      "tooling guide",
      "guide",
      "software approval",
      '"build pipeline"',
      "pipeline OR approval",
      "summary",
      "nothingmatches",
    ];
    // The first runs warm the connection and the cache.
    for (const query of queries) {
      const found = await repos.search.search(query, { limit: RESULTS_PER_PAGE, offset: 0 });
      expect(found.total, `"${query}" matches too many pages`).toBeLessThanOrEqual(PAGES / 4);
    }

    const times: number[] = [];
    for (let run = 0; run < RUNS_PER_QUERY; run++) {
      for (const query of queries) {
        const started = performance.now();
        await repos.search.search(query, {
          limit: RESULTS_PER_PAGE,
          offset: (run % 3) * RESULTS_PER_PAGE,
          // Every other run is limited to one kind, as the type filter does.
          ...(run % 2 === 0 ? {} : { filters: { kind: "policy" } }),
        });
        times.push(performance.now() - started);
      }
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.ceil(times.length * 0.95) - 1] ?? Infinity;

    // Shown on a pass too, so the figure can be recorded in the handover.
    const median = times[Math.floor(times.length / 2)] ?? Infinity;
    process.stdout.write(
      `search p95 ${p95.toFixed(1)} ms, median ${median.toFixed(1)} ms, over ${times.length} searches of ${PAGES} pages\n`,
    );

    expect(p95, `p95 was ${p95.toFixed(1)} ms`).toBeLessThan(P95_LIMIT_MS);
  });
});
