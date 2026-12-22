# Phanes — project brief

Phanes is a desktop markdown editor and reader. You write markdown on the left and see GitHub-style rendering on the right, inside a workspace folder shown as a file tree.

It is a personal tool with one user, its author. It is not a commercial product. It only needs to run well on **Linux (Debian and Arch), under GNOME (Wayland)**. There is no Windows or macOS target (yet), no accounts, no telemetry and no network access at runtime.

This file is the source of truth. Read it fully, look at the screens in `design/screens/`, then build the first version described in [Scope of version 1](#scope-of-version-1).

---

## What's in this folder

| Path | What it is |
| --- | --- |
| `PHANES.md` | This brief. |
| `design/screens/*.png` | The approved designs, rendered at 2× (1440 px wide windows). **Match these.** |
| `design/html/*.html` | The same screens as static HTML. Open them to read exact sizes, spacing and colors. They are a visual reference, not code to copy. |
| `icons/io.nayed.Phanes.svg` | Full-color app icon (128 px grid, scalable). |
| `icons/io.nayed.Phanes-symbolic.svg` | One-color symbolic icon (16 px grid) for the GNOME top bar and notifications. |
| `icons/phanes-1024.png` | 1024 px source for `npx tauri icon` to generate Tauri's icon set. |
| `sample-workspace/` | A small folder to open during development (`phanes docs/sample-workspace`). `notes.md` is the exact document shown in the designs; `projects/markdown-editor.md` exercises every GFM feature. |

The screens:

| Screen | Shows |
| --- | --- |
| `01-main-light` | The main window: workspace sidebar, tabs, split editor and preview, status bar. GitHub Light Default. |
| `02-main-dark` | The same window in GitHub Dark Default. |
| `03-workspace-context-menu` | Right-click menu open on a folder in the sidebar. |
| `04-editor-only` | Editor view mode. |
| `05-preview-only` | Preview (reading) view mode, document centered. |
| `06-app-icon-directions` | Icon exploration; the chosen icon is "navy cosmic egg (A2)" (marked Pick). Use the files in `icons/`, not this image. |
| `07-vim-mode` | Vim mode's four states (Normal, Insert, Visual line, Command line) in Gruvbox Light. Specified in [`VIM.md`](VIM.md). |

---

## Tech stack (decided)

| Area | Choice | Notes |
| --- | --- | --- |
| App shell | **Tauri 2** | Uses WebKitGTK on Linux. Binary name `phanes`, app identifier `io.nayed.Phanes`, product name `Phanes`. |
| UI | **React + TypeScript + Vite** | Function components and hooks. Keep state simple (React state/context or a small store like Zustand); no heavy framework. |
| Editor | **CodeMirror 6** | `@codemirror/lang-markdown` with the GFM extensions. Never a plain `<textarea>`: features like Vim mode, synced scroll and focus mode are CodeMirror extensions. |
| Markdown → HTML | **unified**: `remark-parse` → `remark-frontmatter` → `remark-gfm` → `remark-rehype` → `rehype-raw` → `rehype-sanitize` → `rehype-stringify`, with Phanes' own plugins in between (`src/markdown/render.ts`) | Each later feature (math, Mermaid) is one more plugin. Front matter, GitHub alerts (`> [!NOTE]` etc.), code highlighting and local images are plugins already. |
| Code highlighting in preview | **Shiki**, with each colorscheme's own light and dark theme (`src/markdown/plugins/highlight.ts`; GitHub Default uses `github-light-default` / `github-dark-default`) | Code colors match the app colorscheme, adjusted to 4.5:1 contrast on its code background. |
| Fonts | **Inter** (interface and preview), **JetBrains Mono** (editor and code) | Bundle both locally with `@fontsource/*`. No Google Fonts or any other network request. |
| Icons in the UI | **lucide-react** | 2 px stroke line icons, matching the designs (folder, file, file-text, image, chevrons, x, plus, menu, panel-left, minus, square, info). |
| Rust side | Tauri commands for all file access; `gtk` for the window's shadow, title bar and light or dark variant, and its GIO for Move to Trash (Files' own trash); `dbus` for the portal's light/dark preference and one Phanes at a time; `notify` crate for the file watcher; `regex` for Search in Files; the system's `git` (run, not linked) for the git status | |
| Packaging | `.deb`, `.rpm` and AppImage from the Tauri bundler | Arch can use the AppImage. |

---

## Architecture foundations

