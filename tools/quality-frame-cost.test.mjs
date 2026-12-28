// tools/quality-frame-cost.mjs on a stand-in page: no browser opens and nothing is measured.
// Bug caught (#1482): a setting with a preset row went back to the preset at the first change of level, so the tool
// timed the preset and printed its cost under the setting's name.
// FRAME_COST_UNDER_TEST=<file> runs the same checks on another copy of the tool, which must stand in a tools folder.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { measureSnapshot, formatSingleVersionTable } = await import(process.env.FRAME_COST_UNDER_TEST ? pathToFileURL(process.env.FRAME_COST_UNDER_TEST).href : './quality-frame-cost.mjs')
// The tool serves a build's folder: this checkout's own server code, and an empty client.
const DIR = mkdtempSync(join(tmpdir(), 'frame-cost-test-'))
mkdirSync(join(DIR, 'dist'))
for (const name of ['server', 'shared', 'src', 'package.json', 'tsconfig.json', 'node_modules']) symlinkSync(join(REPO, name), join(DIR, name))
after(() => rmSync(DIR, { recursive: true, force: true }))

/** A game whose levels write a preset over `march`. `drawn` lists the march of every frame. `late` rewrites it as frames draw. */
function stage({ late = false } = {}) {
  const drawn = [], PRESET = [0, 0, 1, 3, 4, 5]
  const known = new Map([['march', { value: 0 }], ['fog', { value: 0 }]])
  const params = { get: (id) => known.get(id), set(id, value) { const p = known.get(id); if (p) p.value = value } }
  const vehicle = (id) => ({ object: { id, visible: true }, teleport() {}, body: { translation: () => ({ x: id, y: 0, z: 0 }), setBodyType() {} } })
  const vec = (x, y, z) => ({ x, y, z, clone: () => vec(x, y, z), set: vec })
  const governor = { level: 0 }
  const game = {
    backend: 'webgpu', lastDraw: 0, remove() {}, systems: [{}, { hour: 3.5, sunDirection: { y: -0.5 } }], scene: { userData: {} },
    renderer: { backend: { device: { features: new Set(), queue: { onSubmittedWorkDone: async () => {} } } } },
    quality: { governor, setAuto() {}, getQualityState: () => ({ name: `Level ${governor.level}` }), setLevel(l) { governor.level = l; params.set('march', PRESET[l]) } },
    frame() { game.lastDraw++; if (late) params.set('march', PRESET[governor.level]); drawn.push([governor.level, params.get('march').value]) },
  }
  const window = {
    miraNet: { isHost: true },
    mira: { game, params, player: vehicle(0), shell: { playing: true }, materialize: { isMaterializing: () => false }, bots: { vehicles: [1, 2, 3, 4].map(vehicle), brainList: [] },
      camera: { setCinematicPose() {} }, terrain: { spawnPoint: () => ({ position: vec(0, 0, 0) }), heightAt: () => 0 } },
  }
  const scope = { window, document: { hidden: false, querySelector: () => null }, requestAnimationFrame: (run) => setImmediate(run) }
  // Through its source, as a real page gets it.
  const evaluate = async (fn, arg) => new Function(...Object.keys(scope), `return (${fn})`)(...Object.values(scope))(arg)
  const page = { on() {}, async goto() {}, evaluate, async waitForFunction(fn, arg) { assert.ok(await evaluate(fn, arg), 'the page never got there') }, context: () => ({ close: async () => {} }) }
  return { drawn, browser: { newPage: async () => page, version: () => '1.2.3' } }
}
const run = (at, params) => measureSnapshot({ dir: DIR, browser: at.browser, backends: ['webgpu'], levels: [2, 3], params })

test('a setting that every level writes over is the one that is timed, at every level', async () => {
  const at = stage(), result = await run(at, { march: 7, fog: 1 })
  assert.equal(at.drawn.length, 240)
  assert.deepEqual([...new Set(at.drawn.map(([level, march]) => `${level}: ${march}`))].sort(), ['2: 7', '3: 7'])
  assert.match(formatSingleVersionTable(result), /Alpine seed 4, 23:00 \(03:30 at the camera, sun 30° below the horizon\), four parked mixed bots, march 7, fog 1\./)
})

test('a setting that does not hold ends the run and is named with both values', async () => {
  await assert.rejects(run(stage({ late: true }), { march: 7 }), /at webgpu level 3 after timing, .*march: asked for 7, found 3/) // High comes first
  await assert.rejects(run(stage(), { look: 2 }), /look: asked for 2, found no such setting/)
})
