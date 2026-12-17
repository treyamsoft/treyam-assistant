/**
 * Runs the Hub: applies migrations, then serves the HTTP API. Configuration comes from the
 * environment: TREYAM_HUB_DATABASE_URL, TREYAM_HUB_CLERK_SECRET_KEY, and optionally
 * TREYAM_HUB_CLERK_AUDIENCE, TREYAM_HUB_HOST (default 127.0.0.1) and TREYAM_HUB_PORT (default 8790).
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer takes a Node server factory.
import * as NodeHttp from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Etag from "effect/http/Etag";
import * as HttpRouter from "effect/http/HttpRouter";

import * as Accounts from "./Accounts.ts";
import * as ClerkIdentity from "./ClerkIdentity.ts";
import * as DeviceRegistry from "./DeviceRegistry.ts";
import * as Gateway from "./Gateway.ts";
import * as HubSql from "./HubSql.ts";
import { layerRoutes } from "./http.ts";
import * as PgDeviceStore from "./PgDeviceStore.ts";

const layerSql = Layer.unwrap(
  Effect.gen(function* () {
    return HubSql.layerPg(yield* Config.Redacted("TREYAM_HUB_DATABASE_URL"));
  }),
);

const layerIdentity = Layer.unwrap(
  Effect.gen(function* () {
    return ClerkIdentity.layer({
      secretKey: yield* Config.Redacted("TREYAM_HUB_CLERK_SECRET_KEY"),
      audience: Option.getOrUndefined(
        yield* Config.option(Config.String("TREYAM_HUB_CLERK_AUDIENCE")),
      ),
    });
  }),
);

const layerServer = Layer.unwrap(
  Effect.gen(function* () {
    return NodeHttpServer.layer(NodeHttp.createServer, {
      host: yield* Config.String("TREYAM_HUB_HOST").pipe(Config.withDefault("127.0.0.1")),
      port: yield* Config.Port("TREYAM_HUB_PORT").pipe(Config.withDefault(8790)),
    });
  }),
);

const layerHub = HttpRouter.serve(Layer.mergeAll(layerRoutes, Gateway.layerRoute)).pipe(
  Layer.provide([
    DeviceRegistry.layer,
    Gateway.layer,
    Accounts.layerSessions.pipe(Layer.provide([layerIdentity, Accounts.layerPgStore])),
    Etag.layerWeak,
  ]),
  Layer.provideMerge([
    PgDeviceStore.layer,
    DeviceRegistry.layerDeviceChanges,
    SecureRandom.layerWebCrypto,
  ]),
  Layer.provide(Layer.effectDiscard(HubSql.migrate())),
  Layer.provide([layerSql, layerServer, NodeServices.layer]),
);

Layer.launch(layerHub).pipe(NodeRuntime.runMain);
