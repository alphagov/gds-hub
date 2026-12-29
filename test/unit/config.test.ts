import { describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { ConfigError, loadConfig } from "../../src/config.js";

const validEnv = { DATABASE_URL: "postgres://user:pass@localhost:5432/hub" };
// Invented, and long enough: test mode editing won't start without one.
const SIGNING_SECRET = "a-long-secret-for-signing-previews-0123456789";

function captureError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected function to throw");
}

describe("loadConfig", () => {
  it("applies defaults when only required values are set", () => {
    expect(loadConfig(validEnv)).toEqual({
      nodeEnv: "development",
      port: 3000,
      logLevel: "info",
      version: "dev",
      trustProxyHops: 0,
      databaseUrl: validEnv.DATABASE_URL,
      databaseAuth: { kind: "password" },
      editMode: "off",
    });
  });

  it("keeps editing off unless EDIT_MODE says otherwise", () => {
    expect(loadConfig({ ...validEnv, EDIT_MODE: "" }).editMode).toBe("off");
    expect(loadConfig({ ...validEnv, NODE_ENV: "production" }).editMode).toBe("off");
  });

  it("turns on unauthenticated test mode editing only when asked", () => {
    expect(
      loadConfig({ ...validEnv, EDIT_MODE: "test", PREVIEW_SIGNING_SECRET: SIGNING_SECRET })
        .editMode,
    ).toBe("test");
  });

  it("needs a second setting before production allows unauthenticated editing", () => {
    const production = {
      ...validEnv,
      NODE_ENV: "production",
      EDIT_MODE: "test",
      PREVIEW_SIGNING_SECRET: SIGNING_SECRET,
    };
    expect(() => loadConfig(production)).toThrow(ConfigError);
    expect(() => loadConfig({ ...production, ALLOW_UNAUTHENTICATED_EDITING: "true" })).toThrow(
      ConfigError,
    );
    expect(loadConfig({ ...production, ALLOW_UNAUTHENTICATED_EDITING: "yes" }).editMode).toBe(
      "test",
    );
  });

  it("refuses an EDIT_MODE it doesn't know, so a typo can't switch editing on", () => {
    for (const mode of ["on", "true", "TEST", "jwt", "1"]) {
      expect(() => loadConfig({ ...validEnv, EDIT_MODE: mode }), mode).toThrow(ConfigError);
    }
  });

  it("reads and coerces values from the environment", () => {
    const config = loadConfig({
      ...validEnv,
      NODE_ENV: "production",
      PORT: "8080",
      LOG_LEVEL: "warn",
      APP_VERSION: "abc123",
    });
    expect(config).toMatchObject({
      nodeEnv: "production",
      port: 8080,
      logLevel: "warn",
      version: "abc123",
    });
  });

  describe("TRUST_PROXY_HOPS", () => {
    it("reads a number of hops", () => {
      expect(loadConfig({ ...validEnv, TRUST_PROXY_HOPS: "1" }).trustProxyHops).toBe(1);
    });

    it("treats an empty value as the default of 0", () => {
      expect(loadConfig({ ...validEnv, TRUST_PROXY_HOPS: "" }).trustProxyHops).toBe(0);
    });

    it.each(["-1", "1.5", "two", "true"])("rejects %s", (value) => {
      const error = captureError(() => loadConfig({ ...validEnv, TRUST_PROXY_HOPS: value }));
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).issues.join("\n")).toMatch(/TRUST_PROXY_HOPS/);
    });
  });

  it("returns a frozen object", () => {
    expect(Object.isFrozen(loadConfig(validEnv))).toBe(true);
  });

  it("fails when a required value is missing", () => {
    const error = captureError(() => loadConfig({}));
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).issues.join("\n")).toMatch(/DATABASE_URL/);
  });

  it("treats an empty string as missing", () => {
    expect(() => loadConfig({ DATABASE_URL: "" })).toThrow(ConfigError);
  });

  it("lists every invalid value at once", () => {
    const error = captureError(() =>
      loadConfig({
        DATABASE_URL: "mysql://localhost/hub",
        PORT: "not-a-port",
        LOG_LEVEL: "loud",
      }),
    ) as ConfigError;
    const fields = error.issues.map((issue) => issue.split(":")[0]);
    expect(fields).toEqual(expect.arrayContaining(["DATABASE_URL", "PORT", "LOG_LEVEL"]));
  });

  describe("database settings as parts", () => {
    const parts = {
      DATABASE_HOST: "hub.example.eu-west-2.rds.amazonaws.com",
      DATABASE_NAME: "hub",
      DATABASE_USER: "app",
      DATABASE_PASSWORD: "p@ss/w:rd?#",
    };

    it("builds a URL that verifies the server certificate", () => {
      const { databaseUrl } = loadConfig(parts);
      expect(databaseUrl).toBe(
        "postgres://app:p%40ss%2Fw%3Ard%3F%23@hub.example.eu-west-2.rds.amazonaws.com:5432/hub?sslmode=verify-full",
      );
      expect(new URL(databaseUrl).password).toBe("p%40ss%2Fw%3Ard%3F%23");
    });

    it("uses DATABASE_PORT when it is set", () => {
      expect(loadConfig({ ...parts, DATABASE_PORT: "6543" }).databaseUrl).toContain(":6543/hub");
    });

    it("leaves DATABASE_URL as it was given", () => {
      expect(loadConfig(validEnv).databaseUrl).toBe(validEnv.DATABASE_URL);
    });

    it("names the missing parts", () => {
      const error = captureError(() =>
        loadConfig({ DATABASE_HOST: parts.DATABASE_HOST, DATABASE_USER: "app" }),
      ) as ConfigError;
      expect(error.issues).toEqual([
        "DATABASE_NAME: required when the database is set as parts",
        "DATABASE_PASSWORD: required when the database is set as parts",
      ]);
    });

    it("rejects DATABASE_URL together with parts", () => {
      expect(() => loadConfig({ ...validEnv, ...parts })).toThrow(ConfigError);
    });

    it("rejects a host name that is not a host name", () => {
      expect(() => loadConfig({ ...parts, DATABASE_HOST: "evil.example/path?x=" })).toThrow(
        ConfigError,
      );
    });

    it("never puts the password in an error", () => {
      const error = captureError(() =>
        loadConfig({ ...parts, DATABASE_PORT: "not-a-port" }),
      ) as ConfigError;
      expect(error.message).not.toContain(parts.DATABASE_PASSWORD);
      expect(error.message).not.toContain("p%40ss");
    });
  });

  describe("database sign-in with an AWS token", () => {
    const iam = {
      DATABASE_AUTH: "iam",
      DATABASE_HOST: "hub.example.eu-west-2.rds.amazonaws.com",
      DATABASE_NAME: "hub",
      DATABASE_USER: "hub_app",
      AWS_REGION: "eu-west-2",
    };

    it("builds a URL with no password and keeps the region", () => {
      const config = loadConfig(iam);

      expect(config.databaseUrl).toBe(
        "postgres://hub_app@hub.example.eu-west-2.rds.amazonaws.com:5432/hub?sslmode=verify-full",
      );
      expect(config.databaseAuth).toEqual({ kind: "iam", region: "eu-west-2" });
    });

    it("names every setting that is missing", () => {
      const error = captureError(() => loadConfig({ DATABASE_AUTH: "iam" })) as ConfigError;

      expect(error.issues).toEqual([
        "DATABASE_HOST: required when DATABASE_AUTH is iam",
        "DATABASE_NAME: required when DATABASE_AUTH is iam",
        "DATABASE_USER: required when DATABASE_AUTH is iam",
        "AWS_REGION: required when DATABASE_AUTH is iam",
      ]);
    });

    it("refuses a password or a URL, so one can't be used by mistake", () => {
      const error = captureError(() =>
        loadConfig({ ...iam, DATABASE_PASSWORD: "secret-value", ...validEnv }),
      ) as ConfigError;

      expect(error.issues).toEqual([
        "DATABASE_URL: not used when DATABASE_AUTH is iam",
        "DATABASE_PASSWORD: not used when DATABASE_AUTH is iam",
      ]);
      expect(error.message).not.toContain("secret-value");
    });

    it("rejects an unknown way to sign in", () => {
      expect(() => loadConfig({ ...iam, DATABASE_AUTH: "kerberos" })).toThrow(ConfigError);
    });
  });
});

