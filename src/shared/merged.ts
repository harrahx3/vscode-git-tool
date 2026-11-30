// Wording for local branches whose work is already on the remote (see
// src/extension/git/mergedBranches.ts), shared by the Branches view and the Log.
import type { MergedHow, Ref } from "./types";

/** "merged", "merged (squash)", "merged (rebase)". */
export function mergedLabel(how: MergedHow): string {
  return how === "merge" ? "merged" : `merged (${how})`;
}

/** One line for a tooltip, e.g. "Merged on origin (squash commit 753c8fb1): safe to delete". */
export function mergedTooltip(ref: Ref): string | undefined {
  if (!ref.merged) return undefined;
  const remote = ref.upstream?.slice(0, ref.upstream.indexOf("/")) ?? "the remote";
  const as = ref.mergedAs?.slice(0, 8);
  const how =
    ref.merged === "squash"
      ? `squashed into ${as ? `commit ${as}` : "one commit"}`
      : ref.merged === "rebase"
        ? `rebased${as ? `, last commit ${as}` : ""}`
        : "merged";
  return `Its remote branch was deleted and its work is on ${remote} (${how}): it can be deleted.`;
}
