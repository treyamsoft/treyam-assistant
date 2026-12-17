import {
  TREYAM_PROJECT_FILE_NAME,
  type EnvironmentId,
  type TreyamProjectFile,
  type TreyamProjectFileScript,
} from "@treyam/contracts";
import { parseTreyamProjectFile } from "@treyam/shared/treyamProjectFile";

import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";

const NO_SCRIPTS: ReadonlyArray<TreyamProjectFileScript> = [];

export interface TreyamProjectFileState {
  status: "loading" | "missing" | "invalid" | "valid";
  file: TreyamProjectFile | null;
  scripts: ReadonlyArray<TreyamProjectFileScript>;
  refresh: () => void;
}

export function useTreyamProjectFileState(
  environmentId: EnvironmentId,
  cwd: string | null,
): TreyamProjectFileState {
  const query = useProjectFileQuery(
    environmentId,
    cwd ?? "",
    TREYAM_PROJECT_FILE_NAME,
    cwd !== null,
  );
  const contents = query.data && !query.data.truncated ? query.data.contents : null;
  const isPending = query.isPending;
  const refresh = query.refresh;
  if (contents === null) {
    return {
      status: isPending ? "loading" : "missing",
      file: null,
      scripts: NO_SCRIPTS,
      refresh,
    } as const;
  }
  const file = parseTreyamProjectFile(contents);
  if (file === null) {
    return { status: "invalid", file: null, scripts: NO_SCRIPTS, refresh } as const;
  }
  return { status: "valid", file, scripts: file.scripts ?? NO_SCRIPTS, refresh } as const;
}
