import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  adjustVectorStrokeWidth,
  computeStrokeBounds,
  eraseStrokePartial,
  hitTestVectorStroke,
  pinchVectorStroke,
  simplifyVectorStroke,
  type VectorStroke,
} from '@atelier/shared';
import { ExportEngine } from '../src/engine/ExportEngine.ts';
import { unpackSupportedProject } from '../src/engine/ExternalProjectImporter.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { detectProjectFormatFromName, isSupportedProjectFileName } from '../src/utils/projectFileFormat.ts';
import {
  DEFAULT_MAX_SVG_ANCHORS_PER_STROKE,
  SVG_MAX_ABS_COORD,
  SvgSafetyError,
  encodeVectorLayersToSvg,
  formatSvgImportSummaryItem,
  formatSvgImportSummaryLines,
  isSvgBuffer,
  parseSvgToVectorLayers,
  sanitizeSvgForRasterPreview,
  unpackSvgProject,
  type SvgImportSummary,
  type SvgImportSummaryLabels,
  type SvgSafetyErrorCode,
} from '../src/engine/svgVectorCodec.ts';

const utf8 = new TextEncoder();
const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" fill="none">${body}</svg>`;
const unpackStrokes = (result: { vectorStrokes: Record<string, VectorStroke[]> }) => Object.values(result.vectorStrokes).flat();
const positions = (stroke: VectorStroke) => stroke.anchors.map(({ x, y }) => [x, y]);
const warning = (summary: SvgImportSummary, code: SvgImportSummary['items'][number]['code']) =>
  summary.items.find((item) => item.code === code)?.count ?? 0;
const safety = (code: SvgSafetyErrorCode) => (err: unknown) => err instanceof SvgSafetyError && err.code === code;

function near(actual: number | undefined, expected: number, tolerance = 1e-8): void {
  assert.ok(actual !== undefined && Math.abs(actual - expected) <= tolerance, `expected ${actual} near ${expected}`);
}

test('SVG sniff recognizes bounded UTF-8 prologs and the SVG root name only', () => {
  assert.equal(isSvgBuffer(utf8.encode('\uFEFF \n<?xml version="1.0"?><!-- logo --><!DOCTYPE svg SYSTEM "logo.dtd"><svg:svg/>')), true);
  assert.equal(isSvgBuffer(utf8.encode('<SVG/>')), true);
  for (const text of ['<svgz/>', '<div><svg/></div>', '<!-- <svg/> -->', 'text <svg/>', `<!--${' '.repeat(4096)}--><svg/>`]) {
    assert.equal(isSvgBuffer(utf8.encode(text)), false, text.slice(0, 64));
  }
});

test('SVG import enforces byte, element and depth limits and rejects bad XML and entity declarations', async () => {
  for (const xml of ['<!DOCTYPE svg [<!ENTITY x "name">]><svg/>', '<svg><!-- <!eNtItY --></svg>']) {
    assert.throws(() => parseSvgToVectorLayers(xml), safety('SVG_ENTITY_FORBIDDEN'));
  }
  for (const xml of ['<svg><g></svg>', '<svg/><svg/>', '<svg x="1" x="2"/>', '<svg x="&unknown;"/>', '<svg>&#0;</svg>']) {
    assert.throws(() => parseSvgToVectorLayers(xml), safety('SVG_INVALID_XML'));
  }
  assert.throws(() => parseSvgToVectorLayers(Uint8Array.of(0xc3, 0x28)), safety('SVG_INVALID_XML'));
  const text = '<svg><title>貓</title></svg>';
  assert.throws(() => parseSvgToVectorLayers(text, { maxBytes: text.length }), safety('SVG_TOO_LARGE'));
  await assert.rejects(unpackSvgProject(new Blob([text]), undefined, undefined, { maxBytes: 4 }), safety('SVG_TOO_LARGE'));
  assert.throws(() => parseSvgToVectorLayers('<svg><g/><g/></svg>', { maxNodes: 2 }), safety('SVG_TOO_MANY_NODES'));
  assert.throws(() => parseSvgToVectorLayers('<svg><g><g/></g></svg>', { maxDepth: 2 }), safety('SVG_TOO_DEEP'));
  assert.doesNotThrow(() => parseSvgToVectorLayers('<svg><g/></svg>', { maxNodes: 2, maxDepth: 2 }));
  const project = await unpackSvgProject('<!DOCTYPE svg SYSTEM "unused.dtd"><svg><title>A &amp; &lt; &gt; &quot; &apos; &#x1F408; &#65; &amp;lt;</title></svg>');
  assert.equal(project.meta.canvas.title, `A & < > " ' 🐈 A &lt;`);
});

