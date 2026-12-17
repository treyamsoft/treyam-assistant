// oxlint-disable effecttsgo/node-builtin-import -- PKCE needs a synchronous verifier and its SHA-256 before the redirect
import * as NodeCrypto from "node:crypto";

import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SynchronizedRef from "effect/SynchronizedRef";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { ArtifactStorageError, failureForStatus } from "./ArtifactStore.ts";

/**
 * Only files and folders TREYAM itself creates. Google treats it as a non-sensitive scope, so it
 * needs no security assessment, and TREYAM never sees the rest of the user's Drive.
 */
export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const TIMEOUT = Duration.seconds(30);
// Refresh a little early so a token never expires between the check and the Drive call.
const REFRESH_MARGIN_MS = 60_000;

export interface GoogleOAuthClient {
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted<string>;
  readonly redirectUri: string;
}

export interface Pkce {
  readonly verifier: string;
  readonly challenge: string;
}

export const makePkce = (): Pkce => {
  const verifier = NodeCrypto.randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: NodeCrypto.createHash("sha256").update(verifier).digest("base64url"),
  };
};

/** Where to send the user to connect Drive. `prompt=consent` makes Google return a refresh token. */
export const authorizationUrl = (input: {
  readonly client: GoogleOAuthClient;
  readonly state: string;
  readonly codeChallenge: string;
  readonly loginHint?: string;
}): string => {
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: input.client.clientId,
    redirect_uri: input.client.redirectUri,
    response_type: "code",
    scope: DRIVE_FILE_SCOPE,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state: input.state,
    code_challenge: input.codeChallenge,
    code_challenge_method: "S256",
    ...(input.loginHint === undefined ? {} : { login_hint: input.loginHint }),
  }).toString();
  return url.toString();
};

const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  expires_in: Schema.Number,
  refresh_token: Schema.optionalKey(Schema.String),
  scope: Schema.optionalKey(Schema.String),
});
const decodeTokenResponse = Schema.decodeUnknownEffect(Schema.fromJsonString(TokenResponse));

export interface GoogleTokens {
  readonly accessToken: Redacted.Redacted<string>;
  /** Epoch milliseconds. */
  readonly expiresAt: number;
  /** Only on the first exchange; store it encrypted, it is what keeps the connection alive. */
  readonly refreshToken?: Redacted.Redacted<string>;
}

const fail = (
  operation: string,
  fields: Pick<ArtifactStorageError, "reason" | "status" | "detail"> & { cause?: unknown },
) => new ArtifactStorageError({ backend: "google_drive", operation, ...fields });

const postForm = Effect.fn("GoogleDriveOAuth.postForm")(function* (
  operation: string,
  url: string,
  form: Record<string, string>,
) {
  const httpClient = yield* HttpClient.HttpClient;
  const response = yield* httpClient
    .execute(HttpClientRequest.post(url).pipe(HttpClientRequest.bodyUrlParams(form)))
    .pipe(
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.timeout(TIMEOUT),
      Effect.mapError((cause) =>
        fail(operation, {
          reason: "failed",
          status: null,
          detail: "Could not reach Google.",
          cause,
        }),
      ),
    );
  const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
  if (response.status >= 200 && response.status < 300) return text;
  // `invalid_grant` means the user revoked access or the refresh token expired: reconnect.
  const invalidGrant = text.includes("invalid_grant");
  return yield* fail(operation, {
    reason: invalidGrant ? "unauthenticated" : failureForStatus(response.status),
    status: response.status,
    detail: invalidGrant
      ? "Google Drive access was revoked or expired. Connect Google Drive again."
      : `Google answered HTTP ${response.status}.`,
  });
});

const toTokens = Effect.fn("GoogleDriveOAuth.toTokens")(function* (
  operation: string,
  text: string,
) {
  const body = yield* decodeTokenResponse(text).pipe(
    Effect.mapError((cause) =>
      fail(operation, {
        reason: "failed",
        status: 200,
        detail: "Unexpected token response.",
        cause,
      }),
    ),
  );
  if (body.scope !== undefined && !body.scope.split(" ").includes(DRIVE_FILE_SCOPE)) {
    return yield* fail(operation, {
      reason: "forbidden",
      status: 200,
      detail: "Google Drive access was not granted. Allow it on Google's consent screen.",
    });
  }
  const now = yield* Clock.currentTimeMillis;
  return {
    accessToken: Redacted.make(body.access_token),
    expiresAt: now + body.expires_in * 1000,
    ...(body.refresh_token === undefined
      ? {}
      : { refreshToken: Redacted.make(body.refresh_token) }),
  } satisfies GoogleTokens;
});

export const exchangeCode = Effect.fn("GoogleDriveOAuth.exchangeCode")(function* (input: {
  readonly client: GoogleOAuthClient;
  readonly code: string;
  readonly codeVerifier: string;
}) {
  const text = yield* postForm("connect", TOKEN_URL, {
    grant_type: "authorization_code",
    code: input.code,
    code_verifier: input.codeVerifier,
    client_id: input.client.clientId,
    client_secret: Redacted.value(input.client.clientSecret),
    redirect_uri: input.client.redirectUri,
  });
  return yield* toTokens("connect", text);
});

export const refreshAccessToken = Effect.fn("GoogleDriveOAuth.refreshAccessToken")(
  function* (input: {
    readonly client: GoogleOAuthClient;
    readonly refreshToken: Redacted.Redacted<string>;
  }) {
    const text = yield* postForm("refresh", TOKEN_URL, {
      grant_type: "refresh_token",
      refresh_token: Redacted.value(input.refreshToken),
      client_id: input.client.clientId,
      client_secret: Redacted.value(input.client.clientSecret),
    });
    return yield* toTokens("refresh", text);
  },
);

/** Disconnect: Google drops the grant, so the stored refresh token stops working everywhere. */
export const revoke = Effect.fn("GoogleDriveOAuth.revoke")(function* (
  token: Redacted.Redacted<string>,
) {
  yield* postForm("disconnect", REVOKE_URL, { token: Redacted.value(token) }).pipe(
    // Already revoked (400 invalid_token) is the state we want.
    Effect.catchIf(
      (error) => error.status === 400,
      () => Effect.void,
    ),
  );
});

/** A cached access token for one connection, refreshed on demand and shared by concurrent calls. */
export const makeAccessTokenSource = Effect.fn("GoogleDriveOAuth.makeAccessTokenSource")(
  function* (input: {
    readonly client: GoogleOAuthClient;
    readonly refreshToken: Redacted.Redacted<string>;
  }) {
    const httpClient = yield* HttpClient.HttpClient;
    const cached = yield* SynchronizedRef.make<GoogleTokens | undefined>(undefined);
    return SynchronizedRef.modifyEffect(cached, (current) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        if (current !== undefined && current.expiresAt - REFRESH_MARGIN_MS > now) {
          return [current.accessToken, current] as const;
        }
        const next = yield* refreshAccessToken(input);
        return [next.accessToken, next] as const;
      }),
    ).pipe(Effect.provideService(HttpClient.HttpClient, httpClient));
  },
);
