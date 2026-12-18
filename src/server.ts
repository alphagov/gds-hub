import { createApp } from "./app.js";
import { ConfigError, loadConfig, type Config } from "./config.js";
import { createS3ObjectStore } from "./content-sync/s3-object-store.js";
import { createSyncTokenVerifier } from "./content-sync/sync-token.js";
import type { EditorIdentityProvider } from "./editing/editor-identity.js";
import { createJwtIdentity } from "./editing/jwt-identity.js";
import { createJwtVerifier } from "./editing/jwt-verifier.js";
import { createPreviewSigner } from "./editing/preview-signing.js";
import { createTestModeIdentity } from "./editing/test-mode.js";
import { createJsonLogger } from "./lib/logger.js";
import { connectRepositories } from "./repositories/index.js";
import { createMemberAdminService } from "./services/admin/member-admin-service.js";
import { createAuditService } from "./services/audit/audit-service.js";
import { createCatalogueService } from "./services/catalogue/catalogue-service.js";
import { createContentSyncService } from "./services/content-sync/content-sync-service.js";
import { createEditService } from "./services/editing/edit-service.js";
import { createContentService } from "./services/content/content-service.js";
import { createSearchService } from "./services/search/search-service.js";
import { createRedirectService } from "./services/redirects/redirect-service.js";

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
const database = connectRepositories(config.databaseUrl, {
  connectionTimeoutMs: DATABASE_CONNECTION_TIMEOUT_MS,
  statementTimeoutMs: DATABASE_STATEMENT_TIMEOUT_MS,
  onIdleError: (err) => {
    logger.error("idle database connection failed", { err });
  },
});
const catalogue = createCatalogueService(database.repositories);
const content = createContentService(database.repositories);
const search = createSearchService(database.repositories);
const redirects = createRedirectService(database.repositories);

const audit = createAuditService(database.repositories);

/**
 * Who is editing. Test mode doesn't check: everyone is the same unverified
 * editor. JWT mode verifies the Lambda@Edge token on every request and reads
 * the person's role from `users` (see docs/editing.md).
 */
function identityFor(settings: Exclude<Config, { editMode: "off" }>): EditorIdentityProvider {
  return settings.editMode === "jwt"
    ? createJwtIdentity({
        verifier: createJwtVerifier(settings.jwt),
        users: database.repositories.users,
      })
    : createTestModeIdentity();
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
      };
if (config.editMode === "test") {
  logger.warn(
    "editing is on in test mode: nobody is signed in and changes are recorded as unverified",
  );
}

// The content sync is off unless every CONTENT_SYNC_ setting is given.
const contentSync =
  config.contentSync === undefined
    ? undefined
    : {
        verifier: createSyncTokenVerifier(config.contentSync),
        service: createContentSyncService({
          repositories: database.repositories,
          store: createS3ObjectStore(config.contentSync.bucket),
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
  lastEdited: audit,
  ...(editing === undefined ? {} : { editing }),
  ...(contentSync === undefined ? {} : { contentSync }),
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
