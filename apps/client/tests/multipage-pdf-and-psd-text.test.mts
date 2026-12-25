import test from 'node:test';
import assert from 'node:assert/strict';
import { writePsd, readPsd, initializeCanvas } from 'ag-psd';
import { A4_POINTS, mmToPoints, StreamingImagePdfWriter } from '../src/engine/imagePdf.ts';
import { groupPagesForPdf } from '../src/engine/pageExport.ts';
import { collectPsdTextUnsupportedFeatures, mapLuminaTextToPsd } from '../src/engine/psdTextMapping.ts';
import type { LayerModel, LayerTextMeta } from '@atelier/shared';

// Minimal valid 1×1 white JPEG bytes
const TINY_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  0x00, 0x48, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08,
  0x07, 0x07, 0x07, 0x09, 0x09, 0x08, 0x0a, 0x0c, 0x14, 0x0d, 0x0c, 0x0b, 0x0b, 0x0c, 0x19, 0x12,
  0x13, 0x0f, 0x14, 0x1d, 0x1a, 0x1f, 0x1e, 0x1d, 0x1a, 0x1c, 0x1c, 0x20, 0x24, 0x2e, 0x27, 0x20,
  0x22, 0x2c, 0x23, 0x1c, 0x1c, 0x28, 0x37, 0x29, 0x2c, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1f, 0x27,
  0x39, 0x3d, 0x38, 0x32, 0x3c, 0x2e, 0x33, 0x34, 0x32, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01,
  0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x14, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x09, 0xff, 0xda, 0x00, 0x08,
  0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xd2, 0xcf, 0x20, 0xff, 0xd9,
]);

test('StreamingImagePdfWriter generates 40-page A4 PDF with BleedBox, TrimBox, crop marks & page numbers', async () => {
  const writer = new StreamingImagePdfWriter({ title: '40頁漫畫測試' });
  const bleedPt = mmToPoints(3);
  for (let i = 1; i <= 40; i++) {
    writer.addPage({
      jpeg: TINY_JPEG,
      pixelWidth: 2480,
      pixelHeight: 3508,
      trimWidthPt: A4_POINTS.width,
      trimHeightPt: A4_POINTS.height,
      bleedPt,
      cropMarks: true,
      pageNumberText: String(i),
    });
  }
  assert.equal(writer.pageCount, 40);
  const blob = writer.finishBlob();
  assert.equal(blob.type, 'application/pdf');
  const text = new TextDecoder('latin1').decode(await blob.arrayBuffer());
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.ok(text.includes('/Count 40'));
  assert.ok(text.includes('/BleedBox ['));
  assert.ok(text.includes('/TrimBox ['));
  assert.ok(text.includes('/BaseFont /Helvetica'));
  assert.ok(text.includes('0.25 w 0 0 0 RG'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
});

test('groupPagesForPdf pairs facing spreads respecting binding direction', () => {
  assert.deepEqual(groupPagesForPdf([1, 2, 3, 4, 5], 'spread', { rtl: false, noCover: false }), [[1], [2, 3], [4, 5]]);
  assert.deepEqual(groupPagesForPdf([1, 2, 3, 4, 5], 'spread', { rtl: true, noCover: false }), [[1], [3, 2], [5, 4]]);
  assert.deepEqual(groupPagesForPdf([1, 2, 3, 4], 'single'), [[1], [2], [3], [4]]);
});

test('PSD text mapping round-trips text content, font, size, color, position & raster fallback via ag-psd', () => {
  const meta: LayerTextMeta = {
    content: '哈囉世界\n第二行',
    x: 120,
    y: 80,
    vertical: false,
    fontFamily: 'Noto Sans TC',
    fontSize: 42,
    color: '#ff3366',
    strokeColor: '#000000',
    strokeWidth: 0,
    lineHeight: 1.4,
    bold: true,
    align: 'center',
  };
  const psdText = mapLuminaTextToPsd(meta);
  const buf = writePsd({
    width: 400,
    height: 300,
    children: [{
      name: 'Title',
      left: 0,
      top: 0,
      right: 2,
      bottom: 2,
      imageData: { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) },
      text: psdText,
    }],
  }, { noBackground: true });

  // Provide a minimal in-memory ImageData factory for Node so ag-psd decodes raster fallback pixels
  initializeCanvas(
    () => { throw new Error('no canvas needed when useImageData=true'); },
    (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }) as ImageData,
  );
  const back = readPsd(buf, { skipLayerImageData: false, skipCompositeImageData: true, useImageData: true });
  const layer = back.children?.[0];
  assert.ok(layer?.text, 'round-tripped PSD layer must preserve text data');
  assert.equal(layer.text.text, '哈囉世界\n第二行');
  assert.equal(layer.text.style?.font?.name, 'Noto Sans TC');
  assert.equal(layer.text.style?.fontSize, 42);
  assert.equal(layer.text.style?.fauxBold, true);
  assert.equal(layer.text.paragraphStyle?.justification, 'center');
  assert.ok(layer.text.transform && Math.abs(layer.text.transform[4] - 120) < 0.01);
  assert.ok(layer.imageData, 'raster fallback imageData must also be preserved');
});

test('collectPsdTextUnsupportedFeatures reports non-native PSD text effects', () => {
  const layer: LayerModel = {
    id: 't1', canvasId: 'c1', name: '對話框文字', layerType: 'text', isVisible: true, opacity: 1,
    blendMode: 'normal', parentId: null, sortOrder: 0, isLocked: false, clipToBelow: false, createdAt: 1, updatedAt: 1,
    meta: {
      text: {
        content: '測試', x: 0, y: 0, vertical: false, fontFamily: 'sans-serif', fontSize: 24,
        color: '#000000', strokeColor: '#ffffff', strokeWidth: 2, lineHeight: 1.2,
        shapeBox: { shape: 'speech', padding: 12 },
        gradientFill: { from: '#ff0000', to: '#0000ff', angle: 90 },
        outerStrokeWidth: 3,
      },
    },
  };
  const issues = collectPsdTextUnsupportedFeatures([layer]);
  assert.equal(issues.length, 1);
  assert.deepEqual(issues[0].features, ['shapeBox', 'gradientFill', 'outerStroke']);
});
