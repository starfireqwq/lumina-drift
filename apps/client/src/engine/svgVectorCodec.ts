import {
  computeStrokeBounds,
  tidyLayerModels,
  type LayerModel,
  type VectorAnchor,
  type VectorStroke,
} from '@atelier/shared';
import { clampImportedCanvasDimensions } from './kraDecoder';
import { LUMINA_APP_VERSION, LUMINA_SCHEMA_VERSION, type UnpackedLuminaProject } from './LuminaProjectEngine';

export const DEFAULT_MAX_SVG_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_SVG_NODES = 20_000;
export const DEFAULT_MAX_SVG_DEPTH = 64;
export const DEFAULT_MAX_SVG_STROKES = 10_000;
export const DEFAULT_MAX_SVG_ANCHORS_PER_STROKE = 20_000;
export const SVG_MAX_ABS_COORD = 1_000_000;

export type SvgSafetyErrorCode =
  | 'SVG_TOO_LARGE'
  | 'SVG_ENTITY_FORBIDDEN'
  | 'SVG_TOO_MANY_NODES'
  | 'SVG_TOO_DEEP'
  | 'SVG_INVALID_XML';

export class SvgSafetyError extends Error {
  constructor(readonly code: SvgSafetyErrorCode) {
    super(code);
    this.name = 'SvgSafetyError';
  }
}

export type SvgImportSummaryItem =
  | { code: 'svg_unsupported_filter'; count: number }
  | { code: 'svg_unsupported_gradient'; count: number }
  | { code: 'svg_unsupported_fill'; count: number }
  | { code: 'svg_unsupported_mask_or_clip'; count: number }
  | { code: 'svg_unsupported_text_or_image'; count: number }
  | { code: 'svg_stripped_unsafe_elements'; count: number }
  | { code: 'svg_truncated_limits'; count: number };

export interface SvgImportSummary {
  items: SvgImportSummaryItem[];
  hasRasterReferenceLayer: boolean;
  importedLayerCount: number;
  importedStrokeCount: number;
}

export interface SvgImportSummaryLabels {
  svgSummaryUnsupportedFilter: string;
  svgSummaryUnsupportedGradient: string;
  svgSummaryUnsupportedFill: string;
  svgSummaryUnsupportedMaskOrClip: string;
  svgSummaryUnsupportedTextOrImage: string;
  svgSummaryStrippedUnsafe: string;
  svgSummaryTruncatedLimits: string;
  svgSummaryRasterRefAdded: string;
}

const SUMMARY_LABELS = {
  svg_unsupported_filter: 'svgSummaryUnsupportedFilter',
  svg_unsupported_gradient: 'svgSummaryUnsupportedGradient',
  svg_unsupported_fill: 'svgSummaryUnsupportedFill',
  svg_unsupported_mask_or_clip: 'svgSummaryUnsupportedMaskOrClip',
  svg_unsupported_text_or_image: 'svgSummaryUnsupportedTextOrImage',
  svg_stripped_unsafe_elements: 'svgSummaryStrippedUnsafe',
  svg_truncated_limits: 'svgSummaryTruncatedLimits',
} as const;

export function formatSvgImportSummaryItem(item: SvgImportSummaryItem, labels: SvgImportSummaryLabels): string {
  return labels[SUMMARY_LABELS[item.code]].replaceAll('{count}', String(item.count));
}

export function formatSvgImportSummaryLines(summary: SvgImportSummary, labels: SvgImportSummaryLabels, maxItems?: number): string[] {
  const lines = summary.items.slice(0, limit(maxItems, summary.items.length)).map((item) => formatSvgImportSummaryItem(item, labels));
  if (summary.hasRasterReferenceLayer) lines.push(labels.svgSummaryRasterRefAdded);
  return lines;
}

export interface SvgImportOptions {
  maxBytes?: number;
  maxNodes?: number;
  maxDepth?: number;
  maxStrokes?: number;
  includeRasterReference?: boolean;
  renderSvgReference?: (sanitizedSvg: string, width: number, height: number) => Promise<string | null>;
}

type SummaryCode = SvgImportSummaryItem['code'];
type CountWarning = (code: SummaryCode) => void;
interface XmlElement {
  name: string;
  tag: string;
  attrs: Map<string, string>;
  children: Array<XmlElement | string>;
}

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const XLINK_NAMESPACE = 'http://www.w3.org/1999/xlink';
const XML_SPACE = /[ \t\n\r]/;
const XML_NAME = /[:_\p{L}\p{Nl}][:_\p{L}\p{Nl}\p{Nd}\p{Mn}\p{Mc}.\-\u00B7\u203F\u2040]*/uy;
const UNSAFE_ELEMENTS = new Set([
  'script', 'foreignobject', 'iframe', 'object', 'embed', 'style', 'animate',
  'animatecolor', 'animatemotion', 'animatetransform', 'set', 'discard',
]);

function localName(name: string): string {
  return name.slice(name.lastIndexOf(':') + 1).toLowerCase();
}

function skipSpace(source: string, start: number): number {
  while (start < source.length && XML_SPACE.test(source[start])) start++;
  return start;
}

// Scan past the declaration without reading an external subset or expanding anything.
function endDoctype(source: string, start: number): number {
  let quote = '';
  let brackets = 0;
  for (let i = start + 9; i < source.length; i++) {
    const char = source[i];
    if (quote) {
      if (char === quote) quote = '';
    } else if (source.startsWith('<!--', i) || source.startsWith('<?', i)) {
      const delimiter = source[i + 1] === '?' ? '?>' : '-->';
      const end = source.indexOf(delimiter, i + 2);
      if (end === -1) return -1;
      i = end + delimiter.length - 1;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '[') {
      brackets++;
    } else if (char === ']') {
      if (--brackets < 0) return -1;
    } else if (char === '>' && brackets === 0) {
      return i + 1;
    }
  }
  return -1;
}

export function isSvgBuffer(bytes: Uint8Array): boolean {
  const source = new TextDecoder().decode(bytes.subarray(0, 4096));
  let pos = skipSpace(source, 0);
  while (pos < source.length) {
    if (source.startsWith('<?', pos) || source.startsWith('<!--', pos)) {
      const delimiter = source[pos + 1] === '?' ? '?>' : '-->';
      const end = source.indexOf(delimiter, pos + 2);
      if (end === -1) return false;
      pos = end + delimiter.length;
    } else if (/^<!DOCTYPE[ \t\r\n]/i.test(source.slice(pos, pos + 10))) {
      pos = endDoctype(source, pos);
      if (pos === -1) return false;
    } else {
      if (source[pos] !== '<') return false;
      XML_NAME.lastIndex = pos + 1;
      const name = XML_NAME.exec(source)?.[0];
      return name !== undefined && /^(?:[^:]+:)?svg$/i.test(name) &&
        /[ \t\r\n/>]/.test(source[XML_NAME.lastIndex] ?? '');
    }
    pos = skipSpace(source, pos);
  }
  return false;
}

function invalidXml(): never {
  throw new SvgSafetyError('SVG_INVALID_XML');
}

function xmlCodePoint(value: number): boolean {
  return value === 0x9 || value === 0xa || value === 0xd ||
    (value >= 0x20 && value <= 0xd7ff) || (value >= 0xe000 && value <= 0xfffd) ||
    (value >= 0x10000 && value <= 0x10ffff);
}

const XML_ENTITIES = new Map([
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"],
]);

function decodeXml(value: string): string {
  return value.replace(/&(?:([^&;< \t\r\n]*);)?/g, (_match, entity: string | undefined) => {
    if (!entity) return invalidXml();
    const predefined = XML_ENTITIES.get(entity);
    if (predefined !== undefined) return predefined;
    const hex = /^#x[\da-fA-F]+$/.test(entity);
    if (!hex && !/^#\d+$/.test(entity)) return invalidXml();
    const point = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    if (!xmlCodePoint(point)) return invalidXml();
    return String.fromCodePoint(point);
  });
}

function escapeXml(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu, '')
    .replace(/[&<>"'\n\r\t]/g, (char) => {
      switch (char) {
        case '&': return '&amp;';
        case '<': return '&lt;';
        case '>': return '&gt;';
        case '"': return '&quot;';
        case '\n': return '&#10;';
        case '\r': return '&#13;';
        case '\t': return '&#9;';
        default: return '&apos;';
      }
    });
}

