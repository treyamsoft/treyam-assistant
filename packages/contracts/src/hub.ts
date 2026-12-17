/**
 * The Hub's HTTP API: an account issues pairing codes and manages its devices and their bindings;
 * a Node pairs itself with a code. Device ids and project ids are UUIDs.
 */
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpApiSecurity from "effect/http-api/HttpApiSecurity";
import * as OpenApi from "effect/http-api/OpenApi";

export const HUB_PERMISSION_LEVELS = ["read", "write", "run", "full"] as const;
export const HubPermission = Schema.Literals(HUB_PERMISSION_LEVELS);
export type HubPermission = typeof HubPermission.Type;

export const HubDeviceOs = Schema.Literals(["macos", "windows", "linux", "android", "ios"]);
export type HubDeviceOs = typeof HubDeviceOs.Type;

const Uuid = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
);

const AllowedFolders = Schema.Array(Schema.String.check(Schema.isMaxLength(1024))).check(
  Schema.isMaxLength(64),
);

/** Null projectId means the device serves every project of the account. */
export const HubDeviceBinding = Schema.Struct({
  scope: Schema.Literals(["account", "project"]),
  projectId: Schema.NullOr(Uuid),
  permission: HubPermission,
  /** Absolute folders the device may work in. Empty means any folder. */
  allowedFolders: AllowedFolders,
});
export type HubDeviceBinding = typeof HubDeviceBinding.Type;

export const HubPairingRequest = Schema.Struct({
  code: Schema.String.check(Schema.isMaxLength(32)),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  os: HubDeviceOs,
  /** The raw 32-byte Ed25519 public key, base64url without padding. */
  publicKey: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)),
  /** Harness ids the Node can run, such as `claude-code`, `codex` or `agy`. */
  harnesses: Schema.Array(Schema.String.check(Schema.isMaxLength(64))).check(
    Schema.isMaxLength(64),
  ),
});
export type HubPairingRequest = typeof HubPairingRequest.Type;

export const HubDevice = Schema.Struct({
  id: Uuid,
  name: Schema.String,
  os: HubDeviceOs,
  publicKey: Schema.String,
  harnesses: Schema.Array(Schema.String),
  createdAt: Schema.Number,
});
export type HubDevice = typeof HubDevice.Type;

export const HubDeviceWithBindings = Schema.Struct({
  ...HubDevice.fields,
  bindings: Schema.Array(HubDeviceBinding),
});

export const HubPairingCode = Schema.Struct({
  /** Shown once, such as `7KQ2-M9XD`; the Hub keeps only its hash. */
  code: Schema.String,
  expiresAt: Schema.Number,
});

export class HubAuthInvalidError extends Schema.TaggedError<HubAuthInvalidError>()(
  "HubAuthInvalidError",
  {},
  { httpApiStatus: 401 },
) {}

/** Also answers for another account's device or project, so ids do not leak across accounts. */
export class HubNotFoundError extends Schema.TaggedError<HubNotFoundError>()(
  "HubNotFoundError",
  {},
  { httpApiStatus: 404 },
) {}

export class HubBadRequestError extends Schema.TaggedError<HubBadRequestError>()(
  "HubBadRequestError",
  { reason: Schema.Literals(["invalid_code", "invalid_binding"]) },
  { httpApiStatus: 400 },
) {}

export class HubDeviceKeyInUseError extends Schema.TaggedError<HubDeviceKeyInUseError>()(
  "HubDeviceKeyInUseError",
  {},
  { httpApiStatus: 409 },
) {}

export class HubDeviceOfflineError extends Schema.TaggedError<HubDeviceOfflineError>()(
  "HubDeviceOfflineError",
  {},
  { httpApiStatus: 409 },
) {}

/** The machine said no: it is not bound for this, or it could not start the thread. */
export class HubThreadRefusedError extends Schema.TaggedError<HubThreadRefusedError>()(
  "HubThreadRefusedError",
  { reason: Schema.String },
  { httpApiStatus: 403 },
) {}

export const HubStartThreadRequest = Schema.Struct({
  deviceId: Uuid,
  /** Absolute folder on the machine; it must be a TREYAM project there. */
  folder: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024)),
  prompt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100_000)),
  title: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
});
export type HubStartThreadRequest = typeof HubStartThreadRequest.Type;

export class HubAccountPrincipal extends Context.Service<
  HubAccountPrincipal,
  { readonly accountId: string }
>()("@treyam/contracts/hub/HubAccountPrincipal") {}

export class HubAccountAuth extends HttpApiMiddleware.Service<
  HubAccountAuth,
  { provides: HubAccountPrincipal }
>()("HubAccountAuth", {
  error: HubAuthInvalidError,
  security: {
    bearer: HttpApiSecurity.http({ scheme: "bearer" }).pipe(
      HttpApiSecurity.annotate(OpenApi.Description, "Session token of the signed-in account."),
    ),
  },
}) {}

