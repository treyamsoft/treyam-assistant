import type { PullRequestChangeBreakdown } from "@treyam/contracts";
import { summarizeChangedFiles } from "@treyam/shared/changedFileKind";
import type { ProviderFileStats } from "@treyam/source-control-core/server/PullRequestProvider";

export function toChangeBreakdown(stats: ProviderFileStats): PullRequestChangeBreakdown {
  if (stats.truncated) return null;
  return summarizeChangedFiles(stats.files);
}
