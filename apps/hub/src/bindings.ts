/**
 * Which projects a device serves, and how far. The Hub stores bindings; the Node applies the same
 * rules itself, so a Hub that asks for more than a binding allows is refused.
 */

import {
  HUB_PERMISSION_LEVELS as PERMISSION_LEVELS,
  type HubDeviceBinding,
  type HubPermission as Permission,
} from "@treyam/contracts/hub";

export type { Permission };
export type DeviceBinding = HubDeviceBinding;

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
