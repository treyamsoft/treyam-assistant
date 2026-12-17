/**
 * Devices and their bindings: pairing a Node to an account, binding it to the whole account or to
 * single projects, revoking it, and answering what a device may do in a project. Every call that
 * changes a device names the account acting, and only the device's owner may change it.
 */
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { type DeviceBinding, type ProjectAccess, projectAccess } from "@treyam/shared/hubBindings";
import {
  type DeviceOs,
  hashPairingCode,
  newPairingCode,
  normalizePairingCode,
  PAIRING_CODE_TTL_MS,
  type PairingRequest,
} from "./pairing.ts";

export class DeviceRegistryError extends Schema.TaggedError<DeviceRegistryError>()(
  "DeviceRegistryError",
  {
    reason: Schema.Literals([
      "invalid_code",
      "key_in_use",
      "not_found",
      "forbidden",
      "invalid_binding",
    ]),
  },
) {}

export interface DeviceRow {
  readonly id: string;
  readonly ownerId: string;
  readonly name: string;
  readonly os: DeviceOs;
  readonly publicKey: string;
  readonly harnesses: ReadonlyArray<string>;
  readonly revokedAt: number | null;
  readonly createdAt: number;
}

/** Storage the registry needs. Each method is atomic on its own. */
export interface DeviceStoreShape {
  readonly insertPairingCode: (row: {
    readonly accountId: string;
    readonly codeHash: string;
    readonly expiresAt: number;
  }) => Effect.Effect<void>;
  /** Marks the code used and returns its account, or null when unknown, used or expired. */
  readonly takePairingCode: (codeHash: string, now: number) => Effect.Effect<string | null>;
  /** False when another device already has this public key. */
  readonly insertDevice: (row: DeviceRow) => Effect.Effect<boolean>;
  readonly getDevice: (id: string) => Effect.Effect<DeviceRow | null>;
  readonly listDevices: (ownerId: string) => Effect.Effect<ReadonlyArray<DeviceRow>>;
  readonly revokeDevice: (id: string, now: number) => Effect.Effect<void>;
  /** The project's owner, or null when there is no such project. */
  readonly projectOwner: (projectId: string) => Effect.Effect<string | null>;
  /** Replaces the device's binding of the same scope and project. */
  readonly putBinding: (deviceId: string, binding: DeviceBinding) => Effect.Effect<void>;
  readonly removeBinding: (deviceId: string, projectId: string | null) => Effect.Effect<void>;
  readonly listBindings: (deviceId: string) => Effect.Effect<ReadonlyArray<DeviceBinding>>;
}

export class DeviceStore extends Context.Service<DeviceStore, DeviceStoreShape>()(
  "@treyam/hub/DeviceRegistry/DeviceStore",
) {}

/**
 * Ids of devices whose bindings changed or that were revoked, for the gateway to push. In-process
 * only: a Hub running several processes needs Postgres LISTEN/NOTIFY behind this.
 */
export class DeviceChanges extends Context.Service<DeviceChanges, PubSub.PubSub<string>>()(
  "@treyam/hub/DeviceRegistry/DeviceChanges",
) {}

export const layerDeviceChanges = Layer.effect(DeviceChanges, PubSub.unbounded<string>());

export interface DeviceWithBindings {
  readonly device: DeviceRow;
  readonly bindings: ReadonlyArray<DeviceBinding>;
}

export interface DeviceWithAccess {
  readonly device: DeviceRow;
  readonly access: ProjectAccess;
}

export class DeviceRegistry extends Context.Service<
  DeviceRegistry,
  {
    readonly issuePairingCode: (
      accountId: string,
    ) => Effect.Effect<{ readonly code: string; readonly expiresAt: number }, never>;
    readonly pair: (request: PairingRequest) => Effect.Effect<DeviceRow, DeviceRegistryError>;
    readonly bind: (
      accountId: string,
      deviceId: string,
      binding: DeviceBinding,
    ) => Effect.Effect<void, DeviceRegistryError>;
    readonly unbind: (
      accountId: string,
      deviceId: string,
      projectId: string | null,
    ) => Effect.Effect<void, DeviceRegistryError>;
    readonly revoke: (
      accountId: string,
      deviceId: string,
    ) => Effect.Effect<void, DeviceRegistryError>;
    /** The account's live devices, each with its bindings. */
    readonly listDevices: (accountId: string) => Effect.Effect<ReadonlyArray<DeviceWithBindings>>;
    /** What the device may do in the project; null once revoked or when it does not serve it. */
    readonly accessFor: (
      deviceId: string,
      projectId: string,
    ) => Effect.Effect<ProjectAccess | null>;
    /** The owner's live devices that serve the project, for picking where a thread runs. */
    readonly devicesForProject: (
      accountId: string,
      projectId: string,
    ) => Effect.Effect<ReadonlyArray<DeviceWithAccess>, DeviceRegistryError>;
  }