These five rules exist so that every feature on the [later list](#later-features-not-version-1) can be added without rewriting anything. Follow them from the first commit.

1. **CodeMirror 6 for editing.** All editor behavior (highlighting, line numbers, current line, keymaps) is configured as CodeMirror extensions in one module, e.g. `src/editor/extensions.ts`.
2. **A plugin pipeline for markdown.** One module, e.g. `src/markdown/render.ts`, builds the unified processor from an array of plugins. Adding a feature = adding to that array. Rendering must keep source line positions (add `data-line` attributes to block elements) for synced scroll.
3. **Colors only through CSS variables.** Every color in the UI and the preview comes from a variable defined per colorscheme (see [Design tokens](#design-tokens)). No hex values inside components. A new colorscheme is a new block of variable values.
4. **All file access in one place.** Reading, writing, listing, renaming, trashing and watching files happen in Rust, exposed as Tauri commands from one module (e.g. `src-tauri/src/fs.rs`), and called from one TypeScript module (e.g. `src/lib/fs.ts`). Components never call the filesystem directly.
5. **One command registry.** Every user action is defined once with an id, a label, an optional shortcut and a handler (e.g. `src/commands/registry.ts`). The main menu, the right-click menu, keyboard shortcuts and the command palette all read from it. See [Commands](#commands).

Also from day one: the `phanes` binary reads its command-line arguments (see [Command line](#command-line)).

Suggested layout:

```
phanes/
├── docs/                      # this folder
├── src/
│   ├── app/                   # App shell, layout, window chrome
│   ├── components/            # HeaderBar, Sidebar, FileTree, Tabs, StatusBar, ContextMenu…
│   ├── editor/                # CodeMirror setup and extensions
│   ├── markdown/              # unified pipeline and preview component
│   ├── commands/              # command registry and keybindings
│   ├── lib/fs.ts              # the only module that talks to Rust for files
│   ├── state/                 # workspace, tabs, settings
│   └── styles/                # tokens.css (colorschemes), base.css, preview.css
└── src-tauri/
    └── src/                   # main.rs, fs.rs, cli handling
```

---

## Scope of version 1

### Window and header bar

GNOME/libadwaita look. On GNOME the header bar is drawn by Phanes (`data-tauri-drag-region` on it): the window keeps GTK's client-side decorations, for GNOME's shadow and resize edges, but `src-tauri/src/window.rs` replaces GTK's title bar with an empty widget. On other desktops the window manager draws its own title bar (see AGENTS.md, "Two title bars"). The window has rounded corners (12 px) and the system shadow.

That is the window on GNOME (and Pantheon and Budgie, whose apps also use header bars). On every other desktop (KDE Plasma, Xfce, Cinnamon, MATE, tiling compositors…) Phanes uses the **system title bar**: the desktop's window manager draws the title bar, window buttons and borders in the user's theme, the header bar below it is a plain toolbar without window controls, and the window has square corners. The choice is made at startup from `XDG_CURRENT_DESKTOP` (`src-tauri/src/window.rs`); `PHANES_TITLE_BAR=own` or `PHANES_TITLE_BAR=system` overrides it (only for the first Phanes: a later launch hands its paths to the running one, see Command line). The window's title is `<file name> — Phanes`. Under a system title bar the header bar's title shows only the second line (folder and save state), since the file name is already above it.

The window reopens with the size it had last time, maximized if it was (`window.json` in the state folder, `~/.local/state/phanes`; not its position, which Wayland doesn't let an app choose). A first launch opens at 1440 × 900, or 85 % of the screen if that is smaller.

Header bar, 48 px tall, from left to right:

- **Sidebar toggle** (panel-left icon). Shows and hides the workspace sidebar. Shown in its pressed state while the sidebar is visible.
- **Title**, centered: the active file's name in bold, and below it the workspace path and save state, e.g. `~/notes · Saved` or `~/notes · Unsaved changes`. Abbreviate the home directory as `~`.
- **View switcher**: a segmented control with *Editor*, *Split*, *Preview*. The active segment is raised (window background, small shadow, semi-bold).
- **Main menu** (hamburger). Items: Open Folder…, Recent Folders ▸ (the last 5 folders opened, other than the open one, shown with `~`; then Clear Recent Folders; hidden when empty; a folder that can't be opened anymore leaves the list), New File, Save, Save As…, Color Scheme ▸ (the colorschemes, alphabetical, then Follow System / Light / Dark), Show Sidebar, Show Outline, Focus Mode, Vim Mode, Vim Options ▸ (Use System Clipboard), Relative Line Numbers, Keyboard Shortcuts, About Phanes, Quit.
- **Window controls**: minimize, maximize/restore, close. Round 24 px buttons with 12 px icons, 10 px apart, on the right. Which buttons show, and on which side, follows the desktop's button layout (GNOME Tweaks › Windows › Titlebar Buttons; GTK's `gtk-decoration-layout`), also while Phanes is running: buttons placed on the left come before the sidebar toggle.

Dragging the header moves the window; double-clicking it toggles maximize.

### Workspace sidebar (left)

264 px wide, separated from the editor by a 1 px border. Matches `01-main-light`.

- **Header**: a small uppercase "Workspace" label, the workspace path below it (`~/notes`), and buttons on the right: Search in Files (when a folder is open; it switches the sidebar between the tree and the search view), Outline (it switches between the tree and the [outline](#outline)) and one to choose a different folder (opens GNOME's own folder chooser through the desktop portal, via the Tauri dialog plugin).
- **File tree** of the workspace folder: folders first, then files, each alphabetical and case-insensitive. Hide dotfiles and `.git`, `node_modules`. Folders expand and collapse with a chevron; remember which are expanded per workspace.
- Show markdown files (`.md`, `.markdown`) with a file-text icon and images with an image icon. Other files can be hidden in version 1.
- Rows are 30 px tall, indented 18 px per level. The file open in the active tab is highlighted (accent tint background, accent text, semi-bold).
- Clicking a markdown file opens it in a tab (or focuses its tab if already open).
- **Right-click menu** (see `03-workspace-context-menu`), anchored at the pointer, with the clicked row highlighted:
  - New File (`Ctrl+N`), New Folder (`Shift+Ctrl+N`), created inside the clicked folder (or next to the clicked file), then put straight into inline rename.
  - Rename (`F2`), inline in the tree.
  - Duplicate.
  - Copy Path (`Shift+Ctrl+C`), the absolute path to the clipboard.
  - Open in Files, which reveals the item in the GNOME file manager.
  - Move to Trash (`Delete`), shown in the danger color. Moves to the system trash, as Files does, never a permanent delete: where Files can't trash either (a system folder like `/tmp`), Phanes says so and keeps the file. Closes any tab for that file (asking first if it has unsaved changes).
  - Right-clicking empty space in the tree offers New File and New Folder at the workspace root.
- The menu is a GNOME-style popover: 12 px radius, 6 px padding, 32 px items, a separator between groups, shortcuts right-aligned in the muted color. It is keyboard-navigable (arrows, Enter, Escape).
- Refresh the tree after any change Phanes makes, and after changes made outside it (see [Changes made outside Phanes](#changes-made-outside-phanes)).
- **Git status** (`src/state/git.ts`, `git_status` in `src-tauri/src/fs.rs`): when the workspace is in a git repository, a changed file's name takes its state's color and ends with its letter, like other editors: **M** modified, **A** added, **U** untracked, **R** renamed, **C** conflicted (with a tooltip and spoken label: "Modified"…). A folder holding changes shows the strongest of them inside (conflicted, then modified, then new) in its name's color and a dot ("Has modified files"); a deleted file counts as a change to its folder; an untracked folder makes everything in it untracked. The open file keeps its link color; its letter stays. Colors: `--git-new` (added, untracked, renamed), `--git-modified`, `--git-conflicted`.
  - Read with the system's `git` (no library): `git -C <workspace> --no-optional-locks status --porcelain=v1 -z --untracked-files=normal --ignore-submodules=all -- . <real paths of linked folders in the repository>`, so only the workspace's part of the repository. `--no-optional-locks` keeps git from rewriting `.git/index`, which Phanes watches; it would otherwise report a change, read again, and loop. No repository, or no git installed: no tints, nothing else changes. A git call that runs past 10 seconds is stopped and counts as failed (a repository can make git wait forever, and reads never overlap). In an AppImage, git runs through the wrapper that gives it the system's environment (`appimage.rs`).
  - **A repository's own config is not trusted**: a cloned or downloaded folder chooses it, and `git status` runs programs it names. If the repository's local (or worktree) config, includes counted, sets an fsmonitor hook or a clean or process filter, Phanes reads no status for it (no tints) rather than run them on opening the folder. Values are read whole (`git config -z`: a value can hide a second line, which git runs too), and a config git can't read counts as unsafe. A **partial clone** (a promisor remote, `extensions.partialClone`) gets no status either: git would fetch missing objects through the repository's own transport (`core.sshCommand`…), on the network. Every git call also sets `GIT_NO_LAZY_FETCH=1`, which stops that fetch on git 2.45 and newer; the config check covers older git (Ubuntu 24.04 has 2.43). The global and system config are the user's own (git-lfs's filters), and `core.fsmonitor = true` (git's built-in watcher) is fine. Submodules are left alone (`--ignore-submodules=all`): each has a config of its own.
  - A workspace that isn't in a repository but holds some (`~/Code`, say): each folder the tree shows that has its own `.git` is read the same way (up to 50), and expanding a folder looks again.
  - **Linked folders**: git reports real paths, the tree shows them under the link. Rust returns each shown folder reached through a link with its real path; the frontend shows git's paths under those links too, and a link to a folder of the same repository outside the workspace adds that folder to the status's paths.
  - Read when the workspace opens, 300 ms after any change the watcher reports, when a folder is expanded, and when the window gets focus back (at most every 5 s: a focus sooner reads when the 5 s are up, so switching windows back and forth doesn't keep git busy). The repositories' `.git` folders are watched too (non-recursively), so a commit, stage or checkout made in a terminal updates the tints. Reads never overlap; a change during one reads again after it.
- Remember the last workspace and reopen it on launch when no argument is given.

### Tabs

A tab strip above the editor and preview, to the right of the sidebar, as in `01-main-light`.

- One tab per open file. The tab shows a file icon and the file name; hovering shows the full path as a tooltip.
- The active tab is raised (window background, small shadow, semi-bold, normal text color); inactive tabs are flat with muted text.
- A tab with unsaved changes shows a dot in place of its close button. Clean tabs show a close ✕.
- A **+** button after the last tab creates a new untitled document. Saving it asks for a name and location (default: the workspace root).
- Closing a tab with unsaved changes asks: Save, Discard, or Cancel. The same applies when quitting.
- Middle-click closes a tab. `Ctrl+W` closes the active tab, `Ctrl+Tab` / `Ctrl+Shift+Tab` cycle tabs, `Ctrl+PageUp` / `Ctrl+PageDown` too.
- Reopen the previous session's tabs on launch.

### Editor

- CodeMirror 6 with markdown + GFM syntax highlighting, styled like the designs:
  - Markdown punctuation (`#`, `**`, `_`, `|`, `[`, `](`, `- [ ]`, fences) in the muted "mark" color.
  - Headings in the heading color and semi-bold.
  - Bold, italic and strikethrough applied to the text itself.
  - Inline code in the code color; link and image URLs in the link color, underlined; image paths in the string color.
  - Fenced code blocks highlighted by language.
- JetBrains Mono 14 px, 24 px line height. Line numbers in a 52 px gutter, right-aligned, muted; the current line number in the main text color. The current line has a subtle background tint.
- Soft line wrapping on. Standard keybindings (undo/redo, search with `Ctrl+F`, indent with Tab).
- Track the cursor position and word count for the status bar.

### Preview

- Live: re-render as you type, debounced (about 150 ms).
- Styled like GitHub's markdown rendering, using the app's CSS variables: Inter 15 px with 1.6 line height, headings with a bottom border on H1 and H2, 720 px max width centered in the pane, 28–36 px padding.
- Full GFM: tables, task lists (rendered as disabled checkboxes), strikethrough, autolinks, footnotes, and GitHub alerts (`NOTE`, `TIP`, `IMPORTANT`, `WARNING`, `CAUTION`) with their icon, title and colored left rule.
- Code blocks highlighted by Shiki with the theme matching the current mode.
- **Front matter**: a YAML block between `---` lines at the very top of a file (the title, date and tags of static site generators or Obsidian's properties) shows as a card above the document, not as markdown (`plugins/frontMatter.ts`, with `remark-frontmatter` and `yaml`). Each key in the muted color beside its value; lists of plain values as chips; nested fields inside their value; `true` / `false` as Yes / No; an empty value as a muted dash. Invalid YAML (or YAML that isn't a list of fields) shows as written, so nothing is hidden; an empty block shows nothing. The card is `--surface` with a 1 px `--border` and an 8 px radius, 14 px text, and is added after sanitizing with everything from the file as text, never HTML. It carries `data-line="1"` for synced scroll. In the editor, the block is highlighted as YAML (`yamlFrontmatter` from `@codemirror/lang-yaml`), so it isn't mistaken for a rule and a heading. Only YAML front matter: TOML's `+++` blocks stay markdown.
- **Images with relative paths** resolve against the open file's folder and load through Tauri's asset protocol (`convertFileSrc`). Configure the asset protocol scope to the workspace.
- **Links** (including image links like `[![alt](img.png)](https://…)`) open in the default browser via the Tauri opener plugin, never inside the app. Relative links to other `.md` files open them in a tab.
- **Sanitize** the HTML (`rehype-sanitize` with GitHub's schema, plus the `data-line` attribute for synced scroll). Alerts, Shiki highlighting and the front matter card are added after sanitizing, so the schema never needs their classes. No script ever runs from a document. `sample-workspace/projects/markdown-editor.md` includes a `<script>` to check this.

### View modes

- **Split** (default): editor and preview side by side, 50/50, separated by a 1 px border.
- **Editor**: the editor fills the area.
- **Preview**: the preview fills the area, the document centered at its reading width.
- Switch with the header's segmented control or `Ctrl+1` / `Ctrl+2` / `Ctrl+3`. Remember the last mode.
- The sidebar and tabs stay visible in all three modes, except in focus mode.

### Focus mode

`F8` (command `view.toggleFocusMode`, Focus Mode in the main menu, checked while on) hides the sidebar and the tabs, and the editor dims everything but the block the cursor is in (`src/state/focus.ts`, `focusExtension` in `src/editor/extensions.ts`). The header bar, the status bar and the view mode stay as they are; the preview isn't dimmed.

- The block is the innermost of: a paragraph, a heading, a fenced or indented code block, a table, an HTML block, a rule, a link reference definition, the front matter. The cursor's own line is always bright. A list or a quote (alerts included) is one block: anywhere in it (an item, a nested list, a quote's second paragraph, code inside an item), the whole outermost list or quote stays bright, with the paragraph right before it when that paragraph ends with a colon ("Extract the claims:"); the two are one block from either side. Any other paragraph before a list or a quote stays its own block. On a blank line between blocks, only that line stays bright. With a selection, or several (Ctrl+D, Ctrl+click, a rectangular selection), every block they touch stays bright, so a selection never lies on dimmed lines.
- Dimmed lines and their line numbers have 35% opacity (no extra color tokens: the colorscheme's own colors fade), with a short fade (none with reduced motion).
- Not remembered between launches. The sidebar's own setting is left alone, so leaving focus mode brings the window back as it was.
- Anything that needs the sidebar leaves focus mode first: `F9` and the sidebar button (Show Sidebar is unchecked in focus mode), Search in Files, the outline, New File and New Folder (their names are typed in the tree), and `:Ex` in Vim mode.

### Synced scroll (basic)

In Split mode, scrolling the editor scrolls the preview to the matching block, using the `data-line` positions from rendering. Scrolling the preview should move the editor the same way. A toggle in the status bar turns it on and off (on by default).

### Status bar

30 px tall, along the bottom of the window, 12 px muted text, items 20 px apart:

the current file's path shortened like Vim's `pathshorten` (`~/C/M/P/s/s/app_state.rs`: every folder to its first letter, a leading dot kept, the file name whole; main text color, the full path as tooltip, cut with an ellipsis when narrow; nothing for an untitled document) · `Ln 22, Col 42` · `64 words`, then `CRLF` only when the file uses Windows line endings (kept when saving; tooltip "Windows line endings, kept when saving"). The Vim mode pill comes first when Vim mode is on, see [`VIM.md`](VIM.md). No encoding label: files are always UTF-8. … then, aligned right, the Vim mode toggle (keyboard icon + "Vim", struck through when off, like the synced-scroll toggle), the synced-scroll toggle (arrows icon + "Synced scroll") and the colorscheme name (`GitHub Default` with a small up chevron), which opens the colorscheme picker, followed by an icon-only color mode button: each click moves to the next of Follow System (monitor icon), Light (sun) and Dark (moon), in a loop.

#### Colorscheme picker

A command-palette-style popover that opens above the colorscheme name, right-aligned with it. It scales to twenty colorschemes.

- **Search field** at the top ("Search color schemes"), focused on open: typing filters the list by name, ignoring case and accents ("rose" finds Rosé Pine).
- **One row per colorscheme**: a color strip (its background, red, green, blue and text colors), the name, and on the right `Current` for the chosen colorscheme (its name in semi-bold) or `Previewing` for the highlighted one.
- **Key hints** at the bottom: `↑↓ preview`, `Enter apply`, `Esc revert`.
- **Live preview:** the arrow keys move the highlight, and the highlighted colorscheme is shown on the whole window right away, without being saved. The status bar keeps showing the chosen one.
- **Enter** or a click applies the highlighted colorscheme and closes the picker. **Escape**, clicking elsewhere or leaving the window closes it and goes back to the chosen colorscheme.
- **The preview keeps the current mode.** Previewing Catppuccin in Light mode shows Catppuccin Latte, and in Dark mode Catppuccin Mocha.
- **The strips show the variant on screen.** In Light or Dark mode, every strip shows that variant. With Follow System, they show whichever variant GNOME is currently using.

### Files

- Open, edit and save UTF-8 markdown files. `Ctrl+S` saves, `Ctrl+Shift+S` saves as.
- Keep the file's line endings when saving.
- Track unsaved state per tab, shown in the tab and the header subtitle.
- No autosave in version 1.

### Command palette and Go to File

One popover for both (`src/components/Palette.tsx`), centered at the top of the window just under the header bar: the colorscheme picker's look (search field, list, hints bar), 560 px wide, 10 rows of 34 px before the list scrolls.

- **Command palette** (`Shift+Ctrl+P`): every command of the registry available right now (disabled ones, those that need a tree item, and the palette's own two are left out), with its shortcut, and a check for toggles that are on; then the recent folders ("Open Recent Folder: ~/notes"). Commands whose label needs its menu are prefixed: "Color Scheme: Gruvbox", "Color Mode: Dark".
- **Go to File** (`Ctrl+P`): every markdown file of the workspace, at any depth (the files the tree would show: no dotfiles, `.git` or `node_modules`; from `list_markdown_files` in `fs.rs`, which follows linked folders only when they lead inside the workspace and stops at 20,000 files or 10,000 folders), plus the open tabs' files, even outside the workspace. Each shows as its name then its folder, muted; a long name ends in "…" and its folder gives way first. The active tab's own file is never listed. With nothing typed: the other open tabs first, then the rest by path. Without a workspace, only open files can be found; with nothing typed and no other file open, it says "Open a folder to look for its files". A file gone since the list was read shows a message instead of opening.
- Typing filters with a **fuzzy match** (`src/lib/fuzzy.ts`): the letters in order, not necessarily side by side, ignoring case, spaces and accents on Latin letters, so "rln" finds Relative Line Numbers and "fp" finds `blog/first-post.md`. Matches at word starts, side by side and in a file's own name (rather than its folders) rank first; matched letters are bold. Go to File shows at most 50 rows; the command list isn't capped.
- `↑` / `↓` (and Page Up / Page Down) move, `Enter` or a click runs or opens, `Escape` closes and puts focus back where it was; a click elsewhere closes and leaves focus where the click put it. Enter while an input method is composing text belongs to the input method. In Go to File, typing `>` first switches to the command palette, as in other editors (anything pasted after the `>` carries over).
- Both shortcuts stay app shortcuts with Vim mode on.

### Search in files

Search the **text** of every file of the workspace (Go to File searches names): a view of the sidebar, in place of the tree (`src/components/SearchView.tsx`, `src/state/search.ts`), opened with `Shift+Ctrl+F` (command `search.inFiles`, Search in Files) or the search button in the sidebar header; the shortcut shows the sidebar if it was hidden. Without a folder open there's nothing to search: the button isn't there, and the shortcut and the palette don't offer it.

- A search field (like the palette's, 34 px, `--window` background, 8 px radius), a one-line summary in the muted color ("5 results in 4 files", "No results", "Searching…"), then the results grouped by file: the file's name in semi-bold, its folder muted, the number of matching lines in a pill; under it each matching line, its number muted in the mono font and the text with each match on `--search-match`, two lines at most.
- Searching starts a quarter second after typing stops; until the new results arrive, the old ones are hidden ("Searching…"). Plain text, **case-insensitive unless the search has a capital letter** (ripgrep's smart case); spaces alone search nothing. The same files as Go to File (markdown only, as the tree shows them; regular files only, so a FIFO or device named `*.md` is never read, by the search or by opening it from the tree); files over 5 MB are skipped (and never read past 5 MB); at most 2,000 matching lines ("The first 2,000 results…"). Line numbers and columns follow the editor: `\r\n`, `\r` and `\n` all end a line, and a byte-order mark doesn't count.
- Open files with **unsaved changes are searched as they are in the editor**, not on disk, including one not saved yet and one opened through a linked folder (found by its real path, shown under the tab's). Results follow the files while the view is open: an edit, a save, a closed tab or a change made outside Phanes (in the folders the watcher follows) searches **that file** again and updates its results; a change to a folder searches everything again. Switching workspace drops results and searches still running.
- Each line's text starts a little before its first match (16 characters, indentation dropped), with "…" where it was cut, so the match shows in the narrow sidebar.
- A click or `Enter` opens the file with the match selected (with Vim mode on: the cursor on it, to stay in Normal mode), scrolled to the middle, and the editor focused; the results stay. In Preview mode the view switches to Split first, so the match shows. A file's header opens it at its first match. If the file got shorter since, its last line.
- Keys: `↓` from the field moves into the results, onto the highlighted row (the first match at first); `Enter` in the field opens the highlighted result; `↑` / `↓`, Page Up / Page Down, Home / End (and `j` / `k` / `gg` / `G` with Vim mode on) move through matches and file headers; `↑` from the top, or `Escape`, goes back to the field; `Escape` in the field goes back to the tree, which gets focus. When results refresh, the highlight stays on the same match (or the nearest line of its file). `Shift+Ctrl+F` focuses the field and selects its text (the sidebar button switches between the tree and the search view); the view coming back with the sidebar or the workspace doesn't take focus. The query stays for next time.
- Rust does the searching (`search_workspace` in `fs.rs`, with the `regex` crate on an escaped query): off the main thread, and a newer full search stops an older one still running (a one-file refresh never stops a full search; it waits for it). Offsets are sent in UTF-16 units, as JavaScript and CodeMirror count. A snippet never ends inside its first match.

### Outline

The active document's headings, in the sidebar in place of the tree (`src/components/OutlineView.tsx`, `src/state/outline.ts`): `Shift+Ctrl+O` (command `view.toggleOutline`, Show Outline), the button in the sidebar header or the main menu. It works without a folder open. The shortcut shows the sidebar if it was hidden and puts focus on the list; again, it goes back to the tree. Not remembered between launches.

- One row per heading, like the tree's rows (30 px, 18 px indent per level, "…" when too long, the whole title as tooltip). A heading sits under the nearest one above it with a lower level, so a skipped level (H1 then H3) indents once. Empty headings are left out; one that is only an image shows its description. A footnote's number isn't part of the title.
- The headings come from the preview's rendering (`src/markdown/plugins/headings.ts`), so a `#` in a code block or the front matter isn't one, and `Title` underlined with `===` or an HTML `<h2>` is. They follow edits with the preview (150 ms after typing stops).
- The **current section** is highlighted like the open file in the tree: the last heading at or above the cursor or, in Preview mode, at the top of the preview (the last heading at the very end). It's kept in view.
- A click or `Enter` puts the heading at the top of the editor, with the cursor on it and the editor focused; the preview follows, synced scroll on or off. In Preview mode the preview goes there and gets focus. A closed `<details>` around the heading opens.
- Keys: `↑` / `↓`, Page Up / Page Down, Home / End (and `j` / `k` / `gg` / `G` with Vim mode on) move, `Escape` goes back to the tree, which gets focus (the editor without a folder open).
- "No headings in this document", or "Open a document to see its outline" with no tab open.

### Changes made outside Phanes

Another editor saving an open file (Neovim, say), `git checkout`, files added or removed in GNOME Files: Phanes follows them (`src/state/diskChanges.ts`, the watcher in `src-tauri/src/fs.rs`).

- **An open file without unsaved changes reloads by itself.** Only the part that changed is replaced, so the cursor and scroll stay where they are, and it's one undo step: Ctrl+Z (or Vim's `u`) brings the previous text back.
- **An open file with unsaved changes keeps them**, and a banner above the editor and preview says **File Has Changed on Disk** with a **Discard and Reload** button, like GNOME Text Editor. Saving overwrites the file with your version and clears the banner; Discard and Reload loads the file's version (undo still brings yours back). Editing the text back to what's on disk clears it too.
- **An open file that's gone** (deleted, or moved away) keeps its text and counts as unsaved, with a **File Was Moved or Deleted** banner: closing the tab asks first, and saving puts the file back. If the file comes back, the tab follows it like any change.
- **The tree** refreshes when something changes in a folder it lists (the root and the expanded folders). A collapsed folder is listed when it's expanded, as always.
- Phanes' own saves come back from the watcher too; a change whose text matches what Phanes last loaded or saved is ignored.
- The banner is GNOME's: full width under the tab strip, the title centered in semi-bold, one button at the end, on the accent color mixed 16% into the window background.
- Rust watches only the folders Phanes shows, each without its subfolders: the workspace root, its expanded folders and the folders of open files, plus the repositories' `.git` folders for the git status. Big trees (`node_modules`) never take watches. Changes reach the frontend in bursts (150 ms without a change, at most 1 s), as one `fs-changed` event with the paths. Opening and reading files, and permission or time changes, aren't reported, so reading a file after a change doesn't loop.

### Theming

- Six colorschemes: **GitHub Default**, **Gruvbox**, **Catppuccin** (Latte for light, Mocha for dark), **Everforest**, **Horizon** (Horizon Bright for light) and **Rosé Pine** (Dawn for light, Moon for dark), each in light and dark variants (see [Design tokens](#design-tokens)). Pick one from the main menu's Color Scheme submenu or from the status bar.
- Default to following the system: GNOME's dark style preference comes from the desktop portal (`src-tauri/src/system_theme.rs`), since WebKitGTK's `prefers-color-scheme` doesn't follow it; the frontend then sets GTK's own light or dark variant with `set_gtk_dark`. The main menu can force Light or Dark. Remember the choice.
- Structure the CSS so another colorscheme (Tokyo Night, Nord…) is one more set of variable values.

### Command line

```
phanes                    # reopen the last workspace and tabs
phanes notes.md           # open the file; its folder becomes the workspace
phanes ~/notes            # open the folder as the workspace
phanes .                  # same, for the current directory
```

Resolve relative paths against the directory Phanes was started from (`$OWD` in an AppImage, whose working directory is its mount). Links in a path's folders are resolved, as for the workspace, so a file reached through a linked folder is the same tab as in the tree; a `file://` URI is decoded (`%20` is a space). A path that doesn't exist opens a new unsaved file at that path (`src-tauri/src/cli.rs`).

**One Phanes at a time** (`src-tauri/src/single_instance.rs`): while Phanes runs, `phanes notes.md` (or opening a file from Files) opens it in the window already there, which comes to the front (from a terminal GNOME usually shows "Phanes is ready" instead, see below), and the new process exits before showing a window.
- Files open in tabs and the workspace stays, even for a file outside it; with no folder open, the first file's folder becomes the workspace, as at launch. If the first path is a folder, it opens as the workspace, asking first about unsaved changes like Open Folder (other folders are skipped); Cancel keeps the workspace and opens nothing of that launch. `phanes` alone brings the window forward the same way.
- The first Phanes owns `io.nayed.Phanes.Instance` on the session bus; a later one sends it its paths, already resolved where it started (an AppImage's working directory is its mount, so the running Phanes couldn't), and the launcher's activation token (`DESKTOP_STARTUP_ID` and `XDG_ACTIVATION_TOKEN`, usually the same; when they differ one is stale, and the running Phanes tries both on Wayland, only `DESKTOP_STARTUP_ID` on X11), so GNOME lets the window come forward. GNOME's launchers (Files, the dash) give a token only to an app whose launcher says `StartupNotify=true`; KDE's always give one. The first Phanes uses its own token too: GTK 3 reads `DESKTOP_STARTUP_ID` itself, and on Wayland an `XDG_ACTIVATION_TOKEN` that differs goes to the window once it's shown. A stale token does no harm: GNOME ignores it, and KWin activates a new window anyway (unless its focus stealing prevention is Extreme). A terminal has none to give (its shell may keep a stale one from the terminal's own start), so GNOME shows "Phanes is ready" instead. Rust queues the paths and emits `open-requests`; the frontend takes them with `take_open_requests` once it has started, so a launch during startup isn't lost.
- A development build (`tauri dev`) uses `io.nayed.Phanes.Dev.Instance`, apart from an installed Phanes. No session bus, or a running Phanes that doesn't answer within 20 s: the new one opens its own window.
- A Phanes that is quitting (past the question about unsaved changes) turns launches away, since its window is about to close: the new one waits for it to exit, up to 5 s, and takes its place (`set_quitting`).

### Desktop integration

- Install the icons as `share/icons/hicolor/scalable/apps/io.nayed.Phanes.svg` and `share/icons/hicolor/symbolic/apps/io.nayed.Phanes-symbolic.svg`, and generate Tauri's PNG set from `icons/phanes-1024.png` with `npx tauri icon`.
- Ship a desktop entry so Phanes appears in the GNOME app grid and can open markdown files from the Files app. `StartupNotify=true` makes launchers pass an activation token (see "One Phanes at a time"). `SingleMainWindow=true` tells GNOME Shell that Phanes has one window, so the dash offers no New Window, which would only bring that window forward:

```ini
[Desktop Entry]
Name=Phanes
Comment=Write and read markdown
Exec=phanes %F
Icon=io.nayed.Phanes
Terminal=false
Type=Application
Categories=Utility;TextEditor;
MimeType=text/markdown;text/x-markdown;
StartupNotify=true
SingleMainWindow=true
StartupWMClass=Phanes
```

---

## Design tokens

All values come from the designs. Define them as CSS variables in `src/styles/tokens.css`, one block per colorscheme variant, switched with an attribute on the root (e.g. `<html data-scheme="github-default" data-mode="dark">`).

### GitHub Default — colors

| Variable | Used for | Light | Dark |
| --- | --- | --- | --- |
| `--desk` | Area around the window in the mockups only (not used in the app) | `#d8dee4` | `#010409` |
| `--window` | Window, preview and editor background; active tab and segment | `#ffffff` | `#0d1117` |
| `--surface` | Header bar, sidebar, tab strip, status bar, code block background, table stripe | `#f6f8fa` | `#151b23` |
| `--button` | Filled icon buttons, segmented control track, right-clicked tree row | `#e6eaef` | `#262c36` |
| `--fg` | Main text | `#1f2328` | `#f0f6fc` |
| `--muted` | Secondary text, line numbers, inactive tabs, shortcuts, tree icons | `#59636e` | `#9198a1` |
| `--border` | All 1 px borders and separators | `#d1d9e0` | `#3d444d` |
| `--link` | Links, accent, checkbox tick, cursor | `#0969da` | `#4493f8` |
| `--active-bg` | Highlighted row of the open file in the tree | `#ddf4ff` | `#152842` |
| `--current-line` | Editor current line background | `#f0f6ff` | `#151b23` |
| `--menu-bg` | Popover menus | `#ffffff` | `#212830` |
| `--menu-hover` | Hovered menu item | `#eff2f5` | `#2f3742` |
| `--danger` | Destructive menu items (Move to Trash) | `#d1242f` | `#ff7b72` |
| `--code-inline-bg` | Inline code background in the preview | `#eff2f5` | `#212830` |

Editor syntax colors:

| Variable | Used for | Light | Dark |
| --- | --- | --- | --- |
| `--syn-mark` | Markdown punctuation | `#59636e` | `#9198a1` |
| `--syn-heading` | Heading text | `#0550ae` | `#58a6ff` |
| `--syn-code` | Inline code | `#953800` | `#ffa657` |
| `--syn-keyword` | Keywords in code | `#cf222e` | `#ff7b72` |
| `--syn-function` | Function names | `#8250df` | `#d2a8ff` |
| `--syn-string` | Strings, image paths | `#0a3069` | `#a5d6ff` |

GitHub alert colors:

| Alert | Light | Dark |
| --- | --- | --- |
| Note | `#0969da` | `#4493f8` |
| Tip | `#1a7f37` | `#3fb950` |
| Important | `#8250df` | `#ab7df8` |
| Warning | `#9a6700` | `#d29922` |
| Caution | `#d1242f` | `#f85149` |

Git status colors in the tree are these alert colors (Tip, Warning, Caution), each adjusted in every colorscheme until it reaches 4.5:1 on the sidebar, a highlighted row and a hovered row: `--git-new`, `--git-modified`, `--git-conflicted`. For GitHub Default: `#1a7e36` / `#956400` / `#d1242f` light, `#3fb950` / `#d29922` / `#fa7771` dark.

Keep text contrast at least 4.5:1 against its background when adding colors.

### Type

| Use | Font | Size / line height | Weight |
| --- | --- | --- | --- |
| Header title | Inter | 14 px | 700 |
| Header subtitle | Inter | 12 px | 400, muted |
| Segmented control | Inter | 13 px | 500, active 600 |
| Sidebar label "Workspace" | Inter | 11 px uppercase, 0.06em tracking | 600, muted |
| Sidebar path, tree rows, menus, tabs | Inter | 13 px | 400 (active 600) |
| Status bar | Inter | 12 px | 400 |
| Editor | JetBrains Mono | 14 px / 24 px | 400, headings 600 |
| Preview body | Inter | 15 px / 1.6 | 400 |
| Preview H1 / H2 | Inter | 28 px / 21 px | 600 |
| Preview code | JetBrains Mono | 13 px / 1.6 | 400 |

### Sizes

| Element | Size |
| --- | --- |
| Header bar | 48 px tall, 8 px × 10 px padding |
| Icon buttons | 36 × 36 px, 8 px radius |
| Window control buttons | 24 px round, 12 px icons |
| Segmented control | 30 px buttons, 3 px track padding, 10 px track radius, 7 px button radius |
| Sidebar | 264 px wide (min 220 px) |
| Tree row | 30 px tall, 6 px radius, 18 px indent per level |
| Tab strip | 6 px × 8 px padding; tabs 34 px tall, 8 px radius, up to 210 px wide (min 130 px) |
| Editor gutter | 52 px |
| Preview | 720 px max width, centered |
| Status bar | 30 px tall, 16 px side padding |
| Popover menu | 232 px wide, 12 px radius, 6 px padding, 32 px items |
| Window | 12 px radius |
| Icons | lucide, 2 px stroke; 16 px in the header, 15 px in the tree, 14 px in tabs, 12 px in window controls and status bar |

---

## Commands

Register every one of these in the command registry. Shortcuts follow GNOME conventions.

| Id | Label | Shortcut |
| --- | --- | --- |
| `workspace.open` | Open Folder… | `Ctrl+O` |
| `workspace.openRecent` | Open Recent Folder (one per folder in Recent Folders) | |
| `workspace.clearRecent` | Clear Recent Folders | |
| `file.new` | New File | `Ctrl+N` |
| `folder.new` | New Folder | `Shift+Ctrl+N` |
| `file.save` | Save | `Ctrl+S` |
| `file.saveAs` | Save As… | `Shift+Ctrl+S` |
| `file.reload` | Discard and Reload (the banner's button, enabled only while the banner shows; undo brings the discarded text back) | |
| `item.rename` | Rename | `F2` |
| `item.duplicate` | Duplicate | |
| `item.copyPath` | Copy Path | `Shift+Ctrl+C` |
| `item.reveal` | Open in Files | |
| `item.trash` | Move to Trash | `Delete` (when the tree has focus) |
| `tab.new` | New Document | `Ctrl+T` |
| `tab.close` | Close Tab | `Ctrl+W` |
| `tab.next` / `tab.previous` | Next / Previous Tab | `Ctrl+Tab` / `Shift+Ctrl+Tab` (also `Ctrl+PageDown` / `Ctrl+PageUp`) |
| `view.editor` / `view.split` / `view.preview` | Editor / Split / Preview | `Ctrl+1` / `Ctrl+2` / `Ctrl+3` |
| `view.toggleSidebar` | Show Sidebar | `F9` |
| `view.toggleOutline` | Show Outline | `Shift+Ctrl+O` |
| `view.toggleFocusMode` | Focus Mode | `F8` |
| `view.toggleSyncScroll` | Synced Scroll | |
| `editor.toggleVim` | Vim Mode (see [`VIM.md`](VIM.md)) | |
| `editor.toggleVimClipboard` | Use System Clipboard (Vim Options) | |
| `editor.toggleRelativeNumbers` | Relative Line Numbers | |
| `theme.system` / `theme.light` / `theme.dark` | Follow System / Light / Dark | |
| `theme.cycle` | Switch Color Mode (Follow System → Light → Dark) | |
| `scheme.githubDefault` / `scheme.gruvbox` / `scheme.catppuccin` / `scheme.everforest` / `scheme.horizon` / `scheme.rosePine` | GitHub Default / Gruvbox / Catppuccin / Everforest / Horizon / Rosé Pine | |
| `app.shortcuts` | Keyboard Shortcuts | `Ctrl+?` |
| `app.commandPalette` | Command Palette | `Shift+Ctrl+P` |
| `file.quickOpen` | Go to File… | `Ctrl+P` |
| `search.inFiles` | Search in Files | `Shift+Ctrl+F` |
| `app.about` | About Phanes | |
| `app.quit` | Quit | `Ctrl+Q` |

The command palette (`Shift+Ctrl+P`) lists this registry, so give every command a clear label.

---

## Later features (not version 1)

Do not build these now. The foundations above are there so each one is an addition, not a rewrite.

- ~~Vim keybindings in the editor~~: specified in [`VIM.md`](VIM.md).
- Mermaid diagrams and math (`$…$`, `$$…$$` with KaTeX), as remark/rehype plugins.
- ~~Outline panel~~: done, see [Outline](#outline).
- Paste or drop an image: save it to the workspace's `assets/` folder and insert the markdown link.
- ~~Focus mode~~: done, see [Focus mode](#focus-mode).
- More colorschemes: Tokyo Night, Nord.
- ~~Single-instance~~: done, see [Command line](#command-line).

---

## Done means

- `npm run tauri dev` runs the app; `npm run tauri build` produces a `.deb`, an `.rpm` and an AppImage.
- `phanes docs/sample-workspace` opens the sample workspace, and opening `notes.md` looks like `design/screens/01-main-light.png` (and `02-main-dark.png` with GNOME set to dark).
- Every GFM feature in `sample-workspace/projects/markdown-editor.md` renders, and its `<script>` does not run.
- The context menu actions work on real files, and Move to Trash puts files in the GNOME trash.
- No network requests at runtime.
- Everything is reachable by keyboard, with visible focus rings in the link color.
- Build it in small, working steps and commit each one: window and header, then sidebar and tree, then tabs and editor, then preview, then the rest.
