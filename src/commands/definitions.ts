import { quit } from "../app/lifecycle";
import { openPalette, showPanel } from "../state/dialogs";
import { revealSidebar, sidebarShown, toggleFocusMode, useFocusMode } from "../state/focus";
import { outlineShown, toggleOutline } from "../state/outline";
import { showSearch } from "../state/search";
import { useSettings, type ColorSchemePreference, type SchemeId, type ViewMode } from "../state/settings";
import { copyPath, createItem, duplicateItem, revealItem, startRename, trashItem } from "../state/fileOps";
import {
  activeTab,
  closeTab,
  cycleTab,
  discardAndReload,
  newUntitledTab,
  saveTab,
  saveTabAs,
  useTabs,
} from "../state/tabs";
import { chooseWorkspace, clearRecentWorkspaces, openRecentWorkspace, useWorkspace } from "../state/workspace";
import { registerCommands, type Command, type CommandContext } from "./registry";

const settings = () => useSettings.getState();
const hasActiveTab = () => useTabs.getState().activeId !== null;
const hasTarget = (ctx: CommandContext) => !!ctx.target;

function viewCommand(id: Command["id"], label: string, shortcut: string, mode: ViewMode): Command {
  return {
    id,
    label,
    shortcut,
    run: () => settings().set({ viewMode: mode }),
    isChecked: () => settings().viewMode === mode,
  };
}

function schemeCommand(id: Command["id"], label: string, scheme: SchemeId): Command {
  return {
    id,
    label,
    run: () => settings().set({ scheme }),
    isChecked: () => settings().scheme === scheme,
  };
}

/** The order the status bar's color mode button goes through. */
const COLOR_MODE_CYCLE: ColorSchemePreference[] = ["system", "light", "dark"];

function themeCommand(id: Command["id"], label: string, pref: ColorSchemePreference): Command {
  return {
    id,
    label,
    run: () => settings().set({ colorScheme: pref }),
    isChecked: () => settings().colorScheme === pref,
  };
}

