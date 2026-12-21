import { FolderOpen, FolderPlus, Search, TableOfContents } from "lucide-react";
import { runCommand } from "../commands/registry";
import { tildify } from "../lib/path";
import { hideSearch, showSearch } from "../state/search";
import { useSidebarView } from "../state/sidebar";
import { useWorkspace } from "../state/workspace";
import { FileTree } from "./FileTree";
import { OutlineView } from "./OutlineView";
import { SearchView } from "./SearchView";

interface Props {
  activePath: string | null;
  onOpenFile: (path: string) => void;
}

/** The workspace sidebar: header with the folder path, then the file tree, the search view or the outline. */
export function Sidebar({ activePath, onOpenFile }: Props) {
  const root = useWorkspace((s) => s.root);
  const view = useSidebarView((s) => s.view);
  const searching = view === "search";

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
          aria-label="Outline"
          aria-pressed={view === "outline"}
          title="Show Outline (Shift+Ctrl+O)"
          onClick={() => void runCommand("view.toggleOutline")}
        >
          <TableOfContents size={15} aria-hidden />
        </button>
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
      {view === "outline" ? (
        <OutlineView />
      ) : root && searching ? (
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
