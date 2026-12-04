// node --test tools/living-docs.test.mjs
// The bug this catches: a standard that agents follow quotes a budget the game no longer uses.
import assert from 'node:assert/strict'
import test from 'node:test'
import { fill, levelsTable, presetsTable, problems } from './living-docs.mjs'

test('the living documents are in step with the code they quote', () => {
  assert.deepEqual(problems(), [])
})

test('the level table is read from the LEVELS literal', () => {
  const level = (name, ratio) => `  { name: '${name}', pixelRatio: ${ratio}, targetFps: 60, shadows: 1, shading: 1, particles: 960, bots: MAX, drawDistance: 1400, detail: 0.75, postTier: 'lite' },`
  const source = `export const LEVELS: readonly LevelBudget[] = [\n${['A', 'B', 'C', 'D', 'E', 'F'].map((n, i) => level(n, 1 + i / 4)).join('\n')}\n]`
  const table = levelsTable(source)
  assert.match(table, /\| 0 A \| 1 \| 60 \| 960 \| 1 \| 1400 \| 0\.75 \| lite \|/)
  assert.match(table, /\| 5 F \| 2\.25 \|/)
  assert.throws(() => levelsTable('export const LEVELS = [\n  { name: \'Only\' },\n]'), /six graphics levels/)
})

test('preset rows name the parameter default plainly', () => {
  const table = presetsTable(`'a.b': [0, 0, 1, D, D, D],`, ['a.b'])
  assert.match(table, /\| `a\.b` \| 0 \| 0 \| 1 \| default \| default \| default \|/)
  assert.throws(() => presetsTable('', ['a.b']), /not found/)
})

test('only the text between markers is replaced', () => {
  const text = 'before\n<!-- generated:x (do not edit) -->\nold\n<!-- /generated:x -->\nafter\n'
  assert.equal(fill(text, { x: () => 'new' }), 'before\n<!-- generated:x (do not edit) -->\nnew\n<!-- /generated:x -->\nafter\n')
  assert.throws(() => fill(text, {}), /No generator/)
})
