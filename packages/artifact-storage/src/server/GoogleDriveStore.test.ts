import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import * as GoogleDriveOAuth from "./GoogleDriveOAuth.ts";
import * as GoogleDriveStore from "./GoogleDriveStore.ts";

interface DriveFile {
  readonly id: string;
  name: string;
  readonly parents: ReadonlyArray<string>;
  readonly mimeType: string;
  appProperties: Record<string, string>;
  content: Uint8Array;
  trashed: boolean;
}

interface Session {
  readonly metadata: Partial<DriveFile>;
  readonly fileId: string | undefined;
  readonly total: number;
  received: Uint8Array;
}

/**
 * A small stateful Drive: multipart and resumable uploads, folder queries, downloads and trash,
 * enough to run the store end to end. `quirks` makes it behave like Drive under load.
 */
const fakeDrive = (
  quirks: {
    /** Keep only half of each resumable chunk, as Drive may. */
    readonly partialChunks?: boolean;
    /** Answer this many requests with 503 before serving them. */
    readonly unavailableTimes?: number;
  } = {},
) => {
  const files = new Map<string, DriveFile>();
  const sessions = new Map<string, Session>();
  const log: Array<{ method: string; path: string; auth: string | undefined }> = [];
  let unavailable = quirks.unavailableTimes ?? 0;
  let nextId = 0;
  const newId = () => `drive-id-${String(++nextId).padStart(4, "0")}`;

  const bodyOf = (request: HttpClientRequest.HttpClientRequest) =>
    request.body._tag === "Uint8Array"
      ? { bytes: request.body.body, contentType: request.body.contentType }
      : { bytes: new Uint8Array(), contentType: "" };

  const parseMultipart = (bytes: Uint8Array, contentType: string) => {
    const boundary = /boundary=(.+)$/u.exec(contentType)![1]!;
    const text = new TextDecoder("latin1").decode(bytes);
    const [, metaPart, mediaPart] = text.split(`--${boundary}`);
    const metadata = JSON.parse(metaPart!.split("\r\n\r\n")[1]!.trim());
    const media = mediaPart!.slice(mediaPart!.indexOf("\r\n\r\n") + 4, -2);
    return { metadata, content: Uint8Array.from(media, (c) => c.charCodeAt(0)) };
  };

  const matches = (file: DriveFile, q: string) => {
    if (/trashed = false/u.test(q) && file.trashed) return false;
    const mime = /mimeType = '([^']+)'/u.exec(q)?.[1];
    if (mime !== undefined && file.mimeType !== mime) return false;
    const parent = /'([^']+)' in parents/u.exec(q)?.[1];
    if (parent !== undefined && !file.parents.includes(parent)) return false;
    const name = /name = '((?:[^'\\]|\\.)*)'/u.exec(q)?.[1]?.replace(/\\(.)/gu, "$1");
    if (name !== undefined && file.name !== name) return false;
    for (const [, key, value] of q.matchAll(
      /appProperties has \{ key='([^']+)' and value='([^']+)' \}/gu,
    )) {
      if (file.appProperties[key!] !== value) return false;
    }
    return true;
  };

  const save = (id: string | undefined, metadata: Partial<DriveFile>, content: Uint8Array) => {
    const existing = id === undefined ? undefined : files.get(id);
    if (existing !== undefined) {
      existing.name = metadata.name ?? existing.name;
      existing.appProperties = { ...existing.appProperties, ...metadata.appProperties };
      existing.content = content;
      return existing.id;
    }
    const file: DriveFile = {
      id: newId(),
      name: metadata.name ?? "untitled",
      parents: metadata.parents ?? ["root"],
      mimeType: metadata.mimeType ?? "application/octet-stream",
      appProperties: { ...metadata.appProperties },
      content,
      trashed: false,
    };
    files.set(file.id, file);
    return file.id;
  };

  const handle = (request: HttpClientRequest.HttpClientRequest) => {
    const url = new URL(request.url);
    for (const [key, value] of request.urlParams.params) {
      if (typeof value === "string") url.searchParams.set(key, value);
    }
    const auth = request.headers.authorization;
    log.push({ method: request.method, path: url.pathname, auth });
    const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(value), { status, headers });
    if (unavailable > 0) {
      unavailable--;
      return json({ error: { code: 503, message: "Backend Error" } }, 503);
    }
    const sessionId = url.searchParams.get("upload_id");
    if (sessionId !== null) {
      const session = sessions.get(sessionId)!;
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(request.headers["content-range"] ?? "")!;
      let chunk = bodyOf(request).bytes;
      if (Number(range[1]) !== session.received.byteLength) return json({}, 400);
      if (quirks.partialChunks && chunk.byteLength > 1) {
        chunk = chunk.subarray(0, Math.floor(chunk.byteLength / 2));
      }
      const received = new Uint8Array(session.received.byteLength + chunk.byteLength);
      received.set(session.received);
      received.set(chunk, session.received.byteLength);
      session.received = received;
      if (received.byteLength < session.total) {
        return new Response(null, {
          status: 308,
          headers: { range: `bytes=0-${received.byteLength - 1}` },
        });
      }
      sessions.delete(sessionId);
      return json({ id: save(session.fileId, session.metadata, received) });
    }
    if (auth !== "Bearer token") return json({ error: { code: 401 } }, 401);
    const id = /\/files\/([^/]+)$/u.exec(url.pathname)?.[1];
    const uploadType = url.searchParams.get("uploadType");
    if (uploadType === "multipart") {
      const { bytes, contentType } = bodyOf(request);
      const { metadata, content } = parseMultipart(bytes, contentType);
      return json({ id: save(id, metadata, content) });
    }
    if (uploadType === "resumable") {
      const sessionKey = `s${sessions.size + 1}`;
      sessions.set(sessionKey, {
        metadata: JSON.parse(new TextDecoder().decode(bodyOf(request).bytes)),
        fileId: id,
        total: Number(request.headers["x-upload-content-length"]),
        received: new Uint8Array(),
      });
      return json({}, 200, {
        location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${sessionKey}`,
      });
    }
    if (request.method === "GET" && id === undefined) {
      const q = url.searchParams.get("q") ?? "";
      const found = [...files.values()].filter((file) => matches(file, q)).slice(0, 1);
      return json({ files: found.map((file) => ({ id: file.id })) });
    }
    if (request.method === "GET") {
      const file = files.get(id!);
      return file === undefined || file.trashed
        ? json({ error: { code: 404 } }, 404)
        : new Response(file.content.slice());
    }
    if (request.method === "PATCH") {
      const file = files.get(id!);
      if (file === undefined) return json({ error: { code: 404 } }, 404);
      file.trashed = JSON.parse(new TextDecoder().decode(bodyOf(request).bytes)).trashed;
      return json({ id });
    }
    const metadata = JSON.parse(new TextDecoder().decode(bodyOf(request).bytes));
    return json({ id: save(undefined, metadata, new Uint8Array()) });
  };

  const client = HttpClient.make((request) =>
    Effect.sync(() => HttpClientResponse.fromWeb(request, handle(request))),
  );
  return { files, log, client };
};

const token = Effect.succeed(Redacted.make("token"));
const text = (value: string) => new TextEncoder().encode(value);
const bytesOf = (size: number) => Uint8Array.from({ length: size }, (_, i) => (i * 7) % 251);

const setup = (drive: ReturnType<typeof fakeDrive>) =>
  Effect.gen(function* () {
    const folderId = yield* GoogleDriveStore.ensureProjectFolder({
      accessToken: token,
      projectId: "p1",
      projectName: "Launch plan",
    });
    const store = yield* GoogleDriveStore.make({ accessToken: token, folderId });
    return { folderId, store };
  }).pipe(Effect.provideService(HttpClient.HttpClient, drive.client));

it.effect("keeps one project folder and mirrors paths as subfolders", () =>
  Effect.gen(function* () {
    const drive = fakeDrive();
    const { folderId, store } = yield* setup(drive);
    const again = yield* GoogleDriveStore.ensureProjectFolder({
      accessToken: token,
      projectId: "p1",
      projectName: "Renamed meanwhile",
    }).pipe(Effect.provideService(HttpClient.HttpClient, drive.client));
    assert.strictEqual(again, folderId);

    const [q1, q2] = yield* Effect.all(
      [
        store.put({ path: "/reports/q1.md", bytes: text("one"), contentType: "text/markdown" }),
        store.put({ path: "/reports/q2.md", bytes: text("two"), contentType: "text/markdown" }),
      ],
      { concurrency: "unbounded" },
    );
    const folders = [...drive.files.values()].filter(
      (file) => file.mimeType === "application/vnd.google-apps.folder",
    );
    assert.deepStrictEqual(
      folders.map((folder) => folder.name),
      ["TREYAM", "Launch plan", "reports"],
    );
    assert.deepStrictEqual(drive.files.get(q1.ref)?.parents, [folders[2]!.id]);
    assert.strictEqual(drive.files.get(q1.ref)?.appProperties.treyamPath, "/reports/q1.md");
    assert.strictEqual(new TextDecoder().decode(yield* store.get(q2.ref)), "two");

    const updated = yield* store.put({
      path: "/reports/q1.md",
      bytes: text("one, revised"),
      contentType: "text/markdown",
      existingRef: q1.ref,
    });
    assert.strictEqual(updated.ref, q1.ref);
    assert.strictEqual(new TextDecoder().decode(yield* store.get(q1.ref)), "one, revised");
  }),
);

it.effect("uploads large files through a resumable session without sending the token", () =>
  Effect.gen(function* () {
    const drive = fakeDrive({ partialChunks: true });
    const { store } = yield* setup(drive);
    const big = bytesOf(5 * 1024 * 1024 + 1234);

    const stored = yield* store.put({
      path: "/video.bin",
      bytes: big,
      contentType: "application/octet-stream",
    });
    assert.deepStrictEqual(drive.files.get(stored.ref)?.content, big);
    const chunkPuts = drive.log.filter((entry) => entry.method === "PUT");
    assert.isAbove(chunkPuts.length, 1);
    assert.isTrue(chunkPuts.every((entry) => entry.auth === undefined));

    const bigger = bytesOf(6 * 1024 * 1024);
    yield* store.put({
      path: "/video.bin",
      bytes: bigger,
      contentType: "application/octet-stream",
      existingRef: stored.ref,
    });
    assert.deepStrictEqual(yield* store.get(stored.ref), bigger);
  }),
);

it.effect("backs off and retries when Drive is briefly unavailable", () =>
  Effect.gen(function* () {
    const drive = fakeDrive({ unavailableTimes: 2 });
    const store = yield* GoogleDriveStore.make({
      accessToken: token,
      folderId: "f-0000000001",
    }).pipe(Effect.provideService(HttpClient.HttpClient, drive.client));
    const fiber = yield* Effect.forkChild(
      store.put({ path: "/a.md", bytes: text("a"), contentType: "text/plain" }),
    );
    yield* TestClock.adjust("3 seconds");
    const stored = yield* Fiber.join(fiber);
    assert.strictEqual(new TextDecoder().decode(drive.files.get(stored.ref)?.content), "a");
    assert.strictEqual(drive.log.length, 3);
  }),
);

it.effect("trashes on remove, treats a gone file as removed and refuses odd refs", () =>
  Effect.gen(function* () {
    const drive = fakeDrive();
    const { store } = yield* setup(drive);
    const stored = yield* store.put({ path: "/a.md", bytes: text("a"), contentType: "text/plain" });

    yield* store.remove(stored.ref);
    assert.isTrue(drive.files.get(stored.ref)?.trashed);
    assert.strictEqual((yield* Effect.flip(store.get(stored.ref))).reason, "not-found");
    yield* store.remove("drive-id-9999");

    const before = drive.log.length;
    const error = yield* Effect.flip(store.get("../../about"));
    assert.strictEqual(error.reason, "invalid-path");
    assert.strictEqual(drive.log.length, before);
  }),
);

it.effect("reuses an access token until a minute before it expires", () =>
  Effect.gen(function* () {
    let tokenCalls = 0;
    const google = HttpClient.make((request) =>
      Effect.sync(() =>
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify({ access_token: `token-${++tokenCalls}`, expires_in: 3600 })),
        ),
      ),
    );
    const accessToken = yield* GoogleDriveOAuth.makeAccessTokenSource({
      client: {
        clientId: "id",
        clientSecret: Redacted.make("secret"),
        redirectUri: "https://x/cb",
      },
      refreshToken: Redacted.make("refresh"),
    }).pipe(Effect.provideService(HttpClient.HttpClient, google));

    assert.strictEqual(Redacted.value(yield* accessToken), "token-1");
    yield* TestClock.adjust("58 minutes");
    assert.strictEqual(Redacted.value(yield* accessToken), "token-1");
    yield* TestClock.adjust("2 minutes");
    assert.strictEqual(Redacted.value(yield* accessToken), "token-2");
    assert.strictEqual(tokenCalls, 2);
  }),
);
