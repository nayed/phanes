/**
 * Every editor behavior is a CodeMirror extension configured here.
 * Later features are added to `editorExtensions`. Settings that change live
 * (Vim mode, line numbers, wrapping, focus mode) sit in compartments.
 */
import { defaultKeymap, history, historyKeymap, indentWithTab, redo } from "@codemirror/commands";
import { markdown, markdownKeymap, markdownLanguage } from "@codemirror/lang-markdown";
import { yamlFrontmatter } from "@codemirror/lang-yaml";
import { indentUnit, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, RangeSet, RangeSetBuilder, type Extension } from "@codemirror/state";
import {
  Decoration,
  drawSelection,
  dropCursor,
  EditorView,
  gutter,
  gutterLineClass,
  GutterMarker,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  MatchDecorator,
  rectangularSelection,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { styleTags, Tag, tagHighlighter, tags as t } from "@lezer/highlight";
import type { MarkdownConfig } from "@lezer/markdown";
import { vimExtension, vimCompartment } from "./vim";

/* ---------- Syntax highlighting ---------- */

/** Finer tags than @lezer/markdown gives, to match the designs. */
const mdTags = {
  imageUrl: Tag.define(t.url),
  inlineCodeMark: Tag.define(),
  taskMarker: Tag.define(),
};

const phanesMarkdownTags: MarkdownConfig = {
  props: [
    styleTags({
      "Image/URL": mdTags.imageUrl,
      "InlineCode/CodeMark": mdTags.inlineCodeMark,
      "Task/TaskMarker": mdTags.taskMarker,
    }),
  ],
};

/**
 * Map syntax tags to CSS classes; colors live in styles/editor.css as
 * CSS variables, so the editor follows the colorscheme without reconfiguring.
 */
const highlighter = tagHighlighter([
  // Markdown
  { tag: [t.processingInstruction, t.contentSeparator, t.labelName, mdTags.taskMarker], class: "tok-mark" },
  { tag: [t.heading1, t.heading2, t.heading3, t.heading4, t.heading5, t.heading6], class: "tok-heading" },
  { tag: t.strong, class: "tok-strong" },
  { tag: t.emphasis, class: "tok-emphasis" },
  { tag: t.strikethrough, class: "tok-strike" },
  { tag: [t.monospace, mdTags.inlineCodeMark], class: "tok-code" },
  { tag: t.url, class: "tok-url" },
  { tag: mdTags.imageUrl, class: "tok-image-url" },
  { tag: t.escape, class: "tok-mark" },
  // Code in fenced blocks
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.controlKeyword, t.definitionKeyword], class: "tok-keyword" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], class: "tok-function" },
  { tag: [t.string, t.special(t.string), t.regexp, t.attributeValue], class: "tok-string" },
  { tag: [t.number, t.bool, t.null, t.atom, t.constant(t.variableName), t.literal], class: "tok-constant" },
  { tag: [t.typeName, t.className, t.namespace, t.tagName, t.attributeName], class: "tok-type" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment, t.meta], class: "tok-comment" },
  { tag: t.invalid, class: "tok-invalid" },
]);

/* ---------- GitHub alert markers ([!NOTE] …) ---------- */

const alertMatcher = new MatchDecorator({
  regexp: /^(\s*>\s?)(\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\])/gim,
  decorate: (add, from, _to, match) => {
    const start = from + match[1].length;
    add(start, start + match[2].length, Decoration.mark({ class: `cm-alert-marker cm-alert-${match[3].toLowerCase()}` }));
  },
});

const alertMarkers = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = alertMatcher.createDeco(view);
    }
    update(update: ViewUpdate) {
      this.decorations = alertMatcher.updateDeco(update, this.decorations);
    }
  },
  { decorations: (v) => v.decorations },
);

/* ---------- Line numbers and wrapping ---------- */

class LineNumber extends GutterMarker {
  constructor(readonly text: string) {
    super();
  }
  eq(other: LineNumber) {
    return other.text === this.text;
  }
  toDOM() {
    return document.createTextNode(this.text);
  }
}

/** The cursor line shows its own number, the others their distance from it. */
const relativeLineNumbers = gutter({
  class: "cm-lineNumbers",
  lineMarker(view, line) {
    const current = view.state.doc.lineAt(view.state.selection.main.head).number;
    const n = view.state.doc.lineAt(line.from).number;
    return new LineNumber(String(n === current ? n : Math.abs(n - current)));
  },
  lineMarkerChange: (update) => update.selectionSet || update.docChanged,
  initialSpacer: (view) => new LineNumber(String(view.state.doc.lines)),
  updateSpacer: (_spacer, update) => new LineNumber(String(update.state.doc.lines)),
});

