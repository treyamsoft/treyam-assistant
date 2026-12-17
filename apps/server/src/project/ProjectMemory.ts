import type { ProjectId } from "@treyam/contracts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

export const MEMORY_INDEX_PATH = "/MEMORY.md";
const MEMORY_DOC_MAX_BYTES = 32 * 1024;
const MEMORY_DOCS_MAX = 500;
const PATH_MAX_LENGTH = 200;
const PATH_MAX_DEPTH = 8;
const PREVIEW_MAX_LENGTH = 160;
/** Version tokens are content hashes, so a writer that read the current text always matches. */
export const NEW_DOC_VERSION = "new";

const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

export class ProjectMemoryError extends Schema.TaggedError<ProjectMemoryError>()(
  "ProjectMemoryError",
  {
    reason: Schema.Literals([
      "invalid_path",
      "not_found",
      "already_exists",
      "version_conflict",
      "too_large",
      "too_many",
      "no_match",
      "ambiguous_match",
    ]),
    message: Schema.String,
  },
) {}

export class ProjectMemoryStorageError extends Schema.TaggedError<ProjectMemoryStorageError>()(
  "ProjectMemoryStorageError",
  { cause: Schema.Defect() },
) {}

export interface MemoryDocSummary {
  readonly path: string;
  readonly sizeBytes: number;
  readonly updatedAt: string | null;
  readonly preview?: string;
}

export interface MemoryDoc {
  readonly path: string;
  readonly content: string;
  readonly version: string;
  readonly updatedAt: string | null;
}

export interface MemoryWriteResult {
  readonly path: string;
  readonly version: string;
}

type MemoryEffect<A> = Effect.Effect<A, ProjectMemoryError | ProjectMemoryStorageError>;

export class ProjectMemory extends Context.Service<
  ProjectMemory,
  {
    readonly list: (
      projectId: ProjectId,
      options: { readonly prefix?: string | undefined; readonly includePreview?: boolean },
    ) => MemoryEffect<ReadonlyArray<MemoryDocSummary>>;
    readonly read: (projectId: ProjectId, path: string) => MemoryEffect<MemoryDoc>;
    /** Replaces the whole document. `ifVersion` is the version last read, or `new`. */
    readonly write: (
      projectId: ProjectId,
      path: string,
      content: string,
      ifVersion: string,
    ) => MemoryEffect<MemoryWriteResult>;
    readonly append: (
      projectId: ProjectId,
      path: string,
      content: string,
      ifVersion: string,
    ) => MemoryEffect<MemoryWriteResult>;
    /** Replaces the one place `oldText` occurs; zero or several matches are refused. */
    readonly replace: (
      projectId: ProjectId,
      path: string,
      oldText: string,
      newText: string,
      ifVersion: string,
    ) => MemoryEffect<MemoryWriteResult>;
    readonly remove: (projectId: ProjectId, path: string, ifVersion: string) => MemoryEffect<void>;
  }
>()("treyam/project/ProjectMemory") {}

const invalid = (reason: ProjectMemoryError["reason"], message: string) =>
  new ProjectMemoryError({ reason, message });

/** Normalizes `/a/b.md` or `a/b.md` to `/a/b.md`, or fails with what is wrong. */
const normalizeMemoryPath = (raw: string): Effect.Effect<string, ProjectMemoryError> => {
  const trimmed = raw.trim();
  const segments = trimmed.replace(/^\/+/, "").split("/");
  if (trimmed.length === 0 || trimmed.length > PATH_MAX_LENGTH) {
    return Effect.fail(
      invalid("invalid_path", `A memory path is 1 to ${PATH_MAX_LENGTH} characters.`),
    );
  }
  if (segments.length > PATH_MAX_DEPTH || !segments.every((segment) => SEGMENT.test(segment))) {
    return Effect.fail(
      invalid(
        "invalid_path",
        `"${raw}" is not a memory path. Use folders and a file name of letters, digits, ".", "_" and "-", such as /topics/release.md.`,
      ),
    );
  }
  return Effect.succeed(`/${segments.join("/")}`);
};

/** A folder prefix to list: `/` or `/topics/`. */
const normalizePrefix = (raw: string | undefined) => {
  if (raw === undefined || raw.trim() === "" || raw.trim() === "/") return Effect.succeed("/");
  return normalizeMemoryPath(raw.trim().replace(/\/+$/, "")).pipe(Effect.map((path) => `${path}/`));
};

