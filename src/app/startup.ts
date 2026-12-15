import { homeDir } from "@tauri-apps/api/path";
import { pathInfo } from "../lib/fs";
import { launchPaths, onOpenRequests, takeOpenRequests, type LaunchPath } from "../lib/launch";
import { dirname, setHomeDir } from "../lib/path";
import { showToast } from "../state/dialogs";
import { useSettings } from "../state/settings";
import { newUntitledTab, openFile } from "../state/tabs";
import { openWorkspace, useWorkspace } from "../state/workspace";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Open what a launch names. The workspace becomes the first path's folder
 * (or the folder itself) when it is a folder, or when no workspace is open
 * (if the user cancels leaving the current one, nothing is opened);
 * files are opened in tabs, and one that does not exist as a new unsaved file
 * at that path.
 */
async function openLaunchPaths(args: LaunchPath[]): Promise<void> {
  const first = args[0];
  if (first.isDir || !useWorkspace.getState().root) {
    const workspace = first.isDir ? first.path : dirname(first.path);
    try {
      // Asks first about unsaved changes, like Open Folder. "Cancel" keeps the
      // workspace and drops the whole launch: its files belong to the other folder.
      if ((await pathInfo(workspace)).isDir && !(await openWorkspace(workspace))) return;
    } catch (err) {
      showToast(message(err));
    }
  }
  for (const arg of args) {
    if (arg.isDir) continue;
    try {
      if (arg.exists) await openFile(arg.path);
      else newUntitledTab(arg.path);
    } catch (err) {
      showToast(message(err));
    }
  }
}

/**
 * Decide what to show on launch:
 *   phanes            → the last workspace and its tabs
 *   phanes notes.md   → the file, with its folder as the workspace
 *   phanes ~/notes    → the folder as the workspace
 * A path that does not exist opens as a new unsaved file at that path.
 */
export async function startup(): Promise<void> {
  try {
    setHomeDir(await homeDir());
  } catch {
    // Paths are then shown in full.
  }

  const args = await launchPaths().catch(() => []);
  if (args.length) {
    await openLaunchPaths(args);
    return;
  }

  const last = useSettings.getState().lastWorkspace;
  if (last && (await pathInfo(last)).isDir) {
    try {
      await openWorkspace(last);
    } catch (err) {
      showToast(message(err));
    }
  }
}

let opening = false;
let again = false;

/** Open the paths later launches sent, one launch after the other. */
async function openRequests(): Promise<void> {
  if (opening) {
    again = true;
    return;
  }
  opening = true;
  try {
    do {
      again = false;
      for (const args of await takeOpenRequests().catch(() => [])) await openLaunchPaths(args);
    } while (again);
  } finally {
    opening = false;
  }
}

/**
 * `phanes notes.md` while Phanes runs opens the file here (the window comes
 * to the front from Rust). Once, after `startup`: launches that came while
 * Phanes was starting are waiting in the queue.
 */
export async function installOpenRequests(): Promise<void> {
  await onOpenRequests(() => void openRequests());
  await openRequests();
}
