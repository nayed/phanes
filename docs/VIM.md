# Phanes — Vim mode

This is the spec for Phanes' optional Vim mode. Read `docs/PHANES.md` first for the overall app, then this file. It replaces the one-line "Vim keybindings" entry under *Later features* in `PHANES.md`.

Design reference: `docs/design/screens/07-vim-mode.png` (static HTML version in `docs/design/html/07-vim-mode.html`). It shows the four states — Normal, Insert, Visual line, Command line — in Gruvbox Light.

---

## Summary

- Vim mode is **off by default** and toggled from the main menu, the **Vim** toggle in the status bar, or the command registry. The setting is remembered.
- It changes the **editor only**. The rest of the app stays the same, except for four touch points: the **status bar** (a mode indicator), a **command line** at the bottom of the editor pane, the **command registry** (ex commands call it), and **keyboard shortcuts** (some Ctrl keys go to Vim while the editor has focus).
- Switching modes must **never shift the layout**. Only the mode pill's text and color, the cursor shape and the selection tint change.

---

## Implementation

### The extension

Use **`@replit/codemirror-vim`** (the maintained Vim extension for CodeMirror 6). It provides motions, operators, text objects, Visual modes, registers, macros, `.` repeat, marks and `/` `?` search. Do not reimplement any of that.

```ts
import { vim, Vim, getCM } from "@replit/codemirror-vim";
```

- Load `vim()` inside a **CodeMirror `Compartment`** in `src/editor/extensions.ts`, so it can be turned on and off live with `view.dispatch({ effects: vimCompartment.reconfigure(enabled ? vim() : []) })` without recreating the editor or losing the undo history.
- `vim()` must come **before other keymaps** in the extension list.
- If the editor doesn't use `basicSetup`, make sure `drawSelection()` is included, or Visual mode selections won't render.
- `getCM(view)` gives the CM5-style object the extension exposes. Use it to listen for mode changes and read Vim state.
- Every editor instance (one per tab) needs the extension. The Vim API (`Vim.defineEx`, `Vim.map`…) is global: register ex commands and mappings **once** at startup, not per tab.

### Reading the mode

```ts
const cm = getCM(view);
cm.on("vim-mode-change", (e: { mode: string; subMode?: string }) => {
  // e.mode: "normal" | "insert" | "visual" | "replace"
  // e.subMode for visual: "linewise" | "blockwise" (absent = charwise)
});
```

- Map `visual` + `subMode` to `VISUAL`, `V-LINE` or `V-BLOCK`.
- While the `:` / `/` / `?` command line is open, show `COMMAND` (the extension stays in Normal mode internally; derive this from the command line being open).
- **Pending keys** (e.g. `2d` while waiting for a motion, or `"a` while choosing a register) are in `cm.state.vim.status`. The extension doesn't emit an event for this, so read it after each key: listen for keydown on the editor DOM (or use a CodeMirror update listener) and read `cm.state.vim.status` on the next frame.
- **Macro recording**: show `recording @q` while recording (read from the Vim state; if the extension exposes no clean hook, read the macro-recording flag from `cm.state.vim` and check the extension source for its name).

Keep this state in the app store (`state/`) per tab, so the status bar re-renders when the active tab changes.

---

## Settings

Saved in `state.json` with the other settings (`src/state/settings.ts`):

| Setting | Default | Where it's set |
| --- | --- | --- |
| `vimMode` | off | Main menu checkbox **Vim Mode**; the **Vim** toggle in the status bar; command `editor.toggleVim` |
| `vimSystemClipboard` | on | Main menu → Vim Options → **Use System Clipboard**, or `:set clipboard=unnamedplus` / `:set clipboard=` |
| `relativeLineNumbers` | off | Main menu (**Relative Line Numbers**), or `:set rnu` / `:set nornu` |

All three persist like the other settings. Relative line numbers work with or without Vim mode (current line shows its absolute number, the others show distance).

Register in the command registry:

| Id | Label | Shortcut |
| --- | --- | --- |
| `editor.toggleVim` | Vim Mode | none by default |
| `editor.toggleVimClipboard` | Use System Clipboard | none |
| `editor.toggleRelativeNumbers` | Relative Line Numbers | none |

---

## What changes on screen

