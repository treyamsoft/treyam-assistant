import * as NodeOS from "node:os";

import {
  type HubDeviceOs,
  HubDevice,
  HubBadRequestError,
  type HubPairingRequest,
} from "@treyam/contracts/hub";
import * as HostProcess from "@treyam/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag } from "effect/cli";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { getOrCreateEnvironmentKeyPairFromSecretStore } from "../cloud/environmentKeys.ts";
import { projectLocationFlags } from "./config.ts";
import { runCloudCommand } from "./connect.ts";

const HUB_DEVICE_SECRET = "hub-device";

const HubDeviceRecord = Schema.fromJsonString(
  Schema.Struct({ hubUrl: Schema.String, deviceId: Schema.String, name: Schema.String }),
);
const encodeRecord = Schema.encodeEffect(HubDeviceRecord);
const decodeRecord = Schema.decodeUnknownEffect(HubDeviceRecord);

export class HubPairingError extends Schema.TaggedError<HubPairingError>()("HubPairingError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

/** The raw 32-byte Ed25519 key at the end of an SPKI PEM, base64url without padding. */
const rawPublicKey = (spkiPem: string) =>
  Buffer.from(
    Buffer.from(spkiPem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""), "base64").subarray(
      -32,
    ),
  ).toString("base64url");

const hubOs = (platform: NodeJS.Platform): HubDeviceOs =>
  platform === "darwin" ? "macos" : platform === "win32" ? "windows" : "linux";

const readRecord = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const stored = yield* secrets.get(HUB_DEVICE_SECRET);
  if (Option.isNone(stored)) return Option.none();
  return Option.some(yield* decodeRecord(new TextDecoder().decode(stored.value)));
});

const pairCommand = Command.make("pair", {
  ...projectLocationFlags,
  code: Argument.String("code").pipe(
    Argument.withDescription("The pairing code from the app, such as `7KQ2-M9XD`."),
  ),
  url: Flag.String("url").pipe(
    Flag.withDescription("The Hub's address, such as https://hub.treyam.in."),
  ),
}).pipe(
  Command.withDescription("Pair this machine with your account on a TREYAM Hub."),
  Command.withHandler((flags) =>
    runCloudCommand(
      flags,
      Effect.gen(function* () {
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const hubUrl = new URL(flags.url).origin;
        const keyPair = yield* getOrCreateEnvironmentKeyPairFromSecretStore(secrets);
        const request: HubPairingRequest = {
          code: flags.code,
          name: NodeOS.hostname().slice(0, 100) || "TREYAM device",
          os: hubOs(yield* HostProcess.Platform),
          publicKey: rawPublicKey(keyPair.publicKey),
          harnesses: [],
        };
        const response = yield* HttpClientRequest.post(`${hubUrl}/v1/devices/pair`).pipe(
          HttpClientRequest.bodyJsonUnsafe(request),
          HttpClient.execute,
        );
        if (response.status === 400) {
          const body = yield* HttpClientResponse.schemaBodyJson(HubBadRequestError)(response).pipe(
            Effect.option,
          );
          if (Option.isSome(body) && body.value.reason === "invalid_code") {
            return yield* new HubPairingError({
              detail:
                "That pairing code is wrong, already used or expired. Ask the app for a new one.",
            });
          }
        }
        if (response.status === 409) {
          return yield* new HubPairingError({
            detail:
              "This machine is already paired with a Hub account. Revoke it in the app first.",
          });
        }
        const device = yield* HttpClientResponse.filterStatusOk(response).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(HubDevice)),
        );
        const record = yield* encodeRecord({ hubUrl, deviceId: device.id, name: device.name });
        yield* secrets.set(HUB_DEVICE_SECRET, new TextEncoder().encode(record));
        yield* Console.log(
          `✓ Paired as ${device.name}\n\nNext\n  Bind it to your account or to a project in the app. Until then it serves nothing.`,
        );
      }),
    ),
  ),
);

const statusCommand = Command.make("status", { ...projectLocationFlags }).pipe(
  Command.withDescription("Show which Hub this machine is paired with."),
  Command.withHandler((flags) =>
    runCloudCommand(
      flags,
      Effect.gen(function* () {
        const record = yield* readRecord;
        yield* Console.log(
          Option.match(record, {
            onNone: () => "Not paired with a Hub.",
            onSome: (value) => `Paired with ${value.hubUrl} as ${value.name} (${value.deviceId}).`,
          }),
        );
      }),
    ),
  ),
);

const forgetCommand = Command.make("forget", { ...projectLocationFlags }).pipe(
  Command.withDescription(
    "Forget the Hub pairing on this machine. Revoke the device in the app too.",
  ),
  Command.withHandler((flags) =>
    runCloudCommand(
      flags,
      Effect.gen(function* () {
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        yield* secrets.remove(HUB_DEVICE_SECRET);
        yield* Console.log("✓ Forgot the Hub pairing. Revoke this device in the app as well.");
      }),
    ),
  ),
);

export const hubCommand = Command.make("hub").pipe(
  Command.withDescription("Pair this machine with a TREYAM Hub account."),
  Command.withSubcommands([pairCommand, statusCommand, forgetCommand]),
);
