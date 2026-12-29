import type { S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it } from "vitest";
import { ObjectStoreError } from "../../../src/content-sync/object-store.js";
import { s3AssetStore, s3ObjectStore } from "../../../src/content-sync/s3-object-store.js";

// The S3 client is replaced by a stub, so nothing here reaches AWS.

const BUCKET = "example-bucket";

async function* chunks(...parts: string[]): AsyncGenerator<Uint8Array> {
  for (const part of parts) {
    await Promise.resolve();
    yield Buffer.from(part);
  }
}

/** A client whose send() gives the output, or rejects with the error. */
function client(result: Record<string, unknown> | Error): S3Client {
  return {
    send: () => (result instanceof Error ? Promise.reject(result) : Promise.resolve(result)),
  } as unknown as S3Client;
}

async function failure(work: Promise<unknown>): Promise<ObjectStoreError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof ObjectStoreError) return error;
    throw error;
  }
  throw new Error("expected the read to fail");
}

describe("s3ObjectStore", () => {
  it("reads an object in chunks, with its upload time", async () => {
    const lastModified = new Date("2026-12-01T10:00:00Z");
    const store = s3ObjectStore(
      client({ Body: chunks("hello ", "world"), ContentLength: 11, LastModified: lastModified }),
      BUCKET,
    );
    expect(await store.get("objects/abc", 100)).toEqual({
      body: Buffer.from("hello world"),
      lastModified,
    });
  });

  it("says an object that doesn't exist is not found", async () => {
    const missing = Object.assign(new Error("missing"), { name: "NoSuchKey" });
    const error = await failure(s3ObjectStore(client(missing), BUCKET).get("objects/abc", 100));
    expect(error.kind).toBe("not_found");
  });

  it("refuses an object larger than allowed, by its length or as it is read", async () => {
    const claimed = s3ObjectStore(client({ Body: chunks("x"), ContentLength: 101 }), BUCKET);
    expect((await failure(claimed.get("objects/abc", 100))).kind).toBe("too_large");
    const streamed = s3ObjectStore(
      client({ Body: chunks("x".repeat(60), "x".repeat(60)) }),
      BUCKET,
    );
    expect((await failure(streamed.get("objects/abc", 100))).kind).toBe("too_large");
  });

  it("says any other error failed, and never names the bucket", async () => {
    const error = await failure(
      s3ObjectStore(client(new Error(`denied for ${BUCKET}`)), BUCKET).get("objects/abc", 100),
    );
    expect(error.kind).toBe("failed");
    expect(error.message).toBe("could not read objects/abc");
  });
});

describe("s3AssetStore", () => {
  it("writes an image with its content type, to the key and bucket", async () => {
    const sent: { input: Record<string, unknown> }[] = [];
    const recording = {
      send: (command: { input: Record<string, unknown> }) => {
        sent.push(command);
        return Promise.resolve({});
      },
    } as unknown as S3Client;

    await s3AssetStore(recording, BUCKET).put(
      "images/policies/chart.png",
      Buffer.from("png bytes"),
      "image/png",
    );

    expect(sent).toHaveLength(1);
    expect(sent[0]?.input).toEqual({
      Bucket: BUCKET,
      Key: "images/policies/chart.png",
      Body: Buffer.from("png bytes"),
      ContentType: "image/png",
    });
  });

  it("fails without naming the bucket when S3 refuses the write", async () => {
    const store = s3AssetStore(client(new Error("AccessDenied")), BUCKET);
    const error = await failure(
      store.put("images/policies/chart.png", Buffer.from("x"), "image/png"),
    );

    expect(error.kind).toBe("failed");
    expect(error.message).toBe("could not write images/policies/chart.png");
    expect(error.message).not.toContain(BUCKET);
  });

  it("still reads, as the upload store does", async () => {
    const store = s3AssetStore(client({ Body: chunks("hi"), ContentLength: 2 }), BUCKET);
    expect((await store.get("images/policies/chart.png", 10)).body).toEqual(Buffer.from("hi"));
  });
});
