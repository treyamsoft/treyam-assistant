/**
 * The Hub's one way to reach Postgres: parameterized text queries. Production uses
 * `@effect/sql-pg`; tests use PGlite with the same migrations, so every store runs real SQL.
 */
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SqlError from "effect/sql/SqlError";

export class HubSqlError extends Schema.TaggedError<HubSqlError>()("HubSqlError", {
  cause: Schema.Defect(),
}) {}

export interface HubSqlShape {
  readonly query: <Row extends object>(
    text: string,
    params?: ReadonlyArray<unknown>,
  ) => Effect.Effect<ReadonlyArray<Row>, HubSqlError>;
  /** Runs `effect` in one transaction; queries inside it share the connection. */
  readonly transaction: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | HubSqlError, R>;
}

export class HubSql extends Context.Service<HubSql, HubSqlShape>()("@treyam/hub/HubSql") {}

export const layerPg = (url: Redacted.Redacted<string>) =>
  Layer.effect(
    HubSql,
    Effect.gen(function* () {
      const client = yield* PgClient.PgClient;
      return HubSql.of({
        // oxlint-disable-next-line effecttsgo/effect-fn-opportunity -- Effect.fn drops the Row type parameter
        query: <Row extends object>(text: string, params: ReadonlyArray<unknown> = []) =>
          client.unsafe<Row>(text, [...params]).pipe(
            Effect.mapError((cause) => new HubSqlError({ cause })),
            Effect.withSpan("HubSql.query"),
          ),
        // oxlint-disable-next-line effecttsgo/effect-fn-opportunity -- Effect.fn drops the A, E and R type parameters
        transaction: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          client
            .withTransaction(effect)
            .pipe(
              Effect.catchIf(SqlError.isSqlError, (cause) =>
                Effect.fail(new HubSqlError({ cause })),
              ),
            ),
      });
    }),
  ).pipe(Layer.provide(PgClient.layer({ url })));

/** Splits a migration file into statements. Migrations keep `;` out of strings and bodies. */
const statementsOf = (text: string) =>
  text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*(?:\n|$)/)
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");

/**
 * Applies the files in `schema/` that the database has not seen, in name order, each in its own
 * transaction. Run before the Hub serves.
 */
export const migrate = Effect.fn("HubSql.migrate")(function* () {
  const sql = yield* HubSql;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* path.fromFileUrl(new URL("../schema/", import.meta.url));
  yield* sql.query(
    "CREATE TABLE IF NOT EXISTS hub_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
  );
  const applied = new Set(
    (yield* sql.query<{ name: string }>("SELECT name FROM hub_migrations")).map((row) => row.name),
  );
  const files = (yield* fs.readDirectory(dir)).filter((file) => file.endsWith(".sql")).toSorted();
  for (const name of files) {
    if (applied.has(name)) continue;
    const text = yield* fs.readFileString(path.join(dir, name));
    yield* sql.transaction(
      Effect.gen(function* () {
        for (const statement of statementsOf(text)) yield* sql.query(statement);
        yield* sql.query("INSERT INTO hub_migrations (name) VALUES ($1)", [name]);
      }),
    );
  }
});
