import express, { Router, type Request, type RequestHandler, type Response } from "express";
import { refuseCrossSiteWrites } from "../editing/cross-site.js";
import { requireRole, type EditorIdentityProvider } from "../editing/editor-identity.js";
import { EDIT_ENTITIES, editEntityFrom, type EditEntityKey } from "../editing/entities.js";
import { parseForm, sameAsSaved, type FormError, type ParsedForm } from "../editing/form.js";
import type { PreviewSigner } from "../editing/preview-signing.js";
import { HttpError } from "../lib/http-error.js";
import type { Renderer } from "../lib/render.js";
import {
  presentPreview,
  presentPreviewBanner,
  presentPreviewProblem,
} from "../presenters/preview.js";
import {
  EDIT_PATH,
  editPaths,
  NO_CHANGES,
  presentEditDelete,
  presentEditForm,
  presentEditIndex,
  presentEditList,
  savedResultFrom,
} from "../presenters/edit.js";
import { RepositoryError } from "../repositories/errors.js";
import type { Actor } from "../services/audit/actor.js";
import type { EditService } from "../services/editing/edit-service.js";
import type { PreviewService } from "../services/editing/preview-service.js";

// The editing pages. They are only mounted when editing is switched on, and
// every response is Cache-Control: no-store.

// A record's id: a whole number that fits in a bigint column and in a JavaScript number.
const RECORD_ID = /^[1-9]\d{0,14}$/;
// What the edit form sends back, as ISO 8601 from Date.toISOString().
const FORM_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const FORM_BODY_LIMIT = "512kb";

/** A request the app can't make sense of, answered with a short plain-text 400. */
class BadRequestError extends Error {
  readonly status = 400;
}

/** The text for a failed write that the editor can put right. Anything else is a server error. */
const WRITE_PROBLEMS: Readonly<Partial<Record<RepositoryError["kind"], string>>> = {
  duplicate: "Another record already uses the same slug or name. Change it and save again.",
  invalid_reference: "A record you chose no longer exists. Choose another and save again.",
  invalid_value: "One of the values can’t be saved. Check what you entered and save again.",
};

const STALE_PROBLEM =
  "This record was changed by someone else since you opened it, so your changes were not saved. Open the latest version, then make your changes again.";

const DELETE_STALE_PROBLEM =
  "This record was changed by someone else since you opened this page, so it was not deleted. Check the latest version, then delete it again if you still want to.";

function entityFrom(req: Request): EditEntityKey {
  const key = editEntityFrom(req.params.entity);
  if (key === undefined) throw new HttpError(404);
  return key;
}

function idFrom(req: Request): number {
  const id: unknown = req.params.id;
  if (typeof id !== "string" || !RECORD_ID.test(id)) throw new HttpError(404);
  return Number(id);
}

/** The form's fields. Only form posts are accepted: anything else is a bad request. */
function formBody(req: Request): unknown {
  if (req.body === undefined || !req.is("application/x-www-form-urlencoded")) {
    throw new BadRequestError("expected form data");
  }
  return req.body;
}

/** When an editor's form was loaded: as the form sent it, and as a date to check for newer changes. */
interface LoadTime {
  readonly date: Date;
  readonly text: string;
}

/**
 * What a form is for: a record not yet added, or a saved record and when its
 * form was loaded, which saveUpdate needs for its check against newer changes.
 */
type Change = { readonly id?: undefined } | { readonly id: number; readonly loaded: LoadTime };

function loadTimeFrom(text: unknown): LoadTime | undefined {
  if (typeof text !== "string" || !FORM_TIMESTAMP.test(text)) return undefined;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? undefined : { date, text };
}

/** When the editor's form was loaded, as the form says. A form without it is refused. */
function loadedAt(body: unknown): LoadTime {
  const loaded = loadTimeFrom(
    typeof body === "object" && body !== null && "updatedAt" in body ? body.updatedAt : undefined,
  );
  if (loaded === undefined) {
    throw new BadRequestError("the form does not say when the record was loaded");
  }
  return loaded;
}

/** Checks a form's values as an addition or as changes to a saved record. */
function parseChange(key: EditEntityKey, change: Change, values: unknown): ParsedForm {
  return parseForm(EDIT_ENTITIES[key], values, change.id === undefined ? "create" : "update");
}

