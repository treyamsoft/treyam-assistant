/** `IdentityVerifier` on Clerk, the same sign-in the relay uses for TREYAM Connect. */
import { createClerkClient, verifyToken } from "@clerk/backend";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { IdentityVerifier } from "./Accounts.ts";

class ClerkIdentityError extends Schema.TaggedError<ClerkIdentityError>()("ClerkIdentityError", {
  operation: Schema.Literals(["verify_token", "get_user"]),
  cause: Schema.Defect(),
}) {}

export const layer = (options: {
  readonly secretKey: Redacted.Redacted<string>;
  readonly audience?: string | undefined;
}) =>
  Layer.sync(IdentityVerifier, () => {
    const secretKey = Redacted.value(options.secretKey);
    const clerk = createClerkClient({ secretKey });
    return IdentityVerifier.of({
      subjectOf: Effect.fn("ClerkIdentity.subjectOf")((token) =>
        Effect.tryPromise({
          try: () =>
            verifyToken(token, {
              secretKey,
              ...(options.audience === undefined ? {} : { audience: options.audience }),
            }),
          catch: (cause) => new ClerkIdentityError({ operation: "verify_token", cause }),
        }).pipe(
          Effect.map((claims) => claims.sub ?? null),
          Effect.orElseSucceed(() => null),
        ),
      ),
      profileOf: Effect.fn("ClerkIdentity.profileOf")((subject) =>
        Effect.tryPromise({
          try: async () => {
            const user = await clerk.users.getUser(subject);
            const email = user.primaryEmailAddress?.emailAddress;
            if (!email) throw new Error("Clerk user has no primary email address.");
            return { email, displayName: user.fullName ?? user.username ?? email };
          },
          catch: (cause) => new ClerkIdentityError({ operation: "get_user", cause }),
        }).pipe(Effect.orDie),
      ),
    });
  });