test('SVG sanitization strips active elements and event handlers and preserves local references', () => {
  const xml = svg(`<s:script/><foreignObject><path d="M0 0L1 1"/></foreignObject><iframe/><object/><embed/>
    <a href="java&#x73;cript:blocked"/><image xlink:href="https://example.invalid/image.png"/>
    <image href="file:///image.png"/><image href="//example.invalid/image.png"/>
    <style>text { fill: red }</style><g><animate attributeName="href"/>
    <line id="safe" x2="20" stroke="blue" onclick="blocked"/>
    <use href="#safe"/></g>`);
  const cleaned = sanitizeSvgForRasterPreview(xml);
  assert.doesNotMatch(cleaned, /<s:script|<foreignObject|<iframe|<object|<embed|<style|<animate|onclick|javascript:|example\.invalid|file:/i);
  assert.match(cleaned, /<use xlink:href="#safe"\/>/);
  assert.match(cleaned, /<line id="safe" x2="20" stroke="blue"\/>/);
  const result = parseSvgToVectorLayers(xml);
  assert.equal(warning(result.summary, 'svg_stripped_unsafe_elements'), 12);
  assert.equal(unpackStrokes(result).length, 1);
});

test('unsafe inline URLs are removed while solid stroke declarations are retained', () => {
  const input = svg('<rect width="10" height="20" style="fill:url(https://example.invalid/paint);stroke:red"/>');
  const result = parseSvgToVectorLayers(input);
  assert.equal(warning(result.summary, 'svg_stripped_unsafe_elements'), 1);
  assert.equal(unpackStrokes(result)[0].color, '#FF0000');
  assert.match(sanitizeSvgForRasterPreview(input), /style="stroke:red"/);
  assert.doesNotMatch(sanitizeSvgForRasterPreview(input), /example\.invalid/);
});

test('all six SVG primitives preserve endpoints, curvature and closure', () => {
  const result = parseSvgToVectorLayers(svg(`<g stroke="red" stroke-width="3">
    <line x1="1" y1="2" x2="3" y2="4"/>
    <polyline points="2,3 10-20 .5.5"/>
    <polygon points="10 10, 20 10, 20 20"/>
    <rect x="10" y="20" width="30" height="40"/>
    <rect x="10" y="20" width="30" height="40" rx="6" ry="8"/>
    <rect width="40" height="30" ry="7"/>
    <circle cx="30" cy="40" r="5"/>
    <ellipse cx="30" cy="40" rx="6" ry="4"/>
  </g>`));
  const [line, polyline, polygon, rect, rounded, roundedFromY, circle, ellipse] = unpackStrokes(result);
  assert.equal(result.summary.importedStrokeCount, 8);
  assert.deepEqual(positions(line), [[1, 2], [3, 4]]);
  assert.deepEqual(positions(polyline), [[2, 3], [10, -20], [0.5, 0.5]]);
  assert.deepEqual(positions(polygon), [[10, 10], [20, 10], [20, 20], [10, 10]]);
  assert.deepEqual(positions(rect), [[10, 20], [40, 20], [40, 60], [10, 60], [10, 20]]);
  assert.deepEqual(positions(rounded).slice(0, 3), [[16, 20], [34, 20], [40, 28]]);
  assert.deepEqual(positions(roundedFromY).slice(0, 3), [[7, 0], [33, 0], [40, 7]]);
  near(rounded.anchors[1].cp2x, 34 + 6 * 0.5522847498307936);
  assert.deepEqual(positions(circle), [[35, 40], [30, 45], [25, 40], [30, 35], [35, 40]]);
  assert.deepEqual(positions(ellipse), [[36, 40], [30, 44], [24, 40], [30, 36], [36, 40]]);
  near(ellipse.anchors[0].cp2y, 40 + 4 * 0.5522847498307936);
  assert.deepEqual(unpackStrokes(result).map((stroke) => stroke.closed), [false, false, true, true, true, true, true, true]);
  assert.deepEqual(circle.bounds, computeStrokeBounds(circle.anchors));
  assert.ok(circle.anchors.every((anchor) => anchor.width === 3 && anchor.pressure === 1));
});