const DeviceParams = Schema.Struct({ deviceId: Uuid });
const ProjectBindingParams = Schema.Struct({ deviceId: Uuid, projectId: Uuid });
const NoContent = HttpApiSchema.NoContent;

const HubDevicesGroup = HttpApiGroup.make("devices")
  .add(
    HttpApiEndpoint.post("issuePairingCode", "/v1/pairing-codes", {
      success: HubPairingCode,
    }).annotate(OpenApi.Summary, "Issue a one-time code for pairing a device"),
    HttpApiEndpoint.get("listDevices", "/v1/devices", {
      success: Schema.Struct({ devices: Schema.Array(HubDeviceWithBindings) }),
    }).annotate(OpenApi.Summary, "List the account's devices and their bindings"),
    HttpApiEndpoint.delete("revokeDevice", "/v1/devices/:deviceId", {
      params: DeviceParams,
      success: NoContent,
      error: HubNotFoundError,
    }).annotate(OpenApi.Summary, "Revoke a device"),
    HttpApiEndpoint.put("putBinding", "/v1/devices/:deviceId/bindings", {
      params: DeviceParams,
      payload: HubDeviceBinding,
      success: NoContent,
      error: [HubNotFoundError, HubBadRequestError],
    }).annotate(OpenApi.Summary, "Bind a device to the account or to one project"),
    HttpApiEndpoint.delete("removeAccountBinding", "/v1/devices/:deviceId/bindings/account", {
      params: DeviceParams,
      success: NoContent,
      error: HubNotFoundError,
    }).annotate(OpenApi.Summary, "Stop a device serving every project"),
    HttpApiEndpoint.delete(
      "removeProjectBinding",
      "/v1/devices/:deviceId/bindings/projects/:projectId",
      {
        params: ProjectBindingParams,
        success: NoContent,
        error: HubNotFoundError,
      },
    ).annotate(OpenApi.Summary, "Remove a device's binding to one project"),
  )
  .middleware(HubAccountAuth);

const HubThreadsGroup = HttpApiGroup.make("threads")
  .add(
    HttpApiEndpoint.post("startThread", "/v1/projects/:projectId/threads", {
      params: Schema.Struct({ projectId: Uuid }),
      payload: HubStartThreadRequest,
      success: Schema.Struct({ threadId: Schema.String }),
      error: [HubNotFoundError, HubDeviceOfflineError, HubThreadRefusedError],
    }).annotate(OpenApi.Summary, "Start a thread for a project on one of its machines"),
  )
  .middleware(HubAccountAuth);

const HubPairingGroup = HttpApiGroup.make("pairing").add(
  HttpApiEndpoint.post("pair", "/v1/devices/pair", {
    payload: HubPairingRequest,
    success: HubDevice,
    error: [HubBadRequestError, HubDeviceKeyInUseError],
  }).annotate(OpenApi.Summary, "Pair a Node with the account that issued the code"),
);

export class HubApi extends HttpApi.make("hub").add(
  HubDevicesGroup,
  HubThreadsGroup,
  HubPairingGroup,
) {}

/**
 * The gateway a paired Node keeps open to the Hub. The Hub sends a challenge; the Node answers with
 * its device id and an Ed25519 signature over the handshake; the Hub then sends the device's
 * bindings, again whenever they change, and `revoked` once the device is revoked.
 */
export const HUB_GATEWAY_PATH = "/v1/gateway";

export const HubGatewayHubMessage = Schema.Union([
  Schema.Struct({ type: Schema.Literal("challenge"), nonce: Schema.String }),
  Schema.Struct({ type: Schema.Literal("bindings"), bindings: Schema.Array(HubDeviceBinding) }),
  Schema.Struct({ type: Schema.Literal("revoked") }),
  Schema.Struct({
    type: Schema.Literal("startThread"),
    requestId: Schema.String,
    projectId: Schema.String,
    folder: Schema.String,
    prompt: Schema.String,
    title: Schema.optional(Schema.String),
  }),
]);
export type HubGatewayHubMessage = typeof HubGatewayHubMessage.Type;

export const HubGatewayNodeMessage = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("hello"),
    deviceId: Schema.String.check(Schema.isMaxLength(64)),
    /** base64url Ed25519 signature over `treyam-hub-handshake\n{deviceId}\n{nonce}`. */
    signature: Schema.String.check(Schema.isMaxLength(128)),
  }),
  Schema.Struct({
    type: Schema.Literal("threadStarted"),
    requestId: Schema.String,
    threadId: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("threadRefused"),
    requestId: Schema.String,
    reason: Schema.String.check(Schema.isMaxLength(500)),
  }),
]);
export type HubGatewayNodeMessage = typeof HubGatewayNodeMessage.Type;

export function hubHandshakeMessage(deviceId: string, nonce: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`treyam-hub-handshake\n${deviceId}\n${nonce}`);
}
