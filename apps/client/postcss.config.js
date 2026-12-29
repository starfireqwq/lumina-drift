import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';

// 介面縮放 (src/theme/uiScale.ts): every px in the CSS becomes rem (16px = 1rem), so changing the
// root font size scales the whole interface like the browser's zoom. Media queries keep px (rem
// there means the browser default, not the root size), so the layout breakpoints do not move.
const pxToRem = () => ({
  postcssPlugin: 'atelier-px-to-rem',
  Declaration(decl) {
    if (!decl.value.includes('px')) return;
    decl.value = decl.value.replace(/(?<![\w.-])(-?\d*\.?\d+)px\b/g, (_, n) => {
      const v = Number(n);
      return v === 0 ? '0' : `${+(v / 16).toFixed(5)}rem`;
    });
  },
});
pxToRem.postcss = true;

// Scale text in style rules without changing media conditions or the rem baseline.
export const scaleUiFontSize = () => ({
  postcssPlugin: 'atelier-scale-ui-font-size',
  Declaration(decl) {
    if (decl.prop !== 'font-size' || decl.value.includes('--ui-font-scale') || !/\drem\b/i.test(decl.value)) return;
    const rule = decl.parent;
    if (rule.type !== 'rule' || rule.selectors.every((s) => /^(html|:root)$/i.test(s.trim()))) return;
    decl.value = `calc((${decl.value}) * var(--ui-font-scale, 1))`;
  },
});
scaleUiFontSize.postcss = true;

// Engines before Chrome 108 drop a whole rule value that uses dvh; the same value in vh goes in front of it for them.
const dvhFallback = () => ({
  postcssPlugin: 'atelier-dvh-fallback',
  OnceExit(root) {
    root.walkDecls((decl) => {
      if (/\ddvh\b/.test(decl.value)) decl.cloneBefore({ value: decl.value.replace(/(\d)dvh\b/g, '$1vh') });
    });
  },
});
dvhFallback.postcss = true;

// One selector an engine does not know drops the whole rule. The plain ones get a rule of their own, so before
// Chrome 88 the reset of button colours still applies.
const NEWER_SELECTOR = /:(is|where|has)\(/;
const splitNewerSelectors = () => ({
  postcssPlugin: 'atelier-split-newer-selectors',
  OnceExit(root) {
    root.walkRules((rule) => {
      const newer = rule.selectors.filter((one) => NEWER_SELECTOR.test(one));
      if (!newer.length || newer.length === rule.selectors.length) return;
      rule.cloneBefore({ selectors: rule.selectors.filter((one) => !NEWER_SELECTOR.test(one)) });
      rule.selectors = newer;
    });
  },
});
splitNewerSelectors.postcss = true;

export default {
  plugins: [tailwindcss(), autoprefixer(), pxToRem(), scaleUiFontSize(), dvhFallback(), splitNewerSelectors()],
};
