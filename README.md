# Phanes
![Phanes, the primordial god of light, hatching from the cosmic egg](./docs/images/Phanes.png "Phanes bringing light")

In Orphic mythology, **Phanes** is the primordial god hatched from the cosmic egg — the **first light that makes everything appear**. The Greek verb *phaínein* (φαίνω) literally means **"to bring to light, to make visible"**, which is exactly what **Phanes** (this app) is: it makes your plain text *appear* as a beautiful document.

---

**Phanes** is a desktop markdown editor and reader: write markdown on the left, read **GitHub Flavored Markdown** rendering on the right, inside a workspace folder shown as a file tree.

![Phanes in split view: the workspace tree, markdown in the editor and its GitHub-style preview](./docs/images/Phanes-app.png "Phanes in split view")

## Features

### Write and read side by side
- **Split view**: markdown on the left, rendered preview on the right, updated as you type.
- **Editor** and **Preview** modes for writing or reading full-width. Switch with the header buttons or `Ctrl+1` / `Ctrl+2` / `Ctrl+3`.
- **Synced scroll**: scrolling either pane keeps the other at the same place in the document. You can turn it on or off from the status bar at the bottom.

### GitHub Flavored Markdown
- Tables, task lists, strikethrough, autolinks and footnotes.
- **Code blocks highlighted with Shiki**, using each color scheme's own light and dark themes.
- **Local images** with paths relative to the open file.
- **Links** open in your default browser. Links to other `.md` files open them in a new tab.
- **Safe by default**: the preview is sanitized, so no script in a document ever runs.
- **Front matter** (the YAML block at the top of a blog post or an Obsidian note) shows as a tidy card of fields above the document, with tags as chips.
- **GitHub alerts**: blockquotes that start with `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]` become colored callouts with an icon. They look like this:

> [!NOTE]
> Phanes renders this as a blue callout with an info icon.

> [!TIP]
> Phanes renders this as a green callout with a lightbulb icon.

> [!IMPORTANT]
> Phanes renders this as a purple callout with a speech-bubble icon.

> [!WARNING]
> Phanes renders this as an orange callout with a warning triangle icon.

> [!CAUTION]
> Phanes renders this as a red callout with a stop sign icon.


### A real editor
- Built on **CodeMirror 6**, with markdown syntax highlighting, including highlighting inside fenced code blocks.
- Line numbers, current-line highlight, soft wrap, search (`Ctrl+F`), undo/redo and Tab to indent.
- The file's path (shortened like Vim's, `~/n/p/notes.md`), cursor position and word count in the status bar.
- Saving keeps the file's original line endings; files with Windows line endings show `CRLF` in the status bar.
- **Relative line numbers**, as an option (main menu, or `:set rnu` in Vim mode).
- **Focus mode** (`F8`): hides the sidebar and tabs and dims everything but the block you're in (a paragraph, a code block, a whole list…).

