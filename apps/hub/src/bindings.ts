/**
 * Which projects a device serves, and how far. The Hub stores bindings; the Node applies the same
 * rules itself, so a Hub that asks for more than a binding allows is refused.
 */

export const PERMISSION_LEVELS = ["read", "write", "run", "full"] as const;
export type Permission = (typeof PERMISSION_LEVELS)[number];

export interface DeviceBinding {
  readonly scope: "account" | "project";
  /** Null for an account binding. */
  readonly projectId: string | null;
  readonly permission: Permission;
  /** Absolute folders the device may work in. Empty means any folder. */
  readonly allowedFolders: ReadonlyArray<string>;
}

export interface ProjectAccess {
  readonly permission: Permission;
  readonly allowedFolders: ReadonlyArray<string>;
}

/**
 * A device's access to one project, or null when it does not serve the project. A project binding
 * wins over the account binding, so a device can be narrowed (or widened) for one project.
 */
export function projectAccess(
  bindings: ReadonlyArray<DeviceBinding>,
  projectId: string,
): ProjectAccess | null {
  const binding =
    bindings.find(
      (candidate) => candidate.scope === "project" && candidate.projectId === projectId,
    ) ?? bindings.find((candidate) => candidate.scope === "account");
  return binding
    ? { permission: binding.permission, allowedFolders: binding.allowedFolders }
    : null;
}

/** Each level includes the ones before it: read < write < run < full. */
export function permits(granted: Permission, needed: Permission): boolean {
  return PERMISSION_LEVELS.indexOf(granted) >= PERMISSION_LEVELS.indexOf(needed);
}

/**
 * Splits an absolute POSIX or Windows path into comparable segments, or null for a relative path
 * or one that climbs with `..`. Windows drive letters and segments compare case-insensitively.
 */
function segmentsOf(path: string): ReadonlyArray<string> | null {
  const windows = /^[A-Za-z]:[\\/]/.test(path);
  if (!windows && !path.startsWith("/")) return null;
  const parts = (windows ? path.replace(/\\/g, "/") : path)
    .split("/")
    .filter((part) => part !== "" && part !== ".");
  if (parts.includes("..")) return null;
  return windows ? parts.map((part) => part.toLowerCase()) : parts;
}

/** Whether `path` is one of the allowed folders or inside one. Any absolute path when none are set. */
export function folderAllowed(access: ProjectAccess, path: string): boolean {
  const target = segmentsOf(path);
  if (target === null) return false;
  if (access.allowedFolders.length === 0) return true;
  return access.allowedFolders.some((folder) => {
    const root = segmentsOf(folder);
    return (
      root !== null &&
      root.length <= target.length &&
      root.every((segment, index) => segment === target[index])
    );
  });
}
