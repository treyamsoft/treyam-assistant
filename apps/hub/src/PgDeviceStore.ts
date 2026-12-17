/** The device registry's storage in the Hub's Postgres (`devices`, `device_bindings`, `pairing_codes`). */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { DeviceBinding, Permission } from "@treyam/shared/hubBindings";
import { type DeviceRow, DeviceStore } from "./DeviceRegistry.ts";
import { HubSql } from "./HubSql.ts";
import { type DeviceOs, decodeBase64Url, encodeBase64Url } from "./pairing.ts";

interface DeviceRecord {
  readonly id: string;
  readonly owner_id: string;
  readonly name: string;
  readonly os: DeviceOs;
  readonly public_key: Uint8Array;
  readonly harnesses: ReadonlyArray<string>;
  readonly revoked_ms: number | null;
  readonly created_ms: number;
}

interface BindingRecord {
  readonly scope: "account" | "project";
  readonly project_id: string | null;
  readonly permission: Permission;
  readonly allowed_folders: ReadonlyArray<string>;
}

const DEVICE_COLUMNS = `id, owner_id, name, os, public_key, harnesses,
  (extract(epoch FROM revoked_at) * 1000)::float8 AS revoked_ms,
  (extract(epoch FROM created_at) * 1000)::float8 AS created_ms`;

const toDevice = (record: DeviceRecord): DeviceRow => ({
  id: record.id,
  ownerId: record.owner_id,
  name: record.name,
  os: record.os,
  publicKey: encodeBase64Url(record.public_key),
  harnesses: record.harnesses,
  revokedAt: record.revoked_ms,
  createdAt: record.created_ms,
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids arrive from requests; one that is not a uuid names no row instead of failing the query. */
const isUuid = (value: string) => UUID.test(value);

export const layer = Layer.effect(
  DeviceStore,
  Effect.gen(function* () {
    const sql = yield* HubSql;
    // Storage faults are not the caller's to handle: they end the request as a defect.
    const query = <Row extends object>(text: string, params?: ReadonlyArray<unknown>) =>
      sql.query<Row>(text, params).pipe(Effect.orDie);

    return DeviceStore.of({
      insertPairingCode: Effect.fn("PgDeviceStore.insertPairingCode")((row) =>
        query(
          "INSERT INTO pairing_codes (code_hash, account_id, expires_at) VALUES ($1, $2, to_timestamp($3 / 1000.0))",
          [row.codeHash, row.accountId, row.expiresAt],
        ).pipe(Effect.asVoid),
      ),
      takePairingCode: Effect.fn("PgDeviceStore.takePairingCode")((codeHash, now) =>
        query<{ account_id: string }>(
          `UPDATE pairing_codes SET used_at = to_timestamp($2 / 1000.0)
           WHERE code_hash = $1 AND used_at IS NULL AND expires_at > to_timestamp($2 / 1000.0)
           RETURNING account_id`,
          [codeHash, now],
        ).pipe(Effect.map((rows) => rows[0]?.account_id ?? null)),
      ),
      insertDevice: Effect.fn("PgDeviceStore.insertDevice")((row) =>
        query(
          `INSERT INTO devices (id, owner_id, name, os, public_key, harnesses, created_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, to_timestamp($7 / 1000.0))
           ON CONFLICT (public_key) DO NOTHING RETURNING id`,
          [
            row.id,
            row.ownerId,
            row.name,
            row.os,
            decodeBase64Url(row.publicKey),
            JSON.stringify(row.harnesses),
            row.createdAt,
          ],
        ).pipe(Effect.map((rows) => rows.length === 1)),
      ),
      getDevice: Effect.fn("PgDeviceStore.getDevice")((id) =>
        isUuid(id)
          ? query<DeviceRecord>(`SELECT ${DEVICE_COLUMNS} FROM devices WHERE id = $1`, [id]).pipe(
              Effect.map((rows) => (rows[0] ? toDevice(rows[0]) : null)),
            )
          : Effect.succeed(null),
      ),
      listDevices: Effect.fn("PgDeviceStore.listDevices")((ownerId) =>
        isUuid(ownerId)
          ? query<DeviceRecord>(
              `SELECT ${DEVICE_COLUMNS} FROM devices WHERE owner_id = $1 ORDER BY created_at`,
              [ownerId],
            ).pipe(Effect.map((rows) => rows.map(toDevice)))
          : Effect.succeed([]),
      ),
      revokeDevice: Effect.fn("PgDeviceStore.revokeDevice")((id, now) =>
        query(
          "UPDATE devices SET revoked_at = to_timestamp($2 / 1000.0) WHERE id = $1 AND revoked_at IS NULL",
          [id, now],
        ).pipe(Effect.asVoid),
      ),
      projectOwner: Effect.fn("PgDeviceStore.projectOwner")((projectId) =>
        isUuid(projectId)
          ? query<{ owner_id: string }>("SELECT owner_id FROM projects WHERE id = $1", [
              projectId,
            ]).pipe(Effect.map((rows) => rows[0]?.owner_id ?? null))
          : Effect.succeed(null),
      ),
      putBinding: Effect.fn("PgDeviceStore.putBinding")((deviceId, binding: DeviceBinding) =>
        sql
          .transaction(
            Effect.gen(function* () {
              yield* query(
                binding.projectId === null
                  ? "DELETE FROM device_bindings WHERE device_id = $1 AND scope = 'account'"
                  : "DELETE FROM device_bindings WHERE device_id = $1 AND project_id = $2",
                binding.projectId === null ? [deviceId] : [deviceId, binding.projectId],
              );
              yield* query(
                `INSERT INTO device_bindings (device_id, scope, project_id, permission, allowed_folders)
                 VALUES ($1, $2, $3, $4, $5)`,
                [
                  deviceId,
                  binding.scope,
                  binding.projectId,
                  binding.permission,
                  [...binding.allowedFolders],
                ],
              );
            }),
          )
          .pipe(Effect.orDie),
      ),
      removeBinding: Effect.fn("PgDeviceStore.removeBinding")((deviceId, projectId) =>
        query(
          projectId === null
            ? "DELETE FROM device_bindings WHERE device_id = $1 AND scope = 'account'"
            : "DELETE FROM device_bindings WHERE device_id = $1 AND project_id = $2",
          projectId === null ? [deviceId] : [deviceId, projectId],
        ).pipe(Effect.asVoid),
      ),
      listBindings: Effect.fn("PgDeviceStore.listBindings")((deviceId) =>
        query<BindingRecord>(
          "SELECT scope, project_id, permission, allowed_folders FROM device_bindings WHERE device_id = $1",
          [deviceId],
        ).pipe(
          Effect.map((rows) =>
            rows.map((row): DeviceBinding => ({
              scope: row.scope,
              projectId: row.project_id,
              permission: row.permission,
              allowedFolders: row.allowed_folders,
            })),
          ),
        ),
      ),
    });
  }),
);