/** Register every command of the app. Called once at startup. */
export function registerAllCommands(): void {
  registerCommands([
    { id: "workspace.open", label: "Open Folder…", shortcut: "Ctrl+O", run: chooseWorkspace },
    {
      id: "workspace.openRecent",
      label: "Open Recent Folder",
      run: (ctx) => (ctx.path ? openRecentWorkspace(ctx.path) : undefined),
      isEnabled: (ctx) => !!ctx.path,
    },
    { id: "workspace.clearRecent", label: "Clear Recent Folders", run: clearRecentWorkspaces },
    { id: "file.new", label: "New File", shortcut: "Ctrl+N", run: (ctx) => createItem("file", ctx) },
    {
      id: "folder.new",
      label: "New Folder",
      shortcut: "Shift+Ctrl+N",
      run: (ctx) => createItem("folder", ctx),
      isEnabled: () => useWorkspace.getState().root !== null,
    },
    {
      id: "item.rename",
      label: "Rename",
      shortcut: "F2",
      scope: "tree",
      run: (ctx) => startRename(ctx.target!.path),
      isEnabled: hasTarget,
    },
    {
      id: "item.duplicate",
      label: "Duplicate",
      run: (ctx) => duplicateItem(ctx.target!.path),
      isEnabled: hasTarget,
    },
    {
      id: "item.copyPath",
      label: "Copy Path",
      shortcut: "Shift+Ctrl+C",
      run: copyPath,
      isEnabled: (ctx) => !!ctx.target || !!activeTab()?.path,
    },
    {
      id: "item.reveal",
      label: "Open in Files",
      run: (ctx) => revealItem(ctx.target!.path),
      isEnabled: hasTarget,
    },
    {
      id: "item.trash",
      label: "Move to Trash",
      shortcut: "Delete",
      scope: "tree",
      danger: true,
      run: (ctx) => trashItem(ctx.target!.path),
      isEnabled: hasTarget,
    },
    {
      id: "file.save",
      label: "Save",
      shortcut: "Ctrl+S",
      run: async () => void (await saveTab()),
      isEnabled: hasActiveTab,
    },
    {
      id: "file.saveAs",
      label: "Save As…",
      shortcut: "Shift+Ctrl+S",
      run: async () => void (await saveTabAs()),
      isEnabled: hasActiveTab,
    },
    {
      // The banner's button when the file changed on disk; undo brings the discarded text back.
      // Only then: it discards without asking (`:e` asks), so the palette shouldn't offer it otherwise.
      id: "file.reload",
      label: "Discard and Reload",
      run: () => discardAndReload(),
      isEnabled: () => activeTab()?.disk === "changed",
    },
    { id: "tab.new", label: "New Document", shortcut: "Ctrl+T", run: () => newUntitledTab() },
    {
      id: "tab.close",
      label: "Close Tab",
      shortcut: "Ctrl+W",
      run: async () => void (await closeTab()),
      isEnabled: hasActiveTab,
    },
    {
      id: "tab.next",
      label: "Next Tab",
      shortcut: "Ctrl+Tab",
      altShortcuts: ["Ctrl+PageDown"],
      run: () => cycleTab(1),
    },
    {
      id: "tab.previous",
      label: "Previous Tab",
      shortcut: "Shift+Ctrl+Tab",
      altShortcuts: ["Ctrl+PageUp"],
      run: () => cycleTab(-1),
    },
    viewCommand("view.editor", "Editor", "Ctrl+1", "editor"),
    viewCommand("view.split", "Split", "Ctrl+2", "split"),
    viewCommand("view.preview", "Preview", "Ctrl+3", "preview"),
    {
      id: "view.toggleSidebar",
      label: "Show Sidebar",
      shortcut: "F9",
      // In focus mode the sidebar is hidden whatever this says: F9 leaves focus mode to show it.
      run: () => (sidebarShown() ? settings().set({ sidebarVisible: false }) : revealSidebar()),
      isChecked: sidebarShown,
    },
    {
      id: "view.toggleOutline",
      label: "Show Outline",
      shortcut: "Shift+Ctrl+O",
      run: toggleOutline,
      isChecked: outlineShown,
    },
    {
      id: "view.toggleFocusMode",
      label: "Focus Mode",
      shortcut: "F8",
      run: toggleFocusMode,
      isChecked: () => useFocusMode.getState().on,
    },
    {
      id: "view.toggleSyncScroll",
      label: "Synced Scroll",
      run: () => settings().set({ syncScroll: !settings().syncScroll }),
      isChecked: () => settings().syncScroll,
    },
    {
      id: "editor.toggleVim",
      label: "Vim Mode",
      run: () => settings().set({ vimMode: !settings().vimMode }),
      isChecked: () => settings().vimMode,
    },
    {
      id: "editor.toggleVimClipboard",
      label: "Use System Clipboard",
      run: () => settings().set({ vimSystemClipboard: !settings().vimSystemClipboard }),
      isChecked: () => settings().vimSystemClipboard,
    },
    {
      id: "editor.toggleRelativeNumbers",
      label: "Relative Line Numbers",
      run: () => settings().set({ relativeLineNumbers: !settings().relativeLineNumbers }),
      isChecked: () => settings().relativeLineNumbers,
    },
    schemeCommand("scheme.githubDefault", "GitHub Default", "github-default"),
    schemeCommand("scheme.gruvbox", "Gruvbox", "gruvbox"),
    schemeCommand("scheme.catppuccin", "Catppuccin", "catppuccin"),
    schemeCommand("scheme.everforest", "Everforest", "everforest"),
    schemeCommand("scheme.horizon", "Horizon", "horizon"),
    schemeCommand("scheme.rosePine", "Rosé Pine", "rose-pine"),
    themeCommand("theme.system", "Follow System", "system"),
    themeCommand("theme.light", "Light", "light"),
    themeCommand("theme.dark", "Dark", "dark"),
    {
      id: "theme.cycle",
      label: "Switch Color Mode",
      run: () => {
        const next = COLOR_MODE_CYCLE.indexOf(settings().colorScheme) + 1;
        settings().set({ colorScheme: COLOR_MODE_CYCLE[next % COLOR_MODE_CYCLE.length] });
      },
    },
    {
      id: "app.shortcuts",
      label: "Keyboard Shortcuts",
      shortcut: "Ctrl+?",
      run: () => showPanel("shortcuts"),
    },
    { id: "app.commandPalette", label: "Command Palette", shortcut: "Shift+Ctrl+P", run: () => openPalette("commands") },
    { id: "file.quickOpen", label: "Go to File…", shortcut: "Ctrl+P", run: () => openPalette("files") },
    {
      id: "search.inFiles",
      label: "Search in Files",
      shortcut: "Shift+Ctrl+F",
      run: showSearch,
      isEnabled: () => useWorkspace.getState().root !== null,
    },
    { id: "app.about", label: "About Phanes", run: () => showPanel("about") },
    { id: "app.quit", label: "Quit", shortcut: "Ctrl+Q", run: quit },
  ]);
}
