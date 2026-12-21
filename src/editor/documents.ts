import { EditorState, Text, type StateEffect } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import {
  editorExtensions,
  lineNumbersCompartment,
  lineNumbersExtension,
  wrapCompartment,
  focusCompartment,
  focusExtension,
  wrapExtension,
  type EditorOptions,
} from "./extensions";
import { clearVimStatus, closeVimPrompt, vimCompartment, vimExtension } from "./vim";

/**
 * The editor state of every open tab (document, undo history, selection,
 * scroll). Kept outside React; one EditorView shows the active one.
 */
interface Doc {
  state: EditorState;
  /** The document as last loaded or saved, to tell whether it is dirty. */
  saved: Text;
  /** Scroll position to restore when the tab becomes active again. */
  scrollTop: number;
}

const docs = new Map<string, Doc>();

type UpdateHandler = (tabId: string, update: ViewUpdate) => void;
let handler: UpdateHandler = () => {};
let activeId: string | null = null;
let view: EditorView | null = null;

/** The tabs store receives every editor update of the active tab. */
export function setDocUpdateHandler(fn: UpdateHandler): void {
  handler = fn;
}

/* ---------- Options shared by every tab ---------- */

let options: EditorOptions = { vim: false, lineNumbers: true, relativeLineNumbers: false, wrap: true, focus: false };

export function getEditorOptions(): EditorOptions {
  return options;
}

/**
 * Change editor options live in every tab: the open ones are reconfigured,
 * keeping their undo history, selection and scroll.
 */
export function setEditorOptions(patch: Partial<EditorOptions>): void {
  const next = { ...options, ...patch };
  const effects: StateEffect<unknown>[] = [];
  if (next.vim !== options.vim) effects.push(vimCompartment.reconfigure(vimExtension(next.vim)));
  if (next.lineNumbers !== options.lineNumbers || next.relativeLineNumbers !== options.relativeLineNumbers) {
    effects.push(lineNumbersCompartment.reconfigure(lineNumbersExtension(next)));
  }
  if (next.wrap !== options.wrap) effects.push(wrapCompartment.reconfigure(wrapExtension(next.wrap)));
  if (next.focus !== options.focus) effects.push(focusCompartment.reconfigure(focusExtension(next.focus)));
  options = next;
  if (!effects.length) return;
  for (const [id, doc] of docs) {
    if (view && id === activeId) view.dispatch({ effects }); // updates doc.state through its listener
    else doc.state = doc.state.update({ effects }).state;
  }
  if (!next.vim) clearVimStatus(view);
}

export function createDoc(id: string, text: string): void {
  const state = EditorState.create({
    doc: text,
    extensions: editorExtensions(
      {
        onUpdate: (update) => {
          const doc = docs.get(id);
          if (doc) doc.state = update.state;
          handler(id, update);
        },
      },
      options,
    ),
  });
  docs.set(id, { state, saved: state.doc, scrollTop: 0 });
}

export function deleteDoc(id: string): void {
  docs.delete(id);
}

export function getDocText(id: string): string {
  const doc = docs.get(id);
  return doc ? doc.state.doc.toString() : "";
}

export function getDocState(id: string): EditorState | undefined {
  return docs.get(id)?.state;
}

export function isDocDirty(id: string): boolean {
  const doc = docs.get(id);
  return !!doc && !doc.state.doc.eq(doc.saved);
}

/** What the document was when last loaded or saved (what's on disk, as far as Phanes knows). */
export function getDocSavedText(id: string): string {
  return docs.get(id)?.saved.toString() ?? "";
}

/** Record `text` as what's on disk, e.g. after another program changed the file. */
export function setDocSaved(id: string, text: string): void {
  const doc = docs.get(id);
  if (doc) doc.saved = toText(text);
}

/**
 * Make the document `text` and record it as saved (a reload from disk). Only
 * the part that differs is replaced, so the cursor and scroll stay where they
 * are, and it is one undo step: `u` or Ctrl+Z brings the previous text back.
 * Updates the tab's dirty state only through the view, for the active tab.
 */
export function replaceDocText(id: string, text: string): void {
  const doc = docs.get(id);
  if (!doc) return;
  const next = toText(text);
  doc.saved = next;
  const before = doc.state.doc.toString();
  const after = next.toString();
  if (before === after) return;
  let from = 0;
  const shortest = Math.min(before.length, after.length);
  while (from < shortest && before.charCodeAt(from) === after.charCodeAt(from)) from++;
  let toBefore = before.length;
  let toAfter = after.length;
  while (toBefore > from && toAfter > from && before.charCodeAt(toBefore - 1) === after.charCodeAt(toAfter - 1)) {
    toBefore--;
    toAfter--;
  }
  const changes = { from, to: toBefore, insert: after.slice(from, toAfter) };
  if (view && id === activeId) view.dispatch({ changes }); // updates doc.state through its listener
  else doc.state = doc.state.update({ changes }).state;
}

/** A Text the way CodeMirror splits lines (`\r\n`, `\r` and `\n` all end one). */
function toText(text: string): Text {
  return Text.of(text.split(/\r\n?|\n/));
}

/** Record the current document as saved. */
export function markDocSaved(id: string): void {
  const doc = docs.get(id);
  if (doc) doc.saved = doc.state.doc;
}

/* ---------- The one editor view ---------- */

export function attachView(v: EditorView | null): void {
  view = v;
  if (v && activeId) showDoc(activeId);
}

export function getView(): EditorView | null {
  return view;
}

export function focusEditor(): void {
  requestAnimationFrame(() => view?.focus());
}

/**
 * Put the cursor on a match in the active document (a search result): line
 * is 1-based, column and length count UTF-16 units within it. The match is
 * selected, or with Vim mode on the cursor goes to its start (a selection
 * would put Vim in Visual mode). Then it's scrolled to the middle and the
 * editor gets focus.
 */
export function revealInEditor(line: number, column: number, length: number): void {
  if (!view) return;
  const doc = view.state.doc;
  // The file may have got shorter since the search: its last line, then.
  const at = doc.line(Math.min(Math.max(line, 1), doc.lines));
  const anchor = Math.min(at.from + column, at.to);
  const head = options.vim ? anchor : Math.min(anchor + length, at.to);
  view.dispatch({ selection: { anchor, head } });
  view.focus();
  // After showDoc's own scroll restore, which runs on the next frame too.
  const target = view;
  requestAnimationFrame(() => target.dispatch({ effects: EditorView.scrollIntoView(anchor, { y: "center" }) }));
}

/** Put the cursor at the start of a line (from 1) of the active document, that line at the top, and focus the editor. */
export function revealLine(line: number): void {
  if (!view) return;
  const doc = view.state.doc;
  const anchor = doc.line(Math.min(Math.max(line, 1), doc.lines)).from;
  view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: "start", yMargin: 0 }) });
  view.focus();
}

/** Put the document of `id` into the editor view, keeping the previous one's scroll. */
export function showDoc(id: string | null): void {
  if (view && activeId && docs.has(activeId) && activeId !== id) {
    docs.get(activeId)!.scrollTop = view.scrollDOM.scrollTop;
  }
  activeId = id;
  if (!view || !id) return;
  const doc = docs.get(id);
  if (!doc) return;
  if (view.state !== doc.state) {
    closeVimPrompt(view);
    view.setState(doc.state);
  }
  const top = doc.scrollTop;
  requestAnimationFrame(() => {
    if (view && activeId === id) view.scrollDOM.scrollTop = top;
  });
}
