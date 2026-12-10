import { describe, expect, it } from "vitest";
import { layoutGraph, parsePinnedBranches, pinnedLanes } from "../../src/shared/graph";

const c = (hash: string, ...parents: string[]) => ({ hash, parents });

describe("layoutGraph", () => {
  it("keeps a linear history in lane 0 with one colour", () => {
    const rows = layoutGraph([c("c", "b"), c("b", "a"), c("a")]);
    expect(rows.map((r) => r.col)).toEqual([0, 0, 0]);
    expect(new Set(rows.map((r) => r.color)).size).toBe(1);
    // The root commit has an incoming line from the top and nothing below.
    expect(rows[2].segments).toEqual([{ x1: 0, y1: 0, x2: 0, y2: 0.5, color: 0 }]);
    // The tip has no line above it.
    expect(rows[0].segments.some((s) => s.y1 === 0)).toBe(false);
  });

  it("opens a lane for the second parent of a merge and closes it at the fork", () => {
    //  m  merge of b into a2
    //  |\
    //  a2 b
    //  |/
    //  a1
    const rows = layoutGraph([c("m", "a2", "b"), c("a2", "a1"), c("b", "a1"), c("a1")]);
    expect(rows.map((r) => r.col)).toEqual([0, 0, 1, 0]);
    expect(rows[0].width).toBe(2);
    expect(rows[0].segments).toContainEqual({ x1: 0, y1: 0.5, x2: 1, y2: 1, color: rows[2].color });
    // b's first parent a1 is already awaited in lane 0: b bends back into it.
    expect(rows[2].segments).toContainEqual({ x1: 1, y1: 0.5, x2: 0, y2: 1, color: rows[2].color });
    expect(rows[3].width).toBe(1);
    expect(rows[2].color).not.toBe(rows[0].color);
  });

  it("gives two branch tips their own lanes and reuses freed lanes", () => {
    const rows = layoutGraph([
      c("x", "base"),
      c("y", "base"),
      c("base", "root"),
      c("z"),
      c("root"),
    ]);
    expect(rows.map((r) => r.col)).toEqual([0, 1, 0, 1, 0]);
    // y's parent is already awaited in lane 0: y bends into it at once, freeing lane 1 for z.
    expect(rows[1].segments).toContainEqual({ x1: 1, y1: 0.5, x2: 0, y2: 1, color: rows[1].color });
    expect(rows[2].width).toBe(1);
  });

  it("tolerates parents outside the loaded range (lane runs to the bottom)", () => {
    const rows = layoutGraph([c("b", "missing")]);
    expect(rows[0].segments).toEqual([{ x1: 0, y1: 0.5, x2: 0, y2: 1, color: 0 }]);
  });
});

describe("layoutGraph — branch tips", () => {
  it("starts a tip in a new lane, not under the commit that just left its lane (squash merge)", () => {
    //  m   merge of the squash commit s into dev
    //  |\
    //  | s   squash commit, parent = base
    //  |/
    //  | t   stale local branch (squashed into s), parent = base
    //  |/
    //  base
    const rows = layoutGraph([c("m", "base", "s"), c("s", "base"), c("t", "base"), c("base")]);
    expect(rows.map((r) => r.col)).toEqual([0, 1, 2, 0]);
    expect(rows[2].width).toBe(3);
    // t has no line above its dot: it is a tip.
    expect(rows[2].segments.some((s) => s.y1 === 0 && s.x2 === 2)).toBe(false);
    // t bends into the base's lane.
    expect(rows[2].segments).toContainEqual({ x1: 2, y1: 0.5, x2: 0, y2: 1, color: rows[2].color });
  });

  it("does not put a tip right under a root commit", () => {
    const rows = layoutGraph([c("a"), c("b")]);
    expect(rows.map((r) => r.col)).toEqual([0, 1]);
  });
});

