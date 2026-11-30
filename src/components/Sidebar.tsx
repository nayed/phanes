import { FolderOpen, FolderPlus, Search } from "lucide-react";
import { runCommand } from "../commands/registry";
import { tildify } from "../lib/path";
import { hideSearch, showSearch, useSearch } from "../state/search";
import { useWorkspace } from "../state/workspace";
import { FileTree } from "./FileTree";
import { SearchView } from "./SearchView";

interface Props {
  activePath: string | null;
  onOpenFile: (path: string) => void;
}

/** The workspace sidebar: header with the folder path, then the file tree or the search view. */
export function Sidebar({ activePath, onOpenFile }: Props) {
  const root = useWorkspace((s) => s.root);
  const searching = useSearch((s) => s.open);

  return (
    <aside className="sidebar" aria-label="Workspace">
      <div className="sidebar-header">
        <div className="sidebar-heading">
          <span className="sidebar-label">Workspace</span>
          <span className="sidebar-path" title={root ?? undefined}>
            {root ? tildify(root) : "No folder open"}
          </span>
        </div>
        {root && (
          <button
            type="button"
            className="icon-button small"
            aria-label="Search in files"
            aria-pressed={searching}
            title="Search in Files (Shift+Ctrl+F)"
            onClick={() => (searching ? hideSearch() : showSearch())}
          >
            <Search size={15} aria-hidden />
          </button>
        )}
        <button
          type="button"
          className="icon-button small"
          aria-label="Change workspace folder"
          title="Open Folder… (Ctrl+O)"
          onClick={() => void runCommand("workspace.open")}
        >
          <FolderPlus size={15} aria-hidden />
        </button>
      </div>
      {root && searching ? (
        <SearchView />
      ) : root ? (
        <div className="sidebar-scroll">
          <FileTree activePath={activePath} onOpenFile={onOpenFile} />
        </div>
      ) : (
        <div className="sidebar-empty">
          <p>Open a folder of markdown files to browse it here.</p>
          <button type="button" className="pill-button" onClick={() => void runCommand("workspace.open")}>
            <FolderOpen size={15} aria-hidden />
            Open Folder…
          </button>
        </div>
      )}
    </aside>
  );
}