function limit(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
}

function readSvgInput(input: string | Uint8Array, maxBytes: number): string {
  if ((typeof input === 'string' ? input.length : input.byteLength) > maxBytes) {
    throw new SvgSafetyError('SVG_TOO_LARGE');
  }
  if (typeof input === 'string') {
    if (new TextEncoder().encode(input).byteLength > maxBytes) throw new SvgSafetyError('SVG_TOO_LARGE');
    return input;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(input);
  } catch {
    return invalidXml();
  }
}

function parseXml(input: string | Uint8Array, options: SvgImportOptions): XmlElement {
  let source = readSvgInput(input, limit(options.maxBytes, DEFAULT_MAX_SVG_BYTES));
  if (/<!ENTITY/i.test(source)) throw new SvgSafetyError('SVG_ENTITY_FORBIDDEN');
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(source)) return invalidXml();
  source = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const maxNodes = limit(options.maxNodes, DEFAULT_MAX_SVG_NODES);
  const maxDepth = limit(options.maxDepth, DEFAULT_MAX_SVG_DEPTH);
  const stack: XmlElement[] = [];
  let root: XmlElement | undefined;
  let pos = 0;
  let nodes = 0;
  let doctypeName: string | undefined;

  function readName(): string {
    XML_NAME.lastIndex = pos;
    const name = XML_NAME.exec(source)?.[0];
    if (!name) return invalidXml();
    pos = XML_NAME.lastIndex;
    return name;
  }

  while (pos < source.length) {
    const parent = stack[stack.length - 1];
    if (source[pos] !== '<') {
      const nextTag = source.indexOf('<', pos);
      const end = nextTag < 0 ? source.length : nextTag;
      const text = source.slice(pos, end);
      if (parent) {
        if (text.includes(']]>')) return invalidXml();
        parent.children.push(decodeXml(text));
      } else if (skipSpace(source, pos) < end) {
        return invalidXml();
      }
      pos = end;
    } else if (source.startsWith('<!--', pos)) {
      const end = source.indexOf('--', pos + 4);
      if (end < 0 || !source.startsWith('-->', end)) return invalidXml();
      pos = end + 3;
    } else if (source.startsWith('<?', pos)) {
      const start = pos;
      pos += 2;
      const target = readName();
      const end = source.indexOf('?>', pos);
      if (end < 0 || (end !== pos && !XML_SPACE.test(source[pos]))) return invalidXml();
      if (target.toLowerCase() === 'xml' &&
        (target !== 'xml' || start !== skipSpace(source, 0) ||
          !/^\s+version\s*=\s*(["'])1\.[01]\1(?:\s+encoding\s*=\s*(["'])[\w.-]+\2)?(?:\s+standalone\s*=\s*(["'])(?:yes|no)\3)?\s*$/.test(source.slice(pos, end)))) {
        return invalidXml();
      }
      pos = end + 2;
    } else if (source.startsWith('<![CDATA[', pos)) {
      const end = source.indexOf(']]>', pos + 9);
      if (!parent || end < 0) return invalidXml();
      parent.children.push(source.slice(pos + 9, end));
      pos = end + 3;
    } else if (source.startsWith('<!DOCTYPE', pos)) {
      if (root || doctypeName || !XML_SPACE.test(source[pos + 9] ?? '')) return invalidXml();
      const end = endDoctype(source, pos);
      if (end < 0) return invalidXml();
      pos = skipSpace(source, pos + 9);
      doctypeName = readName();
      if (localName(doctypeName) !== 'svg') return invalidXml();
      const externalId = /[ \t\n]+(?:SYSTEM[ \t\n]+(?:"[^"]*"|'[^']*')|PUBLIC[ \t\n]+(?:"[^"]*"|'[^']*')[ \t\n]+(?:"[^"]*"|'[^']*'))/y;
      externalId.lastIndex = pos;
      if (externalId.test(source)) pos = externalId.lastIndex;
      pos = skipSpace(source, pos);
      if (source[pos] === '[') {
        pos = end - 2;
        while (pos >= 0 && XML_SPACE.test(source[pos])) pos--;
        if (source[pos++] !== ']') return invalidXml();
        pos = skipSpace(source, pos);
      }
      if (pos !== end - 1) return invalidXml();
      pos = end;
    } else if (source.startsWith('</', pos)) {
      pos += 2;
      const name = readName();
      pos = skipSpace(source, pos);
      if (name !== parent?.name || source[pos++] !== '>') return invalidXml();
      stack.pop();
    } else {
      pos++;
      const name = readName();
      const tag = localName(name);
      if (!parent && (root || tag !== 'svg' || doctypeName && doctypeName !== name)) return invalidXml();
      if (++nodes > maxNodes) throw new SvgSafetyError('SVG_TOO_MANY_NODES');
      if (stack.length >= maxDepth) throw new SvgSafetyError('SVG_TOO_DEEP');
      const element: XmlElement = { name, tag, attrs: new Map(), children: [] };
      for (;;) {
        const afterSpace = skipSpace(source, pos);
        const separated = afterSpace !== pos;
        pos = afterSpace;
        if (source[pos] === '>' || source.startsWith('/>', pos)) break;
        if (!separated) return invalidXml();
        const attr = readName();
        pos = skipSpace(source, pos);
        if (element.attrs.has(attr) || source[pos++] !== '=') return invalidXml();
        pos = skipSpace(source, pos);
        const quote = source[pos++];
        if (quote !== '"' && quote !== "'") return invalidXml();
        const end = source.indexOf(quote, pos);
        if (end < 0) return invalidXml();
        const value = source.slice(pos, end);
        if (value.includes('<')) return invalidXml();
        element.attrs.set(attr, decodeXml(value.replace(/[\t\n]/g, ' ')));
        pos = end + 1;
      }
      if (parent) parent.children.push(element);
      else root = element;
      if (source[pos] === '>') {
        stack.push(element);
        pos++;
      } else {
        pos += 2;
      }
    }
  }
  if (!root || stack.length) return invalidXml();
  return root;
}

