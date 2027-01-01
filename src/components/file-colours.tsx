"use client";

import { createContext, useContext, type CSSProperties } from "react";

const FileColours = createContext<Record<string, number>>({});
export const FileColoursProvider = FileColours.Provider;

/** The file colour of a department, as CSS. */
export function useFileColour() {
  const colours = useContext(FileColours);
  return (departmentId?: string | null) => `var(--file-${(departmentId && colours[departmentId]) || 0})`;
}

/** Gives an element the file colour of a department: `style={fileStyle(id)}`. */
export function useFileStyle() {
  const colour = useFileColour();
  return (departmentId?: string | null) => ({ "--file": colour(departmentId) }) as CSSProperties;
}
