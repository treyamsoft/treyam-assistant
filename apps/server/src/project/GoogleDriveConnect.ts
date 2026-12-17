// oxlint-disable effecttsgo/node-builtin-import -- Google's desktop OAuth clients redirect to a loopback listener on any port
import * as NodeHttp from "node:http";

import * as GoogleDriveOAuth from "@treyam/artifact-storage/server/GoogleDriveOAuth";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as HttpClient from "effect/http/HttpClient";
import * as SecureRandom from "effect/crypto/SecureRandom";

const CALLBACK_PATH = "/google-drive/callback";
const FLOW_LIFETIME = Duration.minutes(15);

export class GoogleDriveConnectError extends Schema.TaggedError<GoogleDriveConnectError>()(
  "GoogleDriveConnectError",
  {
    reason: Schema.Literals(["no_flow", "callback", "declined", "exchange"]),
    message: Schema.String,
  },
) {}

export interface GoogleDriveGrant {
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted<string>;
  readonly refreshToken: Redacted.Redacted<string>;
}

export type FinishResult =
  | { readonly _tag: "Waiting"; readonly authorizationUrl: string }
  | { readonly _tag: "Granted"; readonly grant: GoogleDriveGrant };

export class GoogleDriveConnect extends Context.Service<
  GoogleDriveConnect,
  {
    /** Opens a loopback listener and returns the consent link. Replaces the project's earlier attempt. */
    readonly start: (
      projectId: string,
      client: { readonly clientId: string; readonly clientSecret: Redacted.Redacted<string> },
    ) => Effect.Effect<
      { readonly authorizationUrl: string; readonly redirectUri: string },
      GoogleDriveConnectError
    >;
    /**
     * Waits up to `wait` for Google's redirect, or takes the redirected URL the user copied from a
     * browser on another machine, then trades the code for a refresh token.
     */
    readonly finish: (
      projectId: string,
      input: { readonly callbackUrl?: string; readonly wait: Duration.Duration },
    ) => Effect.Effect<FinishResult, GoogleDriveConnectError>;
  }
>()("treyam/project/GoogleDriveConnect") {}

interface Flow {
  readonly id: string;
  readonly state: string;
  readonly verifier: string;
  readonly client: GoogleDriveOAuth.GoogleOAuthClient;
  readonly authorizationUrl: string;
  readonly redirected: Deferred.Deferred<string>;
  readonly scope: Scope.Closeable;
}

const failure = (reason: GoogleDriveConnectError["reason"], message: string) =>
  new GoogleDriveConnectError({ reason, message });

const listen = (onCallback: (url: string) => boolean) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        new Promise<NodeHttp.Server>((resolve, reject) => {
          const server = NodeHttp.createServer((request, response) => {
            const url = URL.parse(request.url ?? "/", "http://127.0.0.1");
            if (request.method !== "GET" || url?.pathname !== CALLBACK_PATH) {
              response.writeHead(404).end();
              return;
            }
            const accepted = onCallback(url.toString());
            response
              .writeHead(accepted ? 200 : 400, { "content-type": "text/plain; charset=utf-8" })
              .end(
                accepted
                  ? "Google Drive is connected to TREYAM. You can close this tab."
                  : "This link does not belong to the active Google Drive connection.",
              );
          });
          server.once("error", reject);
          server.listen(0, "127.0.0.1", () => resolve(server));
        }),
      catch: () => failure("callback", "Could not start the local Google sign-in listener."),
    }),
    (server) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      ),
  );