describe("the preview signing secret", () => {
  const testMode = { ...validEnv, EDIT_MODE: "test" };
  const secret = "a-long-secret-for-signing-previews-0123456789";

  it("is needed whenever test mode editing is on, so the app won't start without it", () => {
    expect(() => loadConfig(testMode)).toThrow(ConfigError);
    expect(() => loadConfig({ ...testMode, PREVIEW_SIGNING_SECRET: "too-short" })).toThrow(
      ConfigError,
    );
  });

  it("is read when it is long enough", () => {
    expect(loadConfig({ ...testMode, PREVIEW_SIGNING_SECRET: secret }).previewSigningSecret).toBe(
      secret,
    );
  });

  it("is not needed when editing is off", () => {
    expect(loadConfig(validEnv).previewSigningSecret).toBeUndefined();
  });

  it("is never named in the error", () => {
    const error = captureError(() =>
      loadConfig({ ...testMode, PREVIEW_SIGNING_SECRET: "leaky-value-123" }),
    );

    expect((error as ConfigError).message).not.toContain("leaky-value-123");
  });
});

describe("checking the sign-in token", () => {
  // A key pair made when the tests run, and thrown away after.
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const jwtMode = {
    ...validEnv,
    EDIT_MODE: "jwt",
    PREVIEW_SIGNING_SECRET: SIGNING_SECRET,
    EDIT_JWT_PRIVATE_KEY: privatePem,
    EDIT_JWT_ISSUER: "test-issuer",
    EDIT_JWT_AUDIENCE: "hub.test",
  };

  it("is switched on with EDIT_MODE=jwt and its three settings", () => {
    expect(loadConfig(jwtMode)).toMatchObject({
      editMode: "jwt",
      previewSigningSecret: SIGNING_SECRET,
      jwt: { privateKey: privatePem.trim(), issuer: "test-issuer", audience: "hub.test" },
    });
  });

  it("makes the public key from the private key", () => {
    const config = loadConfig(jwtMode);
    expect(config.jwt?.publicKey).toBe(publicPem);
  });

  it("accepts line breaks written as \\n", () => {
    const config = loadConfig({
      ...jwtMode,
      EDIT_JWT_PRIVATE_KEY: privatePem.replaceAll("\n", "\\n"),
    });
    expect(config.jwt?.privateKey).toBe(privatePem.trim());
  });

  it("names every missing setting, so the app won't start without them", () => {
    const error = captureError(() =>
      loadConfig({ ...validEnv, EDIT_MODE: "jwt", EDIT_JWT_ISSUER: "test-issuer" }),
    ) as ConfigError;

    expect(error).toBeInstanceOf(ConfigError);
    expect(error.issues.map((issue) => issue.split(":")[0])).toEqual([
      "PREVIEW_SIGNING_SECRET",
      "EDIT_JWT_PRIVATE_KEY",
      "EDIT_JWT_AUDIENCE",
    ]);
  });

  it("refuses a public key", () => {
    const error = captureError(() =>
      loadConfig({ ...jwtMode, EDIT_JWT_PRIVATE_KEY: publicPem }),
    ) as ConfigError;

    expect(error.issues).toEqual(["EDIT_JWT_PRIVATE_KEY: must be a PEM private key"]);
  });

  // The key size check is in parseRsaPublicKey, tested in jwt-verifier.test.ts.
  it("refuses a key that is not RSA, and never repeats it", () => {
    const notRsa = generateKeyPairSync("ec", { namedCurve: "P-256" })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString();
    const error = captureError(() =>
      loadConfig({ ...jwtMode, EDIT_JWT_PRIVATE_KEY: notRsa }),
    ) as ConfigError;

    expect(error.issues).toEqual([
      "EDIT_JWT_PRIVATE_KEY: must be an RSA private key of at least 2048 bits",
    ]);
    expect(error.message).not.toContain(notRsa.slice(40, 80));
  });

  it("refuses text that is not a key", () => {
    expect(() => loadConfig({ ...jwtMode, EDIT_JWT_PRIVATE_KEY: "not-a-key" })).toThrow(
      ConfigError,
    );
  });

  it("isn't needed in test mode", () => {
    const config = loadConfig({
      ...validEnv,
      EDIT_MODE: "test",
      PREVIEW_SIGNING_SECRET: SIGNING_SECRET,
    });
    expect(config.jwt).toBeUndefined();
  });

  describe("sign-in with Google", () => {
    const CLIENT_SECRET = "an-invented-client-secret";
    const signIn = {
      ...jwtMode,
      SIGN_IN_CLIENT_ID: "hub-client",
      SIGN_IN_CLIENT_SECRET: CLIENT_SECRET,
      SIGN_IN_ALLOWED_DOMAINS: "new.example.gov.uk, Old.Example.gov.uk",
      HUB_URL: "https://hub.example.gov.uk",
    };

    it("is off unless it is set", () => {
      expect(loadConfig(jwtMode).jwt?.signIn).toBeUndefined();
    });

    it("uses Google, and lower-cases the domains", () => {
      expect(loadConfig(signIn).jwt?.signIn).toEqual({
        issuer: "https://accounts.google.com",
        clientId: "hub-client",
        clientSecret: CLIENT_SECRET,
        allowedDomains: ["new.example.gov.uk", "old.example.gov.uk"],
        hubUrl: "https://hub.example.gov.uk",
      });
    });

    it("names every missing setting, and never repeats the secret", () => {
      const error = captureError(() =>
        loadConfig({ ...jwtMode, SIGN_IN_CLIENT_SECRET: CLIENT_SECRET }),
      ) as ConfigError;

      expect(error.issues.map((issue) => issue.split(":")[0])).toEqual([
        "SIGN_IN_CLIENT_ID",
        "SIGN_IN_ALLOWED_DOMAINS",
        "HUB_URL",
      ]);
      expect(error.message).not.toContain(CLIENT_SECRET);
    });

    it("is refused outside jwt mode", () => {
      const error = captureError(() =>
        loadConfig({ ...validEnv, SIGN_IN_CLIENT_ID: "hub-client" }),
      ) as ConfigError;
      expect(error.issues).toEqual(["SIGN_IN_CLIENT_ID: only used when EDIT_MODE is jwt"]);
    });

    it("refuses an address that isn't https", () => {
      const error = captureError(() =>
        loadConfig({
          ...signIn,
          NODE_ENV: "production",
          SIGN_IN_ISSUER: "http://localhost:9000",
          HUB_URL: "http://localhost:3000",
        }),
      ) as ConfigError;
      expect(error.issues.map((issue) => issue.split(":")[0])).toEqual([
        "SIGN_IN_ISSUER",
        "HUB_URL",
      ]);
    });

    it("allows http to this machine outside production, for the tests", () => {
      const config = loadConfig({
        ...signIn,
        NODE_ENV: "test",
        SIGN_IN_ISSUER: "http://localhost:9000",
        HUB_URL: "http://localhost:3000",
      });
      expect(config.jwt?.signIn).toMatchObject({
        issuer: "http://localhost:9000",
        hubUrl: "http://localhost:3000",
      });
    });

    it.each([
      "https://accounts.google.com/",
      "https://issuer.example/v2.0?x=1",
      "https://issuer.example#a",
    ])("refuses an issuer that can't match the provider's exactly: %s", (value) => {
      const error = captureError(() =>
        loadConfig({ ...signIn, SIGN_IN_ISSUER: value }),
      ) as ConfigError;
      expect(error.issues).toEqual([
        "SIGN_IN_ISSUER: must have no trailing slash, query or fragment",
      ]);
    });

    it("accepts an issuer with a path, as other providers use", () => {
      const config = loadConfig({
        ...signIn,
        SIGN_IN_ISSUER: "https://issuer.example/tenant/v2.0",
      });
      expect(config.jwt?.signIn?.issuer).toBe("https://issuer.example/tenant/v2.0");
    });

    it("refuses a Hub address with a path", () => {
      expect(() => loadConfig({ ...signIn, HUB_URL: "https://hub.example.gov.uk/edit" })).toThrow(
        ConfigError,
      );
    });

    it("refuses a domain list with something that isn't a domain", () => {
      const error = captureError(() =>
        loadConfig({ ...signIn, SIGN_IN_ALLOWED_DOMAINS: "example.gov.uk, @gmail.com" }),
      ) as ConfigError;
      expect(error.issues.map((issue) => issue.split(":")[0])).toEqual(["SIGN_IN_ALLOWED_DOMAINS"]);
    });
  });
});