### Vim mode
![Vim mode enable example](./docs/images/vim-visual.png "Vim mode enable example")
Optional: turn it on from the **Vim** toggle in the status bar or the main menu (**Vim Mode**). Specified in [`docs/VIM.md`](docs/VIM.md).
- Motions, operators, text objects, Visual modes, registers, macros, marks and `/` search, from [`@replit/codemirror-vim`](https://github.com/replit/codemirror-vim).
- A **mode pill** in the status bar (NORMAL, INSERT, VISUAL, V-LINE, V-BLOCK, REPLACE, COMMAND) in the colorscheme's own colors, with pending keys (`2d`), `recording @q` and the selection size.
- A block cursor, Visual selections tinted to match the pill, and a command line at the bottom of the editor with a match count for searches.
- Ex commands that act like the menus: `:w`, `:wa`, `:q`, `:wq`, `:x`, `:qa`, `:e path`, `:tabnew`, `:tabn` / `:tabp` (and `gt` / `gT`), `:Ex`, `:set wrap` / `rnu` / `nu` / `clipboard`, and `:theme name [light|dark|system]`. Tab completes command names (`:` then Tab lists them all), paths after `:e` and color schemes after `:theme`.
- Yank and paste share the system clipboard (`clipboard=unnamedplus`, on by default).
- Vim keys in the preview (`j` / `k`, `gg` / `G`, `Ctrl+D` / `Ctrl+U`), the sidebar (`j` / `k`, `h` / `l`) and search results or the outline (`j` / `k`, `gg` / `G`).
- A **vimrc** at `~/.config/phanes/vimrc` for mappings, `let mapleader` and `set` (for example `imap jk <Esc>`); lines Phanes doesn't support are listed in the status bar.
- While the editor has focus, Vim gets its Ctrl keys (`Ctrl+W`, `Ctrl+O`, `Ctrl+N`…); `Ctrl+S`, `Ctrl+Tab` and the other app shortcuts keep working. The Keyboard Shortcuts dialog lists them.

### Workspace sidebar
- Opens a folder as a **file tree**, with markdown files and images, folders first. Hidden files, `.git` and `node_modules` are left out.
- Remembers which folders were expanded.
- Follows changes made outside Phanes: files added, removed or renamed in GNOME Files or by `git` show up by themselves.
- **Git status**: in a git repository, changed files are colored and marked like in other editors (**M** modified, **A** added, **U** untracked, **R** renamed, **C** conflicted), and folders holding changes show a dot. Commits made in a terminal show up by themselves.
- **Recent Folders** in the main menu switches back to the last 5 folders you opened.
- **Right-click menu**:
  - New File and New Folder, with inline naming.
  - Rename (`F2`) and Duplicate.
  - Copy Path.
  - Open in Files.
  - **Move to Trash**. Files go to the system trash, so nothing is ever deleted permanently.
- The menus work from the keyboard too.

### Tabs
- One tab per file, with a dot marking unsaved changes.
- New untitled documents (`Ctrl+T` or the **+** button).
- Middle-click or `Ctrl+W` to close a tab, and `Ctrl+Tab` / `Ctrl+Shift+Tab` to cycle through them.
- If a tab has unsaved changes, Phanes asks before closing it or quitting: **Save, Discard or Cancel**.
- **Live reload**: when another program (Neovim, `git`…) changes an open file, the tab reloads by itself, keeping your cursor. If you have unsaved changes, they're kept, and a banner offers **Discard and Reload**.

### Picks up where you left off
- Reopens your last workspace and tabs on launch. Phanes keeps what it remembers in `~/.local/state/phanes`; `~/.config/phanes` is only for your own files, like the vimrc.
- Remembers your view mode, sidebar and color scheme.

### At home on GNOME
- A libadwaita-style header bar with rounded corners and the system shadow.
- Window buttons follow GNOME's button layout (left or right, with or without minimize and maximize).
- The window reopens with the size it had last time.
- Outside GNOME (KDE Plasma, Xfce, Cinnamon…), the desktop's own title bar and window buttons, in your theme. `PHANES_TITLE_BAR=own phanes` or `PHANES_TITLE_BAR=system phanes` forces one or the other, if Phanes isn't already running.
- Follows GNOME's **light/dark preference**, or you can force Light or Dark from the menu. The icon at the bottom right of the status bar cycles through Follow System, Light and Dark in one click.
- Six color schemes, each in light and dark: **GitHub Default**, **Gruvbox**, **Catppuccin** (Latte and Mocha), **Everforest**, **Horizon** (Horizon Bright and Horizon) and **Rosé Pine** (Dawn and Moon). Click the color scheme's name in the status bar for a searchable list: the arrow keys preview each scheme live on the whole window, in your current light or dark mode, Enter applies it and Escape goes back.
- Opens and saves through **GNOME's own file chooser** (the desktop portal).
- Fast startup: the window shows up in about a second, already in the right colors.
- Installs a desktop entry, so Phanes appears in the app grid and Files can use it to open `.md` files.

### Command line
```bash
phanes                # reopen the last workspace and tabs
phanes notes.md       # open a file; its folder becomes the workspace
phanes ~/notes        # open a folder as the workspace
phanes .              # open the current directory
```
A path that doesn't exist opens as a new, unsaved file at that path. While Phanes is running, `phanes notes.md` (or opening a file from Files) opens it in a tab of the window already there, and the open folder stays; `phanes ~/notes` switches to that folder, asking first about unsaved changes.

### Keyboard first
- **Command palette** (`Shift+Ctrl+P`): type a few letters of any command and press Enter.
- **Go to File** (`Ctrl+P`): fuzzy-find any markdown file in the workspace by name (`fp` finds `blog/first-post.md`).
- **Search in Files** (`Shift+Ctrl+F`): search the text of every markdown file in the workspace, results grouped by file in the sidebar; click one to jump to it. Unsaved changes are searched too.
- **Outline** (`Shift+Ctrl+O`): the document's headings in the sidebar, with the current section highlighted; click one to jump to it.
- Most actions have a shortcut. Press `Ctrl+?` to see them all.

### Private
No accounts, no telemetry and no network access. The fonts (Inter and JetBrains Mono) ship with the app.

---
## Screenshots
#### Dark Theme
![Phanes in Dark Gruvbox theme](./docs/images/dark-mode.png "Dark theme")
#### Example vim mode e: command
![Example vim command](./docs/images/vim-command.png "Example vim command")
#### Theme selector
![Theme selector](./docs/images/themes.png "Theme selector")

---
## Install

Download the package for your system from the [latest release](https://github.com/nayed/Phanes/releases/latest).

**Debian** (and Ubuntu): download `Phanes_*_amd64.deb`, then install it from the folder you downloaded it to:

```bash
sudo apt install ./Phanes_*_amd64.deb
```

**Fedora** (and openSUSE): download `Phanes-*.x86_64.rpm`, then install it from the folder you downloaded it to:

```bash
sudo dnf install ./Phanes-*.x86_64.rpm
```

On openSUSE, use `sudo zypper install ./Phanes-*.x86_64.rpm` instead.

**Arch** (and other distributions): download `Phanes_*_amd64.AppImage`, make it executable and run it:

```bash
chmod +x Phanes_*_amd64.AppImage
```

```bash
./Phanes_*_amd64.AppImage
```

The AppImage carries its own copy of WebKitGTK, which is why it's much larger than the `.deb` and `.rpm`. All three run on Debian 13, Ubuntu 24.04 and newer, current Fedora and openSUSE Tumbleweed. To build Phanes yourself instead, see [For developers](#for-developers).

### If something doesn't work

- **Open Folder or Save As does nothing, or opens a basic dialog:** Phanes asks your desktop for its file chooser through the desktop portal. GNOME has it built in; on other desktops (XFCE, for example), install `xdg-desktop-portal-gtk`. Without a portal, Phanes falls back to `zenity`, a simpler dialog.
- **No git colors in the sidebar:** they need `git` installed (`sudo apt install git`, or `sudo pacman -S git`). On purpose, a repository whose own settings run programs during `git status` (a filter or fsmonitor hook set in its `.git/config`, `git lfs install --local`) or a partial clone gets none: opening a downloaded folder must never run its code or go on the network.
- **To see what went wrong,** quit Phanes, then start it from a terminal (`phanes`, or `./Phanes_*_amd64.AppImage`): problems are printed there. `RUST_LOG=debug phanes` prints more. While Phanes is running, a new `phanes` only hands its files to it and prints nothing.

---
## For developers

### Tech stack

| Area | What |
| --- | --- |
| App shell | [Tauri 2](https://tauri.app), with the backend in Rust |
| Interface | [React 19](https://react.dev) + TypeScript, built with [Vite](https://vite.dev), state in [Zustand](https://zustand.docs.pmnd.rs) |
| Editor | [CodeMirror 6](https://codemirror.net) with its markdown language |
| Markdown | [unified](https://unifiedjs.com): `remark-parse` → `remark-frontmatter` → `remark-gfm` → `remark-rehype` → `rehype-raw` → `rehype-sanitize` → `rehype-stringify`, plus Phanes' own plugins for front matter (read with `yaml`), alerts, local images and source lines |
| Code highlighting | [Shiki](https://shiki.style), with each color scheme's own light and dark themes |
| Icons and fonts | [Lucide](https://lucide.dev), Inter and JetBrains Mono (bundled with Fontsource) |
| Rust side | `gtk` (the window's shadow and its light or dark variant, and GIO's trash for Move to Trash, as in Files), `dbus` (GNOME's light/dark preference from the desktop portal, and handing later launches to the running Phanes), `notify` (following changes made outside Phanes), `regex` (Search in Files), and Tauri's plugins for file dialogs (through GNOME's portal), opening links and the clipboard |

How it fits together on Linux: Tauri opens a **GTK 3** window holding a single **WebKitGTK** web view, and the whole interface is the React app drawn inside it. The frontend asks Rust for anything that touches the system (files, the light/dark preference, the window) through Tauri commands.

```
React app (HTML/CSS/TS)     src/
   drawn by WebKitGTK       libwebkit2gtk-4.1 (WebKit's API 4.1, for GTK 3)
   inside a GTK 3 window    libgtk-3
   managed by Tauri         src-tauri/
```


### Requirements
- [Node.js](https://nodejs.org) 22.12 or later, with npm (GitHub's builds use Node.js 26)
- A Rust toolchain, installed with [rustup](https://rustup.rs)
- The system libraries below

#### Debian
```bash
sudo apt install build-essential curl file libwebkit2gtk-4.1-dev libssl-dev libgtk-3-dev librsvg2-dev libxdo-dev
```
#### Arch Linux
```bash
sudo pacman -S --needed base-devel curl file openssl webkit2gtk-4.1 gtk3 librsvg xdotool
```

Arch also packages Node.js and rustup:

```bash
sudo pacman -S --needed nodejs npm rustup
```

```bash
rustup default stable
```

### Develop

```bash
npm install
npm run tauri dev
```

Arguments for the app go after a third `--` (the first is for npm, the second starts cargo's arguments, the third the app's). `tauri dev` runs the binary from `src-tauri/`, so relative paths start there:

```bash
npm run tauri dev -- -- -- ../docs/sample-workspace
```

`npm run dev` alone serves the UI in a plain browser at http://localhost:1420 with a fake backend (`src/dev/`) and the sample workspace mounted at `~/notes`, which is handy for UI work.

Checks:

```bash
npm run typecheck
cargo test --manifest-path src-tauri/Cargo.toml
```

### Build

```bash
npm run tauri build
```

This produces `src-tauri/target/release/bundle/deb/Phanes_*.deb`, `src-tauri/target/release/bundle/rpm/Phanes-*.rpm` and `src-tauri/target/release/bundle/appimage/Phanes_*.AppImage`. On Debian, install the `.deb`:

```bash
sudo apt install ./src-tauri/target/release/bundle/deb/Phanes_*.deb
```

On Fedora, install the `.rpm` (on openSUSE, with `zypper install` instead):

```bash
sudo dnf install ./src-tauri/target/release/bundle/rpm/Phanes-*.rpm
```

On Arch, or any other distribution, make the AppImage executable and run it:

```bash
chmod +x src-tauri/target/release/bundle/appimage/Phanes_*.AppImage
./src-tauri/target/release/bundle/appimage/Phanes_*.AppImage
```

The AppImage is much larger (about 120 MB against 8 MB) because it bundles WebKitGTK and its libraries instead of using the system's.

Packages built on your machine only run on systems with the same C library (glibc) or newer. Published releases are built by GitHub instead: see [`docs/ci-cd.md`](docs/ci-cd.md).

### Layout

| Path | What |
| --- | --- |
| `src/app/` | App shell, startup, theme, synced scroll, quitting |
| `src/components/` | Header bar, sidebar and tree, Search in Files, the outline, tabs, status bar, menus, the command palette, dialogs |
| `src/editor/` | CodeMirror setup (`extensions.ts`) and per-tab editor state |
| `src/markdown/` | The unified pipeline (`render.ts`), its plugins and the preview |
| `src/commands/` | The command registry and keyboard shortcuts |
| `src/lib/fs.ts` | The only module that talks to Rust about files: the file watcher, Go to File's listing, Search in Files and git status too |
| `src/dev/` | The fake backend for `npm run dev` in a browser (`browserMock.ts`, `mockFs.ts`) |
| `src/state/` | Settings, workspace, tabs, file operations, outside changes, search (`search.ts`), the outline (`outline.ts`), git status (`git.ts`), focus mode (`focus.ts`) |
| `src/styles/` | `tokens.css` (colorschemes) and the rest of the CSS |
| `src-tauri/src/` | `fs.rs` (all file access: the watcher, Go to File's listing, Search in Files, git status), `cli.rs` (command-line arguments), `single_instance.rs` (later launches open in the running window), `window.rs` (title bar style), `window_state.rs` (window size), `app_state.rs` and `state_dir.rs` (saved state in `~/.local/state/phanes`), `system_theme.rs` and `gtk_theme.rs` (light/dark), `appimage.rs` (AppImage launcher and wrappers) |

---
## License

[MIT](./LICENSE) © 2026 Nayed Saïd Ali
