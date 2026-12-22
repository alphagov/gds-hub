import type { Request, RequestHandler } from "express";
import { HttpError } from "../lib/http-error.js";
import type { Renderer } from "../lib/render.js";
import { presentChangeHistory } from "../presenters/change-history.js";
import { presentLastEdited } from "../presenters/last-edited.js";
import type { SluggedEntityType } from "../repositories/index.js";
import { lastUpdatedFrom, type AuditService } from "../services/audit/audit-service.js";
import type { PageViewModel, ViewName, Views } from "../view-models.js";

// Helpers the routers share.

// Matches the database's rule for slugs and keys (kebab case). Anything else
// can't be a record, so it gets the page not found page without a query.
const IDENTIFIER = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_IDENTIFIER_LENGTH = 160;

/** The route's slug or key, if it could belong to a record. */
export function identifierFrom(req: Request, param: "slug" | "key"): string | undefined {
  const value: unknown = req.params[param];
  if (typeof value !== "string" || value.length > MAX_IDENTIFIER_LENGTH) return undefined;
  return IDENTIFIER.test(value) ? value : undefined;
}

/**
 * A handler that loads a page's view model and renders it. If `load` gives
 * undefined (no such record), the page not found page is shown instead.
 */
export function page<T extends ViewName>(
  renderer: Renderer,
  template: T,
  load: (req: Request) => Promise<Views[T] | undefined>,
): RequestHandler {
  return (req, res, next) => {
    const handle = async (): Promise<void> => {
      const model = await load(req);
      if (model === undefined) {
        next(new HttpError(404));
        return;
      }
      await renderer.render(res, template, model);
    };
    handle().catch(next);
  };
}

/** How many changes a read page lists in its change history. */
export const PAGE_HISTORY_LIMIT = 20;

/** Finds a record's changes. Undefined when the app has no audit service. */
export type RecordHistoryLookup = Pick<AuditService, "historyBySlug"> | undefined;

/** "Last edited by" and the change history for a read page. */
export type RecordHistory = Pick<PageViewModel, "lastEdited" | "changeHistory">;

/**
 * "Last edited by" and the change history for the record with this slug, or
 * undefined when the app has no audit service. Found by slug, not id, so a
 * page can run it alongside the record's own query instead of waiting for it.
 */
export async function recordHistoryOf(
  lookup: RecordHistoryLookup,
  entityType: SluggedEntityType,
  slug: string,
): Promise<RecordHistory | undefined> {
  if (lookup === undefined) return undefined;
  const entries = await lookup.historyBySlug(entityType, slug, { limit: PAGE_HISTORY_LIMIT });
  return {
    lastEdited: presentLastEdited(lastUpdatedFrom(entries[0])),
    changeHistory: presentChangeHistory(entityType, entries),
  };
}

/** The page with its "Last edited by" and change history, unless the app has no audit service. */
export function withRecordHistory<V extends PageViewModel>(
  model: V,
  history: RecordHistory | undefined,
): V {
  return history === undefined ? model : { ...model, ...history };
}