describe("content sync settings", () => {
  const syncPublicKey = generateKeyPairSync("ec", { namedCurve: "P-256" })
    .publicKey.export({ type: "spki", format: "pem" })
    .toString();
  const syncEnv = {
    ...validEnv,
    CONTENT_SYNC_ENVIRONMENT: "development",
    CONTENT_SYNC_BUCKET: "example-upload-bucket",
    CONTENT_SYNC_ASSETS_BUCKET: "example-assets-bucket",
    CONTENT_SYNC_PUBLIC_KEY: syncPublicKey,
    CONTENT_SYNC_KEY_ID: "example-key-id",
    CONTENT_SYNC_ISSUER: "example-issuer",
    CONTENT_SYNC_AUDIENCE: "example-audience",
  };

  it("leaves the content sync off when none is given", () => {
    expect(loadConfig(validEnv).contentSync).toBeUndefined();
  });

  it("reads every setting when all are given", () => {
    expect(loadConfig(syncEnv).contentSync).toEqual({
      environment: "development",
      bucket: "example-upload-bucket",
      assetsBucket: "example-assets-bucket",
      publicKey: syncPublicKey,
      keyId: "example-key-id",
      issuer: "example-issuer",
      audience: "example-audience",
    });
  });

  it("refuses to start without the assets bucket, where the images are kept", () => {
    const error = captureError(() => loadConfig({ ...syncEnv, CONTENT_SYNC_ASSETS_BUCKET: "" }));
    expect((error as ConfigError).issues).toEqual([
      "CONTENT_SYNC_ASSETS_BUCKET: needed when any CONTENT_SYNC_ setting is given",
    ]);
  });

  it("refuses to start with only some of them", () => {
    const partial = { ...syncEnv, CONTENT_SYNC_ISSUER: "", CONTENT_SYNC_AUDIENCE: "" };
    const error = captureError(() => loadConfig(partial));
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).issues).toEqual([
      "CONTENT_SYNC_ISSUER: needed when any CONTENT_SYNC_ setting is given",
      "CONTENT_SYNC_AUDIENCE: needed when any CONTENT_SYNC_ setting is given",
    ]);
  });

  it("refuses a key that isn't a P-256 public key, without showing it", () => {
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .publicKey.export({ type: "spki", format: "pem" })
      .toString();
    const error = captureError(() => loadConfig({ ...syncEnv, CONTENT_SYNC_PUBLIC_KEY: rsa }));
    expect((error as ConfigError).issues).toEqual([
      "CONTENT_SYNC_PUBLIC_KEY: must be an elliptic curve public key on P-256",
    ]);
  });

  it("refuses an environment it doesn't know", () => {
    const error = captureError(() =>
      loadConfig({ ...syncEnv, CONTENT_SYNC_ENVIRONMENT: "staging" }),
    );
    expect((error as ConfigError).issues[0]).toMatch(/^CONTENT_SYNC_ENVIRONMENT:/);
  });
});