>()("@treyam/hub/DeviceRegistry") {}

const fail = (reason: DeviceRegistryError["reason"]) =>
  Effect.fail(new DeviceRegistryError({ reason }));

export const layer = Layer.effect(
  DeviceRegistry,
  Effect.gen(function* () {
    const store = yield* DeviceStore;
    const random = yield* SecureRandom.SecureRandom;
    const changes = yield* DeviceChanges;
    const changed = (deviceId: string) => PubSub.publish(changes, deviceId);

    const ownedDevice = Effect.fn("DeviceRegistry.ownedDevice")(function* (
      accountId: string,
      deviceId: string,
    ) {
      const device = yield* store.getDevice(deviceId);
      if (device === null || device.revokedAt !== null) return yield* fail("not_found");
      if (device.ownerId !== accountId) return yield* fail("forbidden");
      return device;
    });

    const ownedProject = Effect.fn("DeviceRegistry.ownedProject")(function* (
      accountId: string,
      projectId: string,
    ) {
      const owner = yield* store.projectOwner(projectId);
      if (owner === null) return yield* fail("not_found");
      if (owner !== accountId) return yield* fail("forbidden");
    });

    return DeviceRegistry.of({
      issuePairingCode: Effect.fn("DeviceRegistry.issuePairingCode")(function* (accountId) {
        const code = newPairingCode();
        const codeHash = yield* hashPairingCode(code.replace("-", "")).pipe(Effect.orDie);
        const expiresAt = (yield* Clock.currentTimeMillis) + PAIRING_CODE_TTL_MS;
        yield* store.insertPairingCode({ accountId, codeHash, expiresAt });
        return { code, expiresAt };
      }),
      pair: Effect.fn("DeviceRegistry.pair")(function* (request) {
        const normalized = normalizePairingCode(request.code);
        if (normalized === null) return yield* fail("invalid_code");
        const now = yield* Clock.currentTimeMillis;
        const accountId = yield* store.takePairingCode(
          yield* hashPairingCode(normalized).pipe(Effect.orDie),
          now,
        );
        if (accountId === null) return yield* fail("invalid_code");
        const device: DeviceRow = {
          id: yield* random.uuidV4(),
          ownerId: accountId,
          name: request.name,
          os: request.os,
          publicKey: request.publicKey,
          harnesses: [...new Set(request.harnesses)],
          revokedAt: null,
          createdAt: now,
        };
        if (!(yield* store.insertDevice(device))) return yield* fail("key_in_use");
        return device;
      }),
      bind: Effect.fn("DeviceRegistry.bind")(function* (accountId, deviceId, binding) {
        if ((binding.scope === "project") !== (binding.projectId !== null)) {
          return yield* fail("invalid_binding");
        }
        yield* ownedDevice(accountId, deviceId);
        if (binding.projectId !== null) yield* ownedProject(accountId, binding.projectId);
        yield* store.putBinding(deviceId, binding);
        yield* changed(deviceId);
      }),
      unbind: Effect.fn("DeviceRegistry.unbind")(function* (accountId, deviceId, projectId) {
        yield* ownedDevice(accountId, deviceId);
        yield* store.removeBinding(deviceId, projectId);
        yield* changed(deviceId);
      }),
      revoke: Effect.fn("DeviceRegistry.revoke")(function* (accountId, deviceId) {
        yield* ownedDevice(accountId, deviceId);
        yield* store.revokeDevice(deviceId, yield* Clock.currentTimeMillis);
        yield* changed(deviceId);
      }),
      listDevices: Effect.fn("DeviceRegistry.listDevices")(function* (accountId) {
        const result: Array<DeviceWithBindings> = [];
        for (const device of yield* store.listDevices(accountId)) {
          if (device.revokedAt !== null) continue;
          result.push({ device, bindings: yield* store.listBindings(device.id) });
        }
        return result;
      }),
      accessFor: Effect.fn("DeviceRegistry.accessFor")(function* (deviceId, projectId) {
        const device = yield* store.getDevice(deviceId);
        if (device === null || device.revokedAt !== null) return null;
        // A project binding on another account's project grants nothing.
        if ((yield* store.projectOwner(projectId)) !== device.ownerId) return null;
        return projectAccess(yield* store.listBindings(deviceId), projectId);
      }),
      devicesForProject: Effect.fn("DeviceRegistry.devicesForProject")(
        function* (accountId, projectId) {
          yield* ownedProject(accountId, projectId);
          const result: Array<DeviceWithAccess> = [];
          for (const device of yield* store.listDevices(accountId)) {
            if (device.revokedAt !== null) continue;
            const access = projectAccess(yield* store.listBindings(device.id), projectId);
            if (access !== null) result.push({ device, access });
          }
          return result;
        },
      ),
    });
  }),
);

