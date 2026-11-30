// Branches merged on the remote by squash, rebase or merge, against real temporary repositories:
// a bare "remote", a clone that makes the branches, and a second clone that merges them like
// GitLab would (then deletes the remote branch).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { refs } from "../../src/extension/git/queries";
import { Git } from "../../src/extension/git/runner";
import { mergedTooltip } from "../../src/shared/merged";

let dir: string;
let local: Git;
let server: Git;

async function repo(path: string): Promise<Git> {
  const git = new Git(path, "git");
  await git.run(["config", "user.name", "Test User"]);
  await git.run(["config", "user.email", "test@example.invalid"]);
  await git.run(["config", "commit.gpgsign", "false"]);
  return git;
}

async function commit(git: Git, file: string, text: string, message = file) {
  writeFileSync(join(git.root, file), text);
  await git.run(["add", "-A"]);
  await git.run(["commit", "-q", "-m", message]);
}

/** Pushes `name` from the local clone with two commits on top of main. */
async function pushBranch(name: string) {
  await local.run(["switch", "-q", "-c", name, "main"]);
  await commit(local, `${name}-1.txt`, "one\n");
  await commit(local, `${name}-2.txt`, "two\n");
  await local.run(["push", "-q", "-u", "origin", name]);
  await local.run(["switch", "-q", "main"]);
}

/** On the server clone: merges `name` into main the given way, then deletes the remote branch. */
async function mergeOnServer(name: string, how: "squash" | "rebase" | "merge") {
  await server.run(["fetch", "-q", "origin"]);
  await server.run(["switch", "-q", "-C", "main", "origin/main"]);
  if (how === "squash") {
    await server.run(["merge", "-q", "--squash", `origin/${name}`]);
    await server.run(["commit", "-q", "-m", `Squashed ${name}`]);
  } else if (how === "rebase") {
    await server.run(["cherry-pick", `main..origin/${name}`]);
  } else {
    await server.run(["merge", "-q", "--no-ff", "-m", `Merge ${name}`, `origin/${name}`]);
  }
  await server.run(["push", "-q", "origin", "main"]);
  await server.run(["push", "-q", "origin", "--delete", name]);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "git-tool-merged-"));
  const bare = join(dir, "remote.git");
  await new Git(dir, "git").run(["init", "-q", "--bare", "-b", "main", bare]);
  await new Git(dir, "git").run(["clone", "-q", bare, join(dir, "local")]);
  local = await repo(join(dir, "local"));
  await local.run(["switch", "-q", "-c", "main"]);
  await commit(local, "base.txt", "base\n");
  await local.run(["push", "-q", "-u", "origin", "main"]);
  await new Git(dir, "git").run(["clone", "-q", bare, join(dir, "server")]);
  server = await repo(join(dir, "server"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const branch = async (name: string) =>
  (await refs(local, { waitMerged: true })).find((r) => r.kind === "head" && r.name === name)!;

describe("merged branches", () => {
  it("marks a branch squashed into the remote's main, even after main moved on", async () => {
    await pushBranch("feat");
    await commit(server, "other.txt", "x\n", "unrelated");
    await server.run(["push", "-q", "origin", "main"]);
    await mergeOnServer("feat", "squash");
    await local.run(["fetch", "-q", "--prune"]);
    const b = await branch("feat");
    expect(b).toMatchObject({ gone: true, merged: "squash" });
    const squash = (await server.run(["rev-parse", "HEAD"])).trim();
    expect(b.mergedAs).toBe(squash);
    expect(mergedTooltip(b)).toContain(`commit ${squash.slice(0, 8)}`);
  });

  it("marks a squashed branch when main changed the same file meanwhile (same patch)", async () => {
    const ten = Array.from({ length: 10 }, (_, i) => `line ${i}`);
    await commit(local, "shared.txt", ten.join("\n") + "\n");
    await local.run(["push", "-q", "origin", "main"]);
    await local.run(["switch", "-q", "-c", "feat"]);
    await commit(local, "shared.txt", ["changed 0", ...ten.slice(1)].join("\n") + "\n");
    await local.run(["push", "-q", "-u", "origin", "feat"]);
    await local.run(["switch", "-q", "main"]);
    await server.run(["pull", "-q", "origin", "main"]);
    await commit(server, "shared.txt", [...ten.slice(0, 9), "changed 9"].join("\n") + "\n");
    await server.run(["push", "-q", "origin", "main"]);
    await mergeOnServer("feat", "squash");
    await local.run(["fetch", "-q", "--prune"]);
    expect((await branch("feat")).merged).toBe("squash");
  });

  it("marks a squashed branch whose tree is the squash commit's (no change on main)", async () => {
    await pushBranch("feat");
    await mergeOnServer("feat", "squash");
    await local.run(["fetch", "-q", "--prune"]);
    expect((await branch("feat")).merged).toBe("squash");
  });

  it("marks rebased and merged branches", async () => {
    await pushBranch("rebased");
    await pushBranch("merged");
    await commit(server, "other.txt", "x\n", "unrelated");
    await server.run(["push", "-q", "origin", "main"]);
    await mergeOnServer("rebased", "rebase");
    await mergeOnServer("merged", "merge");
    await local.run(["fetch", "-q", "--prune"]);
    expect((await branch("rebased")).merged).toBe("rebase");
    expect((await branch("merged")).merged).toBe("merge");
  });

  it("leaves alone a gone branch with work that is not on the remote", async () => {
    await pushBranch("feat");
    await mergeOnServer("feat", "squash");
    await local.run(["switch", "-q", "feat"]);
    await commit(local, "late.txt", "late\n");
    await local.run(["switch", "-q", "main"]);
    await local.run(["fetch", "-q", "--prune"]);
    const b = await branch("feat");
    expect(b.gone).toBe(true);
    expect(b.merged).toBeUndefined();
  });

  it("leaves alone branches whose upstream still exists", async () => {
    await pushBranch("feat");
    expect((await branch("feat")).merged).toBeUndefined();
  });
});
