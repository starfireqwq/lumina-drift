/**
 * The unit for viewport heights in inline styles: dvh where the engine knows it, else vh. Old Android
 * System WebViews (Chrome < 108, still common on low-end tablets) drop a whole declaration written
 * in dvh, so a max-height there would vanish and a panel would run off the screen.
 */
export const VH_UNIT: 'dvh' | 'vh' =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('height', '1dvh') ? 'dvh' : 'vh';
