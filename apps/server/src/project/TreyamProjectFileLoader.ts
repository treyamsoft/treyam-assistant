import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { TREYAM_PROJECT_FILE_NAME, type TreyamProjectFile } from "@treyam/contracts";
import { TreyamProjectFileFromJson } from "@treyam/shared/treyamProjectFile";

const decodeTreyamProjectFileJson = Schema.decodeEffect(TreyamProjectFileFromJson);

export class TreyamProjectFileLoadError extends Schema.TaggedError<TreyamProjectFileLoadError>()(
  "TreyamProjectFileLoadError",
  {
    operation: Schema.Literals(["read", "decode"]),
    workspaceRoot: Schema.String,
    filePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} ${TREYAM_PROJECT_FILE_NAME} at ${this.filePath}.`;
  }
}

export class TreyamProjectFileLoader extends Context.Service<
  TreyamProjectFileLoader,
  {
    /** Never fails; missing/unreadable/invalid files return none, with warnings for invalid files. */
    readonly load: (workspaceRoot: string) => Effect.Effect<Option.Option<TreyamProjectFile>>;
  }
>()("treyam/project/TreyamProjectFileLoader") {}

const logTreyamProjectFileLoadError = (error: TreyamProjectFileLoadError) =>
  Effect.logWarning(error).pipe(
    Effect.annotateLogs({
      operation: error.operation,
      workspaceRoot: error.workspaceRoot,
      filePath: error.filePath,
      errorTag: error._tag,
    }),
  );

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const load: TreyamProjectFileLoader["Service"]["load"] = Effect.fn(
    "TreyamProjectFileLoader.load",
  )(function* (workspaceRoot) {
    const filePath = path.join(workspaceRoot, TREYAM_PROJECT_FILE_NAME);
    const raw = yield* fileSystem.readFileString(filePath).pipe(
      Effect.asSome,
      Effect.catchTags({
        PlatformError: (error) =>
          error.reason._tag === "NotFound"
            ? Effect.succeed(Option.none<string>())
            : logTreyamProjectFileLoadError(
                new TreyamProjectFileLoadError({
                  operation: "read",
                  workspaceRoot,
                  filePath,
                  cause: error,
                }),
              ).pipe(Effect.as(Option.none<string>())),
      }),
    );
    if (Option.isNone(raw)) {
      return Option.none<TreyamProjectFile>();
    }
    return yield* decodeTreyamProjectFileJson(raw.value).pipe(
      Effect.asSome,
      Effect.catchTags({
        SchemaError: (error) =>
          logTreyamProjectFileLoadError(
            new TreyamProjectFileLoadError({
              operation: "decode",
              workspaceRoot,
              filePath,
              cause: error,
            }),
          ).pipe(Effect.as(Option.none<TreyamProjectFile>())),
      }),
    );
  });

  return TreyamProjectFileLoader.of({ load });
});

export const layer = Layer.effect(TreyamProjectFileLoader, make);
