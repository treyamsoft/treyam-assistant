/** This machine's pairing with a TREYAM Hub, kept in the server secret store. */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

export const HUB_DEVICE_SECRET = "hub-device";

const HubDeviceRecord = Schema.fromJsonString(
  Schema.Struct({ hubUrl: Schema.String, deviceId: Schema.String, name: Schema.String }),
);
export type HubDeviceRecord = typeof HubDeviceRecord.Type;

export const encodeHubDevice = Schema.encodeEffect(HubDeviceRecord);
const decodeHubDevice = Schema.decodeUnknownEffect(HubDeviceRecord);

export const readHubDevice = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const stored = yield* secrets.get(HUB_DEVICE_SECRET);
  if (Option.isNone(stored)) return Option.none<HubDeviceRecord>();
  return Option.some(yield* decodeHubDevice(new TextDecoder().decode(stored.value)));
});