const FRAGMENT = /^#[\w.:-]+$/u;
const RASTER_DATA_URL = /^data:image\/(?:png|jpeg|gif|webp|bmp);base64,[a-z0-9+\/]+={0,2}$/i;
const SAFE_CSS_URL = /\burl\(\s*(?:"#[\w.:-]+"|'#[\w.:-]+'|#[\w.:-]+)\s*\)/gi;
const PAINT_URL = /^url\(\s*(?:"#[\w.:-]+"|'#[\w.:-]+'|#[\w.:-]+)\s*\)/i;
const CSS_PROPERTIES = new Set((
  'color display visibility opacity fill fill-opacity fill-rule stroke stroke-width stroke-opacity ' +
  'stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset paint-order ' +
  'filter clip-path clip-rule mask marker marker-start marker-mid marker-end stop-color stop-opacity ' +
  'flood-color flood-opacity lighting-color color-interpolation color-interpolation-filters ' +
  'font-family font-size font-style font-weight font-variant font-stretch text-anchor text-decoration ' +
  'letter-spacing word-spacing dominant-baseline alignment-baseline baseline-shift direction unicode-bidi ' +
  'overflow shape-rendering text-rendering image-rendering vector-effect'
).split(' '));

function safeCss(value: string): boolean {
  return !/[\\@]|\/\*/.test(value) &&
    !/\burl\s*\(/i.test(value.replace(SAFE_CSS_URL, ''));
}

function parseStyle(value: string): Map<string, string> {
  const result = new Map<string, string>();
  const important = new Set<string>();
  for (const declaration of value.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    if (!CSS_PROPERTIES.has(property)) continue;
    let content = declaration.slice(colon + 1).trim();
    const wins = /\s*!\s*important$/i.test(content);
    if (wins) content = content.replace(/\s*!\s*important$/i, '');
    if (content && (wins || !important.has(property))) {
      result.set(property, content);
      if (wins) important.add(property);
    }
  }
  return result;
}

function stripUnsafe(root: XmlElement, count: CountWarning): void {
  const pending = [root];
  while (pending.length) {
    const element = pending.pop()!;
    for (const [name, value] of element.attrs) {
      const attr = localName(name);
      const unsafeHref = attr === 'href' && !FRAGMENT.test(value.trim()) &&
        !((element.tag === 'image' || element.tag === 'feimage') && RASTER_DATA_URL.test(value.trim()));
      if (attr === 'style' && !safeCss(value)) {
        const declarations = value.split(';').filter(safeCss).join(';');
        if (declarations.trim()) element.attrs.set(name, declarations);
        else element.attrs.delete(name);
        count('svg_stripped_unsafe_elements');
        continue;
      }
      if (attr.startsWith('on') || name.toLowerCase() === 'xml:base' ||
        unsafeHref || CSS_PROPERTIES.has(attr) && !safeCss(value)) {
        element.attrs.delete(name);
        count('svg_stripped_unsafe_elements');
      }
    }
    element.children = element.children.filter((child) => {
      if (typeof child === 'string') return true;
      if (UNSAFE_ELEMENTS.has(child.tag)) {
        count('svg_stripped_unsafe_elements');
        return false;
      }
      pending.push(child);
      return true;
    });
  }
}

const RASTER_TAGS = new Map((
  'svg g a defs title desc symbol switch path line polyline polygon rect circle ellipse image text tspan ' +
  'textPath tref use linearGradient radialGradient stop pattern clipPath mask marker filter feBlend ' +
  'feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap ' +
  'feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge ' +
  'feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence'
).split(' ').map((tag) => [tag.toLowerCase(), tag]));
const RASTER_ATTRS = new Set((
  'id x y x1 y1 x2 y2 cx cy r rx ry fx fy fr width height d points pathLength transform viewBox ' +
  'preserveAspectRatio version dx dy rotate textLength lengthAdjust startOffset method spacing ' +
  'gradientUnits gradientTransform spreadMethod offset patternUnits patternContentUnits patternTransform ' +
  'clipPathUnits maskUnits maskContentUnits markerUnits markerWidth markerHeight refX refY orient ' +
  'filterUnits primitiveUnits filterRes in in2 result type mode operator k1 k2 k3 k4 values stdDeviation ' +
  'order kernelMatrix divisor bias targetX targetY edgeMode kernelUnitLength preserveAlpha scale ' +
  'xChannelSelector yChannelSelector surfaceScale diffuseConstant specularConstant specularExponent ' +
  'azimuth elevation z pointsAtX pointsAtY pointsAtZ limitingConeAngle radius baseFrequency numOctaves ' +
  'seed stitchTiles tableValues slope intercept amplitude exponent xml:space xml:lang'
).split(' '));

function serializeRasterSvg(root: XmlElement, viewport?: SvgViewport): string {
  function serialize(element: XmlElement): string {
    const tag = RASTER_TAGS.get(element.tag);
    if (!tag) return '';
    const attrs = new Map<string, string>();
    for (const [name, value] of element.attrs) {
      if (name === 'style') {
        const declarations = [...parseStyle(value)]
          .filter(([, content]) => safeCss(content))
          .map(([property, content]) => `${property}:${content}`);
        if (declarations.length) attrs.set(name, declarations.join(';'));
      } else if (localName(name) === 'href') {
        const href = value.trim();
        if (FRAGMENT.test(href) || (tag === 'image' || tag === 'feImage') && RASTER_DATA_URL.test(href)) {
          attrs.set('xlink:href', href);
        }
      } else if (RASTER_ATTRS.has(name) || CSS_PROPERTIES.has(name) && safeCss(value)) {
        attrs.set(name, value);
      }
    }
    if (element === root) {
      attrs.set('xmlns', SVG_NAMESPACE);
      attrs.set('xmlns:xlink', XLINK_NAMESPACE);
      if (viewport) {
        attrs.set('width', String(viewport.width));
        attrs.set('height', String(viewport.height));
        attrs.set('viewBox', viewport.viewBox.join(' '));
        attrs.set('preserveAspectRatio', 'none');
      }
    }
    const props = [...attrs].map(([name, value]) => ` ${name}="${escapeXml(value)}"`).join('');
    if (!element.children.length) return `<${tag}${props}/>`;
    const content = element.children.map((child) => typeof child === 'string' ? escapeXml(child) : serialize(child)).join('');
    return `<${tag}${props}>${content}</${tag}>`;
  }
  return serialize(root);
}

export function sanitizeSvgForRasterPreview(svgText: string): string {
  const root = parseXml(svgText, {});
  stripUnsafe(root, () => {});
  return serializeRasterSvg(root);
}

interface Point {
  x: number;
  y: number;
}

type Matrix = readonly [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const NUMBER = /[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][+-]?\d+)?/y;

class NumberReader {
  pos = 0;

  constructor(readonly source: string) {}

  skipSeparator(): void {
    this.pos = skipSpace(this.source, this.pos);
    if (this.source[this.pos] === ',') this.pos = skipSpace(this.source, this.pos + 1);
  }

  number(): number | undefined {
    this.skipSeparator();
    NUMBER.lastIndex = this.pos;
    const match = NUMBER.exec(this.source);
    if (!match) return undefined;
    this.pos = NUMBER.lastIndex;
    const value = Number(match[0]);
    return Number.isFinite(value) ? value : undefined;
  }

  flag(): number | undefined {
    this.skipSeparator();
    const char = this.source[this.pos];
    if (char !== '0' && char !== '1') return undefined;
    this.pos++;
    return Number(char);
  }
}

const LENGTH = /^([+-]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][+-]?\d+)?)(px|pt|pc|mm|cm|in)?$/i;
const LENGTH_FACTORS: Record<string, number> = {
  '': 1, px: 1, pt: 96 / 72, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96,
};

function readLength(value: string | undefined): number | undefined {
  const match = value?.trim().match(LENGTH);
  if (!match) return undefined;
  const length = Number(match[1]) * LENGTH_FACTORS[(match[2] ?? '').toLowerCase()];
  return Number.isFinite(length) ? length : undefined;
}

function numberList(source: string, maximum: number): number[] {
  const result: number[] = [];
  const reader = new NumberReader(source);
  while (skipSpace(source, reader.pos) < source.length && result.length <= maximum) {
    const value = reader.number();
    if (value === undefined) return [];
    result.push(value);
  }
  return result;
}

function multiply(first: Matrix, second: Matrix): Matrix {
  const [a, b, c, d, e, f] = first;
  const [g, h, i, j, k, l] = second;
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

function rotation(degrees: number): Matrix {
  const angle = (degrees % 360) * Math.PI / 180;
  return [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0];
}

function transformFunction(name: string, args: number[]): Matrix | undefined {
  const [x, y, z] = args;
  switch (name) {
    case 'matrix': return args.length === 6 ? [x, y, z, args[3], args[4], args[5]] : undefined;
    case 'translate': return args.length === 1 || args.length === 2 ? [1, 0, 0, 1, x, y ?? 0] : undefined;
    case 'scale': return args.length === 1 || args.length === 2 ? [x, 0, 0, y ?? x, 0, 0] : undefined;
    case 'rotate': {
      if (args.length === 1) return rotation(x);
      if (args.length !== 3) return undefined;
      const [c, s] = rotation(x);
      return [c, s, -s, c, y - c * y + s * z, z - s * y - c * z];
    }
    case 'skewX': return args.length === 1 ? [1, 0, Math.tan((x % 180) * Math.PI / 180), 1, 0, 0] : undefined;
    case 'skewY': return args.length === 1 ? [1, Math.tan((x % 180) * Math.PI / 180), 0, 1, 0, 0] : undefined;
    default: return undefined;
  }
}

function readTransform(value: string | undefined): Matrix {
  if (!value) return IDENTITY;
  const token = /([A-Za-z]+)\s*\(([^()]*)\)/y;
  const reader = new NumberReader(value);
  let result = IDENTITY;
  while (reader.pos < value.length) {
    reader.skipSeparator();
    if (reader.pos === value.length) break;
    token.lastIndex = reader.pos;
    const match = token.exec(value);
    if (!match) return IDENTITY;
    const step = transformFunction(match[1], numberList(match[2], 6));
    if (!step) return IDENTITY;
    result = multiply(result, step);
    reader.pos = token.lastIndex;
  }
  return result;
}

interface SvgViewport {
  width: number;
  height: number;
  viewBox: [number, number, number, number];
  transform: Matrix;
}

function readViewport(root: XmlElement): SvgViewport {
  const box = numberList(root.attrs.get('viewBox') ?? '', 4);
  const hasBox = box.length === 4 && box[2] > 0 && box[3] > 0;
  const widthAttr = readLength(root.attrs.get('width'));
  const heightAttr = readLength(root.attrs.get('height'));
  const rawW = widthAttr && widthAttr > 0 ? widthAttr : hasBox ? box[2] : 1024;
  const rawH = heightAttr && heightAttr > 0 ? heightAttr : hasBox ? box[3] : 1024;
  const { width, height } = clampImportedCanvasDimensions(rawW, rawH);
  const viewBox: SvgViewport['viewBox'] = hasBox ? [box[0], box[1], box[2], box[3]] : [0, 0, rawW, rawH];
  const [x, y, w, h] = viewBox;
  const sx = width / w;
  const sy = height / h;
  return { width, height, viewBox, transform: [sx, 0, 0, sy, -x * sx, -y * sy] };
}

interface CurveAnchor extends Point {
  incoming?: Point;
  outgoing?: Point;
}

function samePoint(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

class SubpathWriter {
  current: Point = { x: 0, y: 0 };
  private start = this.current;
  private anchors: CurveAnchor[] = [];
  private truncated = false;

  constructor(
    private readonly emit: (anchors: CurveAnchor[], closed: boolean) => void,
    private readonly count: CountWarning,
  ) {}

  move(point: Point): void {
    this.finish(false);
    this.start = this.current = point;
    this.anchors.push({ ...point });
  }

  line(point: Point): void {
    this.segment(point);
  }

  cubic(first: Point, second: Point, point: Point): void {
    this.segment(point, first, second);
  }

  private segment(point: Point, first?: Point, second?: Point): void {
    if (!this.anchors.length) this.move(this.current);
    this.current = point;
    if (this.anchors.length >= DEFAULT_MAX_SVG_ANCHORS_PER_STROKE) {
      if (!this.truncated) this.count('svg_truncated_limits');
      this.truncated = true;
      return;
    }
    if (first) this.anchors[this.anchors.length - 1].outgoing = first;
    this.anchors.push(second ? { ...point, incoming: second } : { ...point });
  }

  close(): void {
    if (!this.anchors.length) return;
    if (!samePoint(this.current, this.start)) this.line(this.start);
    this.current = this.start;
    this.finish(true);
  }

  finish(closed: boolean): void {
    if (this.anchors.length) this.emit(this.anchors, closed && !this.truncated);
    this.anchors = [];
    this.truncated = false;
  }
}

function interpolate(a: Point, b: Point, t: number): Point {
  return { x: a.x * (1 - t) + b.x * t, y: a.y * (1 - t) + b.y * t };
}

function quadratic(writer: SubpathWriter, control: Point, end: Point): void {
  writer.cubic(interpolate(writer.current, control, 2 / 3), interpolate(end, control, 2 / 3), end);
}

function reflected(control: Point | undefined, around: Point): Point {
  return control ? { x: around.x * 2 - control.x, y: around.y * 2 - control.y } : around;
}

// Convert endpoint parameters to a center and split into at most quarter turns (SVG 1.1 F.6).
function ellipticalArc(writer: SubpathWriter, rx: number, ry: number, degrees: number, large: boolean, sweep: boolean, end: Point): void {
  const start = writer.current;
  if (samePoint(start, end)) return;
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (!rx || !ry) {
    writer.line(end);
    return;
  }
  const [cos, sin] = rotation(degrees);
  const dx = start.x / 2 - end.x / 2;
  const dy = start.y / 2 - end.y / 2;
  const x = cos * dx + sin * dy;
  const y = -sin * dx + cos * dy;
  let ux = x / rx;
  let uy = y / ry;
  let ratio = Math.hypot(ux, uy);
  if (!Number.isFinite(ratio) || ratio === 0) {
    writer.line(end);
    return;
  }
  if (ratio > 1) {
    rx *= ratio;
    ry *= ratio;
    ux /= ratio;
    uy /= ratio;
    ratio = 1;
  }
  const offset = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, 1 - ratio * ratio));
  const cx = offset * (uy / ratio);
  const cy = -offset * (ux / ratio);
  const centerX = cos * cx * rx - sin * cy * ry + start.x / 2 + end.x / 2;
  const centerY = sin * cx * rx + cos * cy * ry + start.y / 2 + end.y / 2;
  const theta = Math.atan2(uy - cy, ux - cx);
  let delta = Math.atan2(-uy - cy, -ux - cx) - theta;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  // Endpoint conversion can leave an exact quarter turn a few ulps above the boundary.
  const pieces = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-12));
  const step = delta / pieces;
  const kappa = 4 / 3 * Math.tan(step / 4);
  const point = (u: number, v: number): Point => ({
    x: centerX + cos * rx * u - sin * ry * v,
    y: centerY + sin * rx * u + cos * ry * v,
  });
  for (let i = 0; i < pieces; i++) {
    const t0 = theta + step * i;
    const t1 = t0 + step;
    const a = Math.cos(t0);
    const b = Math.sin(t0);
    const c = Math.cos(t1);
    const d = Math.sin(t1);
    writer.cubic(point(a - kappa * b, b + kappa * a), point(c + kappa * d, d - kappa * c),
      i === pieces - 1 ? end : point(c, d));
  }
}

const PATH_ARGS: Readonly<Record<string, number>> = {
  M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7,
};

function readPath(source: string, writer: SubpathWriter): void {
  const reader = new NumberReader(source);
  let command = '';
  let started = false;
  let cubicControl: Point | undefined;
  let quadraticControl: Point | undefined;
  for (;;) {
    reader.skipSeparator();
    const char = source[reader.pos];
    if (char === undefined) break;
    if (/[A-Za-z]/.test(char)) {
      command = char;
      reader.pos++;
    }
    const verb = command.toUpperCase();
    if (!started && verb !== 'M') break;
    if (verb === 'Z') {
      writer.close();
      command = '';
      cubicControl = quadraticControl = undefined;
      continue;
    }
    const nargs = PATH_ARGS[verb];
    if (!nargs) break;
    const args: number[] = [];
    for (let i = 0; i < nargs; i++) {
      const value = verb === 'A' && (i === 3 || i === 4) ? reader.flag() : reader.number();
      if (value === undefined) break;
      args.push(value);
    }
    if (args.length !== nargs) break;
    const current = writer.current;
    const origin = command === verb ? { x: 0, y: 0 } : current;
    const point = (i: number): Point => ({ x: origin.x + args[i], y: origin.y + args[i + 1] });
    let nextCubic: Point | undefined;
    let nextQuadratic: Point | undefined;
    switch (verb) {
      case 'M':
        writer.move(point(0));
        started = true;
        command = command === 'M' ? 'L' : 'l';
        break;
      case 'L': writer.line(point(0)); break;
      case 'H': writer.line({ x: origin.x + args[0], y: current.y }); break;
      case 'V': writer.line({ x: current.x, y: origin.y + args[0] }); break;
      case 'C':
        nextCubic = point(2);
        writer.cubic(point(0), nextCubic, point(4));
        break;
      case 'S':
        nextCubic = point(0);
        writer.cubic(reflected(cubicControl, current), nextCubic, point(2));
        break;
      case 'Q':
        nextQuadratic = point(0);
        quadratic(writer, nextQuadratic, point(2));
        break;
      case 'T':
        nextQuadratic = reflected(quadraticControl, current);
        quadratic(writer, nextQuadratic, point(0));
        break;
      case 'A':
        ellipticalArc(writer, args[0], args[1], args[2], args[3] === 1, args[4] === 1, point(5));
        break;
    }
    cubicControl = nextCubic;
    quadraticControl = nextQuadratic;
  }
}

const KAPPA = 0.5522847498307936;
const SHAPES = new Set(['path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse']);

function readShape(element: XmlElement, writer: SubpathWriter): void {
  const length = (name: string) => readLength(element.attrs.get(name));
  const n = (name: string) => length(name) ?? 0;
  switch (element.tag) {
    case 'path':
      readPath(element.attrs.get('d') ?? '', writer);
      break;
    case 'line':
      writer.move({ x: n('x1'), y: n('y1') });
      writer.line({ x: n('x2'), y: n('y2') });
      break;
    case 'polyline':
    case 'polygon': {
      const reader = new NumberReader(element.attrs.get('points') ?? '');
      let first = true;
      for (;;) {
        const x = reader.number();
        if (x === undefined) break;
        const y = reader.number();
        if (y === undefined) break;
        if (first) writer.move({ x, y });
        else writer.line({ x, y });
        first = false;
      }
      if (element.tag === 'polygon') writer.close();
      break;
    }
    case 'rect': {
      const x = n('x');
      const y = n('y');
      const w = n('width');
      const h = n('height');
      if (w <= 0 || h <= 0) break;
      const rawRx = length('rx');
      const rawRy = length('ry');
      const rx = Math.min(w / 2, rawRx ?? rawRy ?? 0);
      const ry = Math.min(h / 2, rawRy ?? rawRx ?? 0);
      const r = x + w;
      const b = y + h;
      if (rx <= 0 || ry <= 0) {
        writer.move({ x, y });
        writer.line({ x: r, y });
        writer.line({ x: r, y: b });
        writer.line({ x, y: b });
      } else {
        const kx = rx * KAPPA;
        const ky = ry * KAPPA;
        writer.move({ x: x + rx, y });
        writer.line({ x: r - rx, y });
        writer.cubic({ x: r - rx + kx, y }, { x: r, y: y + ry - ky }, { x: r, y: y + ry });
        writer.line({ x: r, y: b - ry });
        writer.cubic({ x: r, y: b - ry + ky }, { x: r - rx + kx, y: b }, { x: r - rx, y: b });
        writer.line({ x: x + rx, y: b });
        writer.cubic({ x: x + rx - kx, y: b }, { x, y: b - ry + ky }, { x, y: b - ry });
        writer.line({ x, y: y + ry });
        writer.cubic({ x, y: y + ry - ky }, { x: x + rx - kx, y }, { x: x + rx, y });
      }
      writer.close();
      break;
    }
    case 'circle':
    case 'ellipse': {
      const x = n('cx');
      const y = n('cy');
      const rx = n(element.tag === 'circle' ? 'r' : 'rx');
      const ry = element.tag === 'circle' ? rx : n('ry');
      if (rx <= 0 || ry <= 0) break;
      const kx = rx * KAPPA;
      const ky = ry * KAPPA;
      writer.move({ x: x + rx, y });
      writer.cubic({ x: x + rx, y: y + ky }, { x: x + kx, y: y + ry }, { x, y: y + ry });
      writer.cubic({ x: x - kx, y: y + ry }, { x: x - rx, y: y + ky }, { x: x - rx, y });
      writer.cubic({ x: x - rx, y: y - ky }, { x: x - kx, y: y - ry }, { x, y: y - ry });
      writer.cubic({ x: x + kx, y: y - ry }, { x: x + rx, y: y - ky }, { x: x + rx, y });
      writer.close();
      break;
    }
  }
  writer.finish(false);
}

const NAMED_COLORS: ReadonlyMap<string, string> = new Map(Object.entries({
  black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00',
  cyan: '00FFFF', magenta: 'FF00FF', gray: '808080', grey: '808080', orange: 'FFA500', purple: '800080',
  pink: 'FFC0CB', brown: 'A52A2A', navy: '000080', teal: '008080', lime: '00FF00', maroon: '800000',
  olive: '808000', silver: 'C0C0C0', aqua: '00FFFF', fuchsia: 'FF00FF',
}));
const FRACTION = /^[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][+-]?\d+)?%?$/;

