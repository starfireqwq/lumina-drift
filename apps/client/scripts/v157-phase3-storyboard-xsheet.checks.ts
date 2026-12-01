import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  buildStoryboardCsv,
  buildStoryboardPrintableHtml,
  computeStoryboardTiming,
  createEmptyStoryboard,
  deleteStoryboardCut,
  duplicateStoryboardCut,
  filterStoryboardCuts,
  findCutAtFrame,
  formatSecondsPlusFrames,
  insertStoryboardCut,
  listStoryboardScenes,
  normalizeStoryboardDocument,
  parseSecondsPlusFrames,
  planApplyStoryboardToTimeline,
  renumberStoryboardCuts,
  reorderStoryboardCuts,
  updateStoryboardCut,
  type CanvasModel,
  type LayerModel,
} from '@atelier/shared';
import {
  buildXSheetCsv,
  buildXSheetRows,
  planBatchMoveTrackClips,
  planSequentialCelRenames,
  planTrimTrackClip,
  trackClipsOf,
  type AnimationTrack,
  type CelEntry,
} from '../src/engine/AnimationEngine';
import { computeStoryboardExportLayout } from '../src/engine/storyboardExport';
import { LUMINA_MIMETYPE, LUMINA_SCHEMA_VERSION, LuminaProjectEngine } from '../src/engine/LuminaProjectEngine';
import { getHelpCategories, getHelpTopics, getWorkflowHelpTopics } from '../src/components/help/helpContent';
import { translations, type Language } from '../src/locales/all';