test('SVG path commands support repeated operands, exponents, subpaths and smooth control reflection', () => {
  const result = parseSvgToVectorLayers(svg(`<path stroke="#123" d="
    M1e-3.5 10-20 l5 10 L20 30 H40 h-5 V50 v-10
    C40 40 45 45 50 40 s10-5 15 0 S75 50 80 40 c5 0 10 10 15 0
    Q100 30 105 40 t10 0 T125 40 q5-10 10 0 L140 40 T150 40 Z
    m10 10 5 0 z M100 100 l5 5
  "/>`));
  const [main, relative, open] = unpackStrokes(result);
  assert.equal(result.summary.importedStrokeCount, 3);
  assert.deepEqual(positions(main).slice(0, 8), [[0.001, 0.5], [10, -20], [15, -10], [20, 30], [40, 30], [35, 30], [35, 50], [35, 40]]);
  assert.deepEqual([main.anchors[8].cp1x, main.anchors[8].cp2x, main.anchors[8].cp2y], [45, 55, 35]);
  assert.deepEqual([main.anchors[9].cp1x, main.anchors[9].cp2x, main.anchors[9].cp2y], [60, 70, 45]);
  near(main.anchors[12].cp2y, 40 + 20 / 3);
  near(main.anchors[13].cp2y, 40 - 20 / 3);
  near(main.anchors[16].cp2x, 140);
  assert.equal(main.closed, true);
  assert.deepEqual(positions(main).at(-1), [0.001, 0.5]);
  assert.deepEqual(positions(relative), [[10.001, 10.5], [15.001, 10.5], [10.001, 10.5]]);
  assert.deepEqual(positions(open), [[100, 100], [105, 105]]);
  assert.equal(open.closed, false);
});

test('SVG arcs accept compact flags, split long sweeps and correct radii', () => {
  const strokes = unpackStrokes(parseSvgToVectorLayers(svg(`<g stroke="navy">
    <path d="M0 0a10,10 0 0110,10"/>
    <path d="M10 0 A10 10 0 1 1 0 -10"/>
    <path d="M0 0 A2 2 0 0 1 20 0 A0 10 0 0 1 25 5 A5 5 0 1 0 25 5"/>
    <path d="M 10 0 A 10 5 45 0 0 20 10"/>
  </g>`)));
  assert.deepEqual(positions(strokes[0]), [[0, 0], [10, 10]]);
  near(strokes[0].anchors[0].cp2x, 5.522847498307936);
  near(strokes[0].anchors[0].cp2y, 0);
  near(strokes[0].anchors[1].cp1x, 10);
  near(strokes[0].anchors[1].cp1y, 4.477152501692064);
  assert.equal(strokes[1].anchors.length, 4);
  near(strokes[1].anchors[1].x, 0);
  near(strokes[1].anchors[1].y, 10);
  assert.deepEqual(positions(strokes[1]).at(-1), [0, -10]);
  assert.equal(strokes[2].anchors.length, 4);
  near(strokes[2].anchors[1].x, 10);
  near(strokes[2].anchors[1].y, -10);
  assert.deepEqual(positions(strokes[2]).at(-1), [25, 5]);
  assert.deepEqual(positions(strokes[3]).at(-1), [20, 10]);
  assert.ok(Number.isFinite(strokes[3].anchors[0].cp2y));
});

