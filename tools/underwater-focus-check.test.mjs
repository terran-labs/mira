import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseArgs, selectTargetGrove } from './underwater-focus-check.mjs'

describe('underwater-focus-check (#787)', () => {
  it('defaults to archipelago seed 4 and preserves all CLI flags', () => {
    const def = parseArgs(['.', '/tmp/out'])
    assert.equal(def.planet, 'archipelago')
    assert.equal(def.seed, 4)
    assert.deepEqual(def.backends, ['webgpu', 'webgl'])
    assert.deepEqual(def.levels, [0, 2, 3, 5])
    assert.equal(def.all, true)

    const custom = parseArgs(['./wt', '/tmp/out', '--invariants', '--planet', 'alpine', '--seed', '7', '--backends', 'webgpu'])
    assert.equal(custom.planet, 'alpine')
    assert.equal(custom.seed, 7)
    assert.deepEqual(custom.backends, ['webgpu'])
    assert.equal(custom.invariants, true)
    assert.equal(custom.all, false)

    assert.throws(() => parseArgs(['--invariants']), /usage:/)
    assert.throws(() => parseArgs(['.', '/tmp/out', '--seed', 'nope']), /invalid --seed/)
  })

  it('prefers ocean kelp when present and falls back cleanly to seabed-grass on kelp-free lakes', () => {
    const withKelp = selectTargetGrove([
      { x: 0, z: 0, depth: 8, isKelp: false, openSea: true },
      { x: 1, z: 0, depth: 8, isKelp: false, openSea: true },
      { x: 2, z: 0, depth: 8, isKelp: false, openSea: true },
      { x: 100, z: 0, depth: 8.5, isKelp: true, openSea: true },
      { x: 103, z: 1, depth: 8.5, isKelp: true, openSea: true },
    ])
    assert.equal(withKelp?.targetKind, 'kelp')
    assert.equal(withKelp?.grove.x, 100)

    // Post-#762 Alpine Sierra lake: perched above seaLevel, only seabed-grass flora, no kelp.
    const alpineLake = selectTargetGrove([
      { x: 20, z: 30, depth: 7.2, isKelp: false, openSea: false },
      { x: 22, z: 31, depth: 7.4, isKelp: false, openSea: false },
      { x: 90, z: 90, depth: 6.5, isKelp: false, openSea: false },
    ])
    assert.equal(alpineLake?.targetKind, 'flora')
    assert.equal(alpineLake?.grove.x, 20)
    assert.equal(alpineLake?.plantsWithin14m, 2)

    assert.equal(selectTargetGrove([]), null)
  })
})
