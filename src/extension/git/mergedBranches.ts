// Local branches whose upstream was deleted on the remote after a merge request was merged:
// is their work already on the remote? `git branch -d` only knows about real merges; a squash
// merge (GitLab, GitHub) creates a new commit, and a rebase merge rewrites the commits, so the
// local branch looks unmerged although nothing would be lost by deleting it.
//
// Checks, cheapest first, against the recent commits of the upstream's remote not on the branch:
//   merge:  every commit of the branch is on the remote;
//   squash: a remote commit has the branch's tree, or makes the same change as the whole branch
//           (the diff from where the branch left the remote to its tip);
//   rebase: every commit of the branch has a remote commit making the same change.
// "The same change" is first the same files ending with the same contents (blob ids, no diff
// to compute), then, for small files only, the same patch (`git patch-id`, which tolerates a
// target that changed the same files meanwhile). Diffing big files (KNIME workflows, data) is
// far too slow to do on every listing.
import { remoteOf } from "../../shared/fastForward";
import type { MergedHow, Ref } from "../../shared/types";
import type { Git } from "./runner";

/** Remote commits examined per branch: a squash commit is recent, newest come first. */
const MAX_REMOTE_COMMITS = 300;
/** Patches are compared only when the blobs to diff weigh less than this, in total. */
const MAX_PATCH_BYTES = 2_000_000;
/** Cached results kept, at most (the cache is emptied beyond). */
const MAX_CACHE = 500;

export interface Merged {
  how: MergedHow;
  /** The remote commit holding the work (squash commit, last rebased commit). */
  as?: string;
}

/** What a commit (or a range) changes: path → old and new blob ids. */
export type Change = Map<string, { from: string; to: string }>;

const lines = (out: string) => out.split("\n").filter(Boolean);
const DIFF = ["--no-color", "--no-ext-diff", "--no-renames"];
const NULL_BLOB = /^0+$/;

/** Parses `git patch-id --stable` output: `<patch id> <commit>` per line. */
export function parsePatchIds(out: string): { id: string; commit: string }[] {
  return lines(out).map((l) => {
    const [id, commit] = l.split(" ");
    return { id, commit };
  });
}

/** Parses `--raw --no-abbrev` lines: `:100644 100644 <old> <new> M<TAB>path`. */
export function parseRaw(raw: string[]): Change {
  const change: Change = new Map();
  for (const l of raw) {
    const tab = l.indexOf("\t");
    if (!l.startsWith(":") || tab < 0) continue;
    const [, , from, to] = l.slice(1, tab).split(" ");
    change.set(l.slice(tab + 1), { from, to });
  }
  return change;
}

/** Parses `git log --format=%x00%H --raw --no-abbrev`: the change of each commit, newest first. */
export function parseRawLog(out: string): Map<string, Change> {
  const commits = new Map<string, Change>();
  for (const chunk of out.split("\0")) {
    const [hash, ...raw] = lines(chunk);
    if (hash) commits.set(hash, parseRaw(raw));
  }
  return commits;
}

/** The changed paths, as one comparable string. */
export const pathsKey = (c: Change) => [...c.keys()].sort().join("\n");
/** The changed paths and their resulting contents, as one comparable string. */
export const resultKey = (c: Change) =>
  [...c]
    .map(([p, b]) => `${p} ${b.to}`)
    .sort()
    .join("\n");

async function patchIds(git: Git, patch: string): Promise<{ id: string; commit: string }[]> {
  if (!patch.trim()) return [];
  return parsePatchIds(await git.run(["patch-id", "--stable"], { input: patch }));
}

/** Patch ids of commits (diff against their first parent), as commit → id. */
async function commitPatchIds(git: Git, commits: string[]): Promise<Map<string, string>> {
  if (!commits.length) return new Map();
  const patch = await git.run(["diff-tree", "-p", "--stdin", ...DIFF], {
    input: commits.join("\n") + "\n",
  });
  return new Map((await patchIds(git, patch)).map((p) => [p.commit, p.id]));
}

/** Total size of the blobs of these changes (what a diff would read). */
async function blobBytes(git: Git, changes: Change[]): Promise<number> {
  const blobs = new Set<string>();
  for (const c of changes)
    for (const { from, to } of c.values())
      for (const b of [from, to]) if (!NULL_BLOB.test(b)) blobs.add(b);
  if (!blobs.size) return 0;
  const out = await git.run(["cat-file", "--batch-check=%(objectsize)"], {
    input: [...blobs].join("\n") + "\n",
  });
  return lines(out).reduce((n, l) => n + (Number(l) || 0), 0);
}

const rawLog = async (git: Git, range: string[]) =>
  parseRawLog(
    await git.run([
      "log",
      "--no-merges",
      "--format=%x00%H",
      "--raw",
      "--no-abbrev",
      ...DIFF,
      ...range,
    ]),
  );

