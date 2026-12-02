import { describe, expect, it } from "vitest";
import { buildTree } from "../../src/shared/changeTree";

const p = (s: string) => s;

describe("buildTree", () => {
  it("lists folders first, merges single-child chains and counts files below", () => {
    const t = buildTree(["a/b/c/x.ts", "a/b/c/y.ts", "src/z.ts", "README.md"], p);
    expect(
      t.map((n) =>
        n.kind === "folder" ? `D:${n.dir}:${n.depth}:${n.files.length}` : `F:${n.file}:${n.depth}`,
      ),
    ).toEqual([
      "D:a/b/c:0:2",
      "F:a/b/c/x.ts:1",
      "F:a/b/c/y.ts:1",
      "D:src:0:1",
      "F:src/z.ts:1",
      "F:README.md:0",
    ]);
  });
  it("hides the content of collapsed folders", () => {
    const t = buildTree(["a/x.ts", "a/b/y.ts"], p, new Set(["a"]));
    expect(t).toHaveLength(1);
  });
});