export const lineNumbersCompartment = new Compartment();
export const wrapCompartment = new Compartment();
export const focusCompartment = new Compartment();

export interface EditorOptions {
  vim: boolean;
  lineNumbers: boolean;
  relativeLineNumbers: boolean;
  wrap: boolean;
  /** Focus mode: everything but the cursor's block is dimmed (src/state/focus.ts). */
  focus: boolean;
}

export function lineNumbersExtension(o: Pick<EditorOptions, "lineNumbers" | "relativeLineNumbers">): Extension {
  if (!o.lineNumbers) return [];
  return [o.relativeLineNumbers ? relativeLineNumbers : lineNumbers(), highlightActiveLineGutter()];
}

export function wrapExtension(wrap: boolean): Extension {
  return wrap ? EditorView.lineWrapping : [];
}

/* ---------- Focus mode ---------- */

/**
 * The blocks focus mode keeps bright, innermost first. Lists and quotes are
 * not here: they are whole blocks of their own (`GROUPS`).
 */
const FOCUS_BLOCKS = new Set([
  "Paragraph",
  "ATXHeading1",
  "ATXHeading2",
  "ATXHeading3",
  "ATXHeading4",
  "ATXHeading5",
  "ATXHeading6",
  "SetextHeading1",
  "SetextHeading2",
  "FencedCode",
  "CodeBlock",
  "Table",
  "HTMLBlock",
  "CommentBlock",
  "ProcessingInstructionBlock",
  "LinkReference",
  "HorizontalRule",
  "Frontmatter",
]);

/**
 * A list or a quote is one block, whatever inside it the cursor is on: the
 * outermost one around the cursor (nested lists, a list in a quote…), with the
 * paragraph that introduces it (ending with a colon) right before it.
 */
const GROUPS = new Set(["BulletList", "OrderedList", "Blockquote"]);

/** The lines (first and last line numbers) of the block holding `pos`; its own line on a blank line. */
function blockLines(state: EditorState, pos: number): { first: number; last: number } {
  const tree = syntaxTree(state);
  type Node = ReturnType<typeof tree.resolveInner>;
  const lines = (from: number, to: number) => {
    // A block's end may sit at the start of the next line (a fenced code's last newline).
    const end = to > from && state.doc.lineAt(to).from === to ? to - 1 : to;
    return { first: state.doc.lineAt(from).number, last: state.doc.lineAt(Math.max(from, end)).number };
  };
  // "Extract the claims:" right before a list or a quote introduces it: the two are one block.
  const isIntro = (node: Node | null) =>
    node?.name === "Paragraph" && state.sliceDoc(node.from, node.to).trimEnd().endsWith(":");
  const withIntro = (node: Node) => {
    if (GROUPS.has(node.name) && isIntro(node.prevSibling)) return lines(node.prevSibling!.from, node.to);
    const next = node.nextSibling;
    if (isIntro(node) && next && GROUPS.has(next.name)) return lines(node.from, next.to);
    return lines(node.from, node.to);
  };
  // A fence not closed yet runs to the end of the document, the line being typed included.
  const openFence = (node: Node) =>
    node.name === "FencedCode" && !(node.lastChild?.name === "CodeMark" && node.lastChild.from > node.from);
  // A block ending with its newline (the front matter's, a fence's) ends at the
  // start of the next line: a position there is on that line, past the block.
  const past = (node: Node) =>
    pos === node.to && node.to > node.from && state.doc.lineAt(pos).from === pos && !openFence(node);
  const line = state.doc.lineAt(pos).number;
  // The cursor's own line is always bright.
  const withLine = (r: { first: number; last: number }) => ({ first: Math.min(r.first, line), last: Math.max(r.last, line) });
  // A position at a block's very end touches the next position too: look both ways.
  for (const side of [-1, 1] as const) {
    let block: Node | null = null;
    let group: Node | null = null;
    for (let node: Node | null = tree.resolveInner(pos, side); node; node = node.parent) {
      if (node.from > pos || pos > node.to || past(node)) continue;
      if (!block && FOCUS_BLOCKS.has(node.name)) block = node;
      if (GROUPS.has(node.name)) group = node; // keeps climbing: the outermost wins
    }
    if (group) return withLine(withIntro(group));
    if (block) return withLine(withIntro(block));
  }
  return { first: line, last: line };
}