async function run(): Promise<void> {
  console.log('--- Running v1.5.7 Phase 3 Storyboard / X-Sheet / Help Workflow Checks ---');

  // 1. Storyboard seconds+frames formatting & parsing
  assert.equal(formatSecondsPlusFrames(60, 24), '2+12');
  assert.equal(formatSecondsPlusFrames(24, 24), '1+00');
  assert.equal(formatSecondsPlusFrames(0, 24), '0+00');
  assert.equal(parseSecondsPlusFrames('2+12', 24), 60);
  assert.equal(parseSecondsPlusFrames('2.5s', 24), 60);
  assert.equal(parseSecondsPlusFrames('36', 24), 36);
  assert.equal(parseSecondsPlusFrames('invalid', 24), null);
  console.log('✓ 3.1a Seconds+Frames formatting & parsing verified');

  // 2. Storyboard CRUD, reorder, filter, auto renumber
  let doc = createEmptyStoryboard(24, 'Episode 01 Opening');
  const r1 = insertStoryboardCut(doc, {
    cutNumber: 'C001',
    sceneNumber: 'S01',
    title: 'City Sunrise',
    durationFrames: 48,
    actionNotes: 'Slow pan across skyline',
    dialogue: 'Morning arrives.',
    sfxNotes: 'Wind chime',
    cameraHint: 'PAN',
    cameraDetail: 'L to R',
    colorTag: '#3B82F6',
    thumbnailDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  });
  doc = r1.doc;
  const r2 = insertStoryboardCut(doc, {
    cutNumber: 'C002',
    sceneNumber: 'S01',
    title: 'Hero Wakes Up',
    durationFrames: 36,
    actionNotes: 'Close up eyes opening',
    dialogue: 'Late again!',
    sfxNotes: 'Alarm clock',
    cameraHint: 'ZOOM_IN',
    colorTag: '#EF4444',
  });
  doc = r2.doc;
  const r3 = insertStoryboardCut(doc, {
    cutNumber: 'C003',
    sceneNumber: 'S02',
    title: 'Door Slam',
    durationFrames: 24,
    actionNotes: 'Run out the front door',
    dialogue: '',
    sfxNotes: 'Door bang',
    cameraHint: 'SHAKE',
    colorTag: '#10B981',
  });
  doc = r3.doc;
  assert.equal(doc.cuts.length, 3);
  assert.deepEqual(listStoryboardScenes(doc.cuts), ['S01', 'S02']);

  // Duplicate & update & delete
  const dupRes = duplicateStoryboardCut(doc, r2.cut.id);
  assert.ok(dupRes.cut);
  doc = dupRes.doc;
  assert.equal(doc.cuts.length, 4);
  assert.equal(doc.cuts[2].cutNumber, 'C002B');

  doc = updateStoryboardCut(doc, dupRes.cut!.id, { title: 'Hero Jumps Out', durationFrames: 12 });
  assert.equal(doc.cuts[2].title, 'Hero Jumps Out');
  assert.equal(doc.cuts[2].durationFrames, 12);

  // Reorder last cut to index 0, then auto-renumber
  doc = reorderStoryboardCuts(doc, 3, 0);
  assert.equal(doc.cuts[0].title, 'Door Slam');
  doc = renumberStoryboardCuts(doc, 'C', 3);
  assert.deepEqual(
    doc.cuts.map((c) => c.cutNumber),
    ['C001', 'C002', 'C003', 'C004'],
  );

  // Filter by scene / color / keyword
  assert.equal(filterStoryboardCuts(doc.cuts, { scene: 'S02' }).length, 1);
  assert.equal(filterStoryboardCuts(doc.cuts, { colorTag: '#EF4444' }).length, 2);
  assert.equal(filterStoryboardCuts(doc.cuts, { query: 'alarm' }).length, 2);
  assert.equal(filterStoryboardCuts(doc.cuts, { query: 'skyline' }).length, 1);

  doc = deleteStoryboardCut(doc, dupRes.cut!.id);
  doc = renumberStoryboardCuts(doc, 'C', 3);
  assert.equal(doc.cuts.length, 3);
  console.log('✓ 3.1b Storyboard CRUD, reorder, filter & auto-renumber verified');

  // 3. Animatic timing & frame lookup
  const timing = computeStoryboardTiming(doc.cuts, doc.fps);
  // Cuts after reorder+delete: Door Slam (24f), City Sunrise (48f), Hero Wakes Up (36f) => total 108f = 4+12 @ 24fps
  assert.equal(timing.totalFrames, 108);
  assert.equal(timing.totalSecondsPlusFrames, '4+12');
  assert.equal(findCutAtFrame(doc.cuts, 0, 24)?.cut.title, 'Door Slam');
  assert.equal(findCutAtFrame(doc.cuts, 23, 24)?.cut.title, 'Door Slam');
  assert.equal(findCutAtFrame(doc.cuts, 24, 24)?.cut.title, 'City Sunrise');
  assert.equal(findCutAtFrame(doc.cuts, 72, 24)?.cut.title, 'Hero Wakes Up');
  assert.equal(findCutAtFrame(doc.cuts, 107, 24)?.cut.title, 'Hero Wakes Up');
  console.log('✓ 3.2a Animatic timing & cut-at-frame lookup verified');

  // 4. Plan apply Storyboard to Timeline
  const timelinePlan = planApplyStoryboardToTimeline(doc);
  assert.equal(timelinePlan.totalFrames, 108);
  assert.equal(timelinePlan.labels.length, 3);
  assert.deepEqual(
    timelinePlan.labels.map((l) => l.frame),
    [0, 24, 72],
  );
  assert.equal(timelinePlan.clips.length, 3);
  assert.equal(timelinePlan.clips[1].thumbnailDataUrl?.startsWith('data:image/png;base64,'), true);
  console.log('✓ 3.2b Storyboard-to-Timeline Shot Markers & clips plan verified');

  // 5. Storyboard export: PNG layout (long & paged), printable HTML, CSV (with formula safety)
  let sevenCutsDoc = createEmptyStoryboard(24, '7-Cut Test');
  for (let i = 0; i < 7; i++) {
    sevenCutsDoc = insertStoryboardCut(sevenCutsDoc, {
      title: i === 0 ? '=HYPERLINK("bad")' : `Cut ${i + 1}`,
      actionNotes: i === 0 ? '<script>alert(1)</script>' : `Action ${i + 1}`,
      dialogue: i === 0 ? 'Hello, "world"' : `Line ${i + 1}`,
      durationFrames: 24,
    }).doc;
  }
  const longLayout = computeStoryboardExportLayout(sevenCutsDoc, { mode: 'long' });
  assert.equal(longLayout.length, 1);
  assert.equal(longLayout[0].entries.length, 7);

  const pagedLayout = computeStoryboardExportLayout(sevenCutsDoc, { mode: 'paged', cutsPerPage: 5 });
  assert.equal(pagedLayout.length, 2);
  assert.equal(pagedLayout[0].entries.length, 5);
  assert.equal(pagedLayout[1].entries.length, 2);

  const csv = buildStoryboardCsv(sevenCutsDoc);
  assert.ok(csv.startsWith('\uFEFF'), 'CSV should include UTF-8 BOM by default');
  assert.ok(csv.includes(`'=HYPERLINK(""bad"")`), 'CSV must sanitize leading formula characters');
  assert.ok(csv.includes(`"Hello, ""world"""`), 'CSV must escape commas and quotes per RFC 4180');

  const html = buildStoryboardPrintableHtml(sevenCutsDoc);
  assert.ok(html.includes('@media print'), 'Printable HTML should include print stylesheet');
  assert.ok(!html.includes('<script>alert(1)</script>'), 'Printable HTML must escape script tags');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'Escaped text should remain readable');
  console.log('✓ 3.3 Storyboard PNG layout (long/paged), CSV & printable HTML verified');

  // 6. Legacy .lumina backward compatibility & Storyboard .lumina round-trip
  const makeLegacyZip = async (includeAnimationJson: boolean): Promise<Uint8Array> => {
    const zip = new JSZip();
    zip.file('mimetype', LUMINA_MIMETYPE, { compression: 'STORE' });
    zip.file(
      'project.json',
      JSON.stringify({
        schemaVersion: LUMINA_SCHEMA_VERSION,
        appVersion: '1.5.5',
        format: 'lumina-drift-project',
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
        canvas: { id: 'legacy_1', title: 'Legacy Art', width: 512, height: 512, bgColor: '#FFFFFF', dpi: 300 },
        layerCount: 1,
        checksum: 'abc',
      }),
    );
    zip.folder('layers')!.file(
      'hierarchy.json',
      JSON.stringify([
        {
          id: 'layer_1',
          canvasId: 'legacy_1',
          parentId: null,
          ownerId: null,
          name: 'Layer 1',
          layerType: 'raster',
          blendMode: 'normal',
          opacity: 1,
          isVisible: true,
          isLocked: false,
          alphaLocked: false,
          clipToBelow: false,
          sortOrder: 0,
          aclMode: 'shared_all',
          isPublic: true,
          meta: null,
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
        },
      ]),
    );
    if (includeAnimationJson) {
      zip.file('animation.json', JSON.stringify({ tracks: [] }));
    }
    return zip.generateAsync({ type: 'uint8array' });
  };

  const legacyWithoutAnim = await LuminaProjectEngine.unpackProject(await makeLegacyZip(false));
  assert.equal(legacyWithoutAnim.meta.canvas.title, 'Legacy Art');
  assert.equal(legacyWithoutAnim.storyboard, undefined);

  const legacyWithEmptyAnim = await LuminaProjectEngine.unpackProject(await makeLegacyZip(true));
  assert.equal(legacyWithEmptyAnim.storyboard, undefined);

  // New .lumina round-trip with storyboard in animation.json
  const testCanvas: CanvasModel = {
    id: 'sb_roundtrip_1',
    ownerId: 'local-artist',
    title: 'Storyboard Project',
    width: 1280,
    height: 720,
    dpi: 300,
    bgColor: '#FFFFFF',
    accessMode: 'invite',
    inviteCode: null,
    roomPassHash: null,
    latestSeq: 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  const testLayers: LayerModel[] = [
    {
      id: 'l_base',
      canvasId: testCanvas.id,
      parentId: null,
      ownerId: 'local-artist',
      name: 'Base',
      layerType: 'raster',
      blendMode: 'normal',
      opacity: 1,
      isVisible: true,
      isLocked: false,
      alphaLocked: false,
      clipToBelow: false,
      sortOrder: 0,
      aclMode: 'owner_only',
      isPublic: false,
      meta: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  ];
  const packed = await LuminaProjectEngine.packProject(
    testCanvas,
    testLayers,
    async () => null as any,
    undefined,
    undefined,
    undefined,
    doc,
  );
  const unpacked = await LuminaProjectEngine.unpackProject(packed.uint8);
  assert.ok(unpacked.storyboard, 'Storyboard should survive .lumina pack/unpack round-trip');
  assert.equal(unpacked.storyboard!.cuts.length, 3);
  assert.equal(unpacked.storyboard!.cuts[1].title, 'City Sunrise');
  assert.equal(unpacked.storyboard!.cuts[1].thumbnailDataUrl, doc.cuts[1].thumbnailDataUrl);
  assert.equal(normalizeStoryboardDocument(null), null);
  console.log('✓ 3.1c Legacy .lumina compatibility & Storyboard .lumina round-trip verified');

  // 7. Phase 3.4: Batch multi-clip move, clip head/tail trim, sequential cel renumber & X-Sheet
  const sampleEntries: CelEntry[] = [
    // Clip 0: frames 4..8 (gapBefore=4, hold=4)
    { id: 'c1', label: 'A', hold: 4, gapBefore: 4, ownerId: 'u1', isGroup: false, mark: 'key' },
    // Clip 1: frames 10..14 (gapBefore=2, clipBreak=true, hold=4)
    { id: 'c2', label: 'B', hold: 4, gapBefore: 2, clipBreak: true, ownerId: 'u1', isGroup: false, mark: 'inbetween' },
    // Clip 2: frames 18..22 (gapBefore=4, clipBreak=true, hold=4)
    { id: 'c3', label: 'C', hold: 4, gapBefore: 4, clipBreak: true, ownerId: 'u1', isGroup: false },
    { id: 'c4', label: '↻ A', hold: 2, ref: 'c1', ownerId: 'u1', isGroup: true },
  ];
  const clips = trackClipsOf(sampleEntries);
  assert.equal(clips.length, 3);
  assert.equal(clips[0].startFrame, 4);
  assert.equal(clips[1].startFrame, 10);
  assert.equal(clips[2].startFrame, 18);

  // Batch shift clips 0 & 2 right by +2 (Clip 1 stays in place because gaps absorb it!)
  const batchRight = planBatchMoveTrackClips(sampleEntries, [0, 2], 2);
  assert.ok(batchRight);
  assert.equal(batchRight!.clampedDelta, 2);
  const uMapRight = new Map(batchRight!.updates.map((u) => [u.entryId, u]));
  assert.equal(uMapRight.get('c1')?.gapBefore, 6);
  assert.equal(uMapRight.get('c2')?.gapBefore, 0); // absorbed the 2f gap between clip 0 and clip 1
  assert.equal(uMapRight.get('c3')?.gapBefore, 6);

  // Batch shift clips 0 & 1 left by -3 (contiguous run [0..1], c1 gapBefore=4 -> 1, c3 gapBefore=4 -> 7)
  const batchLeft = planBatchMoveTrackClips(sampleEntries, [0, 1], -3);
  assert.ok(batchLeft);
  assert.equal(batchLeft!.clampedDelta, -3);
  const uMapLeft = new Map(batchLeft!.updates.map((u) => [u.entryId, u]));
  assert.equal(uMapLeft.get('c1')?.gapBefore, 1);
  assert.equal(uMapLeft.get('c3')?.gapBefore, 7);

  // Trim Clip 0 start right by +2 (shrinks hold 4->2, increases gapBefore 4->6, clip end stays at 8)
  const trimStartShrink = planTrimTrackClip(sampleEntries, 0, 'start', 2);
  assert.ok(trimStartShrink);
  assert.equal(trimStartShrink!.clampedDelta, 2);
  assert.equal(trimStartShrink!.entryUpdates[0].hold, 2);
  assert.equal(trimStartShrink!.entryUpdates[0].gapBefore, 6);

  // Trim Clip 0 start left by -10 (clamped to -4 by gapBefore=4 -> hold 4->8, gapBefore 0)
  const trimStartExtend = planTrimTrackClip(sampleEntries, 0, 'start', -10);
  assert.ok(trimStartExtend);
  assert.equal(trimStartExtend!.clampedDelta, -4);
  assert.equal(trimStartExtend!.entryUpdates[0].hold, 8);
  assert.equal(trimStartExtend!.entryUpdates[0].gapBefore, 0);

  // Trim Clip 0 end right by +2 (hold 4->6, absorbs Clip 1 gapBefore 2->0)
  const trimEndExtend = planTrimTrackClip(sampleEntries, 0, 'end', 2);
  assert.ok(trimEndExtend);
  assert.equal(trimEndExtend!.clampedDelta, 2);
  assert.equal(trimEndExtend!.entryUpdates.find((u) => u.entryId === 'c1')?.hold, 6);
  assert.equal(trimEndExtend!.entryUpdates.find((u) => u.entryId === 'c2')?.gapBefore, 0);

  // Trim Clip 0 end left by -2 (hold 4->2, compensates Clip 1 gapBefore 2->4)
  const trimEndShrink = planTrimTrackClip(sampleEntries, 0, 'end', -2);
  assert.ok(trimEndShrink);
  assert.equal(trimEndShrink!.clampedDelta, -2);
  assert.equal(trimEndShrink!.entryUpdates.find((u) => u.entryId === 'c1')?.hold, 2);
  assert.equal(trimEndShrink!.entryUpdates.find((u) => u.entryId === 'c2')?.gapBefore, 4);

  // Sequential cel renumber (1, 2, 3 & ↻ 1)
  const renamePlan = planSequentialCelRenames(sampleEntries, () => true);
  assert.deepEqual(renamePlan.renames, [
    { id: 'c1', name: '1' },
    { id: 'c2', name: '2' },
    { id: 'c3', name: '3' },
    { id: 'c4', name: '↻ 1' },
  ]);

  // X-Sheet rows & CSV
  const tracks: AnimationTrack[] = [
    { folderId: 'f1', name: 'A-Layer', ownerId: 'u1', shared: false, entries: sampleEntries },
  ];
  const xsheetRows = buildXSheetRows(tracks, 24, 24, [
    { frame: 0, text: 'C001' },
    { frame: 10, text: 'C002' },
  ]);
  assert.equal(xsheetRows.length, 24);
  assert.equal(xsheetRows[0].isSecondBoundary, true);
  assert.equal(xsheetRows[0].markerText, 'C001');
  assert.equal(xsheetRows[0].cells[0].kind, 'empty');
  assert.equal(xsheetRows[4].cells[0].kind, 'start');
  assert.equal(xsheetRows[4].cells[0].label, 'A');
  assert.equal(xsheetRows[4].cells[0].mark, 'key');
  assert.equal(xsheetRows[5].cells[0].kind, 'hold');
  assert.equal(xsheetRows[10].markerText, 'C002');
  assert.equal(xsheetRows[10].cells[0].mark, 'inbetween');

  const xsheetCsv = buildXSheetCsv(tracks, 12, 24, [{ frame: 0, text: 'C001' }]);
  assert.ok(xsheetCsv.startsWith('\uFEFF'));
  assert.ok(xsheetCsv.includes('A-Layer'));
  assert.ok(xsheetCsv.includes('A ○'));
  console.log('✓ 3.4 Batch clip move, head/tail clip trim, cel renumber & X-Sheet verified');

  // 8. Phase 3.5: Help Center 4-locale practical workflow section
  const locales: Language[] = ['zh-TW', 'zh-CN', 'en-US', 'ja-JP'];
  const catLabels = new Set<string>();
  for (const lang of locales) {
    const dict = translations[lang];
    const cats = getHelpCategories(dict);
    const wfCat = cats.find((c) => c.id === 'workflow');
    assert.ok(wfCat && wfCat.label.trim().length > 0, `[${lang}] workflow category must exist`);
    catLabels.add(wfCat!.label);

    const wfTopics = getWorkflowHelpTopics(dict);
    assert.equal(wfTopics.length, 5, `[${lang}] workflow category should have 5 topics`);
    for (const topic of wfTopics) {
      assert.equal(topic.category, 'workflow');
      assert.ok(topic.title.trim().length > 0);
      assert.ok(topic.summary.trim().length > 0);
      assert.ok(topic.steps && topic.steps.length === 4);
      assert.ok(topic.keywords.length >= 4);
    }

    const allTopics = getHelpTopics(dict);
    assert.ok(allTopics.some((t) => t.id === 'workflow-cut-pipeline'));
    assert.ok(allTopics.some((t) => t.id === 'workflow-long-animatic'));
    assert.ok(allTopics.some((t) => t.id === 'workflow-print-layers'));
    assert.ok(allTopics.some((t) => t.id === 'workflow-large-canvas-collab'));
    assert.ok(allTopics.some((t) => t.id === 'workflow-storyboard-xsheet'));
  }
  assert.equal(catLabels.size, 4, 'Workflow category label should be distinctly localized across all 4 locales');
  console.log('✓ 3.5 Help Center 4-locale practical workflow section verified');

  console.log('--- ALL v1.5.7 PHASE 3 CHECKS PASSED SUCCESSFULLY! ---');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