test('nested SVG layers preserve painter order, transforms, inherited paint and independent opacity', () => {
  const result = parseSvgToVectorLayers(`<svg width="200px" height="1.25in" viewBox="10 20 100 40" fill="none">
    <line x2="20" y2="20" stroke="green"/>
    <g inkscape:label="Parent" data-name="Ignored" opacity=".5" transform="translate(10 20) scale(2 3)"
      stroke="red" stroke-width="2" stroke-opacity=".4">
      <line x2="2" y2="2"/>
      <g data-name="Child" style="opacity:.8; color:rgba(0, 100%, 50%, .5); stroke:currentColor"
        transform="rotate(90 1 1) skewX(45) skewY(45) matrix(1 0 0 1 3 4)">
        <line id="shown" stroke="blue" opacity=".5" x2="1" y2="2"/>
        <line style="display:none" stroke="white" x2="1" y2="2"/>
      </g>
      <line x2="3" y2="2"/>
    </g>
    <g id="Hidden" display="none"><line x2="30" y2="20" stroke="yellow"/></g>
    <line x2="20" y2="30" stroke="magenta"/>
  </svg>`);
  assert.deepEqual([result.width, result.height], [200, 120]);
  const parent = result.layers.find((layer) => layer.name === 'Parent')!;
  const child = result.layers.find((layer) => layer.name === 'Child')!;
  const hidden = result.layers.find((layer) => layer.name === 'Hidden')!;
  assert.equal(parent.layerType, 'group');
  assert.equal(parent.opacity, 0.5);
  assert.equal(child.layerType, 'vector');
  assert.equal(child.parentId, parent.id);
  assert.equal(child.opacity, 0.8);
  assert.equal(hidden.isVisible, false);
  assert.equal(result.vectorStrokes[hidden.id].length, 1);
  const siblings = result.layers.filter((layer) => layer.parentId === parent.id);
  assert.deepEqual(siblings.map((layer) => layer.name), ['Parent Vectors', 'Child', 'Parent Vectors']);
  assert.deepEqual(result.layers.map((layer) => layer.sortOrder), result.layers.map((_, i) => (i + 1) * 10));
  const [stroke] = result.vectorStrokes[child.id];
  assert.equal(result.vectorStrokes[child.id].length, 1);
  assert.equal(stroke.color, '#0000FF');
  near(stroke.opacity, 0.2);
  near(stroke.baseWidth, 12);
  const [[x1, y1], [x2, y2]] = positions(stroke);
  near(x1, -20);
  near(y1, 90);
  near(x2, -32);
  near(y2, 126);
});

test('SVG sizing and paint support absolute units, viewBox fallback and finite coordinate and width limits', () => {
  for (const [measure, pixels] of [['96px', 96], ['72pt', 96], ['6pc', 96], ['25.4mm', 96], ['2.54cm', 96], ['1in', 96], ['100', 100]] as const) {
    const result = parseSvgToVectorLayers(`<svg width="${measure}" height="160"/>`);
    assert.deepEqual([result.width, result.height], [pixels, 160]);
  }
  const fallback = parseSvgToVectorLayers('<svg viewBox="-10 -20 120 240"/>');
  assert.deepEqual([fallback.width, fallback.height], [120, 240]);
  assert.deepEqual([parseSvgToVectorLayers('<svg/>').width, parseSvgToVectorLayers('<svg/>').height], [1024, 1024]);
  assert.equal(parseSvgToVectorLayers('<svg width="32768" height="100"/>').width, 16384);
  const [line, rgba, alphaHex, hairline] = unpackStrokes(parseSvgToVectorLayers(svg(`
    <line x1="-1e15" x2="1e15" stroke="currentColor" color="teal" stroke-width="1e7"/>
    <line x2="10" stroke="green" style="stroke: rgba(0, 100%, 50%, .5); stroke-opacity: 50%; opacity:.5"/>
    <line x2="10" stroke="#12345680"/><line x2="10" stroke="blue" stroke-width=".001"/>
  `)));
  assert.deepEqual(positions(line), [[-SVG_MAX_ABS_COORD, 0], [SVG_MAX_ABS_COORD, 0]]);
  assert.equal(line.baseWidth, 500);
  assert.equal(line.color, '#008080');
  assert.equal(rgba.color, '#00FF80');
  near(rgba.opacity, 0.125);
  assert.equal(alphaHex.color, '#123456');
  near(alphaHex.opacity, 128 / 255);
  assert.equal(hairline.baseWidth, 0.25);
});