/** Whether the work of `tip` is already in the commits of `remote` (see the file header). */
export async function detectMerged(
  git: Git,
  tip: string,
  remote: string,
  remoteTips: string[],
): Promise<Merged | undefined> {
  const mine = [tip, "--not", `--remotes=${remote}`];
  if (!lines(await git.run(["rev-list", ...mine])).length) return { how: "merge" };
  const theirs = ["--max-count", String(MAX_REMOTE_COMMITS), `--remotes=${remote}`, "--not", tip];

  // The oldest remote commit with the branch's tree (a merge commit on top may have it too).
  const tree = (await git.run(["rev-parse", `${tip}^{tree}`])).trim();
  const sameTree = lines(await git.run(["log", "--format=%H %T", ...theirs]))
    .map((l) => l.split(" "))
    .filter(([, t]) => t === tree);
  if (sameTree.length) return { how: "squash", as: sameTree[sameTree.length - 1][0] };

  const remoteChanges = await rawLog(git, theirs);
  const ownChanges = await rawLog(git, mine);
  const base = lines(await git.run(["merge-base", tip, ...remoteTips], { okCodes: [1] }))[0];
  const whole = base
    ? parseRaw(lines(await git.run(["diff", "--raw", "--no-abbrev", ...DIFF, base, tip])))
    : undefined;

  // Same files, same resulting contents.
  const byResult = new Map<string, string>();
  for (const [c, change] of remoteChanges) byResult.set(resultKey(change), c);
  const wholeAs = whole?.size ? byResult.get(resultKey(whole)) : undefined;
  if (wholeAs) return { how: "squash", as: wholeAs };
  const own = [...ownChanges.values()];
  if (own.length && own.every((c) => byResult.has(resultKey(c))))
    // git log lists newest first: the first one is the branch's last commit.
    return { how: "rebase", as: byResult.get(resultKey(own[0])) };

  // Same files, same patch: only for remote commits changing exactly the same files.
  const wanted = new Set([...own.map(pathsKey), ...(whole?.size ? [pathsKey(whole)] : [])]);
  const candidates = [...remoteChanges].filter(([, c]) => wanted.has(pathsKey(c)));
  if (!candidates.length) return undefined;
  const toDiff = [...candidates.map(([, c]) => c), ...own, ...(whole ? [whole] : [])];
  if ((await blobBytes(git, toDiff)) > MAX_PATCH_BYTES) return undefined;
  const remoteIds = await commitPatchIds(
    git,
    candidates.map(([c]) => c),
  );
  const byId = new Map([...remoteIds].map(([commit, id]) => [id, commit]));

  if (base && whole?.size && candidates.some(([, c]) => pathsKey(c) === pathsKey(whole))) {
    const [w] = await patchIds(git, await git.run(["diff", ...DIFF, base, tip]));
    const as = w && byId.get(w.id);
    if (as) return { how: "squash", as };
  }

  const ownCommits = [...ownChanges.keys()];
  if (!ownCommits.length) return undefined;
  const ownIds = await commitPatchIds(git, ownCommits);
  if (ownCommits.every((c) => byId.has(ownIds.get(c) ?? "")))
    return { how: "rebase", as: byId.get(ownIds.get(ownCommits[0])!) };
  return undefined;
}

/** Results by repository, branch tip and remote tips: a refresh recomputes nothing. */
const cache = new Map<string, Merged | null>();
/** Merged branches by repository and branch tip: stays true however the remote moves on. */
const mergedTips = new Map<string, Merged>();
/** Checks running, by the same key: a second refresh waits for the first one. */
const running = new Map<string, Promise<Merged | null>>();
const listeners = new Set<(root: string) => void>();

/**
 * Called with the repository root when a check that ran in the background found a merged
 * branch: the views listing refs should list them again (the next listing reads the cache).
 */
export function onMergedFound(listener: (root: string) => void): { dispose(): void } {
  listeners.add(listener);
  return { dispose: () => listeners.delete(listener) };
}

const tipKey = (git: Git, tip: string) => `${git.root}|${tip}`;

function check(git: Git, key: string, tip: string, remote: string, tips: string[]) {
  let task = running.get(key);
  if (!task) {
    task = detectMerged(git, tip, remote, tips)
      .then((found) => {
        if (cache.size >= MAX_CACHE) cache.clear();
        if (mergedTips.size >= MAX_CACHE) mergedTips.clear();
        cache.set(key, found ?? null);
        if (found) mergedTips.set(tipKey(git, tip), found);
        return found ?? null;
      })
      // A failed check leaves the branch unmarked; it is tried again on the next listing.
      .catch(() => null)
      .finally(() => running.delete(key));
    running.set(key, task);
  }
  return task;
}

/**
 * Sets `merged` and `mergedAs` on the local branches whose upstream is gone (in place). A check
 * not in the cache runs in the background unless `wait`: the views show the refs at once, and
 * {@link onMergedFound} tells them to list them again when a branch turns out merged.
 */
export async function markMerged(git: Git, all: Ref[], wait = false): Promise<void> {
  const candidates = all.filter((r) => r.kind === "head" && r.gone && r.upstream);
  if (!candidates.length) return;
  const remotes = lines(await git.run(["remote"]));
  await Promise.all(
    candidates.map(async (branch) => {
      const remote = remoteOf(branch.upstream!, remotes);
      if (!remote) return;
      const tips = all
        .filter((r) => r.kind === "remote" && r.name.startsWith(`${remote}/`))
        .map((r) => r.hash);
      if (!tips.length) return;
      const key = [git.root, branch.name, branch.hash, remote, [...tips].sort().join(",")].join(
        "|",
      );
      let found = mergedTips.get(tipKey(git, branch.hash)) ?? cache.get(key);
      if (found === undefined) {
        const task = check(git, key, branch.hash, remote, tips);
        if (!wait) {
          void task.then((f) => {
            if (f) for (const l of listeners) l(git.root);
          });
          return;
        }
        found = await task;
      }
      if (found) {
        branch.merged = found.how;
        if (found.as) branch.mergedAs = found.as;
      }
    }),
  );
}
