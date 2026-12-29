import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  ObjectStoreError,
  type ContentAssetStore,
  type ContentObjectStore,
} from "./object-store.js";

/** Stops the body stream, rather than leave a download open. */
function discard(body: unknown): void {
  (body as { destroy?: () => void } | undefined)?.destroy?.();
}

function isNotFound(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "NoSuchKey" || error.name === "NotFound") return true;
  const status = (error as { $metadata?: { httpStatusCode?: unknown } }).$metadata?.httpStatusCode;
  return status === 404;
}

/**
 * The upload bucket through the AWS SDK. The client finds its region and
 * credentials the SDK's usual way: in AWS, the ECS task role and AWS_REGION.
 * They are never passed as options or kept in the repository. Messages name
 * the object's key only, never the bucket.
 */
export function s3ObjectStore(client: S3Client, bucket: string): ContentObjectStore {
  return {
    async get(key, maxBytes) {
      let output;
      try {
        output = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      } catch (error) {
        if (isNotFound(error)) throw new ObjectStoreError("not_found", `${key} does not exist`);
        throw new ObjectStoreError("failed", `could not read ${key}`, { cause: error });
      }
      const body = output.Body;
      if (output.ContentLength !== undefined && output.ContentLength > maxBytes) {
        discard(body);
        throw new ObjectStoreError("too_large", `${key} is larger than ${maxBytes} bytes`);
      }
      if (body === undefined) throw new ObjectStoreError("failed", `${key} has no contents`);

      // Read in chunks, so an object larger than it claimed is stopped early.
      const chunks: Buffer[] = [];
      let length = 0;
      try {
        for await (const chunk of body as AsyncIterable<Uint8Array>) {
          length += chunk.byteLength;
          if (length > maxBytes) {
            discard(body);
            throw new ObjectStoreError("too_large", `${key} is larger than ${maxBytes} bytes`);
          }
          chunks.push(Buffer.from(chunk));
        }
      } catch (error) {
        if (error instanceof ObjectStoreError) throw error;
        throw new ObjectStoreError("failed", `could not read ${key}`, { cause: error });
      }
      return { body: Buffer.concat(chunks), lastModified: output.LastModified };
    },
  };
}

/** The upload bucket, with a client configured from the environment. */
export function createS3ObjectStore(bucket: string): ContentObjectStore {
  return s3ObjectStore(new S3Client({}), bucket);
}

/**
 * The assets bucket through the AWS SDK: reads as for the upload bucket, and writes images.
 *
 * The write is the sync's copy of an image that has passed its checks, from the
 * upload bucket (keyed by hash) to its readable path. The content repository's
 * pipeline never writes here, so nothing unchecked can be served.
 */
export function s3AssetStore(client: S3Client, bucket: string): ContentAssetStore {
  return {
    ...s3ObjectStore(client, bucket),
    async put(key, body, contentType) {
      try {
        await client.send(
          new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }),
        );
      } catch (error) {
        throw new ObjectStoreError("failed", `could not write ${key}`, { cause: error });
      }
    },
  };
}

/** The assets bucket, with a client configured from the environment. */
export function createS3AssetStore(bucket: string): ContentAssetStore {
  return s3AssetStore(new S3Client({}), bucket);
}
