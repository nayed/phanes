import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface LaunchPath {
  path: string;
  exists: boolean;
  isDir: boolean;
}

/** The paths given on the command line, already absolute (see src-tauri/src/cli.rs). */
export const launchPaths = () => invoke<LaunchPath[]>("launch_paths");

/**
 * Paths of later launches (`phanes notes.md` while Phanes runs, see
 * src-tauri/src/single_instance.rs), one list per launch, taken out of the
 * queue: each comes once.
 */
export const takeOpenRequests = () => invoke<LaunchPath[][]>("take_open_requests");

/** Called when later launches have sent paths; take them with `takeOpenRequests`. */
export const onOpenRequests = (fn: () => void) => listen("open-requests", () => fn());
