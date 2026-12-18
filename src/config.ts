import { z } from "zod";
import { CONTENT_SYNC_ENVIRONMENTS, type ContentSyncEnvironment } from "./content-sync/manifest.js";
import { parseP256PublicKey, SyncTokenKeyError } from "./content-sync/sync-token.js";
import { JwtKeyError, parseRsaPublicKey } from "./editing/jwt-verifier.js";

const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
const EDIT_MODES = ["off", "test", "jwt"] as const;
const JWT_SETTINGS = ["EDIT_JWT_PUBLIC_KEY", "EDIT_JWT_ISSUER", "EDIT_JWT_AUDIENCE"] as const;
const CONTENT_SYNC_SETTINGS = [
  "CONTENT_SYNC_ENVIRONMENT",
  "CONTENT_SYNC_BUCKET",
  "CONTENT_SYNC_PUBLIC_KEY",
  "CONTENT_SYNC_KEY_ID",
  "CONTENT_SYNC_ISSUER",
  "CONTENT_SYNC_AUDIENCE",
] as const;

const configSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
  APP_VERSION: z.string().min(1).default("dev"),
  EDIT_MODE: z.enum(EDIT_MODES).default("off"),
  ALLOW_UNAUTHENTICATED_EDITING: z.enum(["yes"]).optional(),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
  DATABASE_HOST: z
    .string()
    .regex(/^[A-Za-z0-9.-]+$/, "must be a host name")
    .optional(),
  DATABASE_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  DATABASE_NAME: z.string().min(1).optional(),
  DATABASE_USER: z.string().min(1).optional(),
  DATABASE_PASSWORD: z.string().min(1).optional(),
  PREVIEW_SIGNING_SECRET: z.string().min(32, "must be at least 32 characters").optional(),
  EDIT_JWT_PUBLIC_KEY: z.string().optional(),
  EDIT_JWT_ISSUER: z.string().min(1).optional(),
  EDIT_JWT_AUDIENCE: z.string().min(1).optional(),
  CONTENT_SYNC_ENVIRONMENT: z.enum(CONTENT_SYNC_ENVIRONMENTS).optional(),
  CONTENT_SYNC_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, "must be an S3 bucket name")
    .optional(),
  CONTENT_SYNC_PUBLIC_KEY: z.string().optional(),
  CONTENT_SYNC_KEY_ID: z.string().min(1).max(255).optional(),
  CONTENT_SYNC_ISSUER: z.string().min(1).optional(),
  CONTENT_SYNC_AUDIENCE: z.string().min(1).optional(),
});

const DATABASE_PARTS = [
  "DATABASE_HOST",
  "DATABASE_NAME",
  "DATABASE_USER",
  "DATABASE_PASSWORD",
] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

/** How the app checks the Lambda@Edge token. */
export interface JwtConfig {
  /** The Lambda@Edge public key, as PEM. Never a private key. */
  readonly publicKey: string;
  readonly issuer: string;
  readonly audience: string;
}

/**
 * Whether people can edit in the browser. "test" switches on editing without
 * checking who is signed in, for releases before sign-in is delivered. "jwt"
 * checks the Lambda@Edge token and the person's role on every request. Both
 * need the secret that signs previews.
 */
type EditingConfig =
  | {
      readonly editMode: "off";
      readonly previewSigningSecret?: undefined;
      readonly jwt?: undefined;
    }
  | {
      readonly editMode: "test";
      /** Signs previews so they can be saved unchanged. */
      readonly previewSigningSecret: string;
      readonly jwt?: undefined;
    }
  | {
      readonly editMode: "jwt";
      readonly previewSigningSecret: string;
      readonly jwt: JwtConfig;
    };

/**
 * The content sync endpoint, POST /internal/content-sync. Off unless every
 * CONTENT_SYNC_ setting is given.
 */
export interface ContentSyncConfig {
  /** Which manifests this app accepts. Production never accepts a reset. */
  readonly environment: ContentSyncEnvironment;
  /** The upload bucket the content repository's workflow writes to. */
  readonly bucket: string;
  /** The KMS signing key's public key, as PEM. */
  readonly publicKey: string;
  readonly keyId: string;
  readonly issuer: string;
  readonly audience: string;
}

export type Config = EditingConfig & {
  readonly nodeEnv: "development" | "test" | "production";
  readonly port: number;
  readonly logLevel: LogLevel;
  readonly version: string;
  /** How many proxies sit between the internet and the app. 0 means none, so no forwarded header is trusted. */
  readonly trustProxyHops: number;
  readonly databaseUrl: string;
  /** Leave it out and /internal/content-sync is page not found. */
  readonly contentSync?: ContentSyncConfig;
};

