/**
 * The Hub's HTTP routes for pairing, devices and bindings. Who is signed in comes from
 * `AccountSessions`, so the same routes run behind the account provider in production and a fake in
 * tests.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import {
  HubAccountAuth,
  HubAccountPrincipal,
  HubApi,
  HubAuthInvalidError,
  HubBadRequestError,
  HubDeviceKeyInUseError,
  HubDeviceOfflineError,
  HubNotFoundError,
  HubThreadRefusedError,
} from "@treyam/contracts/hub";

import { DeviceRegistry, type DeviceRegistryError, type DeviceRow } from "./DeviceRegistry.ts";
import { Gateway } from "./Gateway.ts";

export class AccountSessions extends Context.Service<
  AccountSessions,
  {
    /** The account a session token belongs to, or null when the token is not valid. */
    readonly accountFor: (token: string) => Effect.Effect<string | null>;
  }
>()("@treyam/hub/http/AccountSessions") {}

export const layerAccountAuth = Layer.effect(
  HubAccountAuth,
  Effect.gen(function* () {
    const sessions = yield* AccountSessions;
    return {
      bearer: Effect.fn("HubAccountAuth.bearer")(function* (httpEffect, { credential }) {
        const accountId = yield* sessions.accountFor(Redacted.value(credential));
        if (accountId === null) return yield* new HubAuthInvalidError();
        return yield* httpEffect.pipe(Effect.provideService(HubAccountPrincipal, { accountId }));
      }),
    };
  }),
);

const deviceOnWire = (device: DeviceRow) => ({
  id: device.id,
  name: device.name,
  os: device.os,
  publicKey: device.publicKey,
  harnesses: device.harnesses,
  createdAt: device.createdAt,
});

// Another account's device or project answers exactly like a missing one.
const isNotFound = (error: DeviceRegistryError) =>
  error.reason === "not_found" || error.reason === "forbidden";

const ownerChange = (error: DeviceRegistryError) =>
  isNotFound(error) ? Effect.fail(new HubNotFoundError()) : Effect.die(error);

const bindingChange = (error: DeviceRegistryError) =>
  error.reason === "invalid_binding"
    ? Effect.fail(new HubBadRequestError({ reason: "invalid_binding" }))
    : ownerChange(error);

const pairingFailure = (error: DeviceRegistryError) =>
  error.reason === "invalid_code"
    ? Effect.fail(new HubBadRequestError({ reason: "invalid_code" }))
    : error.reason === "key_in_use"
      ? Effect.fail(new HubDeviceKeyInUseError())
      : Effect.die(error);

const layerDevicesApi = HttpApiBuilder.group(
  HubApi,
  "devices",
  Effect.fnUntraced(function* (handlers) {
    const registry = yield* DeviceRegistry;
    const account = HubAccountPrincipal.useSync(({ accountId }) => accountId);
    return handlers
      .handle(
        "issuePairingCode",
        Effect.fn("hub.api.issuePairingCode")(function* () {
          return yield* registry.issuePairingCode(yield* account);
        }),
      )
      .handle(
        "listDevices",
        Effect.fn("hub.api.listDevices")(function* () {
          const devices = yield* registry.listDevices(yield* account);
          return {
            devices: devices.map(({ device, bindings }) => ({
              ...deviceOnWire(device),
              bindings,
            })),
          };
        }),
      )
      .handle(
        "revokeDevice",
        Effect.fn("hub.api.revokeDevice")(function* ({ params }) {
          yield* registry
            .revoke(yield* account, params.deviceId)
            .pipe(Effect.catchTags({ DeviceRegistryError: ownerChange }));
        }),
      )
      .handle(
        "putBinding",
        Effect.fn("hub.api.putBinding")(function* ({ params, payload }) {
          yield* registry
            .bind(yield* account, params.deviceId, payload)
            .pipe(Effect.catchTags({ DeviceRegistryError: bindingChange }));
        }),
      )
      .handle(
        "removeAccountBinding",
        Effect.fn("hub.api.removeAccountBinding")(function* ({ params }) {
          yield* registry
            .unbind(yield* account, params.deviceId, null)
            .pipe(Effect.catchTags({ DeviceRegistryError: ownerChange }));
        }),
      )
      .handle(
        "removeProjectBinding",
        Effect.fn("hub.api.removeProjectBinding")(function* ({ params }) {
          yield* registry
            .unbind(yield* account, params.deviceId, params.projectId)
            .pipe(Effect.catchTags({ DeviceRegistryError: ownerChange }));
        }),
      );
  }),
);

const layerThreadsApi = HttpApiBuilder.group(
  HubApi,
  "threads",
  Effect.fnUntraced(function* (handlers) {
    const registry = yield* DeviceRegistry;
    const gateway = yield* Gateway;
    return handlers.handle(
      "startThread",
      Effect.fn("hub.api.startThread")(function* ({ params, payload }) {
        const accountId = yield* HubAccountPrincipal.useSync((principal) => principal.accountId);
        const serving = yield* registry
          .devicesForProject(accountId, params.projectId)
          .pipe(Effect.catchTags({ DeviceRegistryError: ownerChange }));
        if (!serving.some(({ device }) => device.id === payload.deviceId)) {
          return yield* new HubNotFoundError();
        }
        const outcome = yield* gateway.startThread(payload.deviceId, {
          projectId: params.projectId,
          folder: payload.folder,
          prompt: payload.prompt,
          title: payload.title,
        });
        if (outcome.type === "offline") return yield* new HubDeviceOfflineError();
        if (outcome.type === "refused") {
          return yield* new HubThreadRefusedError({ reason: outcome.reason });
        }
        return { threadId: outcome.threadId };
      }),
    );
  }),
);

const layerPairingApi = HttpApiBuilder.group(
  HubApi,
  "pairing",
  Effect.fnUntraced(function* (handlers) {
    const registry = yield* DeviceRegistry;
    return handlers.handle(
      "pair",
      Effect.fn("hub.api.pair")(function* ({ payload }) {
        const device = yield* registry
          .pair(payload)
          .pipe(Effect.catchTags({ DeviceRegistryError: pairingFailure }));
        return deviceOnWire(device);
      }),
    );
  }),
);

/**
 * The Hub's routes; needs `DeviceRegistry`, `Gateway`, `AccountSessions` and the HTTP platform
 * services.
 */
export const layerRoutes = HttpApiBuilder.layer(HubApi).pipe(
  Layer.provide([layerDevicesApi, layerThreadsApi, layerPairingApi]),
  Layer.provide(layerAccountAuth),
);
