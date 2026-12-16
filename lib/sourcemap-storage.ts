import { GridFSBucket } from "mongodb";
import { getStore } from "./db";

// Where uploaded source map files (gzipped) are kept. MongoDB GridFS by
// default, so a copy needs nothing besides its database; S3 (or an
// S3-compatible store such as MinIO or Cloudflare R2) keeps large maps out
// of the database. Metadata always lives in the `sourcemaps` collection.

export type StorageKind = "mongodb" | "s3";

export type BlobStore = {
  kind: StorageKind;
  put(key: string, body: Buffer): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
};

export const storageKind = (): StorageKind => (process.env.SOURCEMAP_STORAGE?.trim().toLowerCase() === "s3" ? "s3" : "mongodb");

const cache = globalThis as typeof globalThis & { __webMonitorBlobStores?: Partial<Record<StorageKind, Promise<BlobStore>>> };

/** The store for new uploads, or for reading a map stored with `kind`. */
export function blobStore(kind: StorageKind = storageKind()): Promise<BlobStore> {
  const stores = (cache.__webMonitorBlobStores ??= {});
  stores[kind] ??= (kind === "s3" ? s3Store() : gridFsStore()).catch((err) => {
    stores[kind] = undefined;
    throw err;
  });
  return stores[kind];
}

async function gridFsStore(): Promise<BlobStore> {
  const { db } = await getStore();
  const bucket = new GridFSBucket(db, { bucketName: "sourcemap_files" });
  const remove = async (key: string) => {
    for (const file of await bucket.find({ filename: key }, { projection: { _id: 1 } }).toArray()) {
      await bucket.delete(file._id).catch(() => {});
    }
  };
  return {
    kind: "mongodb",
    async put(key, body) {
      await remove(key);
      await new Promise<void>((resolve, reject) => {
        const upload = bucket.openUploadStream(key);
        upload.once("finish", () => resolve());
        upload.once("error", reject);
        upload.end(body);
      });
    },
    async get(key) {
      const [file] = await bucket.find({ filename: key }).sort({ uploadDate: -1 }).limit(1).toArray();
      if (!file) return null;
      const chunks: Buffer[] = [];
      for await (const chunk of bucket.openDownloadStream(file._id)) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks);
    },
    delete: remove,
  };
}

async function s3Store(): Promise<BlobStore> {
  const bucket = process.env.SOURCEMAP_S3_BUCKET?.trim();
  if (!bucket) throw new Error("SOURCEMAP_STORAGE is s3 but SOURCEMAP_S3_BUCKET is not set");
  const prefix = process.env.SOURCEMAP_S3_PREFIX?.trim() ?? "sourcemaps/";
  const endpoint = process.env.SOURCEMAP_S3_ENDPOINT?.trim() || undefined;
  // Loaded only when S3 is used. Credentials and region come from the usual
  // AWS sources: AWS_REGION, AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY, or
  // the role of the ECS task, App Runner service or EC2 instance.
  const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, NoSuchKey } = await import("@aws-sdk/client-s3");
  const client = new S3Client({ endpoint, forcePathStyle: Boolean(endpoint) });
  const objectKey = (key: string) => `${prefix}${key}`;
  return {
    kind: "s3",
    async put(key, body) {
      await client.send(
        new PutObjectCommand({ Bucket: bucket, Key: objectKey(key), Body: body, ContentType: "application/gzip" }),
      );
    },
    async get(key) {
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: objectKey(key) }));
        return res.Body ? Buffer.from(await res.Body.transformToByteArray()) : null;
      } catch (err) {
        if (err instanceof NoSuchKey) return null;
        throw err;
      }
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey(key) }));
    },
  };
}
