import { createContext, useContext } from "react";

/** The sidebar's own switch, for a screen that can take the whole window (a board, Figma Quadros 08). */
export const NavCollapseContext = createContext<{
  collapsed: boolean;
  setCollapsed: (collapsed: boolean) => void;
} | null>(null);

export const useNavCollapse = () => useContext(NavCollapseContext);
