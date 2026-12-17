import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";

import * as DeviceRegistry from "./DeviceRegistry.ts";
import * as Gateway from "./Gateway.ts";
import { AccountSessions, layerRoutes } from "./http.ts";

const alice = "00000000-0000-4000-8000-00000000a11c";
const bob = "00000000-0000-4000-8000-000000000b0b";
const aliceProject = "00000000-0000-4000-8000-0000000000a1";
const bobProject = "00000000-0000-4000-8000-0000000000b1";
const publicKey = "A".repeat(43);

const routes = layerRoutes.pipe(
  Layer.provide([DeviceRegistry.layer, Gateway.layer]),
  Layer.provide([
    DeviceRegistry.layerMemoryStore(
      new Map([
        [aliceProject, alice],
        [bobProject, bob],
      ]),
    ),
    SecureRandom.layerWebCrypto,
    DeviceRegistry.layerDeviceChanges,
  ]),
  Layer.provide(
    Layer.succeed(AccountSessions, {
      accountFor: (token) =>
        Effect.succeed(token === "alice-token" ? alice : token === "bob-token" ? bob : null),
    }),
  ),
  Layer.provide([HttpPlatform.layer, Etag.layerWeak]),
  Layer.provide(NodeServices.layer),
);

it.effect("pairs, binds and revokes devices over HTTP, only for their own account", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(dispose));
      const call = (method: string, path: string, token?: string, body?: unknown) =>
        Effect.promise(async () => {
          const response = await handler(
            new Request(`http://hub.test${path}`, {
              method,
              headers: {
                ...(token ? { authorization: `Bearer ${token}` } : {}),
                ...(body === undefined ? {} : { "content-type": "application/json" }),
              },
              body: body === undefined ? null : JSON.stringify(body),
            }),
          );
          const text = await response.text();
          return { status: response.status, body: text ? JSON.parse(text) : null };
        });

      assert.strictEqual((yield* call("GET", "/v1/devices")).status, 401);
      assert.strictEqual((yield* call("GET", "/v1/devices", "stolen")).status, 401);

      const issued = yield* call("POST", "/v1/pairing-codes", "alice-token");
      assert.strictEqual(issued.status, 200);
      const pairing = { name: "MacBook", os: "macos", publicKey, harnesses: ["claude-code"] };
      const badCode = yield* call("POST", "/v1/devices/pair", undefined, {
        ...pairing,
        code: "0000-0000",
      });
      assert.deepStrictEqual([badCode.status, badCode.body.reason], [400, "invalid_code"]);

      const paired = yield* call("POST", "/v1/devices/pair", undefined, {
        ...pairing,
        code: issued.body.code,
      });
      assert.strictEqual(paired.status, 200);
      const deviceId: string = paired.body.id;

      const again = yield* call("POST", "/v1/pairing-codes", "alice-token");
      const reusedKey = yield* call("POST", "/v1/devices/pair", undefined, {
        ...pairing,
        code: again.body.code,
      });
      assert.strictEqual(reusedKey.status, 409);

      const bindings = `/v1/devices/${deviceId}/bindings`;
      const projectBinding = {
        scope: "project",
        projectId: aliceProject,
        permission: "write",
        allowedFolders: ["/srv/app"],
      };
      assert.strictEqual((yield* call("PUT", bindings, "alice-token", projectBinding)).status, 204);
      const mismatched = yield* call("PUT", bindings, "alice-token", {
        ...projectBinding,
        scope: "account",
      });
      assert.deepStrictEqual([mismatched.status, mismatched.body.reason], [400, "invalid_binding"]);
      const foreignProject = { ...projectBinding, projectId: bobProject };
      assert.strictEqual((yield* call("PUT", bindings, "alice-token", foreignProject)).status, 404);
      assert.strictEqual((yield* call("PUT", bindings, "bob-token", projectBinding)).status, 404);

      const startThread = (projectId: string, token: string) =>
        call("POST", `/v1/projects/${projectId}/threads`, token, {
          deviceId,
          folder: "/srv/app",
          prompt: "Fix the build",
        });
      assert.strictEqual((yield* startThread(aliceProject, "alice-token")).status, 409);
      assert.strictEqual((yield* startThread(aliceProject, "bob-token")).status, 404);
      assert.strictEqual((yield* startThread(bobProject, "alice-token")).status, 404);

      const listed = yield* call("GET", "/v1/devices", "alice-token");
      assert.deepStrictEqual(
        listed.body.devices.map((device: { id: string; bindings: unknown }) => [
          device.id,
          device.bindings,
        ]),
        [[deviceId, [projectBinding]]],
      );
      assert.deepStrictEqual((yield* call("GET", "/v1/devices", "bob-token")).body.devices, []);

      const removeProject = `${bindings}/projects/${aliceProject}`;
      assert.strictEqual((yield* call("DELETE", removeProject, "alice-token")).status, 204);
      assert.deepStrictEqual(
        (yield* call("GET", "/v1/devices", "alice-token")).body.devices[0].bindings,
        [],
      );

      assert.strictEqual(
        (yield* call("DELETE", `/v1/devices/${deviceId}`, "bob-token")).status,
        404,
      );
      assert.strictEqual(
        (yield* call("DELETE", `/v1/devices/${deviceId}`, "alice-token")).status,
        204,
      );
      assert.deepStrictEqual((yield* call("GET", "/v1/devices", "alice-token")).body.devices, []);
      assert.strictEqual((yield* call("DELETE", `${bindings}/account`, "alice-token")).status, 404);
    }),
  ),
);
