/**
 * The outline (docs/PHANES.md, "Outline"): the active document's headings,
 * in the sidebar in place of the tree. The headings come from the preview's
 * own rendering, so the two always agree on what a heading is.
 */
import { create } from "zustand";
import { pauseSyncScroll } from "../app/syncScroll";
import { focusEditor, revealLine } from "../editor/documents";
import type { Heading } from "../markdown/plugins/headings";
import { revealSidebar, sidebarShown } from "./focus";
import { useSettings } from "./settings";
import { focusTree, setSidebarView, sidebarView } from "./sidebar";

interface OutlineStore {
  headings: Heading[];
  /** In Preview mode, the line of the heading being read (0: before the first one). */
  previewLine: number;
  /** Bumped to ask the view to take focus. */
  focusRequest: number;
}

export const useOutline = create<OutlineStore>(() => ({ headings: [], previewLine: 0, focusRequest: 0 }));

export const outlineShown = () => sidebarShown() && sidebarView() === "outline";

/** Show the outline (and the sidebar if it was hidden), focused; if it's there already, back to the file tree. */
export function toggleOutline(): void {
  if (outlineShown()) {
    closeOutline();
    return;
  }
  revealSidebar();
  setSidebarView("outline");
  useOutline.setState((s) => ({ focusRequest: s.focusRequest + 1 }));
}

/** Back to the file tree. Focus follows only if the outline had it. */
export function closeOutline(): void {
  const hadFocus = !!document.activeElement?.closest("[data-outline]");
  setSidebarView("files");
  if (!hadFocus) return;
  setTimeout(() => {
    if (!focusTree()) focusEditor(); // no folder open
  }, 0);
}

/* ---------- Going to a heading ---------- */

/** Space kept above a heading at the top of the preview, like its top padding. */
const TOP_MARGIN = 28;

export const previewElement = () => document.querySelector<HTMLElement>(".preview-scroll");

/** Where the last jump left the preview: that scroll event must not change the current heading. */
let jumpedTo: number | null = null;

/** Another document, or a new version of it: the scroll position says nothing about the last jump. */
export function forgetJump(): void {
  jumpedTo = null;
}

/** The closed `<details>` hiding an element (its own summary always shows). */
function closedAround(el: Element): HTMLDetailsElement[] {
  const closed: HTMLDetailsElement[] = [];
  for (let d = el.closest("details"); d; d = d.parentElement?.closest("details") ?? null) {
    if (!d.open && !d.querySelector(":scope > summary")?.contains(el)) closed.push(d);
  }
  return closed;
}

function scrollPreviewTo(line: number): void {
  const preview = previewElement();
  const heading = preview?.querySelector(`:is(h1, h2, h3, h4, h5, h6)[data-line="${line}"]`);
  if (!preview || !heading) return;
  for (const details of closedAround(heading)) details.open = true;
  preview.scrollTop += heading.getBoundingClientRect().top - preview.getBoundingClientRect().top - TOP_MARGIN;
  jumpedTo = preview.scrollTop;
  useOutline.setState({ previewLine: line });
}

/** Put a heading at the top of what's on screen; the cursor goes there too when the editor shows. */
export function goToHeading({ line }: Heading): void {
  const { viewMode, syncScroll } = useSettings.getState();
  if (viewMode === "preview") {
    scrollPreviewTo(line);
    previewElement()?.focus({ preventScroll: true });
    return;
  }
  // Synced scroll can't do it: near its end the editor has no room to bring the heading to the top.
  if (viewMode === "split" && syncScroll) pauseSyncScroll();
  revealLine(line);
  if (viewMode === "split") scrollPreviewTo(line);
}

/** Preview mode: the current heading is the last one at or above the top; at the very end, the last of all. */
export function followPreview(preview: HTMLElement): void {
  if (jumpedTo !== null && Math.abs(preview.scrollTop - jumpedTo) <= 1) return;
  jumpedTo = null;
  const top = preview.getBoundingClientRect().top + TOP_MARGIN * 2;
  const atEnd = preview.scrollTop > 0 && preview.scrollTop >= preview.scrollHeight - preview.clientHeight - 1;
  let previewLine = 0;
  for (const el of preview.querySelectorAll<HTMLElement>(":is(h1, h2, h3, h4, h5, h6)[data-line]")) {
    if (!atEnd && el.getBoundingClientRect().top > top) break;
    if (closedAround(el).length) continue;
    previewLine = Number(el.dataset.line);
  }
  useOutline.setState({ previewLine });
}
