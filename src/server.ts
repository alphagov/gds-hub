import { createApp } from "./app.js";
import { ConfigError, loadConfig, type Config } from "./config.js";
import { createS3AssetStore, createS3ObjectStore } from "./content-sync/s3-object-store.js";
import { createSyncTokenVerifier } from "./content-sync/sync-token.js";
import type { EditorIdentityProvider } from "./editing/editor-identity.js";
import { createJwtIdentity } from "./editing/jwt-identity.js";
import { createJwtVerifier } from "./editing/jwt-verifier.js";
import { createPreviewSigner } from "./editing/preview-signing.js";
import { createOidcProvider } from "./editing/sign-in/oidc-provider.js";
import { createSession } from "./editing/sign-in/session.js";
import { createTestModeIdentity } from "./editing/test-mode.js";
import { createJsonLogger } from "./lib/logger.js";
import { connectRepositories, withDatabaseAuth } from "./repositories/index.js";
import { createMemberAdminService } from "./services/admin/member-admin-service.js";
import { createAuditService } from "./services/audit/audit-service.js";
import { createCatalogueService } from "./services/catalogue/catalogue-service.js";
import { createContentAssetService } from "./services/content-sync/content-asset-service.js";
import { createContentSyncService } from "./services/content-sync/content-sync-service.js";
import { createEditService } from "./services/editing/edit-service.js";
import { createContentService } from "./services/content/content-service.js";
import { createSearchService } from "./services/search/search-service.js";
import { createRedirectService } from "./services/redirects/redirect-service.js";
import { SIGN_IN_CALLBACK_PATH } from "./routes/sign-in.js";

const SHUTDOWN_TIMEOUT_MS = 10_000;

// Read pages query the database on every request. These stop a slow or
// unreachable database from holding requests (and pool connections) open
// indefinitely: the request gets the 500 page instead.
const DATABASE_CONNECTION_TIMEOUT_MS = 5_000;
const DATABASE_STATEMENT_TIMEOUT_MS = 10_000;

function readConfig(): Config {
  try {
    return loadConfig();
  } catch (error) {
    const bootLogger = createJsonLogger({ level: "error" });
    if (error instanceof ConfigError) {
      bootLogger.error("invalid configuration, refusing to start", {
        issues: error.issues,
      });
    } else {
      bootLogger.error("failed to load configuration", { err: error });
    }
    process.exit(1);
  }
}

const config = readConfig();
const logger = createJsonLogger({
  level: config.logLevel,
  base: { service: "gds-hub", version: config.version },
});

// The pool connects lazily, so a database that isn't up yet doesn't stop the
// app starting: read pages fail with the 500 page until it is reachable.
const database = connectRepositories(
  config.databaseUrl,
  withDatabaseAuth(config, {
    connectionTimeoutMs: DATABASE_CONNECTION_TIMEOUT_MS,
    statementTimeoutMs: DATABASE_STATEMENT_TIMEOUT_MS,
    onIdleError: (err) => {
      logger.error("idle database connection failed", { err });
    },
  }),
);
const catalogue = createCatalogueService(database.repositories);
const content = createContentService(database.repositories);
const search = createSearchService(database.repositories);
const redirects = createRedirectService(database.repositories);

const audit = createAuditService(database.repositories);

/**
 * Who is editing. Test mode doesn't check: everyone is the same unverified
 * editor. JWT mode verifies the HUB_SESSION cookie on every request and reads the
 * person's role from `users` (see docs/editing.md).
 */
function identityFor(settings: Exclude<Config, { editMode: "off" }>): EditorIdentityProvider {
  return settings.editMode === "jwt"
    ? createJwtIdentity({
        verifier: createJwtVerifier(settings.jwt),
        users: database.repositories.users,
      })
    : createTestModeIdentity();
}