function clamp(value: number, min: number, max: number): number {
  return Number.isNaN(value) ? min : Math.max(min, Math.min(max, value));
}

function fractional(value: string): number | undefined {
  if (!FRACTION.test(value)) return undefined;
  const percent = value.endsWith('%');
  const number = Number(percent ? value.slice(0, -1) : value);
  return Number.isFinite(number) ? number / (percent ? 100 : 1) : undefined;
}

interface Paint {
  color: string;
  alpha: number;
}

function readPaint(value: string, currentColor = 'black'): Paint | undefined {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'currentcolor') return readPaint(currentColor === 'currentcolor' ? 'black' : currentColor);
  if (normalized === 'transparent' || normalized === 'none') return undefined;
  const named = NAMED_COLORS.get(normalized);
  if (named) return { color: `#${named}`, alpha: 1 };
  if (/^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/.test(normalized)) {
    let hex = normalized.slice(1).toUpperCase();
    if (hex.length === 3) hex = [...hex].map((digit) => digit + digit).join('');
    return { color: `#${hex.slice(0, 6)}`, alpha: hex.length === 8 ? Number.parseInt(hex.slice(6), 16) / 255 : 1 };
  }
  const rgb = /^rgba?\(\s*(.*?)\s*\)$/.exec(normalized);
  if (!rgb) return undefined;
  const components = rgb[1].split(/\s*[,/]\s*|\s+/);
  if (components.length < 3 || components.length > 4) return undefined;
  const channels = components.slice(0, 3).map((component) => {
    const amount = fractional(component);
    return amount === undefined ? NaN : Math.round(clamp(amount * (component.endsWith('%') ? 255 : 1), 0, 255));
  });
  const alpha = components.length === 4 ? fractional(components[3]) : 1;
  if (alpha === undefined || channels.some(Number.isNaN)) return undefined;
  return { color: `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('').toUpperCase()}`, alpha: clamp(alpha, 0, 1) };
}

