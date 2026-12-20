/**
 * Development only: an in-memory file system for the browser mock, seeded
 * with docs/sample-workspace mounted at ~/notes (as in the design screens).
 */

type Handlers = Record<string, (args: Record<string, unknown>) => unknown>;

export const MOCK_HOME = "/home/nayed";
export const MOCK_ROOT = `${MOCK_HOME}/notes`;

const texts = import.meta.glob("/docs/sample-workspace/**/*.{md,markdown}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const images = import.meta.glob("/docs/sample-workspace/**/*.{png,jpg,jpeg,gif,svg,webp}", {
  query: "?url",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** path → file contents (string) or image URL; folders are implied by `dirs`. */
const files = new Map<string, { text?: string; url?: string }>();
const dirs = new Set<string>([MOCK_HOME, MOCK_ROOT]);

const toMock = (p: string) => MOCK_ROOT + p.slice("/docs/sample-workspace".length);
for (const [p, text] of Object.entries(texts)) files.set(toMock(p), { text });
for (const [p, url] of Object.entries(images)) files.set(toMock(p), { url });
for (const p of files.keys()) {
  for (let d = parent(p); d.length > MOCK_ROOT.length; d = parent(d)) dirs.add(d);
}

function parent(p: string): string {
  return p.slice(0, p.lastIndexOf("/")) || "/";
}
function name(p: string): string {
  return p.slice(p.lastIndexOf("/") + 1);
}
function exists(p: string): boolean {
  return files.has(p) || dirs.has(p);
}
function kind(p: string) {
  if (dirs.has(p)) return "directory";
  if (/\.(md|markdown)$/i.test(p)) return "markdown";
  if (/\.(png|jpe?g|gif|svg|webp)$/i.test(p)) return "image";
  return "other";
}
function fail(message: string): never {
  throw message;
}

/** URL a mock image can be displayed from (the preview uses it instead of the asset protocol). */
export function mockImageUrl(path: string): string | undefined {
  return files.get(path)?.url;
}

/**
 * Simulate a change made outside Phanes, from the browser console:
 * `__mockOutsideChange("/home/nayed/notes/todo.md", "new text")`, or `null`
 * to delete the file. The watcher's event follows, as from Rust.
 */
function installOutsideChanges(): void {
  (window as unknown as Record<string, unknown>).__mockOutsideChange = async (path: string, text: string | null) => {
    if (text === null) files.delete(path);
    else files.set(path, { text });
    const { emit } = await import("@tauri-apps/api/event");
    await emit("fs-changed", [path]);
  };
}

/**
 * Simulate a later launch while Phanes runs (`phanes <paths>`), from the
 * browser console: `__mockLaunch("/home/nayed/notes/todo.md")`. A path ending
 * in `/` is a folder.
 */
const mockOpenRequests: Array<Array<{ path: string; exists: boolean; isDir: boolean }>> = [];
(window as unknown as Record<string, unknown>).__mockLaunch = async (...paths: string[]) => {
  mockOpenRequests.push(
    paths.map((p) => {
      const isDir = p.endsWith("/");
      const path = isDir ? p.slice(0, -1) : p;
      return { path, isDir, exists: isDir || files.has(path) };
    }),
  );
  const { emit } = await import("@tauri-apps/api/event");
  await emit("open-requests");
};

let mockGitEntries: Array<{ path: string; state: string; isDir: boolean }> = [
  { path: `${MOCK_ROOT}/notes.md`, state: "modified", isDir: false },
  { path: `${MOCK_ROOT}/todo.md`, state: "added", isDir: false },
  { path: `${MOCK_ROOT}/blog/first-post.md`, state: "untracked", isDir: false },
  { path: `${MOCK_ROOT}/projects/markdown-editor.md`, state: "conflicted", isDir: false },
];
let mockGitAliases: Array<{ shown: string; real: string }> = [];
(window as unknown as Record<string, unknown>).__mockGit = (
  entries: typeof mockGitEntries,
  aliases: typeof mockGitAliases = [],
) => {
  mockGitEntries = entries;
  mockGitAliases = aliases;
};

/** What the fake clipboard holds. */
let mockClipboard = "";

export function installMockFs(add: (handlers: Handlers) => void): void {
  installOutsideChanges();
  add({
    // Outside changes come from __mockOutsideChange instead.
    watch_dirs: () => null,
    take_open_requests: () => mockOpenRequests.splice(0),
    set_quitting: () => null,
    // The same search as Rust's search_workspace, simplified (character counts, not UTF-16).
    search_workspace: ({ root, query, unsaved, only }) => {
      const q = String(query);
      const onlyList = only as string[] | null;
      const extra = (unsaved ?? {}) as Record<string, string>;
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(escaped, q === q.toLowerCase() ? "gi" : "g");
      // No links in the mock: a file's real path is its path.
      const results = { files: [] as unknown[], total: 0, truncated: false, canceled: false, covered: onlyList ?? [] };
      if (!q.trim()) return results;
      const paths = [...files.keys()]
        .filter((p) => p.startsWith(`${String(root)}/`) && /\.(md|markdown)$/i.test(p) && !p.includes("/."))
        .filter((p) => !onlyList || onlyList.includes(p))
        .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
      for (const path of paths) {
        const text = extra[path] ?? files.get(path)?.text ?? "";
        const hits = text.split(/\r?\n/).flatMap((line, i) => {
          const found = [...line.matchAll(re)];
          if (!found.length) return [];
          // From 16 characters before the first match, indentation dropped, "…" where cut.
          let start = Math.max(0, found[0].index! - 16);
          while (start < found[0].index! && /\s/.test(line[start])) start++;
          const prefix = line.slice(0, start).trim() ? "…" : "";
          const end = Math.min(line.length, start + 240);
          const snippet = prefix + line.slice(start, end) + (end < line.length ? "…" : "");
          const shift = prefix.length - start;
          return [
            {
              line: i + 1,
              column: found[0].index!,
              length: found[0][0].length,
              snippet,
              ranges: found
                .filter((m) => m.index! >= start && m.index! + m[0].length <= end)
                .map((m) => [m.index! + shift, m.index! + shift + m[0].length]),
            },
          ];
        });
        if (hits.length) results.files.push({ path, real: path, hits });
        results.total += hits.length;
      }
      return results;
    },
    // A sample repository status for the tree's tints; change it from the
    // console with __mockGit([{ path, state, isDir }], [{ shown, real }]) (then a change event).
    git_status: ({ root }) =>
      String(root) === MOCK_ROOT
        ? { repos: [{ top: MOCK_ROOT, gitDir: `${MOCK_ROOT}/.git` }], entries: mockGitEntries, aliases: mockGitAliases }
        : null,
    list_markdown_files: ({ root }) =>
      [...files.keys()]
        .filter((p) => p.startsWith(`${String(root)}/`) && /\.(md|markdown)$/i.test(p) && !p.includes("/."))
        .sort(),
    "plugin:path|resolve_directory": () => MOCK_HOME,
    "plugin:dialog|open": () => MOCK_ROOT,
    "plugin:dialog|save": ({ options }) => {
      const o = options as { defaultPath?: string } | undefined;
      return window.prompt("Save as (mock dialog)", o?.defaultPath ?? `${MOCK_ROOT}/untitled.md`);
    },
    "plugin:clipboard-manager|write_text": ({ text }) => {
      mockClipboard = String(text);
      console.info("[mock clipboard]", text);
    },
    "plugin:clipboard-manager|read_text": () => mockClipboard,
    "plugin:opener|open_url": ({ url }) => console.info("[mock opener] open", url),
    open_workspace: ({ path }) => {
      const p = String(path).replace(/\/+$/, "");
      return dirs.has(p) ? p : fail(`Cannot open ${p}: not found`);
    },
    allow_asset_dir: () => null,
    list_dir: ({ path }) => {
      const dir = String(path);
      if (!dirs.has(dir)) fail(`Cannot list ${dir}: not found`);
      const entries = [...dirs, ...files.keys()]
        .filter((p) => p !== dir && parent(p) === dir && !name(p).startsWith("."))
        .map((p) => ({ name: name(p), path: p, kind: kind(p) }));
      return entries.sort(
        (a, b) =>
          Number(b.kind === "directory") - Number(a.kind === "directory") ||
          a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
      );
    },
    path_info: ({ path }) => ({ exists: exists(String(path)), isDir: dirs.has(String(path)) }),
    read_text_file: ({ path }) => {
      const f = files.get(String(path));
      return f?.text ?? fail(`Cannot open ${path}: not found`);
    },
    // A sample vimrc, to see mappings and the ignored-lines notice in the browser.
    read_vimrc: () => 'let mapleader = " "\nimap jk <Esc>\nnnoremap <leader>w :w<CR>\nset rnu nowrap\nsyntax on\n',
    write_text_file: ({ path, contents }) => {
      files.set(String(path), { text: String(contents) });
    },
    create_file: ({ path }) => {
      if (exists(String(path))) fail(`Cannot create ${path}: already exists`);
      files.set(String(path), { text: "" });
    },
    create_dir: ({ path }) => {
      if (exists(String(path))) fail(`Cannot create ${path}: already exists`);
      dirs.add(String(path));
    },
    rename_path: ({ from, to }) => {
      const f = String(from);
      const t = String(to);
      if (exists(t)) fail(`Cannot rename: ${t} already exists`);
      move(f, t);
    },
    duplicate_path: ({ path }) => {
      const p = String(path);
      const dot = dirs.has(p) ? -1 : name(p).lastIndexOf(".");
      const stem = dot > 0 ? p.slice(0, p.length - name(p).length + dot) : p;
      const ext = dot > 0 ? name(p).slice(dot) : "";
      let n = 1;
      let target = `${stem} copy${ext}`;
      while (exists(target)) target = `${stem} copy ${++n}${ext}`;
      copy(p, target);
      return target;
    },
    trash_path: ({ path }) => {
      const p = String(path);
      for (const k of [...files.keys()]) if (k === p || k.startsWith(`${p}/`)) files.delete(k);
      for (const d of [...dirs]) if (d === p || d.startsWith(`${p}/`)) dirs.delete(d);
    },
    reveal_path: ({ path }) => console.info("[mock] reveal", path),
  });
}

function move(from: string, to: string): void {
  copy(from, to);
  for (const k of [...files.keys()]) if (k === from || k.startsWith(`${from}/`)) files.delete(k);
  for (const d of [...dirs]) if (d === from || d.startsWith(`${from}/`)) dirs.delete(d);
}

function copy(from: string, to: string): void {
  for (const [k, v] of [...files]) if (k === from || k.startsWith(`${from}/`)) files.set(to + k.slice(from.length), v);
  for (const d of [...dirs]) if (d === from || d.startsWith(`${from}/`)) dirs.add(to + d.slice(from.length));
}
