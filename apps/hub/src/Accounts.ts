/**
 * Signed-in accounts. A session token from the sign-in provider names an identity subject; the
 * first time a subject signs in, the Hub creates its account from the provider's profile.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { HubSql } from "./HubSql.ts";
import { AccountSessions } from "./http.ts";

export interface IdentityProfile {
  readonly email: string;
  readonly displayName: string;
}

export class IdentityVerifier extends Context.Service<
  IdentityVerifier,
  {
    /** The subject of a valid session token, or null for an invalid or expired one. */
    readonly subjectOf: (token: string) => Effect.Effect<string | null>;
    readonly profileOf: (subject: string) => Effect.Effect<IdentityProfile>;
  }
>()("@treyam/hub/Accounts/IdentityVerifier") {}

export class AccountStore extends Context.Service<
  AccountStore,
  {
    readonly accountIdFor: (subject: string) => Effect.Effect<string | null>;
    /** Creates the subject's account, or returns the one a concurrent sign-in just created. */
    readonly create: (subject: string, profile: IdentityProfile) => Effect.Effect<string>;
  }
>()("@treyam/hub/Accounts/AccountStore") {}

export const layerSessions = Layer.effect(
  AccountSessions,
  Effect.gen(function* () {
    const verifier = yield* IdentityVerifier;
    const store = yield* AccountStore;
    return AccountSessions.of({
      accountFor: Effect.fn("AccountSessions.accountFor")(function* (token) {
        const subject = yield* verifier.subjectOf(token);
        if (subject === null) return null;
        const existing = yield* store.accountIdFor(subject);
        if (existing !== null) return existing;
        return yield* store.create(subject, yield* verifier.profileOf(subject));
      }),
    });
  }),
);

export const layerPgStore = Layer.effect(
  AccountStore,
  Effect.gen(function* () {
    const sql = yield* HubSql;
    return AccountStore.of({
      accountIdFor: Effect.fn("PgAccountStore.accountIdFor")((subject) =>
        sql
          .query<{ id: string }>("SELECT id FROM accounts WHERE identity_subject = $1", [subject])
          .pipe(
            Effect.map((rows) => rows[0]?.id ?? null),
            Effect.orDie,
          ),
      ),
      create: Effect.fn("PgAccountStore.create")((subject, profile) =>
        sql
          .query<{ id: string }>(
            `INSERT INTO accounts (email, display_name, identity_subject) VALUES ($1, $2, $3)
             ON CONFLICT (identity_subject) DO UPDATE SET identity_subject = EXCLUDED.identity_subject
             RETURNING id`,
            [profile.email, profile.displayName, subject],
          )
          .pipe(
            Effect.map((rows) => rows[0]!.id),
            Effect.orDie,
          ),
      ),
    });
  }),
);