![Vim mode four states](./design/screens/07-vim-mode.png "Vim mode four states")

### 1. Mode pill in the status bar

- At the **far left** of the status bar, **before the file path**, touching the left edge, full status bar height (30 px), 12 px horizontal padding.
- Text: `NORMAL`, `INSERT`, `VISUAL`, `V-LINE`, `V-BLOCK`, `REPLACE`, `COMMAND`. JetBrains Mono 11 px, weight 700, letter-spacing 0.06em, uppercase.
- Background and text colors come from the active colorscheme (table below).
- **Pending keys** appear right after the pill in JetBrains Mono 12 px semi-bold, main text color (e.g. `2d`). Hidden when empty.
- **Recording**: `recording @q` in the same spot, muted text color.
- In Visual modes, the status bar's free space (where the word count usually is) shows the selection size: `3 lines selected`, or `14 characters selected` for charwise.
- When Vim mode is **off**, the pill and these extras are not rendered at all; only the **Vim** toggle remains, struck through.

### 1b. Vim toggle in the status bar

- Right-aligned, just left of the "Synced scroll" toggle, and styled the same: a keyboard icon and the word **Vim**, 12 px muted text, struck through and dimmed when Vim mode is off.
- Clicking it runs `editor.toggleVim`, like the main menu's **Vim Mode** checkbox. Its tooltip says "Vim mode is on" or "Vim mode is off".

### 2. Cursor shape

| Mode | Cursor |
| --- | --- |
| Normal, Visual | **Block** over the character. Background `--link` at 85% opacity, the character drawn in `--window` color so it stays readable. 1 px radius. |
| Insert | **Bar**, 2 px wide, `--link`, same as the editor without Vim. |
| Replace | **Underline**, 2 px tall, `--vim-replace`. |

The extension draws its own block cursor; restyle it in the editor theme rather than drawing a new one. The cursor does not blink in Normal mode.

### 3. Selection tint

- Visual mode selections (all three kinds) use `--vim-visual` at **20% opacity** for the selected text or lines, so the selection matches the pill's color.
- Line numbers of selected lines use the main text color, like the current line.
- Outside Vim mode, keep the normal selection color.

### 4. Command line

- A bar **at the bottom of the editor pane** (not the whole window), above the status bar. 28 px tall, `--surface` background, 1 px top border in `--border`, 14 px horizontal padding.
- JetBrains Mono 14 px. The prompt character (`:`, `/`, `?`) in `--vim-command`, bold. Text in `--fg`, cursor as a 2 px `--link` bar.
- The extension already renders its command line as a CodeMirror panel with the class **`.cm-vim-panel`**: restyle that rather than building a new one.
- It opens on `:`, `/`, `?` and closes on Enter or Escape. Opening it never resizes the preview pane.
- **Search** (`/`, `?`): show the match count on the right of the bar, `3/12`, muted text. With Vim on, `/` replaces the Ctrl+F search panel; with Vim off, Ctrl+F works as today.
- Search matches use the existing search highlight; the current match is stronger.
- Errors (unknown command, pattern not found) show in the same bar in `--danger` for 2 seconds, e.g. `E492: Not an editor command: foo`.

### 5. Command line completion