interface Presentation {
  transform: Matrix;
  displayed: boolean;
  visible: boolean;
  opacity: number;
  color: string;
  fill: string;
  fillOpacity: number;
  stroke: string;
  strokeWidth: number;
  strokeOpacity: number;
}

function presentationReader(element: XmlElement): (property: string) => string | undefined {
  const style = parseStyle(element.attrs.get('style') ?? '');
  return (property) => (style.get(property) ?? element.attrs.get(property))?.trim();
}

function readPresentation(element: XmlElement, parent: Presentation): Presentation {
  const property = presentationReader(element);
  const inherited = (key: string, fallback: string) => {
    const value = property(key)?.toLowerCase();
    return !value || value === 'inherit' ? fallback : value;
  };
  const opacity = (key: string, fallback: number) => clamp(fractional(property(key) ?? '') ?? fallback, 0, 1);
  const color = inherited('color', parent.color);
  return {
    transform: multiply(parent.transform, readTransform(element.attrs.get('transform'))),
    displayed: parent.displayed && property('display')?.toLowerCase() !== 'none',
    visible: inherited('visibility', parent.visible ? 'visible' : 'hidden') === 'visible',
    opacity: opacity('opacity', property('opacity')?.toLowerCase() === 'inherit' ? parent.opacity : 1),
    color: color === 'currentcolor' ? parent.color : color,
    fill: inherited('fill', parent.fill),
    fillOpacity: opacity('fill-opacity', parent.fillOpacity),
    stroke: inherited('stroke', parent.stroke),
    strokeWidth: readLength(property('stroke-width')) ?? parent.strokeWidth,
    strokeOpacity: opacity('stroke-opacity', parent.strokeOpacity),
  };
}