test('SVG import truncates oversized paths and excess strokes with an aggregated warning', () => {
  const input = svg(`<path stroke="black" d="M0 0${' h1'.repeat(DEFAULT_MAX_SVG_ANCHORS_PER_STROKE)} z M0 0L1 1"/>`);
  const result = parseSvgToVectorLayers(input, { maxStrokes: 1 });
  const [stroke] = unpackStrokes(result);
  assert.equal(stroke.anchors.length, DEFAULT_MAX_SVG_ANCHORS_PER_STROKE);
  assert.equal(stroke.closed, false);
  assert.equal(result.summary.importedStrokeCount, 1);
  assert.equal(warning(result.summary, 'svg_truncated_limits'), 2);
});

test('SVG summary counts unsupported features and supplies a sanitized, optional raster reference', async () => {
  const input = svg(`
    <defs><filter id="f"><feGaussianBlur stdDeviation="2"/></filter><linearGradient id="paint"/>
      <clipPath id="clip"/><mask id="mask"/></defs>
    <rect width="20" height="10" fill="url(#paint)" filter="url(#f)" clip-path="url(#clip)" mask="url(#mask)"/>
    <rect x="30" width="20" height="10" fill="orange" fill-opacity=".5"/>
    <text>A &amp; B</text><image href="https://example.invalid/image.png"/><use href="#clip"/><script/>
  `);
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  let calls = 0;
  const renderSvgReference = async (sanitized: string, width: number, height: number) => {
    calls++;
    assert.deepEqual([width, height], [200, 200]);
    assert.match(sanitized, /<linearGradient id="paint"\/>/);
    assert.match(sanitized, /<clipPath id="clip"\/>/);
    assert.match(sanitized, /<text>A &amp; B<\/text>/);
    assert.doesNotMatch(sanitized, /example\.invalid|<script/);
    return png;
  };
  const bytes = utf8.encode(input);
  await unpackSvgProject(bytes.buffer, undefined, undefined, { renderSvgReference });
  assert.equal(calls, 0);
  const project = await unpackSvgProject(new Blob([bytes]), 'C:\\images\\study.svg', undefined, {
    includeRasterReference: true, renderSvgReference,
  });
  assert.equal(calls, 1);
  assert.equal(project.meta.canvas.title, 'study');
  const summary = project.svgImportSummary;
  assert.equal(warning(summary, 'svg_unsupported_filter'), 2);
  assert.equal(warning(summary, 'svg_unsupported_gradient'), 2);
  assert.equal(warning(summary, 'svg_unsupported_mask_or_clip'), 3);
  assert.equal(warning(summary, 'svg_unsupported_fill'), 1);
  assert.equal(warning(summary, 'svg_unsupported_text_or_image'), 3);
  assert.equal(warning(summary, 'svg_stripped_unsafe_elements'), 2);
  assert.equal(summary.hasRasterReferenceLayer, true);
  assert.equal(summary.importedLayerCount, project.layers.length);
  assert.equal(project.layers[0].layerType, 'raster');
  assert.equal(project.layerPngDataUrls[project.layers[0].id], png);
  assert.equal(project.previewDataUrl, png);
  const [filled] = unpackStrokes(project);
  assert.equal(filled.color, '#FFA500');
  assert.equal(filled.opacity, 0.5);
  const vectorOnly = await unpackSvgProject(svg('<line stroke="red" x2="20"/>'), undefined, undefined, {
    includeRasterReference: true, renderSvgReference,
  });
  assert.equal(calls, 1);
  assert.equal(vectorOnly.svgImportSummary.hasRasterReferenceLayer, false);
  const abort = new AbortController();
  await assert.rejects(unpackSvgProject(input, undefined, abort.signal, {
    includeRasterReference: true,
    renderSvgReference: async () => { abort.abort(); return png; },
  }), { name: 'AbortError' });
});

