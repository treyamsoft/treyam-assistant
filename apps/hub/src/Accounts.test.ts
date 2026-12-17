import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Accounts from "./Accounts.ts";
import { AccountSessions } from "./http.ts";
import { HubSql, migrate } from "./HubSql.ts";
import * as PgliteHubSql from "./testkit/PgliteHubSql.ts";

let profileLookups = 0;
const verifier = Layer.succeed(Accounts.IdentityVerifier, {
  subjectOf: (token) => Effect.succeed(token.startsWith("session:") ? token.slice(8) : null),
  profileOf: (subject) =>
    Effect.sync(() => {
      profileLookups += 1;
      return { email: `${subject}@example.com`, displayName: subject };
    }),
});

const layer = Accounts.layerSessions.pipe(
  Layer.provide([verifier, Accounts.layerPgStore]),
  Layer.provideMerge(Layer.effectDiscard(migrate())),
  Layer.provideMerge(PgliteHubSql.layer),
  Layer.provide(NodeServices.layer),
);

it.layer(layer)("AccountSessions", (it) => {
  it.effect("creates an account on first sign-in and returns it afterwards", () =>
    Effect.gen(function* () {
      const sessions = yield* AccountSessions;
      assert.isNull(yield* sessions.accountFor("not-a-session"));

      const first = yield* sessions.accountFor("session:user_alice");
      assert.isString(first);
      assert.strictEqual(yield* sessions.accountFor("session:user_alice"), first);
      assert.strictEqual(profileLookups, 1);
      assert.notStrictEqual(yield* sessions.accountFor("session:user_bob"), first);

      const [row] = yield* (yield* HubSql).query<{ email: string }>(
        "SELECT email FROM accounts WHERE id = $1",
        [first],
      );
      assert.strictEqual(row?.email, "user_alice@example.com");
    }),
  );
});