/**
 * An in-process store for tests and a single-process Hub. `projects` maps project ids to their
 * owners, standing in for the projects table.
 */
export const layerMemoryStore = (projects: ReadonlyMap<string, string>) =>
  Layer.effect(
    DeviceStore,
    Effect.gen(function* () {
      const lock = yield* Semaphore.make(1);
      const codes = new Map<string, { accountId: string; expiresAt: number; used: boolean }>();
      const devices = new Map<string, DeviceRow>();
      const bindings = new Map<string, Array<DeviceBinding>>();
      return DeviceStore.of({
        insertPairingCode: Effect.fn("DeviceStore.insertPairingCode")((row) =>
          Effect.sync(() => {
            codes.set(row.codeHash, {
              accountId: row.accountId,
              expiresAt: row.expiresAt,
              used: false,
            });
          }),
        ),
        takePairingCode: Effect.fn("DeviceStore.takePairingCode")((codeHash, now) =>
          lock.withPermits(1)(
            Effect.sync(() => {
              const entry = codes.get(codeHash);
              if (!entry || entry.used || entry.expiresAt <= now) return null;
              entry.used = true;
              return entry.accountId;
            }),
          ),
        ),
        insertDevice: Effect.fn("DeviceStore.insertDevice")((row) =>
          lock.withPermits(1)(
            Effect.sync(() => {
              for (const device of devices.values()) {
                if (device.publicKey === row.publicKey) return false;
              }
              devices.set(row.id, row);
              return true;
            }),
          ),
        ),
        getDevice: Effect.fn("DeviceStore.getDevice")((id) =>
          Effect.sync(() => devices.get(id) ?? null),
        ),
        listDevices: Effect.fn("DeviceStore.listDevices")((ownerId) =>
          Effect.sync(() => [...devices.values()].filter((device) => device.ownerId === ownerId)),
        ),
        revokeDevice: Effect.fn("DeviceStore.revokeDevice")((id, now) =>
          Effect.sync(() => {
            const device = devices.get(id);
            if (device && device.revokedAt === null) devices.set(id, { ...device, revokedAt: now });
          }),
        ),
        projectOwner: Effect.fn("DeviceStore.projectOwner")((projectId) =>
          Effect.sync(() => projects.get(projectId) ?? null),
        ),
        putBinding: Effect.fn("DeviceStore.putBinding")((deviceId, binding) =>
          Effect.sync(() => {
            const others = (bindings.get(deviceId) ?? []).filter(
              (existing) => existing.projectId !== binding.projectId,
            );
            bindings.set(deviceId, [...others, binding]);
          }),
        ),
        removeBinding: Effect.fn("DeviceStore.removeBinding")((deviceId, projectId) =>
          Effect.sync(() => {
            bindings.set(
              deviceId,
              (bindings.get(deviceId) ?? []).filter((existing) => existing.projectId !== projectId),
            );
          }),
        ),
        listBindings: Effect.fn("DeviceStore.listBindings")((deviceId) =>
          Effect.sync(() => bindings.get(deviceId) ?? []),
        ),
      });
    }),
  );
