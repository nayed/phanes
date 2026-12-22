import type { Element, ElementContent, Root } from "hast";
import { toText } from "hast-util-to-text";
import { visit } from "unist-util-visit";
import type { VFile } from "vfile";

/** A heading of the document, for the outline. */
export interface Heading {
  /** 1 to 6. */
  level: number;
  text: string;
  /** Source line it starts on, from 1. */
  line: number;
}

declare module "vfile" {
  interface DataMap {
    headings?: Heading[];
  }
}

/**
 * List the document's headings for the outline. After sanitizing, so it only
 * sees what the preview shows. Headings without a source line aren't the
 * document's own (the hidden "Footnotes" one), and empty ones have nothing to show.
 */
export function rehypeHeadings() {
  return (tree: Root, file: VFile) => {
    const headings: Heading[] = [];
    visit(tree, "element", (node: Element) => {
      const level = /^h([1-6])$/.exec(node.tagName)?.[1];
      const line = Number(node.properties.dataLine);
      if (!level || !line) return;
      const text = toText(withoutFootnotes(node)).replace(/\s+/g, " ").trim() || imageText(node);
      if (text) headings.push({ level: Number(level), text, line });
    });
    file.data.headings = headings;
  };
}

/** The heading without its footnote references: their numbers aren't part of the title. */
function withoutFootnotes(node: Element): Element {
  const isReference = (el: Element) =>
    el.tagName === "sup" &&
    el.children.some((c) => c.type === "element" && c.tagName === "a" && c.properties.dataFootnoteRef !== undefined);
  return {
    ...node,
    children: node.children.flatMap<ElementContent>((c) => (c.type !== "element" ? [c] : isReference(c) ? [] : [withoutFootnotes(c)])),
  };
}

/** A heading that is only a picture (a logo): its description. */
function imageText(node: Element): string {
  let alt = "";
  visit(node, "element", (el: Element) => {
    if (!alt && el.tagName === "img") alt = String(el.properties.alt ?? "").trim();
  });
  return alt;
}
