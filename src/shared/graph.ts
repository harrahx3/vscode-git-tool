// Lane layout of the commit graph. Pure, tested in test/unit/graph.test.ts.
//
// Commits arrive children-first (git log --date-order or --topo-order). Each lane holds the hash
// of the commit it is waiting for. A commit takes the leftmost lane waiting for it; any other
// lane waiting for it converges into it. Its first parent continues in its lane (same colour);
// further parents (merges) go to the lane already waiting for them or to a new lane.
//
// A branch tip (a commit no lane waits for) never takes a lane freed on the row just above: its dot
// would sit right under that row's commit, as if it were its parent. A squash merge shows why: the
// squash commit leaves its lane for the base, and the stale local branch starts on the next row.
//
// Pinned lanes: the first-parent chain of main/master always runs in lane 0 and the one of dev in
// lane 1 (see pinnedLanes; the names come from the `gitTool.graphPinnedBranches` setting). Those lanes are kept free for them until their chain ends; the other
// branches start at the first lane after them.

/** Vertical positions within a row: top edge, centre (the commit dot), bottom edge. */
export type RowY = 0 | 0.5 | 1;

export interface Segment {
  x1: number;
  y1: RowY;
  x2: number;
  y2: RowY;
  /** Colour index (cycle it through a palette). */
  color: number;
}

export interface GraphRow {
  /** Lane of the commit dot. */
  col: number;
  color: number;
  /** Number of lanes the row spans. */
  width: number;
  segments: Segment[];
}

type GraphCommit = { hash: string; parents: string[] };

/** Default of the `gitTool.graphPinnedBranches` setting: one entry per lane, in lane order. */
export const PINNED_BRANCHES_SETTING = ["main, master", "dev, develop, development"];

/**
 * Reads the `gitTool.graphPinnedBranches` setting: one entry per lane, alternative names
 * separated by commas or spaces (git branch names contain neither spaces nor commas in practice).
 * Anything that is not a list of strings gives the default; empty entries are dropped.
 */
export function parsePinnedBranches(setting: unknown): string[][] {
  const entries =
    Array.isArray(setting) && setting.every((e) => typeof e === "string")
      ? setting
      : PINNED_BRANCHES_SETTING;
  return entries.map((e) => e.split(/[\s,]+/).filter(Boolean)).filter((names) => names.length > 0);
}

/**
 * Lane of each commit on a pinned branch's first-parent chain: by default main/master → 0,
 * dev → 1 (the next free index when one is missing). Each group of names takes the matching ref
 * (local branch or remote `<remote>/<name>`) newest in `commits`; a chain stops where it reaches
 * an earlier one.
 */
