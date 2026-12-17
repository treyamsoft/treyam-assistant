/** The Node end of the Hub gateway; see `HUB_GATEWAY_PATH` in `@treyam/contracts/hub`. */
import {
  type HubDeviceBinding,
  HubGatewayHubMessage,
  HubGatewayNodeMessage,
  hubHandshakeMessage,
} from "@treyam/contracts/hub";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";

export type HubStartThread = Extract<HubGatewayHubMessage, { readonly type: "startThread" }>;
export type HubStartThreadAnswer =
  | { readonly type: "started"; readonly threadId: string }
  | { readonly type: "refused"; readonly reason: string };

const decodeHubMessage = Schema.decodeUnknownOption(Schema.fromJsonString(HubGatewayHubMessage));
const encodeNodeMessage = Schema.encodeSync(Schema.fromJsonString(HubGatewayNodeMessage));

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/**
 * One gateway connection: answers the Hub's challenge, then reports each bindings update. Ends
 * with `revoked` when the Hub revokes the device, and fails when the connection drops, so the
 * caller decides how to reconnect.
 */
export const runHubGatewaySession = Effect.fn("HubGateway.client")(function* (options: {
  /** The Hub's gateway URL, such as `wss://hub.treyam.in/v1/gateway`. */
  readonly url: string;
  readonly deviceId: string;
  /** Ed25519 signature with the device key. */
  readonly sign: (message: Uint8Array<ArrayBuffer>) => Effect.Effect<Uint8Array>;
  readonly onBindings: (bindings: ReadonlyArray<HubDeviceBinding>) => Effect.Effect<void>;
  /** Decides and starts a thread the Hub asked for; runs alongside the session. */
  readonly onStartThread: (request: HubStartThread) => Effect.Effect<HubStartThreadAnswer>;
}) {
  const socket = yield* Socket.makeWebSocket(options.url, { openTimeout: "10 seconds" });
  const writer = yield* socket.writer;
  const { pull } = yield* socket.reader;
  while (true) {
    for (const chunk of yield* pull) {
      const message = decodeHubMessage(
        typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
      );
      if (message._tag === "None") continue;
      switch (message.value.type) {
        case "challenge": {
          const signature = yield* options.sign(
            hubHandshakeMessage(options.deviceId, message.value.nonce),
          );
          yield* writer.write(
            encodeNodeMessage({
              type: "hello",
              deviceId: options.deviceId,
              signature: base64Url(signature),
            }),
          );
          break;
        }
        case "bindings":
          yield* options.onBindings(message.value.bindings);
          break;
        case "revoked":
          return "revoked" as const;
        case "startThread": {
          const request = message.value;
          yield* options.onStartThread(request).pipe(
            Effect.flatMap((answer) =>
              writer.write(
                encodeNodeMessage(
                  answer.type === "started"
                    ? {
                        type: "threadStarted",
                        requestId: request.requestId,
                        threadId: answer.threadId,
                      }
                    : {
                        type: "threadRefused",
                        requestId: request.requestId,
                        reason: answer.reason,
                      },
                ),
              ),
            ),
            Effect.ignore,
            Effect.forkScoped,
          );
          break;
        }
      }
    }
  }
});