export class ConfigError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid configuration:\n${issues.map((issue) => `  - ${issue}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

/**
 * Builds the application config from environment variables.
 * Throws a ConfigError listing every missing or invalid value.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Treat empty strings as unset so defaults and "required" checks apply.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ""));
  const result = configSchema.safeParse(cleaned);

  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
    );
  }

  const databaseIssues = checkDatabaseSettings(result.data);
  if (databaseIssues.length > 0) {
    throw new ConfigError(databaseIssues);
  }

  const data = result.data;
  // Unauthenticated editing in production has to be asked for twice, so one
  // stray variable can't open the Hub to anyone who can reach it.
  if (
    data.NODE_ENV === "production" &&
    data.EDIT_MODE === "test" &&
    data.ALLOW_UNAUTHENTICATED_EDITING !== "yes"
  ) {
    throw new ConfigError([
      "EDIT_MODE: test in production also needs ALLOW_UNAUTHENTICATED_EDITING=yes",
    ]);
  }

  const databaseUrl = resolveDatabaseUrl(data);
  const contentSync = contentSyncConfig(data);
  return Object.freeze({
    nodeEnv: data.NODE_ENV,
    port: data.PORT,
    logLevel: data.LOG_LEVEL,
    version: data.APP_VERSION,
    trustProxyHops: data.TRUST_PROXY_HOPS,
    databaseUrl,
    ...editingConfig(data),
    ...(contentSync === undefined ? {} : { contentSync }),
  });
}

/**
 * The content sync settings: undefined if none is given, or a ConfigError if
 * only some are, so a half-configured endpoint never starts.
 */
function contentSyncConfig(data: ParsedEnv): ContentSyncConfig | undefined {
  const missing = CONTENT_SYNC_SETTINGS.filter((name) => data[name] === undefined);
  if (missing.length === CONTENT_SYNC_SETTINGS.length) return undefined;

  const issues = missing.map((name) => `${name}: needed when any CONTENT_SYNC_ setting is given`);
  if (data.CONTENT_SYNC_PUBLIC_KEY !== undefined) {
    try {
      parseP256PublicKey(data.CONTENT_SYNC_PUBLIC_KEY);
    } catch (error) {
      // The message describes the key's type, never its value.
      if (!(error instanceof SyncTokenKeyError)) throw error;
      issues.push(`CONTENT_SYNC_PUBLIC_KEY: ${error.message}`);
    }
  }
  if (issues.length > 0) throw new ConfigError(issues);

  return {
    environment: data.CONTENT_SYNC_ENVIRONMENT ?? "production",
    bucket: data.CONTENT_SYNC_BUCKET ?? "",
    publicKey: data.CONTENT_SYNC_PUBLIC_KEY ?? "",
    keyId: data.CONTENT_SYNC_KEY_ID ?? "",
    issuer: data.CONTENT_SYNC_ISSUER ?? "",
    audience: data.CONTENT_SYNC_AUDIENCE ?? "",
  };
}

/** The editing settings, or a ConfigError naming every one that is missing or wrong. */
function editingConfig(data: ParsedEnv): EditingConfig {
  if (data.EDIT_MODE === "off") return { editMode: "off" };

  const issues: string[] = [];
  if (data.PREVIEW_SIGNING_SECRET === undefined) {
    issues.push(`PREVIEW_SIGNING_SECRET: needed when EDIT_MODE is ${data.EDIT_MODE}`);
  }
  if (data.EDIT_MODE === "jwt") {
    for (const name of JWT_SETTINGS) {
      if (data[name] === undefined) issues.push(`${name}: needed when EDIT_MODE is jwt`);
    }
    if (data.EDIT_JWT_PUBLIC_KEY !== undefined) {
      try {
        parseRsaPublicKey(data.EDIT_JWT_PUBLIC_KEY);
      } catch (error) {
        // The message describes the key's type, never its value.
        if (!(error instanceof JwtKeyError)) throw error;
        issues.push(`EDIT_JWT_PUBLIC_KEY: ${error.message}`);
      }
    }
  }
  if (issues.length > 0) throw new ConfigError(issues);

  const previewSigningSecret = data.PREVIEW_SIGNING_SECRET ?? "";
  if (data.EDIT_MODE === "test") return { editMode: "test", previewSigningSecret };
  return {
    editMode: "jwt",
    previewSigningSecret,
    jwt: {
      publicKey: data.EDIT_JWT_PUBLIC_KEY ?? "",
      issuer: data.EDIT_JWT_ISSUER ?? "",
      audience: data.EDIT_JWT_AUDIENCE ?? "",
    },
  };
}

type ParsedEnv = z.infer<typeof configSchema>;

/**
 * Checks that the database is set either as DATABASE_URL or as its parts, not both.
 * The messages name variables only, never their values, because one is a password.
 */
function checkDatabaseSettings(data: ParsedEnv): string[] {
  const given = DATABASE_PARTS.filter((name) => data[name] !== undefined);

  if (data.DATABASE_URL !== undefined) {
    return given.length > 0
      ? [
          "DATABASE_URL: set either DATABASE_URL or the DATABASE_HOST, NAME, USER and PASSWORD parts, not both",
        ]
      : [];
  }
  if (given.length === 0) {
    return [
      "DATABASE_URL: required, or set DATABASE_HOST, DATABASE_NAME, DATABASE_USER and DATABASE_PASSWORD",
    ];
  }
  return DATABASE_PARTS.filter((name) => data[name] === undefined).map(
    (name) => `${name}: required when the database is set as parts`,
  );
}

/**
 * Returns DATABASE_URL, or builds one from the parts ECS passes to the tasks.
 * The URL asks for a verified TLS connection, so the certificate must match the host name
 * and chain to a CA that Node trusts (NODE_EXTRA_CA_CERTS holds the RDS bundle in the image).
 */
function resolveDatabaseUrl(data: ParsedEnv): string {
  if (data.DATABASE_URL !== undefined) {
    return data.DATABASE_URL;
  }
  const user = encodeURIComponent(data.DATABASE_USER ?? "");
  const password = encodeURIComponent(data.DATABASE_PASSWORD ?? "");
  const name = encodeURIComponent(data.DATABASE_NAME ?? "");
  return `postgres://${user}:${password}@${data.DATABASE_HOST ?? ""}:${String(data.DATABASE_PORT)}/${name}?sslmode=verify-full`;
}