/** What a form shown again needs to stay a form for the same saved record. */
function savedRecordOf(change: Change): { readonly id?: number; readonly updatedAt?: string } {
  return change.id === undefined ? {} : { id: change.id, updatedAt: change.loaded.text };
}

/** The editor's summary of the change, if they typed one. It is optional. */
function changeSummaryFrom(body: unknown): string | undefined {
  const raw =
    typeof body === "object" && body !== null && "changeSummary" in body
      ? body.changeSummary
      : undefined;
  const text = typeof raw === "string" ? raw.trim() : "";
  return text === "" ? undefined : text;
}

/** Who is editing, as requireRole found. Every edit route runs after it. */
function actorOf(res: Response): Actor {
  const { editor } = res.locals;
  if (editor === undefined) throw new HttpError(403);
  return editor.actor;
}

function repositoryProblem(
  error: unknown,
  kinds: readonly RepositoryError["kind"][],
): RepositoryError | undefined {
  return error instanceof RepositoryError && kinds.includes(error.kind) ? error : undefined;
}

export function editRouter(
  renderer: Renderer,
  identity: EditorIdentityProvider,
  service: EditService,
  signer: PreviewSigner,
  previews: PreviewService,
  options: { readonly canManageMembers?: boolean } = {},
): Router {
  const router = Router();

  /**
   * Runs an async handler, passing any failure to the error handler. A
   * record that has gone is page not found.
   */
  function route(handle: (req: Request, res: Response) => Promise<void>): RequestHandler {
    return (req, res, next) => {
      handle(req, res).catch((error: unknown) => {
        const gone = error instanceof RepositoryError && error.kind === "not_found";
        next(gone ? new HttpError(404) : error);
      });
    };
  }

  // Only /edit addresses: the router is mounted at the root, so these must not
  // touch other requests, such as old addresses that redirect.
  router.use(EDIT_PATH, (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.use(EDIT_PATH, refuseCrossSiteWrites());
  router.use(EDIT_PATH, requireRole(identity, "editor"));

  const form = express.urlencoded({ extended: false, limit: FORM_BODY_LIMIT });

  /** Shows the form again, with what is wrong and what was typed. */
  async function showForm(
    res: Response,
    key: EditEntityKey,
    status: number,
    input: {
      readonly id?: number;
      readonly errors?: readonly FormError[];
      readonly problems?: readonly string[];
      readonly submitted: Readonly<Record<string, string>>;
      readonly updatedAt?: string;
      readonly changeSummary?: string | undefined;
      readonly stale?: boolean;
    },
  ): Promise<void> {
    const [record, choices] = await Promise.all([
      input.id === undefined ? undefined : service.find(key, input.id),
      service.choices(key),
    ]);
    if (input.id !== undefined && record === undefined) throw new HttpError(404);
    await renderer.render(
      res,
      "edit/form.njk",
      presentEditForm({ key, record, choices, ...input }),
      status,
    );
  }

  /** Shows the delete confirmation again with a problem. */
  async function showDelete(
    res: Response,
    key: EditEntityKey,
    id: number,
    problem: string,
  ): Promise<void> {
    const record = await service.find(key, id);
    if (record === undefined) throw new HttpError(404);
    await renderer.render(res, "edit/delete.njk", presentEditDelete(key, record, [problem]), 409);
  }

  /** Adds a record from values that have passed the form's checks. */
  async function saveCreate(
    res: Response,
    key: EditEntityKey,
    parsed: Extract<ParsedForm, { ok: true }>,
    changeSummary: string | undefined,
  ): Promise<void> {
    try {
      const created = await service.create(key, parsed.values, actorOf(res), changeSummary);
      res.redirect(303, `${editPaths.record(key, created.id)}?saved=created`);
    } catch (error) {
      const failure = repositoryProblem(error, ["duplicate", "invalid_reference", "invalid_value"]);
      if (failure === undefined) throw error;
      await showForm(res, key, 400, {
        problems: [WRITE_PROBLEMS[failure.kind] ?? ""],
        submitted: parsed.submitted,
        changeSummary,
      });
    }
  }

  /** Saves changes from values that have passed the form's checks. */
  async function saveUpdate(
    res: Response,
    key: EditEntityKey,
    id: number,
    parsed: Extract<ParsedForm, { ok: true }>,
    loaded: LoadTime,
    changeSummary: string | undefined,
  ): Promise<void> {
    const saved = await service.find(key, id);
    if (saved !== undefined && sameAsSaved(parsed.values, saved.values)) {
      await showForm(res, key, 400, {
        id,
        problems: [NO_CHANGES],
        submitted: parsed.submitted,
        updatedAt: loaded.text,
        changeSummary,
      });
      return;
    }
    try {
      await service.update(key, id, parsed.values, actorOf(res), loaded.date, changeSummary);
      res.redirect(303, `${editPaths.record(key, id)}?saved=updated`);
    } catch (error) {
      const failure = repositoryProblem(error, [
        "stale",
        "duplicate",
        "invalid_reference",
        "invalid_value",
      ]);
      if (failure === undefined) throw error;
      const stale = failure.kind === "stale";
      await showForm(res, key, stale ? 409 : 400, {
        id,
        problems: [stale ? STALE_PROBLEM : (WRITE_PROBLEMS[failure.kind] ?? "")],
        submitted: parsed.submitted,
        updatedAt: loaded.text,
        changeSummary,
        stale,
      });
    }
  }

  /** Saves checked values, or shows the form again with what is wrong. */
  async function save(
    res: Response,
    key: EditEntityKey,
    change: Change,
    parsed: ParsedForm,
    changeSummary: string | undefined,
  ): Promise<void> {
    if (!parsed.ok) {
      await showForm(res, key, 400, { ...parsed, ...savedRecordOf(change), changeSummary });
    } else if (change.id === undefined) await saveCreate(res, key, parsed, changeSummary);
    else await saveUpdate(res, key, change.id, parsed, change.loaded, changeSummary);
  }

  /**
   * What a preview's payload carries, if this app made it for this editor and
   * this record and it is still fresh. If not, the problem page is shown (400)
   * and nothing is taken from the payload.
   */
  async function openPreview(
    req: Request,
    res: Response,
    key: EditEntityKey,
    id: number | undefined,
  ): Promise<{ change: Change; values: Readonly<Record<string, string>> } | undefined> {
    const body = formBody(req);
    const token =
      typeof body === "object" && body !== null && "preview" in body ? body.preview : undefined;
    const result =
      typeof token === "string"
        ? signer.verify(token, {
            entity: key,
            ...(id === undefined ? {} : { id }),
            actor: actorOf(res).email,
          })
        : undefined;
    if (result?.ok === true) {
      const { values } = result.payload;
      if (id === undefined) return { change: {}, values };
      // A saved record's payload also has to say when its form was loaded.
      const loaded = loadTimeFrom(result.payload.loadedAt);
      if (loaded !== undefined) return { change: { id, loaded }, values };
    }
    await renderer.render(res, "edit/problem.njk", presentPreviewProblem(key, id), 400);
    return undefined;
  }

  // A preview, and the two things an editor can do with it. They come before
  // the routes that take an id, so "preview" is never read as one.
  for (const withId of [false, true]) {
    const path = withId ? "/edit/:entity/:id" : "/edit/:entity";
    const idOf = (req: Request): number | undefined => (withId ? idFrom(req) : undefined);

    router.post(
      `${path}/preview`,
      form,
      route(async (req, res) => {
        res.set("X-Robots-Tag", "noindex, nofollow");
        const key = entityFrom(req);
        const id = idOf(req);
        const body = formBody(req);
        const change: Change = id === undefined ? {} : { id, loaded: loadedAt(body) };
        const parsed = parseChange(key, change, body);
        const changeSummary = changeSummaryFrom(body);
        if (!parsed.ok) {
          await showForm(res, key, 400, { ...parsed, ...savedRecordOf(change), changeSummary });
          return;
        }
        let data: Awaited<ReturnType<PreviewService["build"]>>;
        try {
          data = await previews.build(key, change.id, parsed.values);
        } catch (error) {
          // A choice that is gone, such as a vendor deleted since the form opened.
          if (repositoryProblem(error, ["invalid_reference"]) === undefined) throw error;
          await showForm(res, key, 400, {
            problems: [WRITE_PROBLEMS.invalid_reference ?? ""],
            submitted: parsed.submitted,
            ...savedRecordOf(change),
            changeSummary,
          });
          return;
        }
        const token = signer.sign({
          entity: key,
          ...(change.id === undefined ? {} : { id: change.id, loadedAt: change.loaded.text }),
          actor: actorOf(res).email,
          // The change summary travels with the values, so it is kept when saved from the preview.
          values:
            changeSummary === undefined ? parsed.submitted : { ...parsed.submitted, changeSummary },
        });
        const previewPage = presentPreview(
          data,
          presentPreviewBanner(key, change.id, token, {
            notShownToReaders: data.kind === "pages" && data.notShownToReaders,
            draft: data.kind === "pages" && data.detail.page.status === "draft",
          }),
        );
        await renderer.render(res, previewPage.template, previewPage.page);
      }),
    );

    router.post(
      `${path}/save`,
      form,
      route(async (req, res) => {
        const key = entityFrom(req);
        const opened = await openPreview(req, res, key, idOf(req));
        if (opened === undefined) return;
        // The values are checked again: the signature shows who made the payload, not that it is valid.
        await save(
          res,
          key,
          opened.change,
          parseChange(key, opened.change, opened.values),
          changeSummaryFrom(opened.values),
        );
      }),
    );

    router.post(
      `${path}/continue`,
      form,
      route(async (req, res) => {
        const key = entityFrom(req);
        const opened = await openPreview(req, res, key, idOf(req));
        if (opened === undefined) return;
        await showForm(res, key, 200, {
          ...savedRecordOf(opened.change),
          submitted: opened.values,
          changeSummary: changeSummaryFrom(opened.values),
        });
      }),
    );
  }

  router.get(EDIT_PATH, (_req, res, next) => {
    // The link to manage members is only for admins, who are the only people it would let in.
    const admin = options.canManageMembers === true && res.locals.editor?.role === "admin";
    renderer.render(res, "edit/index.njk", presentEditIndex({ manageMembers: admin })).catch(next);
  });

  router.get(
    "/edit/:entity",
    route(async (req, res) => {
      const key = entityFrom(req);
      const records = await service.list(key);
      await renderer.render(
        res,
        "edit/list.njk",
        presentEditList(key, records, savedResultFrom(req.query.saved)),
      );
    }),
  );

  router.get(
    "/edit/:entity/new",
    route(async (req, res) => {
      const key = entityFrom(req);
      const choices = await service.choices(key);
      await renderer.render(res, "edit/form.njk", presentEditForm({ key, choices }));
    }),
  );

  router.post(
    "/edit/:entity",
    form,
    route(async (req, res) => {
      const key = entityFrom(req);
      const body = formBody(req);
      await save(res, key, {}, parseChange(key, {}, body), changeSummaryFrom(body));
    }),
  );

  router.get(
    "/edit/:entity/:id",
    route(async (req, res) => {
      const key = entityFrom(req);
      const id = idFrom(req);
      const [record, choices] = await Promise.all([service.find(key, id), service.choices(key)]);
      if (record === undefined) throw new HttpError(404);
      await renderer.render(
        res,
        "edit/form.njk",
        presentEditForm({ key, record, choices, saved: savedResultFrom(req.query.saved) }),
      );
    }),
  );

  router.post(
    "/edit/:entity/:id",
    form,
    route(async (req, res) => {
      const key = entityFrom(req);
      const id = idFrom(req);
      const body = formBody(req);
      const change: Change = { id, loaded: loadedAt(body) };
      await save(res, key, change, parseChange(key, change, body), changeSummaryFrom(body));
    }),
  );

  router.get(
    "/edit/:entity/:id/delete",
    route(async (req, res) => {
      const key = entityFrom(req);
      const record = await service.find(key, idFrom(req));
      if (record === undefined) throw new HttpError(404);
      await renderer.render(res, "edit/delete.njk", presentEditDelete(key, record));
    }),
  );

  router.post(
    "/edit/:entity/:id/delete",
    form,
    route(async (req, res) => {
      const key = entityFrom(req);
      const id = idFrom(req);
      const loaded = loadedAt(formBody(req));
      try {
        await service.remove(key, id, actorOf(res), loaded.date);
        res.redirect(303, `${editPaths.list(key)}?saved=deleted`);
      } catch (error) {
        const failure = repositoryProblem(error, ["in_use", "stale"]);
        if (failure === undefined) throw error;
        await showDelete(
          res,
          key,
          id,
          failure.kind === "stale"
            ? DELETE_STALE_PROBLEM
            : `This ${EDIT_ENTITIES[key].singular} is still in use, so it can’t be deleted. Remove it from whatever uses it first.`,
        );
      }
    }),
  );

  return router;
}
