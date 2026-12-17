import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import * as GoogleDriveOAuth from "./GoogleDriveOAuth.ts";
import * as GoogleDriveStore from "./GoogleDriveStore.ts";

interface Seen {
  readonly method: string;
  readonly url: URL;
  readonly auth: string | undefined;
}

/** Answers like Drive: no folders exist until created, every create returns the next id. */
const fakeGoogle = (options: { readonly trashStatus?: number } = {}) => {
  const seen: Array<Seen> = [];
  let nextId = 0;
  let tokenCalls = 0;
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const url = new URL(request.url);
      for (const [key, value] of request.urlParams.params) {
        if (typeof value === "string") url.searchParams.set(key, value);
      }
      seen.push({ method: request.method, url, auth: request.headers.authorization });
      const json = (body: unknown, status = 200) =>
        HttpClientResponse.fromWeb(request, new Response(JSON.stringify(body), { status }));
      if (url.host === "oauth2.googleapis.com") {
        tokenCalls++;
        return json({ access_token: `token-${tokenCalls}`, expires_in: 3600 });
      }
      if (request.method === "GET" && url.pathname === "/drive/v3/files")
        return json({ files: [] });
      if (request.method === "GET") {
        return HttpClientResponse.fromWeb(request, new Response("content"));
      }
      if (request.method === "PATCH" && url.pathname.startsWith("/drive/v3/files/")) {
        return json({ id: "x" }, options.trashStatus ?? 200);
      }
      nextId++;
      return json({ id: `drive-file-${nextId}` });
    }),
  );
  return {
    seen,
    layer: Layer.succeed(HttpClient.HttpClient, client),
    tokenCalls: () => tokenCalls,
  };
};

const token = Effect.succeed(Redacted.make("token"));

it.effect("creates each folder once and uploads into it", () =>
  Effect.gen(function* () {
    const google = fakeGoogle();
    const store = yield* GoogleDriveStore.make({
      accessToken: token,
      folderId: "project-folder-1",
    }).pipe(Effect.provide(google.layer));
    const bytes = new TextEncoder().encode("hi");

    const first = yield* Effect.all(
      [
        store.put({ path: "/reports/q1.md", bytes, contentType: "text/markdown" }),
        store.put({ path: "/reports/q2.md", bytes, contentType: "text/markdown" }),
      ],
      { concurrency: "unbounded" },
    );
    const creates = google.seen.filter((call) => call.method === "POST");
    const folderCreates = creates.filter(
      (call) => call.url.host === "www.googleapis.com" && call.url.pathname === "/drive/v3/files",
    );
    assert.strictEqual(folderCreates.length, 1);
    assert.deepStrictEqual(
      first.map((file) => file.ref),
      ["drive-file-2", "drive-file-3"],
    );
    assert.isTrue(google.seen.every((call) => call.auth === "Bearer token"));
    const findQuery = google.seen.find((call) => call.method === "GET")?.url.searchParams.get("q");
    assert.include(findQuery ?? "", "'project-folder-1' in parents");
    assert.include(findQuery ?? "", "name = 'reports'");

    yield* store.put({
      path: "/reports/q1.md",
      bytes,
      contentType: "text/markdown",
      existingRef: first[0].ref,
    });
    const update = google.seen.at(-1);
    assert.strictEqual(update?.method, "PATCH");
    assert.strictEqual(update?.url.pathname, "/upload/drive/v3/files/drive-file-2");
  }),
);

it.effect("trashes on remove, treats a gone file as removed and refuses odd refs", () =>
  Effect.gen(function* () {
    const google = fakeGoogle({ trashStatus: 404 });
    const store = yield* GoogleDriveStore.make({
      accessToken: token,
      folderId: "project-folder-1",
    }).pipe(Effect.provide(google.layer));

    yield* store.remove("drive-file-1");
    assert.strictEqual(google.seen[0]?.url.pathname, "/drive/v3/files/drive-file-1");
    assert.strictEqual(google.seen[0]?.method, "PATCH");

    const error = yield* Effect.flip(store.get("../../about"));
    assert.strictEqual(error.reason, "invalid-path");
    assert.strictEqual(google.seen.length, 1);
  }),
);

it.effect("reuses an access token until a minute before it expires", () =>
  Effect.gen(function* () {
    const google = fakeGoogle();
    const accessToken = yield* GoogleDriveOAuth.makeAccessTokenSource({
      client: {
        clientId: "id",
        clientSecret: Redacted.make("secret"),
        redirectUri: "https://x/cb",
      },
      refreshToken: Redacted.make("refresh"),
    }).pipe(Effect.provide(google.layer));

    assert.strictEqual(Redacted.value(yield* accessToken), "token-1");
    yield* TestClock.adjust("58 minutes");
    assert.strictEqual(Redacted.value(yield* accessToken), "token-1");
    yield* TestClock.adjust("2 minutes");
    assert.strictEqual(Redacted.value(yield* accessToken), "token-2");
    assert.strictEqual(google.tokenCalls(), 2);
  }),
);
