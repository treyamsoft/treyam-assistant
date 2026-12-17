/**
 * The Hub end of the gateway: a paired Node connects, proves it holds its device key, and is kept
 * up to date with its bindings until it disconnects or is revoked.
 */
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Socket from "effect/socket/Socket";
import {
  HUB_GATEWAY_PATH,
  HubGatewayHubMessage,
  HubGatewayNodeMessage,
} from "@treyam/contracts/hub";

import { DeviceChanges, DeviceStore } from "./DeviceRegistry.ts";
import { encodeBase64Url, verifyHandshake } from "./pairing.ts";

const HELLO_TIMEOUT = Duration.seconds(10);

const encodeHubMessage = Schema.encodeSync(Schema.fromJsonString(HubGatewayHubMessage));
const decodeNodeMessage = Schema.decodeUnknownOption(Schema.fromJsonString(HubGatewayNodeMessage));

const textOf = (chunk: Uint8Array | string) =>
  typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);

const runSession = Effect.fn("HubGateway.session")(function* (socket: Socket.Socket) {
  const store = yield* DeviceStore;
  const changes = yield* DeviceChanges;
  const random = yield* SecureRandom.SecureRandom;
  const writer = yield* socket.writer;
  const { pull } = yield* socket.reader;
  const send = (message: HubGatewayHubMessage) => writer.write(encodeHubMessage(message));

  const nonce = encodeBase64Url(yield* random.randomBytes(32));
  yield* send({ type: "challenge", nonce });
  const [first] = yield* pull.pipe(Effect.timeout(HELLO_TIMEOUT));
  const hello = decodeNodeMessage(textOf(first));
  if (hello._tag === "None") return;
  const { deviceId, signature } = hello.value;
  const device = yield* store.getDevice(deviceId);
  if (device === null || device.revokedAt !== null) return yield* send({ type: "revoked" });
  const proven = yield* verifyHandshake({
    publicKey: device.publicKey,
    deviceId,
    nonce,
    signature,
  }).pipe(Effect.orElseSucceed(() => false));
  if (!proven) return;

  const subscription = yield* PubSub.subscribe(changes);
  const pushBindings = Effect.gen(function* () {
    while (true) {
      const current = yield* store.getDevice(deviceId);
      if (current === null || current.revokedAt !== null) return yield* send({ type: "revoked" });
      yield* send({ type: "bindings", bindings: yield* store.listBindings(deviceId) });
      while ((yield* PubSub.take(subscription)) !== deviceId) {}
    }
  });
  // The Node sends nothing after hello; reading only notices when it goes away.
  const untilClosed = Effect.forever(pull);
  yield* Effect.raceFirst(pushBindings, untilClosed);
});

/** `GET /v1/gateway`; needs `DeviceStore`, `DeviceChanges` and `SecureRandom`. */
export const layerRoute = Layer.unwrap(
  Effect.gen(function* () {
    const context = yield* Effect.context<
      DeviceStore | DeviceChanges | SecureRandom.SecureRandom
    >();
    return HttpRouter.add(
      "GET",
      HUB_GATEWAY_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const socket = yield* request.upgrade;
        yield* runSession(socket).pipe(
          Effect.scoped,
          Effect.provideContext(context),
          Effect.ignoreCause,
        );
        return HttpServerResponse.empty();
      }),
    );
  }),
);