- **Command names, on Tab:** `:` then Tab lists every ex command (Phanes' own and the extension's that do something here, alphabetical, full names); `:ta` then Tab lists the ones starting with `ta` (any case: `:ex` finds `Explore`). The first Tab already puts the first one in. While a command name is being typed, nothing shows until Tab: a popup at every letter of `:w` would be in the way. The list lives in `vimCompletion.ts` (`EX_COMMANDS`), since the extension doesn't expose its own; add any new ex command there.
- While typing `:e `, `:tabe ` or `:tabnew `, show a small popup **above the command line**, left-aligned with it: folders and markdown files next to what's typed (relative to the current file's folder, like the command itself), folders ending in `/`; names that start with the typed part first, then names that contain it.
- After `:theme `, the same popup lists the colorschemes (alphabetical); after a scheme name, `light`, `dark` and `system`.
- Popup: `--menu-bg`, 1 px `--border`, 10 px radius, popover shadow, 5 px padding, rows 28 px in JetBrains Mono 13 px, the matched part bold, the selected row in `--menu-hover` with a right-aligned muted `Tab` hint. A vertical list like Neovim's: at most 10 rows show at once; with more, it scrolls (with a scrollbar) to keep the highlighted row in view, and the hint adds its place (`Tab  3/39`).
- The highlighted row is the one Tab puts in: Tab accepts it and moves to the next on the following press, Shift+Tab cycles back. Typing again starts over (so after Tab puts `projects/` in, typing `mar` lists what's inside).
- The extension has no completion hook for its command line, so this is custom (`src/editor/vimCompletion.ts`): it listens to the input inside `.cm-vim-panel`.

---

## Mode colors

Add five pairs of CSS variables to every colorscheme block in `src/styles/tokens.css`:

`--vim-normal`, `--vim-insert`, `--vim-visual`, `--vim-replace`, `--vim-command` (pill backgrounds), and `--vim-pill-fg` (pill text, one value per scheme variant).

The values below come from each scheme's own palette. Where the scheme's original color was too light for readable pill text, it has been darkened slightly (all pairs reach at least 4.5:1).

| Scheme | `--vim-pill-fg` | Normal | Insert | Visual | Replace | Command |
| --- | --- | --- | --- | --- | --- | --- |
| GitHub Light | `#ffffff` | `#59636e` | `#1a7f37` | `#8250df` | `#cf222e` | `#bc4c00` |
| GitHub Dark | `#0d1117` | `#9198a1` | `#3fb950` | `#d2a8ff` | `#ff7b72` | `#ffa657` |
| Gruvbox Light | `#fbf1c7` | `#665c54` | `#726e0d` | `#8f3f71` | `#9d0006` | `#af3a03` |
| Gruvbox Dark | `#1d2021` | `#a89984` | `#b8bb26` | `#d3869b` | `#fb4934` | `#fe8019` |
| Catppuccin Latte | `#eff1f5` | `#66697e` | `#307a20` | `#8839ef` | `#d20f39` | `#b84805` |
| Catppuccin Mocha | `#1e1e2e` | `#9399b2` | `#a6e3a1` | `#cba6f7` | `#f38ba8` | `#fab387` |
| Everforest Light | `#fdf6e3` | `#5c6a72` | `#657300` | `#ab4f8e` | `#be403d` | `#a95518` |
| Everforest Dark | `#232a2e` | `#9da9a0` | `#a7c080` | `#d699b6` | `#e67e80` | `#e69875` |
| Horizon Bright | `#fdf0ed` | `#504c50` | `#147e57` | `#8a31b9` | `#da103f` | `#b84c16` |
| Horizon | `#1c1e26` | `#9ea0a3` | `#29d398` | `#b877db` | `#e95678` | `#fab795` |
| Rosé Pine Dawn | `#faf4ed` | `#716d89` | `#45767f` | `#7a6890` | `#a2596e` | `#9d5f5c` |
| Rosé Pine Moon | `#232136` | `#908caa` | `#9ccfd8` | `#c4a7e7` | `#eb6f92` | `#ea9a97` |

Any future colorscheme must define these too, and check the pill text contrast (4.5:1).

---

## Ex commands

Register these once at startup with `Vim.defineEx(name, prefix, handler)`. Each handler calls the **command registry**, never duplicated logic, so menus, shortcuts and ex commands always behave the same.

| You type | Runs (registry id) | Notes |
| --- | --- | --- |
| `:w` | `file.save` | `:w path` → `file.saveAs` to that path, relative to the file's folder |
| `:wa` | save all modified tabs | |
| `:q` | `tab.close` | Asks Save / Discard / Cancel as usual if modified. `:q!` closes without asking. |
| `:wq`, `:x` | `file.save` then `tab.close` | `:x` only saves if modified |
| `:qa` | close all tabs | `:qa!` discards everything, then quits |
| `:e path` | open in a tab (or focus it) | Path relative to the current file's folder; `:e` alone reloads from disk (asks if modified) |
| `:tabnew [path]`, `:tabe [path]` | `tab.new` (New Document) or open | |
| `:tabn`, `:tabp` | `tab.next`, `tab.previous` | Also map `gt` / `gT` in Normal mode to these |
| `:Ex`, `:Explore` | focus the workspace sidebar | Shows it first if hidden (leaving focus mode), and the file tree if Search in Files or the outline was open |
| `:set wrap` / `:set nowrap` | editor line wrapping | |
| `:set rnu` / `:set nornu`, `:set nu` / `:set nonu` | `editor.toggleRelativeNumbers` / line numbers | |
| `:set clipboard=unnamedplus` / `:set clipboard=` | the `vimSystemClipboard` setting (`editor.toggleVimClipboard`) | |
| `:theme name [light\|dark\|system]` | colorscheme | Phanes extra. `:theme gruvbox`, `:theme catppuccin dark`, `:theme everforest system`; alone, it shows the current scheme and mode; Tab-completes scheme names. Names are one word, as Tab completes them (`rose-pine`, `github-default`); the start of a name is enough, with or without accents (`:theme rose dark`). |
| `:noh` | clear search highlight | Built into the extension |

`gt` / `gT`: use `Vim.defineAction` + `Vim.mapCommand` (or `Vim.map("gt", ":tabn<CR>")`) so they go through the same commands.

Use `Vim.defineOption` for the `:set` options so `:set wrap?` reports the current value.

---

## Keyboard conflicts

**Rule: while the editor has focus and Vim mode is on, Vim gets the key.** App commands stay reachable through ex commands, menus and the command palette (`Shift+Ctrl+P`).

Implementation: the app-level shortcut handler (in `src/commands/`) checks whether focus is inside the editor and Vim mode is on, and if so lets the keys below pass to CodeMirror instead of running the app command.

| Key | Vim | App command it overrides | Reach the app command with |
| --- | --- | --- | --- |
| `Ctrl+W` | window commands | Close Tab | `:q`, the tab's ✕, middle-click |
| `Ctrl+V` | Visual block | Paste | `p` / `"+p` |
| `Ctrl+R` | redo | — | |
| `Ctrl+O` | jump back | Open Folder | main menu, `:Ex` |
| `Ctrl+N` | completion / next | New File | main menu, sidebar right-click (`:tabnew` opens a new untitled document) |
| `Ctrl+D`, `Ctrl+U` | half-page scroll | — | |
| `Ctrl+F`, `Ctrl+B` | page scroll | Find | `/` |
| `Ctrl+A`, `Ctrl+X` | increment / decrement | Select all / Cut | `ggVG`, `d` |
| `Esc` | back to Normal | — | **Never** also closes a menu or moves focus out of the editor |

These stay **app shortcuts** even in Vim mode, because Vim doesn't use them: `Ctrl+S`, `Shift+Ctrl+S`, `Ctrl+Tab`, `Shift+Ctrl+Tab`, `Ctrl+PageUp/PageDown`, `Ctrl+1/2/3`, `F8`, `F9`, `Ctrl+Q`, `Ctrl+?`, `Shift+Ctrl+P` (command palette), `Ctrl+P` (Go to File), `Shift+Ctrl+F` (Search in Files), `Shift+Ctrl+O` (Show Outline).

`Ctrl+S` in Insert or Replace mode also goes back to Normal mode, like `<Esc>:w`.

When focus is outside the editor (sidebar, preview, menus), all app shortcuts work as usual, Vim on or off.

The **Keyboard Shortcuts** dialog gets a "Vim mode" section listing the overridden keys and the ex commands above.

---

## Clipboard

The extension keeps its own registers, separate from the system clipboard.

- With `vimSystemClipboard` **on** (default), the unnamed register is synced with the system clipboard: `y`, `d`, `c` copy to it and `p` / `P` paste from it, so yanking and pasting works with other apps. This is Vim's `clipboard=unnamedplus`.
- With it **off**, registers behave like plain Vim, and `"+y` / `"+p` still reach the system clipboard explicitly.
- Use Tauri's clipboard plugin (`@tauri-apps/plugin-clipboard-manager`) for reads and writes, not `navigator.clipboard`, which is unreliable in WebKitGTK.

---

## vimrc

`~/.config/phanes/vimrc` (`$XDG_CONFIG_HOME/phanes/vimrc`) is read once at startup (`src/editor/vimrc.ts`, read through `read_vimrc` in `fs.rs`). Edit it, then restart Phanes. Example:

```vim
" Space as leader
let mapleader = " "
imap jk <Esc>
nnoremap <leader>w :w<CR>
nnoremap j gj
set rnu nowrap
```

Phanes applies:

- **Mappings**: `map`, `noremap` (Normal and Visual), `nmap`, `nnoremap`, `imap`, `inoremap`, `vmap`, `vnoremap`, `xmap`, `xnoremap`, through `Vim.map` / `Vim.noremap`, the same as typing them after `:`. `<silent>`, `<buffer>`, `<nowait>` and `<unique>` are accepted and change nothing; `<expr>` mappings aren't supported.
- **`let mapleader`** (default `\`), used for `<leader>` in the mappings after it.
- **`set`**, with the options of `:set` (`wrap`, `number`, `relativenumber`, `clipboard`) and the extension's own: `name`, `noname`, `invname`, `name!`, `name=value`, several per line, with an optional `"` comment.
- Full-line `"` comments and blank lines.

Differences with Vim:

- Vim waits for the next key when a key is both a command and the start of a mapping; the extension doesn't. So for Normal and Visual mappings, the built-in command on a key the mapping starts with is dropped: with Space as leader, Space no longer moves right; with `,`, `,` no longer repeats `f` backward. Insert mappings (`imap kj <Esc>`) drop nothing, and a key the vimrc mapped itself is never dropped.
- The vimrc's `set wrap`, `number` and `relativenumber` apply **only while Vim mode is on**: with it off, the editor is back to its own options (wrapping on, the menu's Relative Line Numbers), and the vimrc never changes a saved setting. The latest choice wins: `:set` typed in the editor or the Relative Line Numbers menu item replaces the vimrc's value for that option (and those change the app's own options, as before).

