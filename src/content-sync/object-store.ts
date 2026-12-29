// Where the content repository's workflow uploads: objects/<sha256> for each
// file, and manifests/<environment>/<commit SHA>.json. The sync only reads.
// s3-object-store.ts reads the upload bucket with the AWS SDK; the tests use
// an in-memory fake.

export interface StoredObject {
  readonly body: Buffer;
  /** When S3 recorded the upload. */
  readonly lastModified: Date | undefined;
}

export type ObjectStoreErrorKind = "not_found" | "too_large" | "failed";

/** A read that failed. The message never includes the object's contents. */
export class ObjectStoreError extends Error {
  override readonly name = "ObjectStoreError";

  constructor(
    readonly kind: ObjectStoreErrorKind,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
  }
}

export interface ContentObjectStore {
  /**
   * Reads an object. Throws ObjectStoreError "not_found" if there is none,
   * "too_large" if it is larger than `maxBytes` (without reading the rest),
   * and "failed" for anything else.
   */
  get(key: string, maxBytes: number): Promise<StoredObject>;
}

/**
 * The private assets bucket: the images the app serves. The sync writes them,
 * and the app reads them to give to people who are signed in.
 */
export interface ContentAssetStore extends ContentObjectStore {
  /** Writes an object, replacing any at the key. Throws ObjectStoreError "failed" if it can't. */
  put(key: string, body: Buffer, contentType: string): Promise<void>;
}

/** The key of a file's object, from its SHA-256. */
export function objectKey(sha256: string): string {
  return `objects/${sha256}`;
}