test('SVG summary formatting substitutes counts and limits warning items', () => {
  const labels: SvgImportSummaryLabels = {
    svgSummaryUnsupportedFilter: '{count} filters ({count})',
    svgSummaryUnsupportedGradient: '{count} gradients',
    svgSummaryUnsupportedFill: '{count} fills',
    svgSummaryUnsupportedMaskOrClip: '{count} masks',
    svgSummaryUnsupportedTextOrImage: '{count} text or images',
    svgSummaryStrippedUnsafe: '{count} stripped',
    svgSummaryTruncatedLimits: '{count} truncated',
    svgSummaryRasterRefAdded: 'Reference added',
  };
  const summary: SvgImportSummary = {
    items: [{ code: 'svg_unsupported_filter', count: 2 }, { code: 'svg_stripped_unsafe_elements', count: 3 }],
    hasRasterReferenceLayer: true, importedLayerCount: 2, importedStrokeCount: 1,
  };
  assert.equal(formatSvgImportSummaryItem(summary.items[0], labels), '2 filters (2)');
  assert.deepEqual(formatSvgImportSummaryLines(summary, labels), ['2 filters (2)', '3 stripped', 'Reference added']);
  assert.deepEqual(formatSvgImportSummaryLines(summary, labels, 1), ['2 filters (2)', 'Reference added']);
  assert.deepEqual(formatSvgImportSummaryLines(summary, labels, 0), ['Reference added']);
});