/**
 * The lines focus mode keeps bright: the cursor's block, or with a selection,
 * every block it touches (a selection never lies on dimmed lines).
 */
function focusedLines(state: EditorState): { first: number; last: number } {
  const { from, to } = state.selection.main;
  const start = blockLines(state, from);
  const end = from === to ? start : blockLines(state, to);
  return { first: Math.min(start.first, end.first), last: Math.max(start.last, end.last) };
}

const dimmed = Decoration.line({ class: "cm-focus-dimmed" });

/** Dims every visible line outside the focused lines. */
const focusDimming = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged || syntaxTree(u.state) !== syntaxTree(u.startState)) {
        this.decorations = this.build(u.view);
      }
    }
    build(view: EditorView): DecorationSet {
      const { first, last } = focusedLines(view.state);
      const builder = new RangeSetBuilder<Decoration>();
      const doc = view.state.doc;
      for (const { from, to } of view.visibleRanges) {
        for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) {
          if (n < first || n > last) builder.add(doc.line(n).from, doc.line(n).from, dimmed);
        }
      }
      return builder.finish();
    }
  },
  { decorations: (p) => p.decorations },
);

class DimmedGutterLine extends GutterMarker {
  elementClass = "cm-focus-dimmed";
}
const dimmedGutterLine = new DimmedGutterLine();

/** The last gutter markers built, reused while the document and the focused lines stay the same. */
let gutterCache: { doc: EditorState["doc"]; first: number; last: number; set: RangeSet<GutterMarker> } | null = null;

/** The line numbers of dimmed lines fade too (the gutter is drawn apart from the lines). */
const focusGutter = gutterLineClass.compute(["doc", "selection"], (state) => {
  const { first, last } = focusedLines(state);
  if (gutterCache && gutterCache.doc === state.doc && gutterCache.first === first && gutterCache.last === last) {
    return gutterCache.set;
  }
  const builder = new RangeSetBuilder<GutterMarker>();
  for (let n = 1; n <= state.doc.lines; n++) {
    if (n < first || n > last) builder.add(state.doc.line(n).from, state.doc.line(n).from, dimmedGutterLine);
  }
  gutterCache = { doc: state.doc, first, last, set: builder.finish() };
  return gutterCache.set;
});

export function focusExtension(on: boolean): Extension {
  return on ? [focusDimming, focusGutter] : [];
}

/* ---------- Assembly ---------- */

export interface EditorHooks {
  /** Called on every view update (document, selection, viewport). */
  onUpdate: (update: ViewUpdate) => void;
}

/** The full extension set of a Phanes document. */
export function editorExtensions(hooks: EditorHooks, options: EditorOptions): Extension[] {
  return [
    // Vim first: its keys win over every other keymap.
    vimCompartment.of(vimExtension(options.vim)),
    lineNumbersCompartment.of(lineNumbersExtension(options)),
    highlightActiveLine(),
    history(),
    drawSelection(),
    dropCursor(),
    rectangularSelection(),
    EditorState.allowMultipleSelections.of(true),
    wrapCompartment.of(wrapExtension(options.wrap)),
    focusCompartment.of(focusExtension(options.focus)),
    indentUnit.of("  "),
    EditorState.tabSize.of(4),
    // A YAML front matter block at the top is YAML, not markdown (without
    // this, its first line would be a rule and the rest a heading).
    yamlFrontmatter({
      content: markdown({
        base: markdownLanguage, // GFM: tables, task lists, strikethrough, autolinks
        codeLanguages: languages, // fenced code highlighted by language (loaded on demand)
        extensions: [phanesMarkdownTags],
        addKeymap: false,
      }),
    }),
    syntaxHighlighting(highlighter),
    alertMarkers,
    search({ top: false }),
    highlightSelectionMatches(),
    keymap.of([
      // GNOME's redo shortcut, next to CodeMirror's Ctrl+Y.
      { key: "Mod-Shift-z", run: redo, preventDefault: true },
      ...markdownKeymap,
      ...defaultKeymap,
      ...historyKeymap,
      ...searchKeymap,
      indentWithTab,
    ]),
    EditorView.contentAttributes.of({ spellcheck: "false", "aria-label": "Markdown source" }),
    EditorView.updateListener.of(hooks.onUpdate),
  ];
}
