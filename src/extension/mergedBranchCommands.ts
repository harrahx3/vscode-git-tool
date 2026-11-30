// "Delete Merged Branches…": the local branches whose remote branch was deleted after a merge
// request was merged (normally, squashed or rebased; see git/mergedBranches.ts), picked in one list.
import * as vscode from "vscode";
import { mergedLabel, mergedTooltip } from "../shared/merged";
import { head, refs } from "./git/queries";
import type { Git } from "./git/runner";
import { withProgress } from "./git/ui";

export async function deleteMergedBranches(git: Git): Promise<boolean> {
  const [h, all] = await Promise.all([head(git), refs(git, { waitMerged: true })]);
  const merged = all.filter((r) => r.kind === "head" && r.merged);
  const deletable = merged.filter((r) => r.name !== h.branch);
  const currentNote =
    merged.length > deletable.length
      ? ` The current branch ${h.branch} is merged too: check out another branch to delete it.`
      : "";
  if (!deletable.length) {
    void vscode.window.showInformationMessage(
      `No local branch is merged on the remote with its remote branch deleted.${currentNote}`,
    );
    return false;
  }
  type Item = vscode.QuickPickItem & { name: string };
  const items: Item[] = deletable.map((r) => ({
    label: `$(git-branch) ${r.name}`,
    description: mergedLabel(r.merged!),
    detail: mergedTooltip(r),
    picked: true,
    name: r.name,
  }));
  const picked = await vscode.window.showQuickPick(items, {
    title: "Delete Merged Branches",
    placeHolder: `Local branches whose work is on the remote.${currentNote}`,
    canPickMany: true,
  });
  if (!picked?.length) return false;
  const names = picked.map((p) => p.name);
  const ok = await withProgress(`Delete ${names.length} merged branch(es)`, () =>
    git.write(["branch", "-D", ...names]),
  );
  if (ok)
    vscode.window.setStatusBarMessage(
      `$(trash) Deleted ${names.length === 1 ? `branch ${names[0]}` : `${names.length} branches`}`,
      4000,
    );
  return ok;
}