export function pinnedLanes(
  commits: GraphCommit[],
  refs: { name: string; kind: string; hash: string }[],
  groups: string[][] = parsePinnedBranches(undefined),
): Map<string, number> {
  const index = new Map(commits.map((c, i) => [c.hash, i]));
  const pinned = new Map<string, number>();
  const branchName = (r: { name: string; kind: string }): string | undefined =>
    r.kind === "head" ? r.name : r.kind === "remote" ? r.name.replace(/^[^/]+\//, "") : undefined;
  for (const names of groups) {
    const tips = refs
      .filter((r) => names.includes(branchName(r) ?? "") && index.has(r.hash))
      .map((r) => index.get(r.hash)!);
    if (!tips.length) continue;
    const lane = new Set(pinned.values()).size;
    let i: number | undefined = Math.min(...tips);
    if (pinned.has(commits[i].hash)) continue;
    while (i !== undefined && !pinned.has(commits[i].hash)) {
      pinned.set(commits[i].hash, lane);
      const first: string | undefined = commits[i].parents[0];
      i = first === undefined ? undefined : index.get(first);
    }
  }
  return pinned;
}

/** `pinned`: lane forced for some commits (see pinnedLanes); those lanes are kept for them. */
export function layoutGraph(
  commits: GraphCommit[],
  pinned: Map<string, number> = new Map(),
): GraphRow[] {
  const lanes: (string | null)[] = [];
  const laneColor: number[] = [];
  const rows: GraphRow[] = [];

  // Each pinned chain in log order (children first), and how far it has been drawn.
  const chains: string[][] = [];
  for (const c of commits) {
    const p = pinned.get(c.hash);
    if (p !== undefined) (chains[p] ??= []).push(c.hash);
  }
  const drawn = Array.from(chains, () => 0);
  /** Pinned lanes keep their colour index; the others start after them. */
  let nextColor = chains.length;
  /** A pinned lane is kept until its whole chain is drawn. */
  const reserved = (i: number): boolean => i < chains.length && drawn[i] < (chains[i]?.length ?? 0);
  /** The pinned lane awaiting `hash` next, if it is free for it. */
  const pinnedLaneFor = (hash: string): number | undefined => {
    const p = pinned.get(hash);
    if (p === undefined || chains[p][drawn[p]] !== hash) return undefined;
    return lanes[p] == null || lanes[p] === hash ? p : undefined;
  };

  /** Lanes that held a line on the previous row and are free now. */
  let justFreed = new Set<number>();

  /** The leftmost free lane, skipping `avoid` and pinned lanes; grows the lane list when needed. */
  const allocate = (avoid?: Set<number>): number => {
    const skip = (i: number) => avoid?.has(i) || reserved(i);
    let i = 0;
    while (i < lanes.length && (lanes[i] != null || skip(i))) i++;
    while (skip(i) && i >= lanes.length) i++;
    while (lanes.length <= i) lanes.push(null);
    return i;
  };

  for (const commit of commits) {
    const segments: Segment[] = [];
    const widthBefore = lanes.length;
    const busyBefore = lanes.flatMap((l, i) => (l == null ? [] : [i]));

    // Top half: every live lane runs down to the centre, those waiting for this commit bend in.
    let col = pinnedLaneFor(commit.hash) ?? -1;
    if (col >= 0) {
      while (lanes.length <= col) lanes.push(null);
      if (lanes[col] !== commit.hash) laneColor[col] = col;
      drawn[col]++;
    }
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] === commit.hash && col < 0) col = i;
    }
    if (col < 0) {
      col = allocate(justFreed);
      laneColor[col] = nextColor++;
    }
    for (let i = 0; i < lanes.length; i++) {
      const waiting = lanes[i];
      if (waiting == null) continue;
      const target = waiting === commit.hash ? col : i;
      segments.push({ x1: i, y1: 0, x2: target, y2: 0.5, color: laneColor[i] });
      if (waiting === commit.hash) lanes[i] = null;
    }
    const color = laneColor[col];

    // Bottom half: parents.
    const fresh = new Set<number>();
    const [first, ...others] = commit.parents;
    if (first !== undefined) {
      // A pinned chain keeps its lane even when another lane already waits for the parent.
      const existing = pinnedLaneFor(first) ?? lanes.indexOf(first);
      if (existing >= 0 && existing !== col) {
        if (lanes[existing] == null) {
          lanes[existing] = first;
          laneColor[existing] = existing;
          fresh.add(existing);
        }
        segments.push({ x1: col, y1: 0.5, x2: existing, y2: 1, color });
      } else {
        lanes[col] = first;
        laneColor[col] = color;
        fresh.add(col);
        segments.push({ x1: col, y1: 0.5, x2: col, y2: 1, color });
      }
    }
    for (const parent of others) {
      let lane = pinnedLaneFor(parent) ?? lanes.indexOf(parent);
      if (lane >= 0 && lanes[lane] == null) {
        lanes[lane] = parent;
        laneColor[lane] = lane;
        fresh.add(lane);
      } else if (lane < 0) {
        lane = allocate();
        lanes[lane] = parent;
        laneColor[lane] = nextColor++;
        fresh.add(lane);
      }
      segments.push({ x1: col, y1: 0.5, x2: lane, y2: 1, color: laneColor[lane] });
    }
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] != null && !fresh.has(i) && i !== col) {
        segments.push({ x1: i, y1: 0.5, x2: i, y2: 1, color: laneColor[i] });
      }
    }

    justFreed = new Set([...busyBefore, col].filter((i) => !lanes[i]));
    while (lanes.length && lanes[lanes.length - 1] == null) lanes.pop();
    const width = Math.max(widthBefore, lanes.length, col + 1);
    rows.push({ col, color, width, segments });
  }
  return rows;
}
