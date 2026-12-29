import compression from "compression";
import express, { type Express, type Response } from "express";
import helmet from "helmet";
import type { Config } from "./config.js";
import type { SyncTokenVerifier } from "./content-sync/sync-token.js";
import { requireRole, type EditorIdentityProvider } from "./editing/editor-identity.js";
import type { PreviewSigner } from "./editing/preview-signing.js";
import type { Session } from "./editing/sign-in/session.js";
import type { SignInProvider } from "./editing/sign-in/sign-in-provider.js";
import type { Logger } from "./lib/logger.js";
import { createRenderer } from "./lib/render.js";
import { cspNonce } from "./middleware/csp-nonce.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { redirectOnNotFound } from "./middleware/redirect-on-not-found.js";
import { requestId } from "./middleware/request-id.js";
import { requestLogger } from "./middleware/request-logger.js";
import { presentContents } from "./presenters/contents.js";
import { adminRouter } from "./routes/admin.js";
import { assetsRouter } from "./routes/assets.js";
import { catalogueRouter } from "./routes/catalogue.js";
import { contentAssetsRouter } from "./routes/content-assets.js";
import { contentSyncRouter, type ContentSyncRateLimit } from "./routes/content-sync.js";
import { contentRouter } from "./routes/content.js";
import { editRouter } from "./routes/edit.js";
import { healthRouter } from "./routes/health.js";
import { searchRouter } from "./routes/search.js";
import { signInRouter } from "./routes/sign-in.js";
import { testOnlyRouter } from "./routes/test-only.js";
import type { MemberAdminService } from "./services/admin/member-admin-service.js";
import type { AuditService } from "./services/audit/audit-service.js";
import type { CatalogueService } from "./services/catalogue/catalogue-service.js";
import type { ContentAssetService } from "./services/content-sync/content-asset-service.js";
import type { ContentSyncService } from "./services/content-sync/content-sync-service.js";
import type { EditService } from "./services/editing/edit-service.js";
import { createPreviewService } from "./services/editing/preview-service.js";
import type { ContentService } from "./services/content/content-service.js";
import { createNavigationService } from "./services/navigation/navigation-service.js";
import type { SearchService } from "./services/search/search-service.js";
import type { RedirectService } from "./services/redirects/redirect-service.js";

export interface AppDependencies {
  config: Config;
  logger: Logger;
  /** What the read pages show. server.ts builds it from the repositories; tests pass a fake. */
  catalogue: CatalogueService;
  /** The policies and guidance. server.ts builds it from the repositories; tests pass a fake. */
  content: ContentService;
  /** What the search page finds. server.ts builds it from the repositories; tests pass a fake. */
  search: SearchService;
  /** Where old addresses now go. server.ts builds it from the repositories; tests pass a fake. */
  redirects: RedirectService;
  /**
   * Each record's changes, for "Last edited by" and the change history on the
   * read pages. server.ts passes the audit service; leave it out and the pages don't say.
   */
  history?: Pick<AuditService, "historyBySlug">;
  /**
   * Editing in the browser. Leave it out to switch editing off, so every
   * /edit address is page not found. server.ts passes it only when EDIT_MODE
   * switches editing on.
   */
  editing?: {
    /** Says who is editing. Test mode gives an unverified actor; a real provider verifies one. */
    identity: EditorIdentityProvider;
    service: EditService;
    /** Signs the payload that carries a preview's values to the save. */
    previewSigner: PreviewSigner;
    /** Who can edit, managed by admins at /admin/members. Leave it out and /admin is page not found. */
    members?: MemberAdminService;
    /** Every change, for admins at /admin/audit. Leave it out and those pages are page not found. */
    audit?: Pick<AuditService, "recentChanges" | "entry">;
    /**
     * Sign-in in the browser, with EDIT_MODE=jwt. Leave it out and /sign-in
     * is page not found, so the HUB_SESSION cookie has to be set some other way.
     */
    signIn?: {
      provider: SignInProvider;
      session: Session;
      /** Send cookies over HTTPS only. */
      secure: boolean;
    };
  };
  /**
   * POST /internal/content-sync. Leave it out and the address is page not
   * found. server.ts passes it only when every CONTENT_SYNC_ setting is given.
   */
  contentSync?: {
    /** Checks the Lambda's KMS-signed token. */
    verifier: SyncTokenVerifier;
    service: Pick<ContentSyncService, "accept">;
    /** Requests allowed per client address. The route has its own default. */
    rateLimit?: ContentSyncRateLimit;
  };
  /**
   * The images the content sync copied, served at /content-assets/ to people
   * who can read the Hub. Leave it out and the address is page not found.
   */
  contentAssets?: ContentAssetService;
}

/** Builds the Express app. Does not start listening. */
export function createApp({
  config,
  logger,
  catalogue,
  content,
  search,
  redirects,
  history,
  editing,
  contentSync,
  contentAssets,
}: AppDependencies): Express {
  const app = express();
  // The contents is on every page, so production reuses one read for a few seconds.
  const navigation = createNavigationService(catalogue, content, {
    cacheMs: config.nodeEnv === "production" ? 15_000 : 0,
  });
  const renderer = createRenderer({
    noCache: config.nodeEnv === "development",
    contents: async (section, requestPath) =>
      presentContents(await navigation.load(), section, requestPath),
  });

  app.disable("x-powered-by");
  // A hop count, never `true`, so a client can't choose its own address with a forged header.
  app.set("trust proxy", config.trustProxyHops);
  app.use(requestId(logger));
  app.use(requestLogger());
  app.use(cspNonce());
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          scriptSrc: ["'self'", (_req, res) => `'nonce-${(res as Response).locals.cspNonce}'`],
          // Locally and in tests the app is served over plain HTTP, where
          // upgrading asset requests to HTTPS would break the page.
          upgradeInsecureRequests: config.nodeEnv === "production" ? [] : null,
        },
      },
    }),
  );
  app.use(compression());

  app.use(assetsRouter());
  app.use(healthRouter(config.version));
  if (contentSync !== undefined) {
    // Called by the sync Lambda, which carries a token instead of a sign-in.
    app.use(
      contentSyncRouter(contentSync.verifier, contentSync.service, logger, contentSync.rateLimit),
    );
  }
  if (editing?.signIn !== undefined) {
    const { provider, session, secure } = editing.signIn;
    app.use(signInRouter(renderer, provider, session, { secure }));
    // Everyone signs in to read the Hub. The edit and admin routes still check the role they need.
    app.use(requireRole(editing.identity, "viewer"));
  }
  if (contentAssets !== undefined) {
    // After the sign-in check above, so an image is read only by someone who can read a page.
    app.use(contentAssetsRouter(contentAssets));
  }
  app.use(catalogueRouter(renderer, catalogue, content, history));
  app.use(contentRouter(renderer, content, history));
  app.use(searchRouter(renderer, search));
  if (editing !== undefined) {
    app.use(
      editRouter(
        renderer,
        editing.identity,
        editing.service,
        editing.previewSigner,
        createPreviewService(catalogue, content, editing.service),
        {
          canManageMembers: editing.members !== undefined,
          canSignOut: editing.signIn !== undefined,
        },
      ),
    );
    if (editing.members !== undefined) {
      app.use(adminRouter(renderer, editing.identity, editing.members, editing.audit));
    }
  }
  if (config.nodeEnv === "test") {
    app.use(testOnlyRouter());
  }

  app.use(notFoundHandler());
  app.use(redirectOnNotFound(redirects));
  app.use(errorHandler(renderer, { signIn: editing?.signIn !== undefined }));

  return app;
}
