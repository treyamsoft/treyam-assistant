import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as S3Store from "./S3Store.ts";
import { signV4, toAmzDate } from "./sigv4.ts";

// "GET Object" example from the AWS Signature Version 4 documentation for S3.
it("signV4 matches the AWS reference signature", () => {
  assert.strictEqual(toAmzDate(1369353600000), "20130524T000000Z");
  const payload = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  const authorization = signV4({
    method: "GET",
    url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
    headers: {
      host: "examplebucket.s3.amazonaws.com",
      range: "bytes=0-9",
      "x-amz-content-sha256": payload,
      "x-amz-date": "20130524T000000Z",
    },
    payloadSha256: payload,
    region: "us-east-1",
    service: "s3",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    amzDate: "20130524T000000Z",
  });
  assert.strictEqual(
    authorization,
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
      "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, " +
      "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
  );
});

it.effect("S3Store puts path-style keys under the project and refuses foreign refs", () =>
  Effect.gen(function* () {
    const requests: Array<HttpClientRequest.HttpClientRequest> = [];
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        requests.push(request);
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 200 }));
      }),
    );
    const store = yield* S3Store.make({
      config: {
        kind: "s3",
        endpoint: "https://acct.r2.cloudflarestorage.com",
        region: "auto",
        bucket: "treyam",
        prefix: "hub/",
        accessKeyId: "key",
        secretAccessKey: Redacted.make("secret"),
      },
      projectId: "p1",
    }).pipe(Effect.provideService(HttpClient.HttpClient, client));

    const stored = yield* store.put({
      path: "/My Notes/a b.md",
      bytes: new TextEncoder().encode("x"),
      contentType: "text/markdown",
    });
    assert.strictEqual(stored.ref, "hub/p1/My Notes/a b.md");
    const [put] = requests;
    assert.strictEqual(put?.method, "PUT");
    assert.strictEqual(
      put?.url,
      "https://acct.r2.cloudflarestorage.com/treyam/hub/p1/My%20Notes/a%20b.md",
    );
    assert.match(
      put?.headers.authorization ?? "",
      /^AWS4-HMAC-SHA256 Credential=key\/\d{8}\/auto\/s3\//u,
    );

    const error = yield* Effect.flip(store.get("hub/p2/secret.md"));
    assert.strictEqual(error.reason, "invalid-path");
    assert.strictEqual(requests.length, 1);
  }),
);