const previewOf = (content: string) => {
  const frontmatter = /^---\n([\s\S]*?)\n---\n?/.exec(content);
  const description = frontmatter?.[1]
    ?.split("\n")
    .find((line) => line.startsWith("description:"))
    ?.slice("description:".length)
    .trim();
  const body = frontmatter ? content.slice(frontmatter[0].length) : content;
  const line =
    description ||
    body
      .split("\n")
      .find((candidate) => candidate.trim().length > 0)
      ?.trim() ||
    "";
  return line.length > PREVIEW_MAX_LENGTH ? `${line.slice(0, PREVIEW_MAX_LENGTH - 1)}…` : line;
};

const countOccurrences = (haystack: string, needle: string) => {
  let count = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    count += 1;
    if (count > 1) break;
  }
  return count;
};

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const digest = yield* Digest.Digest;
  const root = path.join(config.stateDir, "project-memory");
  // Check-then-write must not interleave, or two writers holding the same version both win.
  const writeLock = yield* Semaphore.make(1);
  const encoder = new TextEncoder();

  const storage = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.mapError((cause) => new ProjectMemoryStorageError({ cause })));

  const projectDir = (projectId: ProjectId) => path.join(root, encodeURIComponent(projectId));
  const fileOf = (projectId: ProjectId, memoryPath: string) =>
    path.join(projectDir(projectId), ...memoryPath.slice(1).split("/"));

  const versionOf = (content: string) =>
    storage(digest.digest(Digest.sha256, encoder.encode(content))).pipe(
      Effect.map((bytes) => Hex.encode(bytes).slice(0, 12)),
    );

  const readExisting = Effect.fn("ProjectMemory.readExisting")(function* (
    projectId: ProjectId,
    memoryPath: string,
  ) {
    const file = fileOf(projectId, memoryPath);
    const info = yield* fileSystem.stat(file).pipe(Effect.option);
    if (Option.isNone(info) || info.value.type !== "File") return Option.none<MemoryDoc>();
    const content = yield* storage(fileSystem.readFileString(file));
    return Option.some<MemoryDoc>({
      path: memoryPath,
      content,
      version: yield* versionOf(content),
      updatedAt: Option.match(info.value.mtime, {
        onNone: () => null,
        onSome: (date) => date.toISOString(),
      }),
    });
  });

  const listFiles = Effect.fn("ProjectMemory.listFiles")(function* (projectId: ProjectId) {
    const dir = projectDir(projectId);
    const exists = yield* storage(fileSystem.exists(dir));
    if (!exists) return [] as Array<string>;
    const entries = yield* storage(fileSystem.readDirectory(dir, { recursive: true }));
    const paths: Array<string> = [];
    for (const entry of entries) {
      const memoryPath = `/${entry.split(path.sep).join("/")}`;
      const valid = yield* normalizeMemoryPath(memoryPath).pipe(Effect.option);
      if (Option.isNone(valid) || valid.value !== memoryPath) continue;
      const info = yield* fileSystem.stat(path.join(dir, entry)).pipe(Effect.option);
      if (Option.isSome(info) && info.value.type === "File") paths.push(memoryPath);
    }
    return paths.toSorted();
  });

  const checkVersion = (
    memoryPath: string,
    existing: Option.Option<MemoryDoc>,
    ifVersion: string,
  ): Effect.Effect<void, ProjectMemoryError> => {
    if (Option.isNone(existing)) {
      return ifVersion === NEW_DOC_VERSION
        ? Effect.void
        : Effect.fail(
            invalid(
              "not_found",
              `${memoryPath} does not exist. Pass ifVersion "new" to create it.`,
            ),
          );
    }
    if (ifVersion === NEW_DOC_VERSION) {
      return Effect.fail(
        invalid(
          "already_exists",
          `${memoryPath} already exists (version ${existing.value.version}). Read it and pass its version.`,
        ),
      );
    }
    return ifVersion === existing.value.version
      ? Effect.void
      : Effect.fail(
          invalid(
            "version_conflict",
            `${memoryPath} changed since you read it: it is now version ${existing.value.version}. Read it again, merge, and retry.`,
          ),
        );
  };

  const store = Effect.fn("ProjectMemory.store")(function* (
    projectId: ProjectId,
    memoryPath: string,
    content: string,
    isNew: boolean,
  ) {
    if (encoder.encode(content).byteLength > MEMORY_DOC_MAX_BYTES) {
      return yield* invalid(
        "too_large",
        `A memory document holds at most ${MEMORY_DOC_MAX_BYTES / 1024} KB. Split it into narrower documents.`,
      );
    }
    if (isNew && (yield* listFiles(projectId)).length >= MEMORY_DOCS_MAX) {
      return yield* invalid(
        "too_many",
        `A project holds at most ${MEMORY_DOCS_MAX} memory documents. Merge or delete some first.`,
      );
    }
    const file = fileOf(projectId, memoryPath);
    // Writes hold the lock, so one name is enough; the leading dot keeps it out of listings.
    const temp = path.join(path.dirname(file), `.${path.basename(file)}.tmp`);
    yield* storage(fileSystem.makeDirectory(path.dirname(file), { recursive: true }));
    yield* storage(fileSystem.writeFileString(temp, content));
    yield* storage(fileSystem.rename(temp, file));
    return { path: memoryPath, version: yield* versionOf(content) } satisfies MemoryWriteResult;
  });

  const update = (
    projectId: ProjectId,
    rawPath: string,
    ifVersion: string,
    next: (existing: Option.Option<MemoryDoc>) => MemoryEffect<string>,
  ) =>
    writeLock.withPermits(1)(
      Effect.gen(function* () {
        const memoryPath = yield* normalizeMemoryPath(rawPath);
        const existing = yield* readExisting(projectId, memoryPath);
        yield* checkVersion(memoryPath, existing, ifVersion.trim());
        const content = yield* next(existing);
        return yield* store(projectId, memoryPath, content, Option.isNone(existing));
      }),
    );

  const list: ProjectMemory["Service"]["list"] = Effect.fn("ProjectMemory.list")(
    function* (projectId, options) {
      const prefix = yield* normalizePrefix(options.prefix);
      const paths = (yield* listFiles(projectId)).filter((candidate) =>
        candidate.startsWith(prefix),
      );
      return yield* Effect.forEach(paths, (memoryPath) =>
        Effect.gen(function* () {
          const doc = yield* readExisting(projectId, memoryPath);
          if (Option.isNone(doc)) return Option.none<MemoryDocSummary>();
          return Option.some<MemoryDocSummary>({
            path: memoryPath,
            sizeBytes: encoder.encode(doc.value.content).byteLength,
            updatedAt: doc.value.updatedAt,
            ...(options.includePreview === true ? { preview: previewOf(doc.value.content) } : {}),
          });
        }),
      ).pipe(Effect.map((docs) => docs.flatMap((doc) => (Option.isSome(doc) ? [doc.value] : []))));
    },
  );

  const read: ProjectMemory["Service"]["read"] = Effect.fn("ProjectMemory.read")(
    function* (projectId, rawPath) {
      const memoryPath = yield* normalizeMemoryPath(rawPath);
      const doc = yield* readExisting(projectId, memoryPath);
      if (Option.isNone(doc)) {
        return yield* invalid(
          "not_found",
          `${memoryPath} does not exist. List the folder to see what is there.`,
        );
      }
      return doc.value;
    },
  );

  const write: ProjectMemory["Service"]["write"] = (projectId, rawPath, content, ifVersion) =>
    update(projectId, rawPath, ifVersion, () => Effect.succeed(content));

  const append: ProjectMemory["Service"]["append"] = (projectId, rawPath, content, ifVersion) =>
    update(projectId, rawPath, ifVersion, (existing) =>
      Effect.succeed(
        Option.match(existing, {
          onNone: () => content,
          onSome: ({ content: before }) =>
            before.length === 0 || before.endsWith("\n")
              ? `${before}${content}`
              : `${before}\n${content}`,
        }),
      ),
    );

  const replace: ProjectMemory["Service"]["replace"] = (
    projectId,
    rawPath,
    oldText,
    newText,
    ifVersion,
  ) =>
    update(projectId, rawPath, ifVersion, (existing) => {
      const before = Option.getOrElse(
        Option.map(existing, (doc) => doc.content),
        () => "",
      );
      if (oldText.length === 0) {
        return Effect.fail(invalid("no_match", "oldText must not be empty."));
      }
      const matches = countOccurrences(before, oldText);
      if (matches === 0) {
        return Effect.fail(invalid("no_match", "oldText does not occur in the document."));
      }
      if (matches > 1) {
        return Effect.fail(
          invalid(
            "ambiguous_match",
            "oldText occurs more than once. Include more surrounding text to make it unique.",
          ),
        );
      }
      return Effect.succeed(before.replace(oldText, () => newText));
    });

  const remove: ProjectMemory["Service"]["remove"] = (projectId, rawPath, ifVersion) =>
    writeLock.withPermits(1)(
      Effect.gen(function* () {
        const memoryPath = yield* normalizeMemoryPath(rawPath);
        const existing = yield* readExisting(projectId, memoryPath);
        if (Option.isNone(existing)) {
          return yield* invalid("not_found", `${memoryPath} does not exist.`);
        }
        yield* checkVersion(memoryPath, existing, ifVersion.trim());
        yield* storage(fileSystem.remove(fileOf(projectId, memoryPath)));
      }),
    );

  return ProjectMemory.of({ list, read, write, append, replace, remove });
});

export const layer = Layer.effect(ProjectMemory, make);
