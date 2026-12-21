/**
 * Focus mode (docs/PHANES.md, "Focus mode"): the sidebar and the tabs are
 * hidden and the editor dims everything but the block the cursor is in. Not
 * remembered between launches. The sidebar's own setting is left alone, so
 * leaving focus mode brings back the window as it was.
 */
import { create } from "zustand";
import { setEditorOptions } from "../editor/documents";
import { useSettings } from "./settings";

export const useFocusMode = create<{ on: boolean }>(() => ({ on: false }));

export function setFocusMode(on: boolean): void {
  if (useFocusMode.getState().on === on) return;
  useFocusMode.setState({ on });
  setEditorOptions({ focus: on });
}

export const toggleFocusMode = () => setFocusMode(!useFocusMode.getState().on);

/** Whether the sidebar is on screen: shown, and not hidden by focus mode. */
export const sidebarShown = () => useSettings.getState().sidebarVisible && !useFocusMode.getState().on;

/** Put the sidebar on screen, leaving focus mode: for anything that needs it (F9, Search in Files, the outline, New File, `:Ex`). */
export function revealSidebar(): void {
  setFocusMode(false);
  if (!useSettings.getState().sidebarVisible) useSettings.getState().set({ sidebarVisible: true });
}