const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const flows = new Map<string, Flow>();
  const randomToken = (size: number) => random.randomBytes(size).pipe(Effect.map(Base64Url.encode));

  const end = (projectId: string, flow: Flow) =>
    Effect.suspend(() => {
      if (flows.get(projectId)?.id === flow.id) flows.delete(projectId);
      return Scope.close(flow.scope, Exit.void);
    });

  yield* Effect.addFinalizer(() =>
    Effect.forEach([...flows.entries()], ([projectId, flow]) => end(projectId, flow), {
      discard: true,
    }),
  );

  const start = Effect.fn("GoogleDriveConnect.start")(function* (
    projectId: string,
    client: { readonly clientId: string; readonly clientSecret: Redacted.Redacted<string> },
  ) {
    const previous = flows.get(projectId);
    if (previous !== undefined) yield* end(projectId, previous);

    const state = yield* randomToken(32);
    const pkce = GoogleDriveOAuth.makePkce();
    const redirected = yield* Deferred.make<string>();
    const scope = yield* Scope.make();
    const server = yield* listen((url) => {
      if (URL.parse(url)?.searchParams.get("state") !== state) return false;
      return Deferred.doneUnsafe(redirected, Exit.succeed(url));
    }).pipe(
      Scope.provide(scope),
      Effect.onError(() => Scope.close(scope, Exit.void)),
    );
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
    const oauthClient = { ...client, redirectUri };
    const authorizationUrl = GoogleDriveOAuth.authorizationUrl({
      client: oauthClient,
      state,
      codeChallenge: pkce.challenge,
    });
    const flow: Flow = {
      id: yield* randomToken(8),
      state,
      verifier: pkce.verifier,
      client: oauthClient,
      authorizationUrl,
      redirected,
      scope,
    };
    flows.set(projectId, flow);
    // An abandoned attempt should not keep a port open for the life of the server.
    yield* Effect.sleep(FLOW_LIFETIME).pipe(
      Effect.andThen(end(projectId, flow)),
      Effect.forkIn(scope),
    );
    return { authorizationUrl, redirectUri };
  });

  const finish = Effect.fn("GoogleDriveConnect.finish")(function* (
    projectId: string,
    input: { readonly callbackUrl?: string; readonly wait: Duration.Duration },
  ) {
    const flow = flows.get(projectId);
    if (flow === undefined) {
      return yield* failure(
        "no_flow",
        "No Google Drive connection is in progress for this project, or it expired. Start again.",
      );
    }
    let returned: string;
    if (input.callbackUrl !== undefined) {
      returned = input.callbackUrl;
    } else {
      const received = yield* Deferred.await(flow.redirected).pipe(
        Effect.timeoutOption(input.wait),
      );
      if (Option.isNone(received)) {
        return { _tag: "Waiting", authorizationUrl: flow.authorizationUrl } as const;
      }
      returned = received.value;
    }
    const url = URL.parse(returned);
    if (url === null || url.searchParams.get("state") !== flow.state) {
      return yield* failure(
        "callback",
        "That link does not belong to the active Google Drive connection. Copy the whole address from the browser after allowing access.",
      );
    }
    if (url.searchParams.has("error")) {
      yield* end(projectId, flow);
      return yield* failure(
        "declined",
        url.searchParams.get("error") === "access_denied"
          ? "Google Drive access was declined."
          : "Google could not complete the connection. Start again.",
      );
    }
    const code = url.searchParams.get("code");
    if (!code) {
      return yield* failure("callback", "The link has no authorization code. Start again.");
    }
    // The code is single-use, so the attempt ends whether or not the exchange works.
    yield* end(projectId, flow);
    const tokens = yield* GoogleDriveOAuth.exchangeCode({
      client: flow.client,
      code,
      codeVerifier: flow.verifier,
    }).pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.mapError((error) => failure("exchange", error.detail)),
    );
    if (tokens.refreshToken === undefined) {
      return yield* failure(
        "exchange",
        "Google did not return a lasting grant. Remove TREYAM from your Google account's third-party access, then connect again.",
      );
    }
    return {
      _tag: "Granted",
      grant: {
        clientId: flow.client.clientId,
        clientSecret: flow.client.clientSecret,
        refreshToken: tokens.refreshToken,
      },
    } as const;
  });

  return GoogleDriveConnect.of({ start, finish });
});

export const layer = Layer.effect(GoogleDriveConnect, make);
