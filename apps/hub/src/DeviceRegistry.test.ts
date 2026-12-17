import { assert, describe, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { folderAllowed, permits, projectAccess } from "./bindings.ts";
import * as DeviceRegistry from "./DeviceRegistry.ts";
import {
  encodeBase64Url,
  normalizePairingCode,
  PAIRING_CODE_TTL_MS,
  verifyHandshake,
  handshakeMessage,
} from "./pairing.ts";

const projects = new Map([
  ["p-alice-1", "alice"],
  ["p-alice-2", "alice"],
  ["p-bob", "bob"],
]);
const registryLayer = DeviceRegistry.layer.pipe(
  Layer.provide([DeviceRegistry.layerMemoryStore(projects), SecureRandom.layerWebCrypto]),
);

const generateKey = Effect.promise(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { privateKey: pair.privateKey, publicKey: encodeBase64Url(raw) };
});

const reasonOf = <A>(effect: Effect.Effect<A, DeviceRegistry.DeviceRegistryError>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.reason),
  );

describe("bindings", () => {
  it("lets a project binding override the account binding, and folders confine paths", () => {
    const bindings = [
      { scope: "account", projectId: null, permission: "run", allowedFolders: [] },
      { scope: "project", projectId: "p1", permission: "read", allowedFolders: ["/srv/app"] },
    ] as const;
    assert.deepStrictEqual(projectAccess(bindings, "p2"), {
      permission: "run",
      allowedFolders: [],
    });
    const p1 = projectAccess(bindings, "p1")!;
    assert.strictEqual(p1.permission, "read");
    assert.isNull(projectAccess([bindings[1]], "p2"));

    assert.isTrue(permits("full", "run"));
    assert.isFalse(permits("write", "run"));

    assert.isTrue(folderAllowed(p1, "/srv/app"));
    assert.isTrue(folderAllowed(p1, "/srv/app/src/x.ts"));
    assert.isFalse(folderAllowed(p1, "/srv/application"));
    assert.isFalse(folderAllowed(p1, "/srv/app/../secrets"));
    assert.isFalse(folderAllowed(p1, "srv/app"));
    const windows = { permission: "write", allowedFolders: ["C:\\Work\\App"] } as const;
    assert.isTrue(folderAllowed(windows, "c:/work/app/readme.md"));
    assert.isFalse(folderAllowed(windows, "D:\\Work\\App"));
  });
});

describe("pairing", () => {
  it.effect("reads back codes typed loosely, and verifies only the device's own handshake", () =>
    Effect.gen(function* () {
      assert.strictEqual(normalizePairingCode("7kq2 m9xd"), "7KQ2M9XD");
      assert.strictEqual(normalizePairingCode("ilo0-abcd"), "1100ABCD");
      assert.isNull(normalizePairingCode("7KQ2-M9X"));
      assert.isNull(normalizePairingCode("7KQ2-M9XU"));

      const key = yield* generateKey;
      const sign = (deviceId: string, nonce: string) =>
        Effect.promise(async () =>
          encodeBase64Url(
            new Uint8Array(
              await crypto.subtle.sign(
                { name: "Ed25519" },
                key.privateKey,
                handshakeMessage(deviceId, nonce),
              ),
            ),
          ),
        );
      const signature = yield* sign("d1", "n1");
      const check = (deviceId: string, nonce: string, sig = signature) =>
        verifyHandshake({ publicKey: key.publicKey, deviceId, nonce, signature: sig });
      assert.isTrue(yield* check("d1", "n1"));
      assert.isFalse(yield* check("d1", "n2"));
      assert.isFalse(yield* check("d2", "n1"));
      assert.isFalse(yield* check("d1", "n1", "not-a-signature"));
    }),
  );
});

it.layer(registryLayer)("DeviceRegistry", (it) => {
  it.effect("pairs once per code, binds per project, and stops serving once revoked", () =>
    Effect.gen(function* () {
      const registry = yield* DeviceRegistry.DeviceRegistry;
      const key = yield* generateKey;
      const request = (code: string) => ({
        code,
        name: "Build server",
        os: "linux" as const,
        publicKey: key.publicKey,
        harnesses: ["codex", "claude-code", "codex"],
      });

      const { code } = yield* registry.issuePairingCode("alice");
      const device = yield* registry.pair(request(code.toLowerCase()));
      assert.strictEqual(device.ownerId, "alice");
      assert.deepStrictEqual(device.harnesses, ["codex", "claude-code"]);
      assert.strictEqual(yield* reasonOf(registry.pair(request(code))), "invalid_code");

      const second = yield* registry.issuePairingCode("alice");
      assert.strictEqual(yield* reasonOf(registry.pair(request(second.code))), "key_in_use");
      const expired = yield* registry.issuePairingCode("alice");
      yield* TestClock.adjust(PAIRING_CODE_TTL_MS);
      const other = yield* generateKey;
      assert.strictEqual(
        yield* reasonOf(registry.pair({ ...request(expired.code), publicKey: other.publicKey })),
        "invalid_code",
      );

      // Unbound, the device serves nothing.
      assert.isNull(yield* registry.accessFor(device.id, "p-alice-1"));

      yield* registry.bind("alice", device.id, {
        scope: "project",
        projectId: "p-alice-1",
        permission: "run",
        allowedFolders: [],
      });
      assert.strictEqual((yield* registry.accessFor(device.id, "p-alice-1"))?.permission, "run");
      assert.isNull(yield* registry.accessFor(device.id, "p-alice-2"));
      assert.deepStrictEqual(
        (yield* registry.devicesForProject("alice", "p-alice-2")).map((entry) => entry.device.id),
        [],
      );

      yield* registry.bind("alice", device.id, {
        scope: "account",
        projectId: null,
        permission: "write",
        allowedFolders: [],
      });
      assert.strictEqual((yield* registry.accessFor(device.id, "p-alice-2"))?.permission, "write");
      assert.strictEqual((yield* registry.accessFor(device.id, "p-alice-1"))?.permission, "run");
      // An account binding never reaches another account's projects.
      assert.isNull(yield* registry.accessFor(device.id, "p-bob"));

      assert.strictEqual(
        yield* reasonOf(
          registry.bind("bob", device.id, {
            scope: "account",
            projectId: null,
            permission: "full",
            allowedFolders: [],
          }),
        ),
        "forbidden",
      );
      assert.strictEqual(
        yield* reasonOf(
          registry.bind("alice", device.id, {
            scope: "project",
            projectId: "p-bob",
            permission: "full",
            allowedFolders: [],
          }),
        ),
        "forbidden",
      );
      assert.strictEqual(
        yield* reasonOf(
          registry.bind("alice", device.id, {
            scope: "account",
            projectId: "p-alice-1",
            permission: "full",
            allowedFolders: [],
          }),
        ),
        "invalid_binding",
      );

      yield* registry.unbind("alice", device.id, "p-alice-1");
      assert.strictEqual((yield* registry.accessFor(device.id, "p-alice-1"))?.permission, "write");

      yield* registry.revoke("alice", device.id);
      assert.isNull(yield* registry.accessFor(device.id, "p-alice-2"));
      assert.deepStrictEqual(yield* registry.devicesForProject("alice", "p-alice-2"), []);
      assert.strictEqual(yield* reasonOf(registry.revoke("alice", device.id)), "not_found");
    }),
  );
});
