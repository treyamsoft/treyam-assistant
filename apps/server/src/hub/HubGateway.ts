/**
 * Keeps a paired machine connected to its TREYAM Hub and holds the bindings the Hub last sent.
 * Work the Hub sends is checked against these bindings here, on the machine, so a Hub that asks
 * for more than the user allowed is refused.
 */
import type { HubDeviceBinding } from "@treyam/contracts/hub";
import { runHubGatewaySession } from "@treyam/shared/hubGateway";
import { folderAllowed, type Permission, permits, projectAccess } from "@treyam/shared/hubBindings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Socket from "effect/socket/Socket";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { getOrCreateEnvironmentKeyPairFromSecretStore } from "../cloud/environmentKeys.ts";
import { readHubDevice } from "./HubDevice.ts";

const MAX_RECONNECT_DELAY_MS = 60_000;

export class HubGateway extends Context.Service<
  HubGateway,
  {
    /**
     * Whether the Hub may have this machine do `permission`-level work in `projectId`, inside
     * `folder` when one is named. False when the machine is not paired or not bound to the project.
     */
    readonly allows: (request: {
      readonly projectId: string;
      readonly permission: Permission;
      readonly folder?: string | undefined;
    }) => Effect.Effect<boolean>;
  }
>()("treyam/hub/HubGateway") {}

const pemBody = (pem: string) =>
  Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")), (char) =>
    char.charCodeAt(0),
  );

const gatewayUrl = (hubUrl: string) => {
  const url = new URL("/v1/gateway", hubUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
};

export const layer = Layer.effect(
  HubGateway,
  Effect.gen(function* () {
    const bindings = yield* Ref.make<ReadonlyArray<HubDeviceBinding>>([]);
    const paired = yield* readHubDevice.pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(paired)) {
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const keyPair = yield* getOrCreateEnvironmentKeyPairFromSecretStore(secrets).pipe(
        Effect.orDie,
      );
      const privateKey = yield* Effect.promise(() =>
        crypto.subtle.importKey("pkcs8", pemBody(keyPair.privateKey), { name: "Ed25519" }, false, [
          "sign",
        ]),
      );
      let delayMs = 1_000;
      const session = runHubGatewaySession({
        url: gatewayUrl(paired.value.hubUrl),
        deviceId: paired.value.deviceId,
        sign: (message) =>
          Effect.promise(
            async () =>
              new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, message)),
          ),
        onBindings: (next) =>
          Effect.sync(() => {
            delayMs = 1_000;
          }).pipe(
            Effect.andThen(Ref.set(bindings, next)),
            Effect.andThen(Effect.logInfo("Hub bindings updated", { bindings: next.length })),
          ),
      }).pipe(Effect.scoped, Effect.provide(Socket.layerWebSocketConstructorGlobal));
      yield* Effect.gen(function* () {
        while (true) {
          const result = yield* Effect.result(session);
          if (result._tag === "Success") {
            yield* Ref.set(bindings, []);
            return yield* Effect.logWarning(
              "The Hub revoked this machine; run `treyam hub forget` and pair it again to reconnect.",
            );
          }
          yield* Effect.sleep(delayMs);
          delayMs = Math.min(delayMs * 2, MAX_RECONNECT_DELAY_MS);
        }
      }).pipe(Effect.forkScoped);
    }

    return HubGateway.of({
      allows: Effect.fn("HubGateway.allows")(function* (request) {
        const access = projectAccess(yield* Ref.get(bindings), request.projectId);
        if (access === null || !permits(access.permission, request.permission)) return false;
        return request.folder === undefined || folderAllowed(access, request.folder);
      }),
    });
  }),
);
