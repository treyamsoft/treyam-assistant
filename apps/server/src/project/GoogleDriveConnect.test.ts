import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as GoogleDriveConnect from "./GoogleDriveConnect.ts";

const exchanged: Array<URLSearchParams> = [];
const fakeGoogle = HttpClient.make((request) =>
  Effect.sync(() => {
    const form =
      request.body._tag === "Uint8Array"
        ? new URLSearchParams(new TextDecoder().decode(request.body.body))
        : new URLSearchParams();
    exchanged.push(form);
    return HttpClientResponse.fromWeb(
      request,
      Response.json({
        access_token: "access",
        expires_in: 3600,
        refresh_token: `refresh-for-${form.get("code")}`,
        scope: "https://www.googleapis.com/auth/drive.file",
      }),
    );
  }),
);

const layer = GoogleDriveConnect.layer.pipe(
  Layer.provide(NodeCrypto.layer),
  Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeGoogle)),
);

const client = { clientId: "client.apps.googleusercontent.com", clientSecret: Redacted.make("s") };
const redirect = (authorizationUrl: string, params: Record<string, string>) => {
  const consent = new URL(authorizationUrl).searchParams;
  const url = new URL(consent.get("redirect_uri")!);
  url.search = new URLSearchParams({ state: consent.get("state")!, ...params }).toString();
  return url.toString();
};

/** What the user's browser does after Google's consent screen. */
const browserGet = (url: string) => HttpClient.get(url).pipe(Effect.provide(FetchHttpClient.layer));

describe("GoogleDriveConnect", () => {
  it.layer(layer)((it) => {
    it.effect("trades the loopback redirect for a lasting grant, once", () =>
      Effect.gen(function* () {
        const connect = yield* GoogleDriveConnect.GoogleDriveConnect;
        const { authorizationUrl, redirectUri } = yield* connect.start("p1", client);
        expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/google-drive\/callback$/u);
        expect(new URL(authorizationUrl).searchParams.get("code_challenge_method")).toBe("S256");

        const forged = yield* browserGet(`${redirectUri}?state=forged&code=stolen`);
        expect(forged.status).toBe(400);
        const browser = yield* browserGet(redirect(authorizationUrl, { code: "c1" }));
        expect(browser.status).toBe(200);

        const result = yield* connect.finish("p1", { wait: Duration.seconds(5) });
        expect(result._tag).toBe("Granted");
        if (result._tag !== "Granted") return;
        expect(Redacted.value(result.grant.refreshToken)).toBe("refresh-for-c1");
        const form = exchanged.at(-1)!;
        expect(form.get("redirect_uri")).toBe(redirectUri);
        expect(form.get("code_verifier")).toBeTruthy();

        const again = yield* connect.finish("p1", { wait: Duration.zero }).pipe(Effect.flip);
        expect(again.reason).toBe("no_flow");
        const closed = yield* browserGet(redirectUri).pipe(
          Effect.match({ onFailure: () => "closed", onSuccess: () => "open" }),
        );
        expect(closed).toBe("closed");
      }),
    );

    it.effect("accepts a pasted address and refuses one from another attempt", () =>
      Effect.gen(function* () {
        const connect = yield* GoogleDriveConnect.GoogleDriveConnect;
        const first = yield* connect.start("p2", client);
        const waiting = yield* connect.finish("p2", { wait: Duration.zero });
        expect(waiting).toEqual({ _tag: "Waiting", authorizationUrl: first.authorizationUrl });

        const second = yield* connect.start("p2", client);
        const stale = yield* connect
          .finish("p2", {
            callbackUrl: redirect(first.authorizationUrl, { code: "old" }),
            wait: Duration.zero,
          })
          .pipe(Effect.flip);
        expect(stale.reason).toBe("callback");

        const declined = yield* connect
          .finish("p2", {
            callbackUrl: redirect(second.authorizationUrl, { error: "access_denied" }),
            wait: Duration.zero,
          })
          .pipe(Effect.flip);
        expect(declined.message).toBe("Google Drive access was declined.");

        const third = yield* connect.start("p2", client);
        const pasted = yield* connect.finish("p2", {
          callbackUrl: redirect(third.authorizationUrl, { code: "c3" }),
          wait: Duration.zero,
        });
        expect(pasted._tag).toBe("Granted");
      }),
    );
  });
});
