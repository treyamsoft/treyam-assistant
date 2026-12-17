import { assert, it } from "@effect/vitest";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { runHubGatewaySession } from "@treyam/shared/hubGateway";
import type { HubDeviceBinding } from "@treyam/contracts/hub";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import { HttpRouter, HttpServer } from "effect/http";
import * as Socket from "effect/socket/Socket";

import * as DeviceRegistry from "./DeviceRegistry.ts";
import * as Gateway from "./Gateway.ts";
import { encodeBase64Url } from "./pairing.ts";

const alice = "00000000-0000-4000-8000-00000000a11c";

const layer = HttpRouter.serve(Gateway.layerRoute, {
  disableListenLog: true,
  disableLogger: true,
}).pipe(
  Layer.provideMerge(Layer.merge(DeviceRegistry.layer, Gateway.layer)),
  Layer.provideMerge(DeviceRegistry.layerMemoryStore(new Map())),
  Layer.provideMerge(DeviceRegistry.layerDeviceChanges),
  Layer.provideMerge(SecureRandom.layerWebCrypto),
  Layer.provideMerge(NodeHttpServer.layerTest),
  Layer.provideMerge(Socket.layerWebSocketConstructorGlobal),
);

const generateKey = Effect.promise(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return {
    publicKey: encodeBase64Url(raw),
    sign: (message: Uint8Array<ArrayBuffer>) =>
      Effect.promise(
        async () =>
          new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, message)),
      ),
  };
});

it.layer(layer)("Hub gateway", (it) => {
  it.effect("proves the device key, pushes binding changes, and ends on revoke", () =>
    Effect.gen(function* () {
      const registry = yield* DeviceRegistry.DeviceRegistry;
      const address = (yield* HttpServer.HttpServer).address;
      if (address._tag === "UnixPathAddress") return yield* Effect.die("expected a TCP address");
      const url = `ws://127.0.0.1:${address.port}/v1/gateway`;

      const key = yield* generateKey;
      const { code } = yield* registry.issuePairingCode(alice);
      const device = yield* registry.pair({
        code,
        name: "VPS",
        os: "linux",
        publicKey: key.publicKey,
        harnesses: [],
      });

      const impostor = yield* generateKey;
      const refused = yield* runHubGatewaySession({
        url,
        deviceId: device.id,
        sign: impostor.sign,
        onBindings: () => Effect.die("an impostor got bindings"),
        onStartThread: () => Effect.die("an impostor got a thread"),
      }).pipe(Effect.scoped, Effect.exit);
      assert.isTrue(refused._tag === "Failure");

      const updates = yield* Queue.unbounded<ReadonlyArray<HubDeviceBinding>>();
      const session = yield* runHubGatewaySession({
        url,
        deviceId: device.id,
        sign: key.sign,
        onBindings: (bindings) => Queue.offer(updates, bindings).pipe(Effect.asVoid),
        onStartThread: (request) =>
          Effect.succeed(
            request.folder === "/srv/app"
              ? { type: "started", threadId: `thread-for-${request.prompt}` }
              : { type: "refused", reason: "not_bound" },
          ),
      }).pipe(Effect.scoped, Effect.forkChild);

      assert.deepStrictEqual(yield* Queue.take(updates), []);
      const binding = {
        scope: "account",
        projectId: null,
        permission: "run",
        allowedFolders: ["/srv"],
      } as const;
      yield* registry.bind(alice, device.id, binding);
      assert.deepStrictEqual(yield* Queue.take(updates), [binding]);

      const gateway = yield* Gateway.Gateway;
      const request = { projectId: "p", folder: "/srv/app", prompt: "fix" };
      assert.deepStrictEqual(yield* gateway.startThread(device.id, request), {
        type: "started",
        threadId: "thread-for-fix",
      });
      assert.deepStrictEqual(
        yield* gateway.startThread(device.id, { ...request, folder: "/etc" }),
        { type: "refused", reason: "not_bound" },
      );
      assert.deepStrictEqual(yield* gateway.startThread("someone-else", request), {
        type: "offline",
      });

      yield* registry.revoke(alice, device.id);
      assert.strictEqual(yield* Fiber.join(session), "revoked");
    }),
  );
});
