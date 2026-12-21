/**
 * What the sidebar shows: the file tree, Search in Files (search.ts) or the
 * document's outline (outline.ts). Not remembered between launches.
 */
import { create } from "zustand";

export type SidebarView = "files" | "search" | "outline";

export const useSidebarView = create<{ view: SidebarView }>(() => ({ view: "files" }));

export const sidebarView = () => useSidebarView.getState().view;

export function setSidebarView(view: SidebarView): void {
  useSidebarView.setState({ view });
}

/** Put focus on the tree's current row (or its first), once the tree is on screen. False without a tree. */
export function focusTree(): boolean {
  const row =
    document.querySelector<HTMLElement>("[data-tree] [tabindex='0']") ??
    document.querySelector<HTMLElement>("[data-tree] [tabindex]");
  row?.focus();
  return !!row;
}