function inspectUnsupported(root: XmlElement, count: CountWarning): void {
  const pending = [root];
  while (pending.length) {
    const element = pending.pop()!;
    const property = presentationReader(element);
    const hasEffect = (name: string) => {
      const value = property(name)?.toLowerCase();
      return !!value && value !== 'none' && value !== 'inherit';
    };
    if (element.tag === 'filter' || hasEffect('filter')) count('svg_unsupported_filter');
    if (element.tag === 'lineargradient' || element.tag === 'radialgradient') count('svg_unsupported_gradient');
    if (element.tag === 'clippath' || element.tag === 'mask' || hasEffect('clip-path') || hasEffect('mask')) {
      count('svg_unsupported_mask_or_clip');
    }
    if (element.tag === 'text' || element.tag === 'image' || element.tag === 'use') count('svg_unsupported_text_or_image');
    for (const child of element.children) if (typeof child !== 'string') pending.push(child);
  }
}

function coordinate(value: number): number {
  return Number.isNaN(value) ? 0 : clamp(value, -SVG_MAX_ABS_COORD, SVG_MAX_ABS_COORD);
}

function transformAnchor(anchor: CurveAnchor, transform: Matrix, width: number): VectorAnchor {
  const [a, b, c, d, e, f] = transform;
  const apply = ({ x, y }: Point): Point => ({
    x: coordinate(a * x + c * y + e),
    y: coordinate(b * x + d * y + f),
  });
  const result: VectorAnchor = { ...apply(anchor), width, pressure: 1 };
  if (anchor.incoming) {
    const point = apply(anchor.incoming);
    result.cp1x = point.x;
    result.cp1y = point.y;
  }
  if (anchor.outgoing) {
    const point = apply(anchor.outgoing);
    result.cp2x = point.x;
    result.cp2y = point.y;
  }
  return result;
}

export interface ParsedSvgVectorLayers {
  width: number;
  height: number;
  layers: LayerModel[];
  vectorStrokes: Record<string, VectorStroke[]>;
  summary: SvgImportSummary;
}

function makeLayer(
  canvasId: string, now: number, index: number, name: string, layerType: LayerModel['layerType'],
  parentId: string | null, opacity: number, isVisible: boolean,
): LayerModel {
  return {
    id: `${canvasId}_layer_${index}`, canvasId, name, layerType, parentId, opacity, isVisible,
    ownerId: 'local-artist', aclMode: 'owner_only', isPublic: true, blendMode: 'normal',
    isLocked: false, alphaLocked: false, clipToBelow: false, sortOrder: index * 10, createdAt: now, updatedAt: now,
  };
}

function layerName(element: XmlElement, fallback: string): string {
  for (const key of ['inkscape:label', 'data-name', 'id']) {
    const value = element.attrs.get(key)?.trim();
    if (value) return value;
  }
  return fallback;
}

function canvasBackground(root: XmlElement): XmlElement | undefined {
  return root.children.find((child): child is XmlElement => typeof child !== 'string' &&
    child.tag === 'rect' && child.attrs.get('data-lumina-background') === '1');
}

function geometryChildren(element: XmlElement): XmlElement[] {
  const children: XmlElement[] = [];
  for (const child of element.children) {
    if (typeof child !== 'string' && (child.tag === 'g' || SHAPES.has(child.tag))) children.push(child);
  }
  return children;
}

function containsVisibleGeometry(children: readonly XmlElement[], parent: Presentation): boolean {
  if (!parent.displayed) return false;
  return children.some((child) => {
    const style = readPresentation(child, parent);
    if (!style.displayed) return false;
    return child.tag === 'g' ? containsVisibleGeometry(geometryChildren(child), style) : style.visible;
  });
}

function importVectorLayers(root: XmlElement, viewport: SvgViewport, options: SvgImportOptions): ParsedSvgVectorLayers {
  const warnings = new Map<SummaryCode, number>();
  const count: CountWarning = (code) => { warnings.set(code, (warnings.get(code) ?? 0) + 1); };
  stripUnsafe(root, count);
  inspectUnsupported(root, count);
  const { width, height, transform } = viewport;
  const now = Date.now();
  const canvasId = `svg_${now}`;
  const maxStrokes = limit(options.maxStrokes, DEFAULT_MAX_SVG_STROKES);
  const layers: LayerModel[] = [];
  const vectorStrokes: Record<string, VectorStroke[]> = {};
  let importedStrokeCount = 0;
  const rootStyle = readPresentation(root, {
    transform, displayed: true, visible: true, opacity: 1, color: 'black',
    fill: 'black', fillOpacity: 1, stroke: 'none', strokeWidth: 1, strokeOpacity: 1,
  });

  function addLayer(name: string, kind: LayerModel['layerType'], parentId: string | null, opacity: number, visible: boolean): LayerModel {
    const layer = makeLayer(canvasId, now, layers.length + 1, name, kind, parentId, opacity, visible);
    layers.push(layer);
    return layer;
  }

  function addShape(element: XmlElement, parent: Presentation, layer: LayerModel): void {
    const style = readPresentation(element, parent);
    if (presentationReader(element)('display')?.toLowerCase() === 'none' ||
      (layer.isVisible && (!style.displayed || !style.visible))) return;
    const fill = element.tag === 'line' ? undefined : readPaint(style.fill, style.color);
    const stroke = readPaint(style.stroke, style.color);
    if (PAINT_URL.test(style.fill) || PAINT_URL.test(style.stroke)) count('svg_unsupported_gradient');
    if (element.tag !== 'line' && style.fillOpacity > 0 &&
      !['none', 'transparent'].includes(style.fill) && !PAINT_URL.test(style.fill) && (!fill || fill.alpha > 0)) {
      count('svg_unsupported_fill');
    }
    const strokeAlpha = stroke && style.strokeWidth > 0 ? stroke.alpha * style.strokeOpacity : 0;
    const paint = strokeAlpha > 0 ? stroke : fill;
    const opacity = style.opacity * (strokeAlpha > 0 ? strokeAlpha : (fill?.alpha ?? 0) * style.fillOpacity);
    if (!paint || !opacity) return;
    const [a, b, c, d] = style.transform;
    const scale = Math.sqrt(Math.abs(a * d - b * c));
    const baseWidth = clamp((style.strokeWidth > 0 ? style.strokeWidth : 1) * scale, 0.25, 500);
    const writer = new SubpathWriter((subpath, closed) => {
      if (importedStrokeCount >= maxStrokes) {
        count('svg_truncated_limits');
        return;
      }
      const anchors = subpath.map((anchor) => transformAnchor(anchor, style.transform, baseWidth));
      const stroke: VectorStroke = {
        id: `${canvasId}_stroke_${++importedStrokeCount}`, layerId: layer.id, color: paint.color, opacity,
        baseWidth, anchors, bounds: computeStrokeBounds(anchors), closed, createdAt: now,
      };
      (vectorStrokes[layer.id] ??= []).push(stroke);
    }, count);
    readShape(element, writer);
  }

  function addContents(
    children: readonly XmlElement[], parent: Presentation, parentId: string | null, directName: string, opacity: number,
  ): void {
    let start = 0;
    while (start < children.length) {
      const child = children[start];
      if (child.tag === 'g') {
        const style = readPresentation(child, parent);
        const nested = geometryChildren(child);
        const name = layerName(child, 'SVG Group');
        const visible = style.displayed && (style.visible || containsVisibleGeometry(nested, style));
        if (nested.some((item) => item.tag === 'g') || child.attrs.get('data-layer-type') === 'group') {
          const group = addLayer(name, 'group', parentId, style.opacity * opacity, visible);
          addContents(nested, style, group.id, `${name} Vectors`, 1);
        } else if (nested.length || child.attrs.get('data-layer-type') === 'vector') {
          const layer = addLayer(name, 'vector', parentId, style.opacity * opacity, visible);
          for (const shape of nested) addShape(shape, style, layer);
        }
        start++;
      } else {
        let end = start + 1;
        while (end < children.length && children[end].tag !== 'g') end++;
        const shapes = children.slice(start, end);
        const visible = parent.displayed && (parent.visible || containsVisibleGeometry(shapes, parent));
        const layer = addLayer(directName, 'vector', parentId, opacity, visible);
        for (const shape of shapes) addShape(shape, parent, layer);
        start = end;
      }
    }
  }

  const background = canvasBackground(root);
  addContents(geometryChildren(root).filter((element) => element !== background), rootStyle, null, 'SVG Vectors', rootStyle.opacity);
  return {
    width, height, layers: tidyLayerModels(layers).layers, vectorStrokes,
    summary: {
      items: [...warnings].map(([code, count]) => ({ code, count })),
      hasRasterReferenceLayer: false, importedLayerCount: layers.length, importedStrokeCount,
    },
  };
}

