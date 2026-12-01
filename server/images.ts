import { S3Client } from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { ServiceError } from "lib/compat/error";
import { Random } from "lib/compat/random";
import { MAX_UPLOAD_BYTES } from "lib/imageUploads";
import { Id } from "lib/typedModel/regexes";
import { currentSettings } from "./huntData";

// Jolly Roger's image handling: which bucket images live in, whether a url
// is one of ours, and the upload policy for a new one, signed here with the
// service's own AWS credentials (from the environment, as the AWS SDK finds
// them). The bucket is Jolly Roger's own (S3_IMAGE_BUCKET_NAME and
// S3_IMAGE_BUCKET_REGION name the same one as its Setup page does), and keys
// are shaped as its chat's are, so an image in a comment is one Jolly Roger
// takes as stored.

export interface ImageBucket {
  bucketName: string;
  bucketRegion: string;
}

// The S3 bucket images are uploaded to, if one is configured
// (S3_IMAGE_BUCKET_NAME and S3_IMAGE_BUCKET_REGION in the environment).
export function imageBucket(): ImageBucket | undefined {
  const bucketName = process.env.S3_IMAGE_BUCKET_NAME;
  const bucketRegion = process.env.S3_IMAGE_BUCKET_REGION;
  return bucketName && bucketRegion ? { bucketName, bucketRegion } : undefined;
}

// Where an object in the image bucket can be read from. Each segment of the
// key is encoded, so a filename's own "#", "?" or "%" stays in the path.
export const imageObjectUrl = (bucket: ImageBucket, key: string) =>
  `https://s3.${bucket.bucketRegion}.amazonaws.com/${bucket.bucketName}/${key
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;

// Whether url is an object in the image bucket, with no way out of it.
export function isImageObjectUrl(bucket: ImageBucket, url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const base = new URL(imageObjectUrl(bucket, ""));
  return (
    parsed.origin === base.origin &&
    !parsed.username &&
    !parsed.password &&
    parsed.pathname.startsWith(base.pathname) &&
    url.startsWith(base.href)
  );
}

// Images on the board are objects uploaded as Jolly Roger's chat images are:
// in the image bucket, keyed by this hunt's id, a puzzle's id and the
// upload's own. That keeps readers' browsers from fetching anything from
// anywhere else, and keeps another hunt's images (which go when that hunt is
// purged) out. Anything else, including when there's no bucket, is refused.
export async function assertStoredImages(huntId: string, urls: string[]) {
  if (urls.length === 0) return;
  const bucket = imageBucket();
  const prefix = bucket ? imageObjectUrl(bucket, "") : undefined;
  urls.forEach((url) => {
    const key =
      prefix && url.startsWith(prefix) ? url.slice(prefix.length) : "";
    const parts = key.split("/");
    if (
      parts.length !== 3 ||
      parts[0] !== huntId ||
      !parts.every((part) => Id.test(part))
    ) {
      throw new ServiceError(400, "That image isn't one we stored");
    }
  });
}

// The image types the client uploads as they are. It turns anything else into
// a PNG first, so these are all the bucket needs to take. An SVG in
// particular stays out: opened straight from its bucket address, it would run
// any script in it.
const UPLOADABLE_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
]);

export function assertUploadableImageType(mimeType: string) {
  if (!UPLOADABLE_IMAGE_TYPES.has(mimeType.toLowerCase())) {
    throw new ServiceError(
      400,
      "Only PNG, JPEG and GIF images can be uploaded.",
    );
  }
}

// Whether the bucket here is the one Jolly Roger keeps chat images in, as it
// says over the feed. Comments go to Jolly Roger, which takes only its own
// bucket's images in them.
export function sameBucketAsJollyRoger(bucket: ImageBucket): boolean {
  const theirs = currentSettings().avatarUrlPrefix;
  return theirs !== undefined && imageObjectUrl(bucket, "") === `${theirs}/`;
}

// How long the browser has to start an upload
const UPLOAD_EXPIRES_SECONDS = 5 * 60;

// An upload policy for one image under key, or undefined with no bucket
export async function uploadParams(key: string, mimeType: string) {
  const bucket = imageBucket();
  if (!bucket) return undefined;
  const s3 = new S3Client({ region: bucket.bucketRegion });
  const { url, fields } = await createPresignedPost(s3, {
    Bucket: bucket.bucketName,
    Key: key,
    Fields: { "Content-Type": mimeType },
    Conditions: [["content-length-range", 1, MAX_UPLOAD_BYTES]],
    Expires: UPLOAD_EXPIRES_SECONDS,
  });
  return { publicUrl: imageObjectUrl(bucket, key), uploadUrl: url, fields };
}

// The key a board's image goes under: the hunt, then the puzzle whose chat
// holds the board's comments (as Jolly Roger keys its chat's images), or the
// board itself when it has none yet, then the upload's own id
export function imageKey(board: {
  _id: string;
  hunt: string;
  puzzle?: string;
  chatPuzzle?: string;
}): string {
  return `${board.hunt}/${board.puzzle ?? board.chatPuzzle ?? board._id}/${Random.id()}`;
}
