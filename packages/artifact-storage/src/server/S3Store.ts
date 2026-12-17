import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import type { S3StorageConfig } from "../shared/definition.ts";
import {
  type ArtifactStore,
  ArtifactStorageError,
  type ArtifactStorageFailure,
  failureForStatus,
  normalizeArtifactPath,
  sha256Hex,
} from "./ArtifactStore.ts";
import { encodeRfc3986, signV4, toAmzDate } from "./sigv4.ts";

const TIMEOUT = Duration.minutes(2);
const NO_REDIRECT: RequestInit = { redirect: "manual" };

/** S3 error codes a user can act on, shared by AWS, R2, B2 and MinIO. */
const S3_ERRORS: Record<
  string,
  { readonly reason: ArtifactStorageFailure; readonly detail: (bucket: string) => string }
> = {
  InvalidAccessKeyId: {
    reason: "unauthenticated",
    detail: () => "The access key ID is not known to this storage provider.",
  },
  SignatureDoesNotMatch: {
    reason: "unauthenticated",
    detail: () => "The secret access key does not match the access key ID.",
  },
  AccessDenied: {
    reason: "forbidden",
    detail: (bucket) => `The access key may not read and write bucket '${bucket}'.`,
  },
  NoSuchBucket: {
    reason: "not-found",
    detail: (bucket) => `Bucket '${bucket}' does not exist at this endpoint.`,
  },
  NoSuchKey: { reason: "not-found", detail: () => "That file is no longer in the bucket." },
  SlowDown: { reason: "rate-limited", detail: () => "The bucket is rate limiting TREYAM." },
  RequestTimeTooSkewed: {
    reason: "failed",
    detail: () => "The Hub's clock is too far off for the storage provider. Sync the clock.",
  },
};

/**
 * Any S3-compatible bucket, addressed path-style (`<endpoint>/<bucket>/<key>`), which AWS S3,
 * Cloudflare R2, Backblaze B2, MinIO and Wasabi all accept. Keys are
 * `<prefix><projectId>/<path>`; the key doubles as the ref.
 */
export const make = Effect.fn("S3Store.make")(function* (input: {
  readonly config: S3StorageConfig;
  readonly projectId: string;
}) {
  const httpClient = yield* HttpClient.HttpClient;
  const { config } = input;
  const keyPrefix = `${config.prefix ?? ""}${input.projectId}/`;
  const endpoint = new URL(config.endpoint);

  const fail = (
    operation: string,
    fields: Pick<ArtifactStorageError, "reason" | "status" | "detail"> & { cause?: unknown },
  ) => new ArtifactStorageError({ backend: "s3", operation, ...fields });

  const keyIsOurs = (key: string) =>
    key.startsWith(keyPrefix) &&
    normalizeArtifactPath(`/${key.slice(keyPrefix.length)}`) !== undefined;

  const send = Effect.fn("S3Store.send")(function* (
    operation: string,
    method: "GET" | "PUT" | "DELETE",
    key: string,
    body?: { readonly bytes: Uint8Array; readonly contentType: string },
  ) {
    const url = new URL(endpoint);
    const basePath = url.pathname.replace(/\/+$/u, "");
    url.pathname = `${basePath}/${encodeRfc3986(config.bucket)}/${key.split("/").map(encodeRfc3986).join("/")}`;
    const payloadSha256 = sha256Hex(body?.bytes ?? new Uint8Array());
    const amzDate = toAmzDate(yield* Clock.currentTimeMillis);
    const signed: Record<string, string> = {
      host: url.host,
      "x-amz-content-sha256": payloadSha256,
      "x-amz-date": amzDate,
      ...(body === undefined ? {} : { "content-type": body.contentType }),
    };
    const authorization = signV4({
      method,
      url,
      headers: signed,
      payloadSha256,
      region: config.region,
      service: "s3",
      accessKeyId: config.accessKeyId,
      secretAccessKey: Redacted.value(config.secretAccessKey),
      amzDate,
    });
    const { host: _host, ...headers } = signed;
    let request = HttpClientRequest.make(method)(url.toString()).pipe(
      HttpClientRequest.setHeaders({ ...headers, authorization }),
    );
    if (body !== undefined) {
      request = request.pipe(HttpClientRequest.bodyUint8Array(body.bytes, body.contentType));
    }
    const response = yield* httpClient.execute(request).pipe(
      // Object keys carry file names; keep them out of client spans.
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.provideService(FetchHttpClient.RequestInit, NO_REDIRECT),
      Effect.timeout(TIMEOUT),
      Effect.mapError((cause) =>
        fail(operation, {
          reason: "failed",
          status: null,
          detail: `Could not reach ${endpoint.host}.`,
          cause,
        }),
      ),
    );
    return response;
  });

  const failForResponse = (
    operation: string,
    response: {
      readonly status: number;
      readonly text: Effect.Effect<string, HttpClientError.HttpClientError>;
    },
  ) =>
    response.text.pipe(
      Effect.orElseSucceed(() => ""),
      Effect.flatMap((text) => {
        const code = /<Code>([^<]{1,100})<\/Code>/u.exec(text)?.[1];
        const known = code === undefined ? undefined : S3_ERRORS[code];
        return Effect.fail(
          fail(operation, {
            reason: known?.reason ?? failureForStatus(response.status),
            status: response.status,
            detail:
              known?.detail(config.bucket) ??
              `${endpoint.host} answered HTTP ${response.status}${code ? ` (${code})` : ""}.`,
          }),
        );
      }),
    );

  const put: ArtifactStore["put"] = Effect.fn("S3Store.put")(function* (artifact) {
    const normalized = normalizeArtifactPath(artifact.path);
    if (normalized === undefined) {
      return yield* fail("put", {
        reason: "invalid-path",
        status: null,
        detail: `'${artifact.path}' is not a valid library path.`,
      });
    }
    const key = `${keyPrefix}${normalized.slice(1)}`;
    const response = yield* send("put", "PUT", key, artifact);
    if (response.status < 200 || response.status >= 300) {
      return yield* failForResponse("put", response);
    }
    return { ref: key, sizeBytes: artifact.bytes.byteLength, sha256: sha256Hex(artifact.bytes) };
  });

  const refusedRef = (operation: string, ref: string) =>
    fail(operation, {
      reason: "invalid-path",
      status: null,
      detail: `'${ref}' is not an object of project ${input.projectId}.`,
    });

  const get: ArtifactStore["get"] = Effect.fn("S3Store.get")(function* (ref) {
    if (!keyIsOurs(ref)) return yield* refusedRef("get", ref);
    const response = yield* send("get", "GET", ref);
    if (response.status !== 200) return yield* failForResponse("get", response);
    const body = yield* response.arrayBuffer.pipe(
      Effect.mapError((cause) =>
        fail("get", { reason: "failed", status: 200, detail: "Download was cut off.", cause }),
      ),
    );
    return new Uint8Array(body);
  });

  const remove: ArtifactStore["remove"] = Effect.fn("S3Store.remove")(function* (ref) {
    if (!keyIsOurs(ref)) return yield* refusedRef("remove", ref);
    const response = yield* send("remove", "DELETE", ref);
    if ((response.status < 200 || response.status >= 300) && response.status !== 404) {
      return yield* failForResponse("remove", response);
    }
  });

  return { kind: "s3", put, get, remove } satisfies ArtifactStore;
});
