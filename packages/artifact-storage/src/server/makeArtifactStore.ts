import * as Effect from "effect/Effect";

import type { StorageBackendConfig } from "../shared/definition.ts";
import type { AccessToken } from "./GoogleDriveStore.ts";
import * as GoogleDriveStore from "./GoogleDriveStore.ts";
import * as HubDiskStore from "./HubDiskStore.ts";
import * as S3Store from "./S3Store.ts";

/**
 * The store for one project. `googleAccessToken` comes from the project owner's Drive connection
 * and is only read for `google_drive` projects.
 */
export const makeArtifactStore = Effect.fn("makeArtifactStore")(function* (input: {
  readonly config: StorageBackendConfig;
  readonly projectId: string;
  readonly googleAccessToken: AccessToken;
}) {
  switch (input.config.kind) {
    case "hub":
      return yield* HubDiskStore.make({ root: input.config.root, projectId: input.projectId });
    case "s3":
      return yield* S3Store.make({ config: input.config, projectId: input.projectId });
    case "google_drive":
      return yield* GoogleDriveStore.make({
        accessToken: input.googleAccessToken,
        folderId: input.config.folderId,
      });
  }
});