test('centerline SVG exports visible layers in order and flattens opacity for the active layer', () => {
  const parsed = parseSvgToVectorLayers(svg(`
    <g data-name="Back"><line stroke="red" x2="20"/></g>
    <g data-name="Folder" opacity=".5">
      <g data-name="Hidden" display="none"><line stroke="black" x2="20"/></g>
      <g data-name="Artwork &amp; &quot;proof&quot;" opacity=".6">
        <path d="M10 10C20 10 30 20 40 30L50 30Z" stroke="#AbC" stroke-width="4" stroke-opacity=".7"/>
      </g>
    </g>
    <g data-name="Hidden folder" display="none"><g data-name="Child under hidden"><line stroke="blue" x2="20"/></g></g>
    <g data-name="Front"><line stroke="pink" x2="20"/></g>
  `));
  const options = { width: 200, height: 200, title: '<Art> & "Proof"', bgColor: '#fefefe' };
  const output = encodeVectorLayersToSvg(parsed.layers, parsed.vectorStrokes, options);
  assert.match(output, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" version="1\.1" width="200" height="200" viewBox="0 0 200 200">/);
  assert.match(output, /<title>&lt;Art&gt; &amp; &quot;Proof&quot;<\/title>/);
  assert.match(output, /<rect width="200" height="200" fill="#FEFEFE"/);
  assert.match(output, /data-name="Back".*data-name="Folder" data-layer-type="group" opacity="0\.5".*data-name="Artwork &amp; &quot;proof&quot;".*data-name="Front"/);
  assert.doesNotMatch(output, /Hidden|Child under hidden/);
  assert.match(output, /d="M 10 10 C 20 10 30 20 40 30 L 50 30 L 10 10 Z" fill="none" stroke="#AABBCC" stroke-width="4" stroke-opacity="0\.7" stroke-linecap="round" stroke-linejoin="round"/);
  const active = parsed.layers.find((layer) => layer.name.startsWith('Artwork'))!;
  const flattened = encodeVectorLayersToSvg(parsed.layers, parsed.vectorStrokes, {
    ...options, bgColor: null, scope: 'active_layer', activeLayerId: active.id,
  });
  assert.equal((flattened.match(/<g\b/g) ?? []).length, 1);
  assert.match(flattened, /data-layer-type="vector" opacity="0\.3"/);
  assert.doesNotMatch(flattened, /<rect|data-name="Back"|data-name="Front"/);
});

test('outline SVG preserves variable widths, closes shapes and emits a circle for one point', () => {
  const parsed = parseSvgToVectorLayers(svg(`
    <path d="M10 20 L30 20 L50 20" stroke="red" stroke-opacity=".8"/>
    <path d="M90 40" stroke="blue"/><path d="M80 80 L100 80 L100 100 Z" stroke="green"/>
  `));
  const [line, dot, loop] = unpackStrokes(parsed);
  line.anchors[0].width = 4;
  line.anchors[1].width = 10;
  line.anchors[2].width = 20;
  dot.anchors[0].width = 8;
  loop.anchors[1].cp2x = NaN;
  loop.anchors[1].cp2y = Infinity;
  const output = encodeVectorLayersToSvg(parsed.layers, parsed.vectorStrokes, { width: 200, height: 200, mode: 'outline' });
  assert.match(output, /d="M 10 22 L 30 25 L 50 30 L [^"]*50 10 L 30 15 L 10 18[^"]* Z" fill="#FF0000" fill-opacity="0\.8"/);
  assert.match(output, /<circle cx="90" cy="40" r="4" fill="#0000FF" fill-opacity="1" stroke="none"\/>/);
  assert.match(output, /d="M [^"]* Z M [^"]* Z" fill="#008000" fill-opacity="1" fill-rule="evenodd" stroke="none" data-lumina-outline="1"/);
  assert.doesNotMatch(output, /NaN|Infinity/);
});

test('centerline round-trip preserves layer hierarchy, names, closure, stroke opacity and cubic handles', async () => {
  const original = parseSvgToVectorLayers(svg(`<g data-name="Layer &amp; Folder" opacity=".75">
    <g data-name="Ink" opacity=".8"><path d="M10.125 11 C20.2345 15 21 24.5678 27 30 L22 40 Z"
      stroke="rgba(0,0,255,.55)" stroke-width="2.55"/></g></g>`));
  const encoded = encodeVectorLayersToSvg(original.layers, original.vectorStrokes, {
    width: original.width, height: original.height, mode: 'centerline', precision: 3, bgColor: '#E0E0E0',
  });
  const decoded = await unpackSvgProject(utf8.encode(encoded));
  assert.equal(decoded.meta.canvas.bgColor, '#E0E0E0');
  assert.deepEqual(decoded.layers.map(({ layerType, name, opacity }) => ({ layerType, name, opacity })),
    original.layers.map(({ layerType, name, opacity }) => ({ layerType, name, opacity })));
  const folder = decoded.layers.find((layer) => layer.layerType === 'group')!;
  assert.equal(decoded.layers.find((layer) => layer.name === 'Ink')?.parentId, folder.id);
  const [stroke] = unpackStrokes(decoded);
  const [before] = unpackStrokes(original);
  assert.equal(stroke.closed, before.closed);
  assert.equal(stroke.color, before.color);
  near(stroke.opacity, before.opacity);
  near(stroke.baseWidth, before.baseWidth);
  assert.deepEqual(positions(stroke), positions(before));
  near(stroke.anchors[0].cp2x, before.anchors[0].cp2x!, 0.00051);
  near(stroke.anchors[1].cp1y, before.anchors[1].cp1y!, 0.00051);
});

test('SVG strokes can be hit-tested, pinched, thickened, erased and simplified with the shared vector tools', () => {
  const [stroke] = unpackStrokes(parseSvgToVectorLayers(svg('<path d="M0 20 H10 20 30 40 50 60 70 80 90 100" stroke="red" stroke-width="3"/>')));
  assert.equal(hitTestVectorStroke(stroke, 50, 20, 1), true);
  assert.equal(hitTestVectorStroke(stroke, 50, 50, 1), false);
  const pinched = pinchVectorStroke(stroke, { x: 50, y: 20 }, { x: 0, y: 4 }, 12);
  assert.ok(pinched.anchors[5].y > 20);
  const widened = adjustVectorStrokeWidth(stroke, { x: 50, y: 20 }, 12, 5);
  assert.ok(widened.anchors[5].width > 3);
  const pieces = eraseStrokePartial(stroke, 50, 20, 5);
  assert.equal(pieces.length, 2);
  assert.ok(pieces.every((piece) => piece.layerId === stroke.layerId && !hitTestVectorStroke(piece, 50, 20, 4)));
  // Explicit cubic handles keep collinear joins smooth for the simplifier.
  const [smoothStroke] = unpackStrokes(parseSvgToVectorLayers(svg(
    '<path d="M0 20 C10 20 20 20 30 20 S50 20 60 20 S80 20 90 20 S110 20 120 20" stroke="red"/>',
  )));
  const simplified = simplifyVectorStroke(smoothStroke, { tolerance: 0.5 });
  assert.ok(simplified.anchors.length < smoothStroke.anchors.length);
  assert.deepEqual(positions(simplified)[0], [0, 20]);
  assert.deepEqual(positions(simplified).at(-1), [120, 20]);
});

test('project file detection accepts .svg regardless of casing', () => {
  assert.equal(detectProjectFormatFromName('sketch.svg'), 'svg');
  assert.equal(isSupportedProjectFileName('sketch.svg'), true);
  assert.equal(detectProjectFormatFromName('  sketch.SVG  '), 'svg');
  assert.equal(isSupportedProjectFileName('sketch.svgz'), false);
});

test('the project importer recognizes SVG by extension or content and retains editable strokes', async () => {
  const bytes = utf8.encode(svg('<path d="M10 20 L40 50" stroke="red" filter="url(#shadow)"/>'));
  for (const filename of ['sketch.svg', 'sketch.bin', undefined]) {
    const { format, project } = await unpackSupportedProject(bytes, filename);
    assert.equal(format, 'svg');
    assert.ok(project.layers.some((layer) => layer.layerType === 'vector'));
    assert.deepEqual(unpackStrokes(project).map(positions), [[[10, 20], [40, 50]]]);
    assert.equal(project.svgImportSummary?.importedStrokeCount, 1);
    assert.ok(project.svgImportSummary?.items.some((item) => item.code === 'svg_unsupported_filter'));
  }
});

test('ExportEngine exports editable vector layers as an SVG Blob', async () => {
  const { layers, vectorStrokes } = parseSvgToVectorLayers(svg('<path d="M10 20 L40 50" stroke="red"/>'));
  const blob = ExportEngine.exportSvg(layers, vectorStrokes, { width: 200, height: 200 });
  assert.equal(blob.type, 'image/svg+xml;charset=utf-8');
  const output = await blob.text();
  assert.match(output, /<svg\b/);
  assert.match(output, /<path\b/);
});

test('all four locales format every SVG import summary item', () => {
  const items: SvgImportSummary['items'] = [
    { code: 'svg_unsupported_filter', count: 42 },
    { code: 'svg_unsupported_gradient', count: 42 },
    { code: 'svg_unsupported_fill', count: 42 },
    { code: 'svg_unsupported_mask_or_clip', count: 42 },
    { code: 'svg_unsupported_text_or_image', count: 42 },
    { code: 'svg_stripped_unsafe_elements', count: 42 },
    { code: 'svg_truncated_limits', count: 42 },
  ];
  const summary: SvgImportSummary = { items, hasRasterReferenceLayer: true, importedLayerCount: 1, importedStrokeCount: 0 };
  for (const locale of [zhTW, zhCN, enUS, jaJP]) {
    const lines = formatSvgImportSummaryLines(summary, locale.navbar);
    assert.equal(lines.length, items.length + 1);
    for (const line of lines.slice(0, -1)) {
      assert.match(line, /42/);
      assert.doesNotMatch(line, /\{count\}/);
    }
    assert.ok(lines.at(-1)?.trim());
    if (locale === enUS) assert.doesNotMatch(lines.join('\n'), /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u);
    if (locale === jaJP) {
      for (const line of lines) assert.match(line, /[\p{Script=Hiragana}\p{Script=Katakana}]/u);
    }
  }
});
