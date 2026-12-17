import * as Option from "effect/Option";

export type JoinPath = (first: string, ...segments: string[]) => string;

function normalizeConfiguredBaseDir(treyamHome: Option.Option<string>): Option.Option<string> {
  if (Option.isNone(treyamHome)) {
    return Option.none();
  }
  const trimmed = treyamHome.value.trim();
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
}

export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly treyamHome: Option.Option<string>;
}): string {
  return Option.getOrElse(normalizeConfiguredBaseDir(input.treyamHome), () =>
    input.joinPath(input.homeDirectory, ".treyam"),
  );
}

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly treyamHome: Option.Option<string>;
}): string {
  const useDevSubdir =
    input.isDevelopment && Option.isNone(normalizeConfiguredBaseDir(input.treyamHome));
  return input.joinPath(input.baseDir, useDevSubdir ? "dev" : "userdata");
}
