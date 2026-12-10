// Messages exchanged between the extension host and the two webviews.
import type { Commit, CommitDetails, FileStatus, HeadInfo, LogFilter, Ref } from "./types";

export interface RepoEntry {
  root: string;
  name: string;
}

// ---- Log view -------------------------------------------------------------------------------

export type LogToWebview =
  | { type: "repos"; repos: RepoEntry[]; current?: string }
  | {
      type: "refs";
      head: HeadInfo;
      refs: Ref[];
      /** Branch names kept in the leftmost graph lanes, one group per lane (default when absent). */
      pinnedBranches?: string[][];
    }
  | {
      type: "commits";
      /** Echo of the request id, so a slow answer to an outdated query is dropped. */
      requestId: number;
      commits: Commit[];
      /** False when the filter breaks the ancestry (text/author), the graph is then hidden. */
      graph: boolean;
      hasMore: boolean;
    }
  | { type: "details"; details: CommitDetails }
  | { type: "setFilter"; filter: LogFilter; select?: string }
  | { type: "select"; hash: string }
  | { type: "error"; message: string };

export type LogFromWebview =
  | { type: "ready" }
  | { type: "query"; requestId: number; filter: LogFilter; limit: number }
  | { type: "details"; hash: string }
  /** Selected commits, newest first: the multi-commit menu commands act on them. */
  | { type: "selection"; hashes: string[] }
  | { type: "openDiff"; hash: string; parent?: string; path: string; oldPath?: string }
  | { type: "selectRepo"; root: string }
  | { type: "refresh" }
  /** Runs one of the toolbar commands (see LOG_TOOLBAR_COMMANDS). */
  | { type: "command"; command: string };

/** Commands the Log toolbar may run through the host. */
export const LOG_TOOLBAR_COMMANDS = [
  "gitTool.newBranch",
  "gitTool.checkout",
  "gitTool.newTag",
  "gitTool.compareBranches",
  "gitTool.fetch",
  "gitTool.update",
  "gitTool.push",
  "gitTool.branches",
];

// ---- Commit view ----------------------------------------------------------------------------

export interface Changelist {
  name: string;
  active: boolean;
}

/** A changed file in the Commit view's list. */
export interface ChangeRow {
  path: string;
  oldPath?: string;
  /** Status letter: M, A, D, R, C, T, U (conflict) or ? (unversioned). */
  status: FileStatus;
  included: boolean;
  untracked: boolean;
  conflict: boolean;
}

/** A group of the list: a changelist, the unversioned files or the merge conflicts. */
export interface ChangeListView {
  /** Repository of the group (several are listed in workspace scope "all"). */
  root?: string;
  /** Stable key, also used in the selection (see `groupKey` in changeGroups.ts). */
  key: string;
  name: string;
  kind: "changelist" | "unversioned" | "conflicts";
  active: boolean;
  files: ChangeRow[];
}

/** Header above the groups of one repository, when the Commit view lists several. */
export interface RepoHeader {
  root: string;
  name: string;
  branch?: string;
  ahead?: number;
  /** Operation in progress, conflicts, error. */
  notice?: string;
}

/** A file of a repository, as the webview names it in its messages. */
export interface FileRef {
  root?: string;
  path: string;
}

/** What the Commit view shows: the message box state and the changed files below it. */
export interface CommitViewState {
  repoName?: string;
  branch?: string;
  /** Files ticked for the next commit, and all changed files. */
  included: number;
  total: number;
  /** Last commit message, offered when Amend is ticked. */
  lastMessage?: string;
  /** Unpushed commits on the current branch. */
  ahead?: number;
  lists: ChangeListView[];
  /** One entry per repository, only when the view lists several. */
  repos?: RepoHeader[];
  /** Files whose only change is line endings (setting gitTool.hideLineEndingChanges). */
  eolOnly?: { count: number; shown: boolean };
  /** Shown above the list: no repository, no changes, an operation in progress… */
  notice?: string;
}

/** Commands the Commit view's rows may run through the host (clicks and inline buttons). */
export const COMMIT_ROW_COMMANDS = [
  "gitTool.change.diff",
  "gitTool.change.open",
  "gitTool.change.rollback",
  "gitTool.change.delete",
  "gitTool.change.resolve",
  "gitTool.operation.resolve",
] as const;
export type CommitRowCommand = (typeof COMMIT_ROW_COMMANDS)[number];

/** The `data-vscode-context` of a row, also the argument of the row's commands. */
export type RowContext =
  | {
      webviewSection: "change";
      root?: string;
      path: string;
      /** Name of the row's group. */
      list: string;
      untracked: boolean;
      conflict: boolean;
    }
  | { webviewSection: "changelist"; root?: string; list: string; active: boolean; empty: boolean }
  | { webviewSection: "unversioned"; root?: string }
  | { webviewSection: "conflicts"; root?: string }
  | { webviewSection: "folder"; root?: undefined };

export type CommitToWebview =
  | { type: "state"; state: CommitViewState }
  | { type: "busy"; busy: boolean; label?: string }
  | { type: "committed" }
  | { type: "error"; message: string };

export type CommitFromWebview =
  | { type: "ready" }
  | { type: "commit"; message: string; amend: boolean; push: boolean }
  /** Ticks or unticks files for the next commit. */
  | { type: "include"; files: FileRef[]; on: boolean }
  /** Selected rows (file and group keys, see changeGroups.ts): menu commands act on them. */
  | { type: "selection"; keys: string[] }
  /** Files dropped on a changelist. */
  | { type: "move"; root?: string; paths: string[]; list: string }
  | { type: "run"; command: CommitRowCommand; target: RowContext }
  /** Lists (or hides again) the files whose only change is line endings. */
  | { type: "showEol"; on: boolean }
  /** What the list drew (for the integration tests): file paths and the notice. */
  | { type: "status"; files: string[]; notice?: string };
