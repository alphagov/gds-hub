import express, { Router, type Request, type RequestHandler, type Response } from "express";
import { refuseCrossSiteWrites } from "../editing/cross-site.js";
import { requireRole, type EditorIdentityProvider } from "../editing/editor-identity.js";
import { HttpError, NoPermissionError } from "../lib/http-error.js";
import type { Renderer } from "../lib/render.js";
import {
  auditPaths,
  memberPaths,
  memberSavedResultFrom,
  presentAuditEntry,
  presentAuditLog,
  presentChangeRole,
  presentMembers,
  presentRemoveMember,
  type MemberSavedResult,
  type ShownMemberProblem,
  type SubmittedMember,
} from "../presenters/admin.js";
import type { UserRecord } from "../repositories/index.js";
import type { MemberAdminService, MemberResult } from "../services/admin/member-admin-service.js";
import type { Actor } from "../services/audit/actor.js";
import type { AuditService } from "../services/audit/audit-service.js";
import { ADMIN_PATH } from "../site-map.js";

// The admin pages: managing who can edit the Hub, and the audit log. Only
// admins reach them, and every response is Cache-Control: no-store.

// An id: a whole number that fits in a bigint column and in a JavaScript number.
const ID = /^[1-9]\d{0,14}$/;
// A page number small enough that its offset is still a safe whole number.
const PAGE = /^[1-9]\d{0,5}$/;
const AUDIT_PAGE_SIZE = 50;
const FORM_BODY_LIMIT = "16kb";

function idFrom(req: Request): number {
  const id: unknown = req.params.id;
  if (typeof id !== "string" || !ID.test(id)) throw new HttpError(404);
  return Number(id);
}

/** The ?page= number. None is page 1; anything that isn't a page number is page not found. */
function pageFrom(req: Request): number {
  const page: unknown = req.query.page;
  if (page === undefined) return 1;
  if (typeof page !== "string" || !PAGE.test(page)) throw new HttpError(404);
  return Number(page);
}

/** A form field as text. Anything else, such as a repeated field, is treated as blank. */
function field(req: Request, name: string): string {
  const body: unknown = req.body;
  if (typeof body !== "object" || body === null || !(name in body)) return "";
  const value: unknown = (body as Record<string, unknown>)[name];
  return typeof value === "string" ? value : "";
}

/** Who is managing members, as requireRole found. Every admin route runs after it. */
function actorOf(res: Response): Actor {
  const { editor } = res.locals;
  if (editor === undefined) throw new HttpError(403);
  return editor.actor;
}

/**
 * The problem to show for a refused change. A member who has gone is page not
 * found, and an admin who has just lost the role gets the no-permission page.
 */
function problemOf(result: Extract<MemberResult, { ok: false }>): ShownMemberProblem {
  if (result.problem === "not_found") throw new HttpError(404);
  if (result.problem === "not_admin") throw new NoPermissionError();
  return result.problem;
}

function savedTo(res: Response, saved: MemberSavedResult): void {
  res.redirect(303, `${memberPaths.list}?saved=${saved}`);
}

export function adminRouter(
  renderer: Renderer,
  identity: EditorIdentityProvider,
  members: MemberAdminService,
  audit?: Pick<AuditService, "recentChanges" | "entry">,
): Router {
  const router = Router();

  function route(handle: (req: Request, res: Response) => Promise<void>): RequestHandler {
    return (req, res, next) => {
      handle(req, res).catch(next);
    };
  }

  async function found(id: number): Promise<UserRecord> {
    const member = await members.find(id);
    if (member === undefined) throw new HttpError(404);
    return member;
  }

  async function showMembers(
    res: Response,
    status: number,
    input: {
      readonly saved?: MemberSavedResult | undefined;
      readonly problems?: readonly ShownMemberProblem[];
      readonly submitted?: SubmittedMember;
    },
  ): Promise<void> {
    await renderer.render(
      res,
      "admin/members.njk",
      presentMembers({
        members: await members.list(),
        viewerEmail: actorOf(res).email,
        hasAuditLog: audit !== undefined,
        ...input,
      }),
      status,
    );
  }

  // Only /admin addresses: the router is mounted at the root, so these must
  // not touch other requests.
  router.use(ADMIN_PATH, (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.use(ADMIN_PATH, refuseCrossSiteWrites());
  router.use(ADMIN_PATH, requireRole(identity, "admin"));

  const form = express.urlencoded({ extended: false, limit: FORM_BODY_LIMIT });

  router.get(ADMIN_PATH, (_req, res) => {
    res.redirect(303, memberPaths.list);
  });

  router.get(
    memberPaths.list,
    route(async (req, res) => {
      await showMembers(res, 200, { saved: memberSavedResultFrom(req.query.saved) });
    }),
  );

  router.post(
    memberPaths.list,
    form,
    route(async (req, res) => {
      const submitted = {
        email: field(req, "email"),
        name: field(req, "name"),
        role: field(req, "role"),
      };
      const result = await members.add(submitted, actorOf(res));
      if (result.ok) {
        savedTo(res, "added");
        return;
      }
      await showMembers(res, 400, { problems: [problemOf(result)], submitted });
    }),
  );

  router.get(
    `${memberPaths.list}/:id/role`,
    route(async (req, res) => {
      await renderer.render(
        res,
        "admin/change-role.njk",
        presentChangeRole(await found(idFrom(req))),
      );
    }),
  );

  router.post(
    `${memberPaths.list}/:id/role`,
    form,
    route(async (req, res) => {
      const id = idFrom(req);
      const role = field(req, "role");
      const result = await members.changeRole(id, role, actorOf(res));
      if (result.ok) {
        savedTo(res, "changed");
        return;
      }
      const problem = problemOf(result);
      await renderer.render(
        res,
        "admin/change-role.njk",
        presentChangeRole(await found(id), [problem], role),
        problem === "invalid_role" ? 400 : 409,
      );
    }),
  );

  router.get(
    `${memberPaths.list}/:id/remove`,
    route(async (req, res) => {
      await renderer.render(res, "admin/remove.njk", presentRemoveMember(await found(idFrom(req))));
    }),
  );

  router.post(
    `${memberPaths.list}/:id/remove`,
    form,
    route(async (req, res) => {
      const id = idFrom(req);
      const result = await members.remove(id, actorOf(res));
      if (result.ok) {
        savedTo(res, "removed");
        return;
      }
      const problem = problemOf(result);
      await renderer.render(
        res,
        "admin/remove.njk",
        presentRemoveMember(await found(id), [problem]),
        409,
      );
    }),
  );

  if (audit !== undefined) {
    router.get(
      auditPaths.list,
      route(async (req, res) => {
        const page = pageFrom(req);
        const entries = await audit.recentChanges({
          limit: AUDIT_PAGE_SIZE + 1,
          offset: (page - 1) * AUDIT_PAGE_SIZE,
        });
        // A page past the end is not found, rather than an empty list.
        if (page > 1 && entries.length === 0) throw new HttpError(404);
        await renderer.render(
          res,
          "admin/audit-log.njk",
          presentAuditLog(entries, page, AUDIT_PAGE_SIZE),
        );
      }),
    );

    router.get(
      `${auditPaths.list}/:id`,
      route(async (req, res) => {
        const entry = await audit.entry(idFrom(req));
        if (entry === undefined) throw new HttpError(404);
        await renderer.render(res, "admin/audit-entry.njk", presentAuditEntry(entry));
      }),
    );
  }

  return router;
}
