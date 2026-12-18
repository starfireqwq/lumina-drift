import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORKFLOW_MAX_GROUPS,
  activeWorkflowGroup,
  addWorkflowGroup,
  addWorkflowPreset,
  defaultWorkflowState,
  moveWorkflowPreset,
  normalizeWorkflowState,
  removeWorkflowGroup,
  removeWorkflowPreset,
  renameWorkflowGroup,
  updateWorkflowPreset,
  type WorkflowPreset,
} from '../src/engine/workflowPresets.ts';

const preset = (id: string, extra: Partial<WorkflowPreset> = {}): WorkflowPreset => ({
  id, name: id, subToolId: 'pencil', brushId: null, color: '#808080', size: 6, opacity: 1, ...extra,
});

test('normalize falls back to one empty group and drops bad entries', () => {
  assert.deepEqual(normalizeWorkflowState(null), defaultWorkflowState());
  const s = normalizeWorkflowState({
    groups: [{ id: 'a', name: '  草稿 ', presets: [preset('p1', { color: '#abcdef' }), { name: 'no tool' }, preset('p1'), { ...preset('p2'), color: 'red', opacity: 3 }] }],
    activeGroupId: 'missing',
  });
  assert.equal(s.activeGroupId, 'a');
  assert.equal(s.groups[0].name, '草稿');
  assert.deepEqual(s.groups[0].presets.map((p) => p.id), ['p1', 'p2']);
  assert.equal(s.groups[0].presets[0].color, '#ABCDEF');
  assert.equal(s.groups[0].presets[1].color, null);
  assert.equal(s.groups[0].presets[1].opacity, 1);
});

test('buttons go into the open group and can be moved, renamed and removed', () => {
  let s = defaultWorkflowState();
  s = addWorkflowGroup(s, 'ink', 'g2');
  assert.equal(s.activeGroupId, 'g2');
  s = addWorkflowPreset(s, preset('a'));
  s = addWorkflowPreset(s, preset('b'));
  assert.equal(s.groups[0].presets.length, 0);
  assert.deepEqual(activeWorkflowGroup(s).presets.map((p) => p.id), ['a', 'b']);
  s = moveWorkflowPreset(s, 'b', -1);
  assert.deepEqual(activeWorkflowGroup(s).presets.map((p) => p.id), ['b', 'a']);
  assert.deepEqual(activeWorkflowGroup(moveWorkflowPreset(s, 'b', -1)).presets.map((p) => p.id), ['b', 'a']);
  s = updateWorkflowPreset(s, 'a', { name: 'Gray pencil', color: '#111111' });
  assert.equal(activeWorkflowGroup(s).presets[1].name, 'Gray pencil');
  s = removeWorkflowPreset(s, 'b');
  assert.deepEqual(activeWorkflowGroup(s).presets.map((p) => p.id), ['a']);
  s = renameWorkflowGroup(s, 'g2', '   ');
  assert.equal(activeWorkflowGroup(s).name, 'ink');
});

test('the last group stays and removing the open group opens its neighbour', () => {
  let s = defaultWorkflowState();
  assert.equal(removeWorkflowGroup(s, s.groups[0].id), s);
  s = addWorkflowGroup(s, 'two', 'g2');
  s = removeWorkflowGroup(s, 'g2');
  assert.equal(s.groups.length, 1);
  assert.equal(s.activeGroupId, 'group-1');
  for (let i = 0; i < 20; i++) s = addWorkflowGroup(s, `g${i}`, `x${i}`);
  assert.equal(s.groups.length, WORKFLOW_MAX_GROUPS);
});
