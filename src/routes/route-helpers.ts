import type { Request, RequestHandler } from "express";
import { HttpError } from "../lib/http-error.js";
import type { Renderer } from "../lib/render.js";
import { presentLastEdited } from "../presenters/last-edited.js";
import type { SluggedEntityType } from "../repositories/index.js";
import type { AuditService } from "../services/audit/audit-service.js";
import type { LastEditedViewModel, PageViewModel, ViewName, Views } from "../view-models.js";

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

/** Finds when a record last changed. Undefined when the app has no audit service. */
export type LastEditedLookup = Pick<AuditService, "lastUpdatedBySlug"> | undefined;

/**
 * "Last edited by" for the record with this slug, or undefined when the app
 * has no audit service. It is found by slug, not id, so a page can run it
 * alongside the record's own query instead of waiting for the record first.
 */
export async function lastEditedOf(
  lookup: LastEditedLookup,
  entityType: SluggedEntityType,
  slug: string,
): Promise<LastEditedViewModel | null | undefined> {
  if (lookup === undefined) return undefined;
  return presentLastEdited(await lookup.lastUpdatedBySlug(entityType, slug));
}

/** The page with its "Last edited by", unless the app has no audit service. */
export function withLastEdited<V extends PageViewModel>(
  model: V,
  lastEdited: LastEditedViewModel | null | undefined,
): V {
  return lastEdited === undefined ? model : { ...model, lastEdited };
}