export function parseSvgToVectorLayers(svgInput: string | Uint8Array, options: SvgImportOptions = {}): ParsedSvgVectorLayers {
  const root = parseXml(svgInput, options);
  return importVectorLayers(root, readViewport(root), options);
}

async function renderBrowserReference(svg: string, width: number, height: number): Promise<string | null> {
  if (typeof document === 'undefined') return null;
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const image = document.createElement('img');
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(image, 0, 0, width, height);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function unpackSvgProject(
  data: Blob | ArrayBuffer | Uint8Array | string,
  fileName?: string,
  signal?: AbortSignal,
  options: SvgImportOptions = {},
): Promise<UnpackedLuminaProject & { svgImportSummary: SvgImportSummary }> {
  signal?.throwIfAborted();
  const maxBytes = limit(options.maxBytes, DEFAULT_MAX_SVG_BYTES);
  if (data instanceof Blob && data.size > maxBytes) throw new SvgSafetyError('SVG_TOO_LARGE');
  const input = typeof data === 'string' || data instanceof Uint8Array ? data :
    new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
  signal?.throwIfAborted();
  const root = parseXml(input, options);
  const viewport = readViewport(root);
  const { width, height, layers, vectorStrokes, summary } = importVectorLayers(root, viewport, options);
  const now = layers[0]?.createdAt ?? Date.now();
  const canvasId = layers[0]?.canvasId ?? `svg_${now}`;
  const svgTitle = root.children.find((child): child is XmlElement => typeof child !== 'string' && child.tag === 'title');
  const title = (fileName?.split(/[/\\]/).pop()?.replace(/\.svg$/i, '').trim() ||
    svgTitle?.children.filter((child) => typeof child === 'string').join('').trim() || 'Imported SVG').slice(0, 64);
  const background = canvasBackground(root);
  const backgroundPaint = background ? readPaint(background.attrs.get('fill') ?? '') : undefined;
  const bgColor = backgroundPaint?.color ?? '#FFFFFF';
  const layerPngDataUrls: Record<string, string> = {};
  let previewDataUrl: string | null = null;
  if (options.includeRasterReference && summary.items.some((item) => item.code.startsWith('svg_unsupported_'))) {
    const render = options.renderSvgReference ?? renderBrowserReference;
    try {
      const rendered = await render(serializeRasterSvg(root, viewport), width, height);
      if (rendered && /^data:image\/png;base64,[a-z0-9+/]+={0,2}$/i.test(rendered)) previewDataUrl = rendered;
    } catch {
      // The editable vector import is still available if preview rendering fails.
    }
    signal?.throwIfAborted();
    if (previewDataUrl) {
      const layer = makeLayer(canvasId, now, layers.length + 1, 'SVG Raster Reference', 'raster', null, 1, true);
      layer.sortOrder = 0;
      layers.unshift(layer);
      layerPngDataUrls[layer.id] = previewDataUrl;
      summary.hasRasterReferenceLayer = true;
      summary.importedLayerCount = layers.length;
    }
  }
  return {
    meta: {
      schemaVersion: LUMINA_SCHEMA_VERSION, appVersion: LUMINA_APP_VERSION, format: 'lumina-drift-project',
      createdAt: now, updatedAt: now, canvas: { id: canvasId, title, width, height, bgColor, dpi: 96 },
      layerCount: layers.length, checksum: '',
    },
    layers: tidyLayerModels(layers).layers,
    vectorStrokes, layerPngDataUrls, previewDataUrl, svgImportSummary: summary,
  };
}

export type SvgExportMode = 'centerline' | 'outline';
export type SvgExportScope = 'all_visible' | 'active_layer';

export interface SvgExportOptions {
  width: number;
  height: number;
  title?: string;
  bgColor?: string | null;
  mode?: SvgExportMode;
  scope?: SvgExportScope;
  activeLayerId?: string | null;
  precision?: number;
}

type FormatNumber = (value: number) => string;
interface StrokePoint extends Point {
  width: number;
}

function pointText(point: Point, format: FormatNumber): string {
  return `${format(point.x)} ${format(point.y)}`;
}

function handle(anchor: VectorAnchor, side: 'in' | 'out'): Point | undefined {
  const x = side === 'in' ? anchor.cp1x : anchor.cp2x;
  const y = side === 'in' ? anchor.cp1y : anchor.cp2y;
  return x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined;
}

function centerlinePath(stroke: VectorStroke, format: FormatNumber): string {
  const anchors = stroke.anchors;
  const first = anchors[0];
  const commands = [`M ${pointText(first, format)}`];
  function segment(from: VectorAnchor, to: VectorAnchor): void {
    const a = handle(from, 'out');
    const b = handle(to, 'in');
    const end = pointText(to, format);
    if (!a && !b) commands.push(`L ${end}`);
    else commands.push(`C ${pointText(a ?? from, format)} ${pointText(b ?? to, format)} ${end}`);
  }
  for (let i = 1; i < anchors.length; i++) segment(anchors[i - 1], anchors[i]);
  const last = anchors[anchors.length - 1];
  if (stroke.closed) {
    if (!samePoint(first, last) && (handle(last, 'out') || handle(first, 'in'))) segment(last, first);
    commands.push('Z');
  } else if (anchors.length === 1) {
    commands.push(`L ${pointText(first, format)}`);
  }
  return commands.join(' ');
}

function usableWidth(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? Math.min(value, SVG_MAX_ABS_COORD) : fallback;
}

function sampleOutline(stroke: VectorStroke): StrokePoint[] {
  const anchors = stroke.anchors;
  const samples: StrokePoint[] = [];
  const fallbackWidth = usableWidth(stroke.baseWidth, 1);
  const point = (p: Point): Point => ({ x: coordinate(p.x), y: coordinate(p.y) });
  function append(p: Point, width: number): void {
    const last = samples[samples.length - 1];
    if (last && samePoint(last, p)) last.width = Math.max(last.width, width);
    else samples.push({ ...p, width });
  }
  function segment(from: VectorAnchor, to: VectorAnchor): void {
    const p0 = point(from);
    const p3 = point(to);
    const endWidth = usableWidth(to.width, fallbackWidth);
    const out = handle(from, 'out');
    const incoming = handle(to, 'in');
    if ((!out || samePoint(out, p0)) && (!incoming || samePoint(incoming, p3))) {
      append(p3, endWidth);
      return;
    }
    const p1 = out ? point(out) : p0;
    const p2 = incoming ? point(incoming) : p3;
    const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
    const excess = distance(p0, p1) + distance(p1, p2) + distance(p2, p3) - distance(p0, p3);
    const steps = clamp(Math.ceil(Math.sqrt(Math.max(0, excess)) * 3), 4, 64);
    const startWidth = usableWidth(from.width, fallbackWidth);
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const a = interpolate(p0, p1, t);
      const b = interpolate(p1, p2, t);
      const c = interpolate(p2, p3, t);
      append(interpolate(interpolate(a, b, t), interpolate(b, c, t), t), startWidth * (1 - t) + endWidth * t);
    }
    append(p3, endWidth);
  }
  append(point(anchors[0]), usableWidth(anchors[0].width, fallbackWidth));
  for (let i = 1; i < anchors.length; i++) segment(anchors[i - 1], anchors[i]);
  const first = anchors[0];
  const last = anchors[anchors.length - 1];
  if (stroke.closed && !samePoint(first, last)) segment(last, first);
  if (stroke.closed && samples.length > 1 && samePoint(samples[0], samples[samples.length - 1])) samples.pop();
  return samples;
}