/** Sign-in with Google, when it is set. The session is the HUB_SESSION cookie, signed by the app. */
function signInFor(settings: Exclude<Config, { editMode: "off" }>) {
  if (settings.editMode !== "jwt" || settings.jwt.signIn === undefined) return {};
  const { jwt } = settings;
  const signIn = settings.jwt.signIn;
  const secure = new URL(signIn.hubUrl).protocol === "https:";
  return {
    signIn: {
      provider: createOidcProvider({
        issuer: signIn.issuer,
        clientId: signIn.clientId,
        clientSecret: signIn.clientSecret,
        redirectUri: new URL(SIGN_IN_CALLBACK_PATH, signIn.hubUrl).toString(),
        allowedDomains: signIn.allowedDomains,
        // Google only sets hd for accounts that GDS manages.
        domainClaim: "hd",
      }),
      session: createSession({
        privateKey: jwt.privateKey,
        issuer: jwt.issuer,
        audience: jwt.audience,
        secure,
      }),
      secure,
    },
  };
}

// Editing is off unless EDIT_MODE says otherwise.
const editing =
  config.editMode === "off"
    ? undefined
    : {
        identity: identityFor(config),
        service: createEditService(database.repositories),
        previewSigner: createPreviewSigner({ secret: config.previewSigningSecret }),
        members: createMemberAdminService(database.repositories),
        audit,
        ...signInFor(config),
      };
// A wrong issuer, or a provider that can't be reached, is logged now rather
// than found at the first sign-in. The app still starts, so read pages keep
// working; each sign-in tries the provider again.
editing?.signIn?.provider.check().then(
  () => {
    logger.info("sign-in provider is ready");
  },
  (err: unknown) => {
    logger.error("sign-in provider check failed: sign-in won't work until it passes", { err });
  },
);
if (config.editMode === "test") {
  logger.warn(
    "editing is on in test mode: nobody is signed in and changes are recorded as unverified",
  );
}

// The content sync is off unless every CONTENT_SYNC_ setting is given. The
// images it copies to the assets bucket are served by the app from there.
const assetStore =
  config.contentSync === undefined
    ? undefined
    : createS3AssetStore(config.contentSync.assetsBucket);
const contentAssets = assetStore === undefined ? undefined : createContentAssetService(assetStore);
const contentSync =
  config.contentSync === undefined || assetStore === undefined
    ? undefined
    : {
        verifier: createSyncTokenVerifier(config.contentSync),
        service: createContentSyncService({
          repositories: database.repositories,
          store: createS3ObjectStore(config.contentSync.bucket),
          assets: assetStore,
          logger,
          settings: {
            environment: config.contentSync.environment,
            allowedModes:
              config.contentSync.environment === "production" ? ["apply"] : ["apply", "reset"],
          },
        }),
      };
contentSync?.service.start();

const server = createApp({
  config,
  logger,
  catalogue,
  content,
  search,
  redirects,
  history: audit,
  ...(editing === undefined ? {} : { editing }),
  ...(contentSync === undefined ? {} : { contentSync }),
  ...(contentAssets === undefined ? {} : { contentAssets }),
}).listen(config.port, (err?: Error) => {
  if (err) {
    logger.error("failed to start server", { err });
    process.exit(1);
  }
  logger.info("server listening", { port: config.port, env: config.nodeEnv });
});

function shutdown(signal: NodeJS.Signals): void {
  logger.info("shutting down", { signal });
  const timer = setTimeout(() => {
    logger.error("shutdown timed out, forcing exit");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  timer.unref();

  // No new sync run starts from now. One cut off by the timeout is rolled
  // back, and marked failed the next time runs are processed.
  const syncStopped = contentSync?.service.stop() ?? Promise.resolve();
  server.close((err) => {
    if (err) {
      logger.error("error during shutdown", { err });
      process.exit(1);
    }
    syncStopped
      .then(() => database.close())
      .then(
        () => {
          process.exit(0);
        },
        (closeError: unknown) => {
          logger.error("error closing the database pool", { err: closeError });
          process.exit(1);
        },
      );
  });
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
