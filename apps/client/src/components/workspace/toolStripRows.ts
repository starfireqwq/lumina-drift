/** Undo / redo, all tools (the one in hand with its name), the panel buttons and the options button side by side */
const ONE_ROW_WIDTH = 1180;

/** The tools above the canvas: a second row as soon as one would cut any of them off */
export const toolStripRows = (viewportWidth: number, uiScale: number): 1 | 2 =>
  viewportWidth / (uiScale || 1) < ONE_ROW_WIDTH ? 2 : 1;
