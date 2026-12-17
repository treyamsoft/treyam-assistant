import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

import { HubSql, HubSqlError } from "../HubSql.ts";

/**
 * An in-memory Postgres for tests. PGlite has one connection, so a transaction holds the lock and
 * queries outside it wait for it to end.
 */
export const layer = Layer.effect(
  HubSql,
  Effect.gen(function* () {
    const pg = yield* Effect.acquireRelease(
      Effect.promise(() => PGlite.create({ extensions: { pgcrypto } })),
      (client) => Effect.promise(() => client.close()),
    );
    const lock = yield* Semaphore.make(1);
    let inTransaction = false;
    const run = <Row extends object>(text: string, params: ReadonlyArray<unknown> = []) =>
      Effect.tryPromise({
        try: async () => (await pg.query<Row>(text, [...params])).rows,
        catch: (cause) => new HubSqlError({ cause }),
      });
    return HubSql.of({
      query: (text, params) =>
        inTransaction ? run(text, params) : lock.withPermits(1)(run(text, params)),
      transaction: (effect) =>
        lock.withPermits(1)(
          Effect.acquireUseRelease(
            run("BEGIN").pipe(Effect.tap(() => Effect.sync(() => (inTransaction = true)))),
            () => effect,
            (_, exit) =>
              run(exit._tag === "Success" ? "COMMIT" : "ROLLBACK").pipe(
                Effect.ensuring(Effect.sync(() => (inTransaction = false))),
                Effect.orDie,
              ),
          ),
        ),
    });
  }),
);
