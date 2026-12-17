// oxlint-disable effecttsgo/node-builtin-import -- SigV4 is pure, synchronous HMAC and SHA-256 over strings
import * as NodeCrypto from "node:crypto";

import * as DateTime from "effect/DateTime";

/** RFC 3986 encoding as SigV4 wants it: everything but unreserved characters. */
export const encodeRfc3986 = (value: string): string =>
  encodeURIComponent(value).replace(
    /[!'()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );

const hmac = (key: string | Buffer, value: string) =>
  NodeCrypto.createHmac("sha256", key).update(value).digest();

export const sha256HexOfString = (value: string): string =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");

export interface SignV4Input {
  readonly method: string;
  readonly url: URL;
  /** Lowercase names. Must already hold `host`, `x-amz-date` and, for S3, `x-amz-content-sha256`. */
  readonly headers: Readonly<Record<string, string>>;
  readonly payloadSha256: string;
  readonly region: string;
  readonly service: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** `YYYYMMDDTHHMMSSZ`, the same value as the `x-amz-date` header. */
  readonly amzDate: string;
}

/**
 * AWS Signature Version 4 `Authorization` header. S3 signs the path as sent (no second encoding),
 * so callers build `url.pathname` from {@link encodeRfc3986}-encoded segments.
 */
export function signV4(input: SignV4Input): string {
  const names = Object.keys(input.headers).toSorted();
  const canonicalHeaders = names
    .map((name) => `${name}:${input.headers[name]!.trim().replace(/\s+/gu, " ")}\n`)
    .join("");
  const signedHeaders = names.join(";");
  const canonicalQuery = [...input.url.searchParams]
    .map(([key, value]) => [encodeRfc3986(key), encodeRfc3986(value)] as const)
    .toSorted(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : 1) : a < b ? -1 : 1))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  const canonicalRequest = [
    input.method,
    input.url.pathname || "/",
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    input.payloadSha256,
  ].join("\n");
  const day = input.amzDate.slice(0, 8);
  const scope = `${day}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    input.amzDate,
    scope,
    sha256HexOfString(canonicalRequest),
  ].join("\n");
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), input.service),
    "aws4_request",
  );
  const signature = NodeCrypto.createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

/** `YYYYMMDDTHHMMSSZ` for epoch milliseconds. */
export const toAmzDate = (epochMillis: number): string =>
  DateTime.formatIso(DateTime.makeUnsafe(epochMillis))
    .replace(/[-:]/gu, "")
    .replace(/\.\d{3}/u, "");