function unit(x: number, y: number): Point {
  const length = Math.hypot(x, y);
  return length > 1e-12 ? { x: x / length, y: y / length } : { x: 0, y: 0 };
}

function outlinePath(stroke: VectorStroke, format: FormatNumber, fill: string): string {
  const samples = sampleOutline(stroke);
  const first = samples[0];
  if (samples.length === 1) {
    return `<circle cx="${format(first.x)}" cy="${format(first.y)}" r="${format(first.width / 2)}" ${fill} stroke="none"/>`;
  }
  const left: Point[] = [];
  const right: Point[] = [];
  const closed = !!stroke.closed && samples.length > 2;
  const tangents = samples.map((p, i) => {
    const previous = samples[i - 1] ?? (closed ? samples[samples.length - 1] : p);
    const next = samples[i + 1] ?? (closed ? first : p);
    const incoming = unit(p.x - previous.x, p.y - previous.y);
    const outgoing = unit(next.x - p.x, next.y - p.y);
    const tangent = unit(incoming.x + outgoing.x, incoming.y + outgoing.y);
    return tangent.x || tangent.y ? tangent : incoming;
  });
  function offset(p: StrokePoint, tangent: Point, angle: number): Point {
    const radius = p.width / 2;
    const side = Math.cos(angle) * radius;
    const along = Math.sin(angle) * radius;
    return { x: p.x - side * tangent.y + along * tangent.x, y: p.y + side * tangent.x + along * tangent.y };
  }
  for (let i = 0; i < samples.length; i++) {
    left.push(offset(samples[i], tangents[i], 0));
    right.push(offset(samples[i], tangents[i], Math.PI));
  }
  right.reverse();
  const polygon = (points: Point[]) => `M ${pointText(points[0], format)} L ${points.slice(1).map((p) => pointText(p, format)).join(' L ')} Z`;
  let d: string;
  if (closed) {
    d = `${polygon(left)} ${polygon(right)}`;
  } else {
    const last = samples.length - 1;
    const cap = (index: number, startAngle: number) => Array.from({ length: 7 }, (_, i) =>
      offset(samples[index], tangents[index], startAngle + (i + 1) * Math.PI / 8));
    d = polygon([...left, ...cap(last, 0), ...right, ...cap(0, Math.PI)]);
  }
  return `<path d="${d}" ${fill} fill-rule="evenodd" stroke="none" data-lumina-outline="1"/>`;
}

function strokeLoopPath(anchors: ReadonlyArray<VectorAnchor>, format: FormatNumber): string {
  if (!anchors.length) return '';
  const parts: string[] = [`M ${pointText(anchors[0], format)}`];
  for (let i = 0; i < anchors.length; i++) {
    const a0 = anchors[i];
    const a1 = anchors[(i + 1) % anchors.length];
    const c1 = { x: a0.cp2x ?? a0.x, y: a0.cp2y ?? a0.y };
    const c2 = { x: a1.cp1x ?? a1.x, y: a1.cp1y ?? a1.y };
    parts.push(`C ${pointText(c1, format)} ${pointText(c2, format)} ${pointText(a1, format)}`);
  }
  parts.push('Z');
  return parts.join(' ');
}

export function encodeVectorLayersToSvg(
  layers: ReadonlyArray<LayerModel>,
  vectorStrokes: Record<string, VectorStroke[] | undefined>,
  options: SvgExportOptions,
): string {
  const precision = Math.min(10, limit(options.precision, 3));
  const format: FormatNumber = (value) => String(Number((Number.isFinite(value) ? value : 0).toFixed(precision)));
  const size = (value: number) => {
    const dimension = format(Number.isFinite(value) && value > 0 ? value : 1024);
    return dimension === '0' ? '1' : dimension;
  };
  const width = size(options.width);
  const height = size(options.height);
  const ordered = tidyLayerModels(layers).layers;
  const children = new Map<string | null, LayerModel[]>();
  const byId = new Map<string, LayerModel>();
  for (const layer of ordered) {
    byId.set(layer.id, layer);
    const siblings = children.get(layer.parentId);
    if (siblings) siblings.push(layer);
    else children.set(layer.parentId, [layer]);
  }

  function encodeStroke(stroke: VectorStroke): string {
    if (!stroke.anchors.length) return '';
    const paint = readPaint(stroke.color) ?? { color: '#000000', alpha: 1 };
    const opacity = format(clamp(stroke.opacity, 0, 1) * paint.alpha);
    if (stroke.closed && (stroke.fillColor || (stroke.holes && stroke.holes.length > 0))) {
      const fillPaint = readPaint(stroke.fillColor ?? stroke.color) ?? paint;
      const fillOpacity = format(clamp(stroke.opacity, 0, 1) * fillPaint.alpha);
      const loops = [strokeLoopPath(stroke.anchors, format), ...(stroke.holes ?? []).map((h) => strokeLoopPath(h, format))].filter(Boolean).join(' ');
      const fallbackWidth = usableWidth(stroke.baseWidth, 1);
      const avgWidth = stroke.anchors.reduce((total, anchor) => total + usableWidth(anchor.width, fallbackWidth), 0) / stroke.anchors.length;
      const strokeAttr = stroke.fillColor && stroke.baseWidth <= 0.25
        ? 'stroke="none"'
        : `stroke="${paint.color}" stroke-width="${format(avgWidth)}" stroke-opacity="${opacity}" stroke-linecap="round" stroke-linejoin="round"`;
      return `<path d="${loops}" fill="${fillPaint.color}" fill-opacity="${fillOpacity}" fill-rule="evenodd" ${strokeAttr}/>`;
    }
    if (options.mode === 'outline') return outlinePath(stroke, format, `fill="${paint.color}" fill-opacity="${opacity}"`);
    const fallbackWidth = usableWidth(stroke.baseWidth, 1);
    const width = stroke.anchors.reduce((total, anchor) => total + usableWidth(anchor.width, fallbackWidth), 0) / stroke.anchors.length;
    return `<path d="${centerlinePath(stroke, format)}" fill="none" stroke="${paint.color}" stroke-width="${format(width)}" stroke-opacity="${opacity}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }

  function wrapLayer(layer: LayerModel, opacity: number, content: string): string {
    return `<g id="${escapeXml(layer.id)}" data-name="${escapeXml(layer.name)}" data-layer-type="${layer.layerType}" opacity="${format(opacity)}">${content}</g>`;
  }

  function encodeLayer(layer: LayerModel): string {
    if (!layer.isVisible) return '';
    const opacity = clamp(layer.opacity, 0, 1);
    if (layer.layerType === 'vector') return wrapLayer(layer, opacity, encodeStrokes(layer.id));
    if (layer.layerType !== 'group') return '';
    const content = (children.get(layer.id) ?? []).map(encodeLayer).join('');
    return content ? wrapLayer(layer, opacity, content) : '';
  }

  function encodeStrokes(id: string): string {
    return (Object.hasOwn(vectorStrokes, id) ? vectorStrokes[id] ?? [] : []).map(encodeStroke).join('');
  }

  let contents = '';
  if (options.scope === 'active_layer') {
    const active = options.activeLayerId ? byId.get(options.activeLayerId) : undefined;
    if (active?.layerType === 'vector') {
      let opacity = clamp(active.opacity, 0, 1);
      for (let parent = active.parentId; parent;) {
        const layer = byId.get(parent);
        if (!layer) break;
        opacity *= clamp(layer.opacity, 0, 1);
        parent = layer.parentId;
      }
      contents = wrapLayer(active, opacity, encodeStrokes(active.id));
    }
  } else {
    contents = (children.get(null) ?? []).map(encodeLayer).join('');
  }
  const background = options.bgColor ? readPaint(options.bgColor) : undefined;
  const bg = background && background.alpha > 0
    ? `<rect width="${width}" height="${height}" fill="${background.color}" fill-opacity="${format(background.alpha)}" data-lumina-background="1"/>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="${SVG_NAMESPACE}" version="1.1" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><title>${escapeXml(options.title ?? 'Lumina Drift')}</title>${bg}${contents}</svg>`;
}
