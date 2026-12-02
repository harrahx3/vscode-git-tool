// Pure logic of the tree mode of the Changes view: files of a group arranged by folder.
// No VS Code or DOM dependency (unit-tested).

export interface TreeFolder<T> {
  /** Folder path from the repository root, e.g. `src/shared` (single-child chains are merged). */
  dir: string;
  /** Label: the last segment, or several (`src/shared`) for a merged chain. */
  label: string;
  /** Nesting depth, 0 for a top-level folder. */
  depth: number;
  /** Every file below the folder, at any depth. */
  files: T[];
}

export type TreeNode<T> =
  ({ kind: "folder" } & TreeFolder<T>) | { kind: "file"; depth: number; file: T };

interface Dir<T> {
  name: string;
  dirs: Map<string, Dir<T>>;
  files: T[];
}

const count = <T>(d: Dir<T>): T[] => [...d.files, ...[...d.dirs.values()].flatMap(count)];

/**
 * Flattens the folder tree of `files` in display order: folders first, then files, each sorted by
 * name. A folder holding only one sub-folder and no file is merged with it (`a/b/c`), like the
 * Explorer's compact folders. Folders listed in `collapsed` (by `keyOf(dir)`) hide their content.
 */
export function buildTree<T>(
  files: readonly T[],
  pathOf: (f: T) => string,
  collapsed: ReadonlySet<string> = new Set(),
  keyOf: (dir: string) => string = (d) => d,
): TreeNode<T>[] {
  const root: Dir<T> = { name: "", dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = pathOf(f).split("/");
    parts.pop();
    let d = root;
    for (const p of parts) {
      let next = d.dirs.get(p);
      if (!next) d.dirs.set(p, (next = { name: p, dirs: new Map(), files: [] }));
      d = next;
    }
    d.files.push(f);
  }
  const out: TreeNode<T>[] = [];
  const byName = (a: string, b: string) => a.localeCompare(b);
  const walk = (d: Dir<T>, prefix: string, depth: number) => {
    for (const name of [...d.dirs.keys()].sort(byName)) {
      let cur = d.dirs.get(name)!;
      let label = name;
      while (!cur.files.length && cur.dirs.size === 1) {
        cur = [...cur.dirs.values()][0];
        label += `/${cur.name}`;
      }
      const dir = prefix ? `${prefix}/${label}` : label;
      out.push({ kind: "folder", dir, label, depth, files: count(cur) });
      if (!collapsed.has(keyOf(dir))) walk(cur, dir, depth + 1);
    }
    for (const file of [...d.files].sort((a, b) => byName(pathOf(a), pathOf(b))))
      out.push({ kind: "file", depth, file });
  };
  walk(root, "", 0);
  return out;
}