Any other line (`syntax on`, `set expandtab`, functions, autocommands…) is ignored. When some are, the status bar shows **vimrc: N lines ignored** next to the mode pill, once: the tooltip lists them with their line numbers, and it goes away after 10 seconds or when clicked. A vimrc that can't be read shows **vimrc not read**, with the reason in the tooltip.

---

## Unchanged

- Synced scroll keeps working: Vim motions move the cursor and scroll the editor like any other movement.
- Unsaved-change tracking, tabs, the sidebar, the preview, colorschemes and the light/dark/system mode button behave exactly as without Vim.
- Undo history is shared: `u` / `Ctrl+R` and the app's undo use the same CodeMirror history.

---

## Vim keys outside the editor

With Vim mode on (`src/app/vimKeys.ts`; nothing changes with it off):

- **Preview**, once it has focus (click it; it's focusable, so arrow keys and Page Up/Down work there too): `j` / `k` scroll one line (40 px), `gg` / `G` go to the top and bottom, `Ctrl+D` / `Ctrl+U` half a page.
- **Sidebar tree**, when a row has focus: `j` / `k` move down and up, `gg` / `G` to the first and last row, `l` expands a folder (or moves into an expanded one) and opens a file, `h` collapses a folder or goes up to its parent. They act like the arrow keys, which keep working; `Enter` still opens.
- **Search results** (Search in Files), when they have focus: `j` / `k` move, `gg` / `G` to the first and last result; `Enter` opens. The same keys in the **outline**, where `Enter` goes to the heading.
- `gg` needs its two `g`s within a second, like Vim's 'timeoutlen'.

These are in the Keyboard Shortcuts dialog's Vim section.

---

## Done means

- The Vim Mode checkbox switches Vim on and off immediately in every open tab, without losing undo history or cursor position, and the choice survives a restart.
- The mode pill, cursor shape, selection tint and command line match `07-vim-mode.png` in Gruvbox Light, and use the right colors in every other scheme and in dark mode.
- Pending keys show while typing `2d`, `"a`, `ci`; `recording @q` shows while recording.
- Every ex command in the table works and goes through the command registry (`:q` on a modified tab asks before closing).
- The Ctrl keys in the conflicts table reach Vim when the editor has focus, and the app shortcuts in the keep list still work.
- Escape in the editor never closes a menu, leaves the editor or triggers anything outside it.
- Yank in Phanes, paste in another app (and back) works with the system clipboard option on.
- With Vim mode off, nothing in this document is visible and every shortcut behaves as before.
- `npm run typecheck` and `cargo test` pass.
