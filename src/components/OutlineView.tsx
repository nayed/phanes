import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { vimMove } from "../app/vimKeys";
import type { Heading } from "../markdown/plugins/headings";
import { useEditorStatus } from "../state/editorStatus";
import { closeOutline, followPreview, forgetJump, goToHeading, previewElement, useOutline } from "../state/outline";
import { useSettings } from "../state/settings";
import { useTabs } from "../state/tabs";

/** The focus request last acted on, kept across mounts: only a new one takes focus (see SearchView). */
let handledFocusRequest = 0;

/** How deep each heading sits under the ones before it: a skipped level (H1 then H3) indents once. */
function depths(headings: Heading[]): number[] {
  const parents: number[] = [];
  return headings.map(({ level }) => {
    while (parents.length && parents[parents.length - 1] >= level) parents.pop();
    parents.push(level);
    return parents.length - 1;
  });
}

/**
 * The sidebar's outline (Shift+Ctrl+O): the document's headings, the section
 * being edited (or read, in Preview mode) highlighted. A click or Enter goes
 * to a heading; Escape goes back to the file tree.
 */
export function OutlineView() {
  const headings = useOutline((s) => s.headings);
  const focusRequest = useOutline((s) => s.focusRequest);
  const previewLine = useOutline((s) => s.previewLine);
  const cursorLine = useEditorStatus((s) => s.line);
  const inPreview = useSettings((s) => s.viewMode === "preview");
  const activeId = useTabs((s) => s.activeId);
  const listRef = useRef<HTMLDivElement>(null);
  /** The row the keyboard is on, when it has moved away from the current section. */
  const [moved, setMoved] = useState<number | null>(null);

  const indents = useMemo(() => depths(headings), [headings]);
  const line = inPreview ? previewLine : cursorLine;
  // The nearest heading at or above that line; -1 before the first. Not simply
  // the last one: those in footnotes come at the end, whatever their line.
  const current = headings.reduce(
    (best, h, i) => (h.line <= line && (best < 0 || h.line >= headings[best].line) ? i : best),
    -1,
  );
  const selected = Math.min(moved ?? Math.max(current, 0), headings.length - 1);

  useEffect(() => {
    setMoved(null);
    forgetJump();
  }, [activeId]);

  useEffect(() => {
    if (focusRequest === handledFocusRequest) return;
    handledFocusRequest = focusRequest;
    listRef.current?.focus();
  }, [focusRequest]);

  // Preview mode has no cursor: the section follows the scrolling.
  useEffect(() => {
    const preview = previewElement();
    if (!inPreview || !preview) return;
    const follow = () => followPreview(preview);
    forgetJump(); // the lines may have moved
    follow();
    preview.addEventListener("scroll", follow, { passive: true });
    return () => preview.removeEventListener("scroll", follow);
  }, [inPreview, headings]);

  // Keep the keyboard's row in view, or else the current section.
  const shown = moved === null ? current : selected;
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = list?.children[shown] as HTMLElement | undefined;
    if (!list || !row) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop - 8;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight + 8;
  }, [shown, headings]);

  const open = (i: number) => {
    setMoved(null);
    goToHeading(headings[i]);
  };

  const onKey = (e: React.KeyboardEvent) => {
    const move = vimMove(e.nativeEvent);
    const key =
      move === "down" ? "ArrowDown" : move === "up" ? "ArrowUp" : move === "top" ? "Home" : move === "bottom" ? "End" : e.key;
    const last = headings.length - 1;
    if (key === "Escape") closeOutline();
    else if (last < 0) return;
    else if (key === "ArrowDown") setMoved(Math.min(last, selected + 1));
    else if (key === "ArrowUp") setMoved(Math.max(0, selected - 1));
    else if (key === "Home") setMoved(0);
    else if (key === "End") setMoved(last);
    else if (key === "PageDown") setMoved(Math.min(last, selected + 10));
    else if (key === "PageUp") setMoved(Math.max(0, selected - 10));
    else if (key === "Enter") open(selected);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={listRef}
      className="outline-list"
      data-outline
      role="listbox"
      aria-label="Outline"
      tabIndex={0}
      aria-activedescendant={selected >= 0 ? `outline-row-${selected}` : undefined}
      onKeyDown={onKey}
      onBlur={() => setMoved(null)}
    >
      {headings.map((h, i) => (
        <div
          key={i}
          id={`outline-row-${i}`}
          role="option"
          aria-selected={i === selected}
          aria-current={i === current ? "location" : undefined}
          className="tree-row outline-row"
          data-active={i === current || undefined}
          data-selected={i === selected || undefined}
          style={{ paddingLeft: 10 + indents[i] * 18 }}
          title={h.text}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => open(i)}
        >
          <span className="tree-name">{h.text}</span>
        </div>
      ))}
      {!headings.length && (
        <p className="outline-empty">{activeId ? "No headings in this document" : "Open a document to see its outline"}</p>
      )}
    </div>
  );
}
