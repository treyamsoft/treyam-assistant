import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { folderAllowed, permits, projectAccess } from "@treyam/shared/hubBindings";
import * as DeviceRegistry from "./DeviceRegistry.ts";
import { HubSql, migrate } from "./HubSql.ts";
import * as PgDeviceStore from "./PgDeviceStore.ts";
import * as PgliteHubSql from "./testkit/PgliteHubSql.ts";
import {
  encodeBase64Url,
  normalizePairingCode,
  PAIRING_CODE_TTL_MS,
  verifyHandshake,
  handshakeMessage,
} from "./pairing.ts";

const ids = {
  alice: "00000000-0000-4000-8000-00000000a11c",
  bob: "00000000-0000-4000-8000-000000000b0b",
  aliceProject1: "00000000-0000-4000-8000-0000000000a1",
  aliceProject2: "00000000-0000-4000-8000-0000000000a2",
  bobProject: "00000000-0000-4000-8000-0000000000b1",
};
const projects = new Map([
  [ids.aliceProject1, ids.alice],
  [ids.aliceProject2, ids.alice],
  [ids.bobProject, ids.bob],
]);
const memoryLayer = DeviceRegistry.layer.pipe(
  Layer.provide([
    DeviceRegistry.layerMemoryStore(projects),
    SecureRandom.layerWebCrypto,
    DeviceRegistry.layerDeviceChanges,
  ]),
);

const seedPostgres = Effect.gen(function* () {
  yield* migrate();
  const sql = yield* HubSql;
  for (const [id, name] of [
    [ids.alice, "alice"],
    [ids.bob, "bob"],
  ] as const) {
    yield* sql.query("INSERT INTO accounts (id, email, display_name) VALUES ($1, $2, $3)", [
      id,
      `${name}@example.com`,
      name,
    ]);
  }
  for (const [projectId, ownerId] of projects) {
    yield* sql.query("INSERT INTO projects (id, owner_id, name) VALUES ($1, $2, 'p')", [
      projectId,
      ownerId,
    ]);
  }
});
const postgresLayer = DeviceRegistry.layer.pipe(
  Layer.provide([
    PgDeviceStore.layer,
    SecureRandom.layerWebCrypto,
    DeviceRegistry.layerDeviceChanges,
  ]),
  Layer.provideMerge(Layer.effectDiscard(seedPostgres)),
  Layer.provide([PgliteHubSql.layer, NodeServices.layer]),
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

const scenario = Effect.gen(function* () {
  const registry = yield* DeviceRegistry.DeviceRegistry;
  const key = yield* generateKey;
  const request = (code: string) => ({
    code,
    name: "Build server",
    os: "linux" as const,
    publicKey: key.publicKey,
    harnesses: ["codex", "claude-code", "codex"],
  });

  const { code } = yield* registry.issuePairingCode(ids.alice);
  const device = yield* registry.pair(request(code.toLowerCase()));
  assert.strictEqual(device.ownerId, ids.alice);
  assert.deepStrictEqual(device.harnesses, ["codex", "claude-code"]);
  assert.strictEqual(yield* reasonOf(registry.pair(request(code))), "invalid_code");

  const second = yield* registry.issuePairingCode(ids.alice);
  assert.strictEqual(yield* reasonOf(registry.pair(request(second.code))), "key_in_use");
  const expired = yield* registry.issuePairingCode(ids.alice);
  yield* TestClock.adjust(PAIRING_CODE_TTL_MS);
  const other = yield* generateKey;
  assert.strictEqual(
    yield* reasonOf(registry.pair({ ...request(expired.code), publicKey: other.publicKey })),
    "invalid_code",
  );

  // Unbound, the device serves nothing.
  assert.isNull(yield* registry.accessFor(device.id, ids.aliceProject1));

  yield* registry.bind(ids.alice, device.id, {
    scope: "project",
    projectId: ids.aliceProject1,
    permission: "run",
    allowedFolders: [],
  });
  assert.strictEqual((yield* registry.accessFor(device.id, ids.aliceProject1))?.permission, "run");
  assert.isNull(yield* registry.accessFor(device.id, ids.aliceProject2));
  assert.deepStrictEqual(
    (yield* registry.devicesForProject(ids.alice, ids.aliceProject2)).map(
      (entry) => entry.device.id,
    ),
    [],
  );

  yield* registry.bind(ids.alice, device.id, {
    scope: "account",
    projectId: null,
    permission: "write",
    allowedFolders: [],
  });
  assert.strictEqual(
    (yield* registry.accessFor(device.id, ids.aliceProject2))?.permission,
    "write",
  );
  assert.strictEqual((yield* registry.accessFor(device.id, ids.aliceProject1))?.permission, "run");
  // An account binding never reaches another account's projects.
  assert.isNull(yield* registry.accessFor(device.id, ids.bobProject));

  assert.strictEqual(
    yield* reasonOf(
      registry.bind(ids.bob, device.id, {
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
      registry.bind(ids.alice, device.id, {
        scope: "project",
        projectId: ids.bobProject,
        permission: "full",
        allowedFolders: [],
      }),
    ),
    "forbidden",
  );
  assert.strictEqual(
    yield* reasonOf(
      registry.bind(ids.alice, device.id, {
        scope: "account",
        projectId: ids.aliceProject1,
        permission: "full",
        allowedFolders: [],
      }),
    ),
    "invalid_binding",
  );

  yield* registry.unbind(ids.alice, device.id, ids.aliceProject1);
  assert.strictEqual(
    (yield* registry.accessFor(device.id, ids.aliceProject1))?.permission,
    "write",
  );

  yield* registry.revoke(ids.alice, device.id);
  assert.isNull(yield* registry.accessFor(device.id, ids.aliceProject2));
  assert.deepStrictEqual(yield* registry.devicesForProject(ids.alice, ids.aliceProject2), []);
  assert.strictEqual(yield* reasonOf(registry.revoke(ids.alice, device.id)), "not_found");
});

for (const [name, layer] of [
  ["in memory", memoryLayer],
  ["on Postgres", postgresLayer],
] as const) {
  it.layer(layer)(`DeviceRegistry ${name}`, (it) => {
    it.effect(
      "pairs once per code, binds per project, and stops serving once revoked",
      () => scenario,
    );
  });
}
