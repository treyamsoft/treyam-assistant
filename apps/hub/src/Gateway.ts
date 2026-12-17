/**
 * The Hub end of the gateway: a paired Node connects, proves it holds its device key, and is kept
 * up to date with its bindings until it disconnects or is revoked. Threads for a project are sent
 * down the same connection; the Node checks them against its bindings and answers.
 */
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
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
const START_THREAD_TIMEOUT = Duration.seconds(60);

const encodeHubMessage = Schema.encodeSync(Schema.fromJsonString(HubGatewayHubMessage));
const decodeNodeMessage = Schema.decodeUnknownOption(Schema.fromJsonString(HubGatewayNodeMessage));

const textOf = (chunk: Uint8Array | string) =>
  typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);

export type StartThreadOutcome =
  | { readonly type: "started"; readonly threadId: string }
  | { readonly type: "refused"; readonly reason: string }
  | { readonly type: "offline" };

interface LiveSession {
  readonly send: (message: HubGatewayHubMessage) => Effect.Effect<void, Socket.SocketError>;
  readonly pending: Map<string, Deferred.Deferred<StartThreadOutcome>>;
}

export class Gateway extends Context.Service<
  Gateway,
  {
    /** Asks the device's live connection to start a thread; `offline` when it has none. */
    readonly startThread: (
      deviceId: string,
      request: {
        readonly projectId: string;
        readonly folder: string;
        readonly prompt: string;
        readonly title?: string | undefined;
      },
    ) => Effect.Effect<StartThreadOutcome>;
    /** Runs one Node connection until it closes. */
    readonly serve: (socket: Socket.Socket) => Effect.Effect<void>;
  }
>()("@treyam/hub/Gateway") {}

const runSession = Effect.fn("HubGateway.session")(function* (
  socket: Socket.Socket,
  sessions: Map<string, LiveSession>,
) {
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
  if (hello._tag === "None" || hello.value.type !== "hello") return;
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

  const session: LiveSession = { send, pending: new Map() };
  // The newest connection of a device wins; an older one keeps running until it drops.
  yield* Effect.acquireRelease(
    Effect.sync(() => sessions.set(deviceId, session)),
    () =>
      Effect.gen(function* () {
        if (sessions.get(deviceId) === session) sessions.delete(deviceId);
        for (const waiting of session.pending.values()) {
          yield* Deferred.succeed(waiting, { type: "offline" });
        }
      }),
  );

  const subscription = yield* PubSub.subscribe(changes);
  const pushBindings = Effect.gen(function* () {
    while (true) {
      const current = yield* store.getDevice(deviceId);
      if (current === null || current.revokedAt !== null) return yield* send({ type: "revoked" });
      yield* send({ type: "bindings", bindings: yield* store.listBindings(deviceId) });
      while ((yield* PubSub.take(subscription)) !== deviceId) {}
    }
  });
  const readAnswers = Effect.gen(function* () {
    while (true) {
      for (const chunk of yield* pull) {
        const message = decodeNodeMessage(textOf(chunk));
        if (message._tag === "None" || message.value.type === "hello") continue;
        const waiting = session.pending.get(message.value.requestId);
        if (waiting === undefined) continue;
        yield* Deferred.succeed(
          waiting,
          message.value.type === "threadStarted"
            ? { type: "started", threadId: message.value.threadId }
            : { type: "refused", reason: message.value.reason },
        );
      }
    }
  });
  yield* Effect.raceFirst(pushBindings, readAnswers);
});

/** The gateway; needs `DeviceStore`, `DeviceChanges` and `SecureRandom`. */
export const layer = Layer.effect(
  Gateway,
  Effect.gen(function* () {
    const context = yield* Effect.context<
      DeviceStore | DeviceChanges | SecureRandom.SecureRandom
    >();
    const random = yield* SecureRandom.SecureRandom;
    // Live connections in this process; several Hub processes would route through a shared bus.
    const sessions = new Map<string, LiveSession>();
    return Gateway.of({
      serve: Effect.fn("Gateway.serve")((socket) =>
        runSession(socket, sessions).pipe(
          Effect.scoped,
          Effect.provideContext(context),
          Effect.ignoreCause,
        ),
      ),
      startThread: Effect.fn("HubGateway.startThread")(function* (deviceId, request) {
        const session = sessions.get(deviceId);
        if (session === undefined) return { type: "offline" } as const;
        const requestId = yield* random.uuidV4();
        const answer = yield* Deferred.make<StartThreadOutcome>();
        session.pending.set(requestId, answer);
        return yield* session.send({ type: "startThread", requestId, ...request }).pipe(
          Effect.andThen(Deferred.await(answer)),
          Effect.timeoutOrElse({
            duration: START_THREAD_TIMEOUT,
            orElse: () => Effect.succeed({ type: "offline" } as const),
          }),
          Effect.orElseSucceed(() => ({ type: "offline" }) as const),
          Effect.ensuring(Effect.sync(() => session.pending.delete(requestId))),
        );
      }),
    });
  }),
);

/** `GET /v1/gateway`; needs `Gateway`. */
export const layerRoute = Layer.unwrap(
  Effect.gen(function* () {
    const gateway = yield* Gateway;
    return HttpRouter.add(
      "GET",
      HUB_GATEWAY_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        yield* gateway.serve(yield* request.upgrade);
        return HttpServerResponse.empty();
      }),
    );
  }),
);