describe("layoutGraph — main and dev pinned to the left", () => {
  const head = (name: string, hash: string) => ({ name, kind: "head", hash });
  const remote = (name: string, hash: string) => ({ name, kind: "remote", hash });
  const cols = (commits: ReturnType<typeof c>[], refs: ReturnType<typeof head>[]) =>
    layoutGraph(commits, pinnedLanes(commits, refs)).map((r) => r.col);

  it("puts main in lane 0 even when a newer feature branch comes first", () => {
    const commits = [c("f2", "f1"), c("f1", "m2"), c("m2", "m1"), c("m1")];
    expect(cols(commits, [])).toEqual([0, 0, 0, 0]);
    expect(cols(commits, [head("main", "m2"), head("feature", "f2")])).toEqual([1, 1, 0, 0]);
  });

  it("orders main, then dev, then the other branches", () => {
    const commits = [c("f", "d2"), c("d2", "d1"), c("m2", "m1"), c("d1", "m1"), c("m1")];
    const refs = [head("feature", "f"), head("dev", "d2"), head("main", "m2")];
    expect(cols(commits, refs)).toEqual([2, 1, 0, 1, 0]);
    const rows = layoutGraph(commits, pinnedLanes(commits, refs));
    // Fixed colours: main 0, dev 1.
    expect(rows[2].color).toBe(0);
    expect(rows[1].color).toBe(1);
  });

  it("keeps main's lane when a branch forked from it was drawn first", () => {
    const commits = [c("f", "m1"), c("m2", "m1"), c("m1")];
    expect(cols(commits, [head("main", "m2")])).toEqual([1, 0, 0]);
  });

  it("accepts master and remote branches, taking the newest tip", () => {
    const commits = [c("o", "l"), c("l", "r"), c("r")];
    const pinned = pinnedLanes(commits, [head("master", "l"), remote("origin/master", "o")]);
    expect([...pinned]).toEqual([
      ["o", 0],
      ["l", 0],
      ["r", 0],
    ]);
  });

  it("does not pin dev when it is already on main's chain", () => {
    const commits = [c("m2", "m1"), c("m1")];
    const pinned = pinnedLanes(commits, [head("main", "m2"), head("develop", "m1")]);
    expect(new Set(pinned.values())).toEqual(new Set([0]));
  });

  it("frees dev's lane for other branches once dev's chain has ended", () => {
    //  d1 dev, forked from m2; x is an unrelated root drawn after d1 has joined main.
    const commits = [c("m3", "m2"), c("d1", "m2"), c("m2", "m1"), c("x"), c("m1")];
    const refs = [head("main", "m3"), head("dev", "d1")];
    expect(cols(commits, refs)).toEqual([0, 1, 0, 1, 0]);
  });
});

describe("graphPinnedBranches setting", () => {
  it("splits each entry on commas and spaces and drops empty entries", () => {
    expect(parsePinnedBranches(["main, master", " release  trunk ", ""])).toEqual([
      ["main", "master"],
      ["release", "trunk"],
    ]);
  });

  it("falls back to main/master then dev for a missing or malformed value", () => {
    const fallback = [
      ["main", "master"],
      ["dev", "develop", "development"],
    ];
    expect(parsePinnedBranches(undefined)).toEqual(fallback);
    expect(parsePinnedBranches("main")).toEqual(fallback);
    expect(parsePinnedBranches([1, 2])).toEqual(fallback);
  });

  it("pins nothing for an empty list", () => {
    const commits = [c("f", "m"), c("m")];
    const pinned = pinnedLanes(commits, [{ name: "main", kind: "head", hash: "m" }], []);
    expect(pinned.size).toBe(0);
    expect(layoutGraph(commits, pinned).map((r) => r.col)).toEqual([0, 0]);
  });

  it("follows custom names and their order", () => {
    const commits = [c("f", "r"), c("r", "t"), c("t")];
    const refs = [
      { name: "trunk", kind: "head", hash: "t" },
      { name: "origin/release", kind: "remote", hash: "r" },
      { name: "feature", kind: "head", hash: "f" },
    ];
    const groups = parsePinnedBranches(["trunk", "release"]);
    const rows = layoutGraph(commits, pinnedLanes(commits, refs, groups));
    expect(rows.map((r) => r.col)).toEqual([2, 1, 0]);
  });
});
