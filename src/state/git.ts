/**
 * Git status tints in the tree (docs/PHANES.md, the "Git status" bullet of "Workspace sidebar"):
 * which files of the workspace are modified, added, untracked… and which
 * folders hold such files. Read with the system's git (`git_status` in
 * fs.rs) when the workspace opens, after changes (in the files or in `.git`,
 * which diskChanges.ts watches) and when the window gets focus back.
 */
import { create } from "zustand";
import { gitStatus, onFilesChanged, type GitState } from "../lib/fs";
import { dirname, isInside } from "../lib/path";
import { useWorkspace } from "./workspace";

/** What a row shows: a file's own state, or a folder's strongest one inside. */
export type GitTint = "conflicted" | "modified" | "added" | "untracked" | "renamed";

interface GitStore {
  /** The `.git` folders of the workspace's repository (or of those inside it). */
  gitDirs: string[];
  files: Map<string, GitTint>;
  folders: Map<string, GitTint>;
  /** Untracked folders: everything inside is untracked. */
  untrackedDirs: string[];
}

export const useGit = create<GitStore>(() => ({
  gitDirs: [],
  files: new Map(),
  folders: new Map(),
  untrackedDirs: [],
}));

/** Which tint wins in a folder: conflicts, then changes, then new files. */
const RANK: Record<GitTint, number> = { conflicted: 4, modified: 3, renamed: 2, added: 1, untracked: 0 };

/** A deleted file isn't in the tree; its folder shows it as a change. */
const tintOf = (state: GitState): GitTint => (state === "deleted" ? "modified" : state);

/** The tint of a tree row. */
export function gitTintOf(s: GitStore, path: string, isDir: boolean): GitTint | undefined {
  const own = isDir ? (s.folders.get(path) ?? s.files.get(path)) : s.files.get(path);
  if (own) return own;
  return s.untrackedDirs.some((dir) => isInside(path, dir)) ? "untracked" : undefined;
}

let running = false;
let again = false;
let timer: number | undefined;
let focusTimer: number | undefined;
/** When the last read finished. */
let lastRead = 0;
/** Window focus reads at most this often (a big repository's status takes a while). */
const FOCUS_INTERVAL_MS = 5000;

/**
 * Read the status now, or again once the running read is done: reads never
 * overlap, and a request during one is never lost. The last check of
 * `again` and clearing `running` happen together, with no await between, so
 * no request can fall in a gap.
 */
async function refresh(): Promise<void> {
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    do {
      again = false;
      await readStatus();
    } while (again);
  } finally {
    running = false;
    lastRead = Date.now();
  }
}

/** The folders the tree shows (loaded listings): where repositories inside a workspace are looked for. */
function shownDirs(): string[] {
  const dirs: string[] = [];
  for (const entries of Object.values(useWorkspace.getState().children)) {
    for (const entry of entries) if (entry.kind === "directory") dirs.push(entry.path);
  }
  return dirs;
}

/**
 * Where the tree shows a path git reports (git's are real paths): the path
 * itself, and the same file under each shown folder that links to a folder
 * holding it.
 */
function shownPaths(path: string, aliases: Array<{ shown: string; real: string }>): string[] {
  const paths = [path];
  for (const { shown, real } of aliases) {
    if (isInside(path, real)) paths.push(shown + path.slice(real.length));
  }
  return paths;
}

/** One read of the workspace's git status into the store. */
async function readStatus(): Promise<void> {
  const root = useWorkspace.getState().root;
  const status = root ? await gitStatus(root, shownDirs()).catch(() => null) : null;
  if (useWorkspace.getState().root !== root) {
    again = true; // another workspace meanwhile: read that one
    return;
  }
  const files = new Map<string, GitTint>();
  const folders = new Map<string, GitTint>();
  const untrackedDirs: string[] = [];
  const entries = (status?.entries ?? []).flatMap((entry) =>
    shownPaths(entry.path, status?.aliases ?? []).map((path) => ({ ...entry, path })),
  );
  for (const entry of entries) {
    const tint = tintOf(entry.state);
    if (entry.isDir) untrackedDirs.push(entry.path);
    else if (entry.state !== "deleted") files.set(entry.path, tint);
    // Every folder up to the workspace shows the strongest tint inside.
    for (let dir = entry.isDir ? entry.path : dirname(entry.path); root && isInside(dir, root) && dir !== root; dir = dirname(dir)) {
      const had = folders.get(dir);
      if (!had || RANK[tint] > RANK[had]) folders.set(dir, tint);
    }
  }
  useGit.setState({ gitDirs: status?.repos.map((r) => r.gitDir) ?? [], files, folders, untrackedDirs });
}

function refreshSoon(): void {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void refresh(), 300);
}

/**
 * The window got focus back: something may have changed where the watcher
 * doesn't look. Read again, but not more than once every few seconds
 * (switching windows back and forth); a focus too soon reads when the
 * interval is up.
 */
function refreshOnFocus(): void {
  if (focusTimer !== undefined) return; // one already waits
  const wait = Math.max(0, lastRead + FOCUS_INTERVAL_MS - Date.now());
  focusTimer = window.setTimeout(() => {
    focusTimer = undefined;
    void refresh();
  }, Math.max(wait, 300));
}

/** Start following the git status. Once, at startup. */
export function installGit(): void {
  useWorkspace.subscribe((s, prev) => {
    if (s.root === prev.root) return;
    useGit.setState({ gitDirs: [], files: new Map(), folders: new Map(), untrackedDirs: [] });
    void refresh();
  });
  // A folder expanded may show repositories inside a workspace that isn't one.
  useWorkspace.subscribe((s, prev) => {
    if (s.root === prev.root && s.expanded !== prev.expanded) refreshSoon();
  });
  void onFilesChanged(() => refreshSoon());
  window.addEventListener("focus", refreshOnFocus);
  void refresh();
}
