/**
 * Keeps a paired machine connected to its TREYAM Hub and holds the bindings the Hub last sent.
 * Work the Hub sends is checked against these bindings here, on the machine, so a Hub that asks
 * for more than the user allowed is refused.
 */
import {
  CommandId,
  MessageId,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@treyam/contracts";
import type { HubDeviceBinding } from "@treyam/contracts/hub";
import {
  type HubStartThread,
  type HubStartThreadAnswer,
  runHubGatewaySession,
} from "@treyam/shared/hubGateway";
import { resolveProjectSettings } from "@treyam/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@treyam/shared/usageLimits";
import { folderAllowed, type Permission, permits, projectAccess } from "@treyam/shared/hubBindings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Socket from "effect/socket/Socket";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { getOrCreateEnvironmentKeyPairFromSecretStore } from "../cloud/environmentKeys.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadMessageIntake from "../orchestration-v2/ThreadMessageIntake.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { readHubDevice } from "./HubDevice.ts";

const MAX_RECONNECT_DELAY_MS = 60_000;

export class HubGateway extends Context.Service<
  HubGateway,
  {
    /**
     * Whether the Hub may have this machine do `permission`-level work in `projectId`, inside
     * `folder` when one is named. False when the machine is not paired or not bound to the project.
     */
    readonly allows: (request: {
      readonly projectId: string;
      readonly permission: Permission;
      readonly folder?: string | undefined;
    }) => Effect.Effect<boolean>;
  }
>()("treyam/hub/HubGateway") {}

/**
 * How far a thread the Hub starts may go, by the binding's level. Approvals and plans surface on
 * this machine's own clients, like any other thread here.
 */
const MODES: Record<
  Permission,
  { readonly runtimeMode: RuntimeMode; readonly interactionMode: ProviderInteractionMode }
> = {
  read: { runtimeMode: "approval-required", interactionMode: "plan" },
  write: { runtimeMode: "approval-required", interactionMode: "default" },
  run: { runtimeMode: "auto-accept-edits", interactionMode: "default" },
  full: { runtimeMode: "full-access", interactionMode: "default" },
};

const refused = (reason: string): HubStartThreadAnswer => ({ type: "refused", reason });

const pemBody = (pem: string) =>
  Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")), (char) =>
    char.charCodeAt(0),
  );

const gatewayUrl = (hubUrl: string) => {
  const url = new URL("/v1/gateway", hubUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
};

export const layer = Layer.effect(
  HubGateway,
  Effect.gen(function* () {
    const bindings = yield* Ref.make<ReadonlyArray<HubDeviceBinding>>([]);
    const projects = yield* ProjectStore.ProjectStoreV2;
    const settingsService = yield* ServerSettings.ServerSettingsService;
    const providers = yield* ProviderRegistry.ProviderRegistry;
    const launchContext =
      yield* Effect.context<Effect.Services<ReturnType<typeof ThreadMessageIntake.launchThread>>>();

    const startThread = Effect.fn("HubGateway.startThread")(
      function* (request: HubStartThread) {
        const access = projectAccess(yield* Ref.get(bindings), request.projectId);
        if (access === null || !folderAllowed(access, request.folder)) return refused("not_bound");
        const project = yield* projects.findActiveByWorkspaceRoot(request.folder);
        if (Option.isNone(project)) return refused("no_project_for_folder");
        const projectId = project.value.projectId;
        const settings = resolveProjectSettings(
          yield* settingsService.getSettings,
          projectId,
          project.value,
        ).settings;
        const { selection } = resolveNewThreadModelSelection({
          defaultSelection: settings.defaultModelSelection ?? null,
          fallbackSelection: settings.fallbackModelSelection ?? null,
          providers: yield* providers.getProviders,
          settings,
          projectId,
          now: DateTime.toEpochMillis(yield* DateTime.now),
        });
        if (selection === null) return refused("no_default_model");
        const commandId = CommandId.make(`hub:${request.requestId}`);
        const launched = yield* ThreadMessageIntake.launchThread({
          commandId,
          projectId,
          title: request.title ?? request.prompt.split("\n")[0]!.slice(0, 80),
          ...(request.title === undefined ? { generateTitle: true } : { titleRenamed: true }),
          modelSelection: selection,
          ...MODES[access.permission],
          workspaceStrategy: { type: "root" },
          initialMessage: {
            messageId: MessageId.make(commandId),
            text: request.prompt,
            attachments: [],
          },
          createdBy: "user",
          creationSource: "server",
        }).pipe(Effect.provideContext(launchContext));
        return { type: "started", threadId: launched.threadId } as const;
      },
      Effect.catchCause((cause) =>
        Effect.succeed(refused(`start_failed: ${String(cause).slice(0, 200)}`)),
      ),
    );
    const paired = yield* readHubDevice.pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(paired)) {
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const keyPair = yield* getOrCreateEnvironmentKeyPairFromSecretStore(secrets).pipe(
        Effect.orDie,
      );
      const privateKey = yield* Effect.promise(() =>
        crypto.subtle.importKey("pkcs8", pemBody(keyPair.privateKey), { name: "Ed25519" }, false, [
          "sign",
        ]),
      );
      let delayMs = 1_000;
      const session = runHubGatewaySession({
        url: gatewayUrl(paired.value.hubUrl),
        deviceId: paired.value.deviceId,
        sign: (message) =>
          Effect.promise(
            async () =>
              new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, message)),
          ),
        onBindings: (next) =>
          Effect.sync(() => {
            delayMs = 1_000;
          }).pipe(
            Effect.andThen(Ref.set(bindings, next)),
            Effect.andThen(Effect.logInfo("Hub bindings updated", { bindings: next.length })),
          ),
        onStartThread: startThread,
      }).pipe(Effect.scoped, Effect.provide(Socket.layerWebSocketConstructorGlobal));
      yield* Effect.gen(function* () {
        while (true) {
          const result = yield* Effect.result(session);
          if (result._tag === "Success") {
            yield* Ref.set(bindings, []);
            return yield* Effect.logWarning(
              "The Hub revoked this machine; run `treyam hub forget` and pair it again to reconnect.",
            );
          }
          yield* Effect.sleep(delayMs);
          delayMs = Math.min(delayMs * 2, MAX_RECONNECT_DELAY_MS);
        }
      }).pipe(Effect.forkScoped);
    }

    return HubGateway.of({
      allows: Effect.fn("HubGateway.allows")(function* (request) {
        const access = projectAccess(yield* Ref.get(bindings), request.projectId);
        if (access === null || !permits(access.permission, request.permission)) return false;
        return request.folder === undefined || folderAllowed(access, request.folder);
      }),
    });
  }),
);
