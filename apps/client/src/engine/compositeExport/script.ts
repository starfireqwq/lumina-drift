/**
 * The script that builds the compositions: the plan's description inlined as data, and a small
 * builder written for the compositing app's own scripting engine (ECMAScript 3: no let, no arrows,
 * no JSON object). It is run from the app's script menu, next to the unpacked footage.
 */
import type { CompositeDoc } from './plan';

/** JSON with every non-ASCII character escaped, so the script reads the same in any file encoding */
export function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

const BUILDER = String.raw`
(function () {
  var D = __DATA__;
  var T = __TEXT__;
  if (typeof app === 'undefined' || !app.project) { alert(T.noProject); return; }
  var here = File($.fileName).parent;
  function fileOf(rel) { return new File(here.fsName + '/' + rel); }
  for (var m = 0; m < D.footage.length; m++) {
    if (D.footage[m].kind !== 'audio' && !fileOf(D.footage[m].path).exists) { alert(T.missing + '\n' + D.footage[m].path); return; }
  }
  app.beginUndoGroup(T.undo);
  var proj = app.project;
  // Blend modes match Lumina only with gamma (not linear) blending in 8 or 16 bits: set it on a new
  // project, warn on one that already has work in it
  var warn = '';
  try {
    var ws = String(proj.workingSpace || '');
    var linear = proj.linearBlending === true || proj.linearizeWorkingSpace === true || proj.bitsPerChannel === 32;
    if (linear && proj.numItems === 0) {
      proj.linearBlending = false;
      try { proj.linearizeWorkingSpace = false; } catch (e3) {}
      if (proj.bitsPerChannel === 32) proj.bitsPerChannel = 16;
      linear = proj.linearBlending === true || proj.linearizeWorkingSpace === true || proj.bitsPerChannel === 32;
    }
    if (linear || (ws && ws !== 'None' && ws.indexOf('sRGB') < 0)) warn = T.settingsWarn;
  } catch (e4) {}
  var root = proj.items.addFolder(D.name);
  var binMain = root;
  var binPre = proj.items.addFolder(T.precomps); binPre.parentFolder = root;
  var binFoot = proj.items.addFolder(T.footage); binFoot.parentFolder = root;
  var fps = D.fps;
  function sec(f) { return f / fps; }
  function hexColor(h) {
    var v = parseInt(String(h).replace('#', ''), 16);
    if (isNaN(v)) v = 0xffffff;
    return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
  }

  var items = {};
  for (var i = 0; i < D.footage.length; i++) {
    var f = D.footage[i];
    var file = fileOf(f.path);
    if (!file.exists) continue;
    var io = new ImportOptions(file);
    if (f.kind === 'sequence') { io.sequence = true; io.forceAlphabetical = true; }
    var item = proj.importFile(io);
    item.parentFolder = binFoot;
    if (f.kind !== 'audio') {
      try { item.mainSource.alphaMode = AlphaMode.STRAIGHT; } catch (e1) {}
      if (f.kind === 'sequence') { try { item.mainSource.conformFrameRate = fps; } catch (e2) {} }
    }
    items[f.id] = item;
  }

  var comps = {};
  for (var c = 0; c < D.comps.length; c++) {
    var cd = D.comps[c];
    var comp = proj.items.addComp(cd.name, cd.width, cd.height, 1, Math.max(sec(cd.frames), 1 / fps), fps);
    comp.parentFolder = cd.bin === 'main' ? binMain : binPre;
    comp.bgColor = hexColor(D.bgColor);
    comps[cd.id] = comp;
  }

  function setKeys(prop, times, values) {
    if (times.length === 1) prop.setValue(values[0]);
    else prop.setValuesAtTimes(times, values);
  }
  function applyTransform(layer, keys) {
    var tr = layer.property('ADBE Transform Group');
    tr.property('ADBE Anchor Point').setValue([0, 0]);
    var times = [], pos = [], scl = [], rot = [], op = [];
    for (var k = 0; k < keys.length; k++) {
      times.push(sec(keys[k].frame));
      pos.push([keys[k].px, keys[k].py]);
      scl.push([keys[k].sx, keys[k].sy]);
      rot.push(keys[k].rot);
      op.push(keys[k].opacity);
    }
    setKeys(tr.property('ADBE Position'), times, pos);
    setKeys(tr.property('ADBE Scale'), times, scl);
    setKeys(tr.property('ADBE Rotate Z'), times, rot);
    return op;
  }
  function applyRemap(layer, remap) {
    // Turning time remapping on adds two keys of its own. Removing every key turns it off again
    // (later key edits then fail), so ours are set first and only then the leftovers go.
    layer.timeRemapEnabled = true;
    var p = layer.property('ADBE Time Remapping');
    var ours = [];
    for (var q = 0; q < remap.length; q++) {
      p.setValueAtTime(sec(remap[q][0]), sec(remap[q][1]));
      ours.push(sec(remap[q][0]));
    }
    for (var r = p.numKeys; r >= 1 && p.numKeys > 1; r--) {
      var kt = p.keyTime(r), mine = false;
      for (var o = 0; o < ours.length; o++) { if (Math.abs(ours[o] - kt) < 0.5 / fps) { mine = true; break; } }
      if (!mine) p.removeKey(r);
    }
    for (var h = 1; h <= p.numKeys; h++) {
      p.setInterpolationTypeAtKey(h, KeyframeInterpolationType.HOLD, KeyframeInterpolationType.HOLD);
    }
  }
  function matte(comp, layer, below) {
    if (!below) return;
    if (typeof layer.setTrackMatte === 'function') {
      var wasEnabled = below.enabled;
      layer.setTrackMatte(below, TrackMatteType.ALPHA);
      below.enabled = wasEnabled;
    } else {
      var copy = below.duplicate();
      copy.moveBefore(layer);
      layer.trackMatteType = TrackMatteType.ALPHA;
    }
  }

  for (var c2 = 0; c2 < D.comps.length; c2++) {
    var cd2 = D.comps[c2];
    var comp2 = comps[cd2.id];
    var made = [];
    // Bottom first: each new layer lands on top
    for (var j = cd2.layers.length - 1; j >= 0; j--) {
      var L = cd2.layers[j];
      var layer;
      if (L.solid) {
        layer = comp2.layers.addSolid(hexColor(L.solid), L.name, comp2.width, comp2.height, 1, comp2.duration);
      } else {
        var src = L.comp ? comps[L.comp] : items[L.footage];
        if (!src) { made.unshift(null); continue; }
        layer = comp2.layers.add(src);
      }
      layer.name = L.name;
      layer.startTime = sec(L.start);
      if (L.remap) applyRemap(layer, L.remap);
      layer.inPoint = sec(L.inFrame);
      layer.outPoint = sec(L.outFrame);
      var opacityKeys = null;
      if (L.transform && L.transform.length) opacityKeys = applyTransform(layer, L.transform);
      var opProp = layer.property('ADBE Transform Group').property('ADBE Opacity');
      if (opacityKeys && opacityKeys.length > 1) {
        var ot = [], ov = [];
        for (var o = 0; o < L.transform.length; o++) { ot.push(sec(L.transform[o].frame)); ov.push(opacityKeys[o] * L.opacity / 100); }
        opProp.setValuesAtTimes(ot, ov);
      } else {
        opProp.setValue(L.opacity * (opacityKeys ? opacityKeys[0] : 100) / 100);
      }
      try { layer.blendingMode = BlendingMode[L.blend] || BlendingMode.NORMAL; } catch (e3) {}
      if (L.audio) {
        var db = L.audio.volume > 0 ? 20 * Math.log(L.audio.volume) / Math.LN10 : -96;
        try { layer.property('ADBE Audio Group').property('ADBE Audio Levels').setValue([db, db]); } catch (e4) {}
        if (L.audio.muted) layer.audioEnabled = false;
      }
      if (!L.enabled) layer.enabled = false;
      made.unshift(layer);
    }
    for (var j2 = 0; j2 < cd2.layers.length; j2++) {
      if (!cd2.layers[j2].clipToBelow || !made[j2]) continue;
      for (var k = j2 + 1; k < cd2.layers.length; k++) {
        if (cd2.layers[k].clipToBelow) continue;
        if (made[k]) matte(comp2, made[j2], made[k]);
        break;
      }
    }
    for (var mk = 0; mk < cd2.markers.length; mk++) {
      comp2.markerProperty.setValueAtTime(sec(cd2.markers[mk].frame), new MarkerValue(cd2.markers[mk].text));
    }
  }
  app.endUndoGroup();
  for (var op2 = 0; op2 < D.open.length; op2++) { if (comps[D.open[op2]]) comps[D.open[op2]].openInViewer(); }
  alert(warn ? T.done + '\n\n' + warn : T.done);
})();
`;

export interface CompositeScriptText {
  noProject: string;
  missing: string;
  undo: string;
  precomps: string;
  footage: string;
  done: string;
  /** Shown when the project blends colours differently from Lumina */
  settingsWarn: string;
}

/** The whole script file (ASCII only) */
export function buildCompositeScript(doc: CompositeDoc, text: CompositeScriptText): string {
  const header = `// Lumina Drift ${doc.format} v${doc.version}: run from the compositing app's script menu, next to the footage folder\n`;
  return header + BUILDER.replace('__DATA__', () => asciiJson(doc)).replace('__TEXT__', () => asciiJson(text));
}
