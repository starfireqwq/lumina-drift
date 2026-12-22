import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTextShapeOutlinePoints, TEXT_SHAPE_KINDS, type LayerTextMeta } from '@atelier/shared';
import { layoutText, type TextMeasurer } from '../src/engine/textLayer';

const measurer: TextMeasurer = {
  measure: (text, font) => Array.from(text).reduce((sum, ch) => sum + (ch.charCodeAt(0) > 127 ? font.size : font.size * 0.58), 0),
};
const meta = (patch: Partial<LayerTextMeta>): LayerTextMeta => ({
  content: '你到底在做什麼？快點住手！', x: 0, y: 0, vertical: false, fontFamily: 'sans-serif', fontSize: 28, color: '#111111',
  strokeColor: '#ffffff', strokeWidth: 0, lineHeight: 1.3, align: 'center', box: { width: 200, height: 300 },
  shapeBox: { shape: 'spiky', padding: 20 }, ...patch,
});

function inside(points: { x: number; y: number }[], x: number, y: number) {
  let hit = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i], b = points[j];
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

test('text stays inside every frame shape, at every proportion and size, in both directions', () => {
  for (const shape of TEXT_SHAPE_KINDS) for (const [width, height] of [[200, 300], [320, 180], [240, 240]]) {
    for (const fontSize of [18, 28]) for (const vertical of [false, true]) {
      const layout = layoutText(meta({ fontSize, vertical, box: { width, height }, shapeBox: { shape, padding: 20 } }), measurer);
      const outline = buildTextShapeOutlinePoints(shape, width, height);
      const name = `${shape} ${width}x${height} ${fontSize}px ${vertical ? 'vertical' : 'horizontal'}`;
      assert.ok(!layout.overflows, `${name} does not fit`);
      for (const glyph of layout.glyphs) {
        for (const [x, y] of [[glyph.x, glyph.y], [glyph.x + glyph.w, glyph.y], [glyph.x, glyph.y + glyph.h], [glyph.x + glyph.w, glyph.y + glyph.h]]) {
          assert.ok(inside(outline, x, y), `${name}: "${glyph.text}" sticks out at ${x.toFixed(1)},${y.toFixed(1)}`);
        }
      }
    }
  }
});

test('text that fits keeps its size; text that does not is made just small enough, or reported', () => {
  assert.equal(layoutText(meta({ content: '住手！' }), measurer).fitScale, undefined);
  const long = layoutText(meta({ content: '你到底在做什麼？快點住手！'.repeat(4) }), measurer);
  assert.ok(long.fitScale && long.fitScale < 1 && !long.overflows);
  assert.equal(long.lines.at(-1)!.end, 52, 'no text is lost');
  assert.equal(layoutText(meta({ content: '字'.repeat(4000) }), measurer).overflows, true);
});
