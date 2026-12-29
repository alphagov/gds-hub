import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import {
  ObjectStoreError,
  objectKey,
  type ContentAssetStore,
  type ContentObjectStore,
  type StoredObject,
} from "../../../src/content-sync/object-store.js";

// Invented content sync inputs for the unit and integration tests. Every key
// is made when the tests run and thrown away after.

export const SYNC_KEY_ID = "test-sync-key";
export const SYNC_ISSUER = "test-content-sync-lambda";
export const SYNC_AUDIENCE = "test-hub-content-sync";

export interface SyncKeys {
  readonly privateKey: KeyObject;
  readonly publicPem: string;
}

/** A new P-256 key pair, like the KMS signing key. */
export function syncKeys(): SyncKeys {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    privateKey,
    publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** A token signed as the Lambda signs one: ES256, with the raw r||s signature. */
export function signSyncToken(
  privateKey: KeyObject,
  claims: Record<string, unknown>,
  header: Record<string, unknown> = { alg: "ES256", typ: "JWT", kid: SYNC_KEY_ID },
): string {
  const signed = `${encode(header)}.${encode(claims)}`;
  const signature = sign("sha256", Buffer.from(signed), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${signed}.${signature.toString("base64url")}`;
}

export function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** A random commit SHA. */
export function commitSha(): string {
  return randomBytes(20).toString("hex");
}

export function manifestKey(environment: string, commit: string): string {
  return `manifests/${environment}/${commit}.json`;
}

/**
 * A page file: front matter, then the body. The values are written as JSON,
 * which YAML reads the same way.
 */
export function pageText(
  fields: Record<string, unknown>,
  body = "Some text about the topic.\n",
): string {
  const lines = Object.entries(fields).map(([name, value]) => `${name}: ${JSON.stringify(value)}`);
  return `---\n${lines.join("\n")}\n---\n${body}`;
}

/** What a PNG, JPEG, GIF or WebP file starts with, then some invented bytes to tell files apart. */
export function imageBytes(type: "png" | "jpg" | "gif" | "webp", detail = "a"): Buffer {
  const start = {
    png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    jpg: [0xff, 0xd8, 0xff, 0xe0],
    gif: [0x47, 0x49, 0x46, 0x38, 0x39, 0x61],
    webp: [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50],
  }[type];
  return Buffer.concat([Buffer.from(start), Buffer.from(detail)]);
}

/** An assets bucket in memory. */
export class MemoryAssets implements ContentAssetStore {
  readonly objects = new Map<string, { body: Buffer; contentType: string }>();
  /** How many writes there have been, including those that replaced an image. */
  writes = 0;

  put(key: string, body: Buffer, contentType: string): Promise<void> {
    this.objects.set(key, { body, contentType });
    this.writes += 1;
    return Promise.resolve();
  }

  get(key: string, maxBytes: number): Promise<StoredObject> {
    const stored = this.objects.get(key);
    if (stored === undefined) {
      return Promise.reject(new ObjectStoreError("not_found", `${key} does not exist`));
    }
    if (stored.body.length > maxBytes) {
      return Promise.reject(
        new ObjectStoreError("too_large", `${key} is larger than ${maxBytes} bytes`),
      );
    }
    return Promise.resolve({ body: stored.body, lastModified: undefined });
  }
}

/** An upload bucket in memory. */
export class MemoryStore implements ContentObjectStore {
  readonly objects = new Map<string, StoredObject>();
  /** Fails the next read as S3 being unreachable would. */
  failNext = false;

  put(key: string, body: string | Buffer, lastModified?: Date): void {
    this.objects.set(key, { body: Buffer.from(body), lastModified });
  }

  /** Puts a file as the workflow does, at objects/<sha256>, and gives its SHA-256 and size. */
  putFile(text: string | Buffer): { readonly sha256: string; readonly size: number } {
    const body = Buffer.from(text);
    const hash = sha256(body);
    this.put(objectKey(hash), body);
    return { sha256: hash, size: body.length };
  }

  get(key: string, maxBytes: number): Promise<StoredObject> {
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new ObjectStoreError("failed", `could not read ${key}`));
    }
    const stored = this.objects.get(key);
    if (stored === undefined) {
      return Promise.reject(new ObjectStoreError("not_found", `${key} does not exist`));
    }
    if (stored.body.length > maxBytes) {
      return Promise.reject(
        new ObjectStoreError("too_large", `${key} is larger than ${maxBytes} bytes`),
      );
    }
    return Promise.resolve(stored);
  }
}
