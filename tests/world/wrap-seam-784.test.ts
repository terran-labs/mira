/**
 * #784: crossing the seam of a wrapping world changes nothing on screen.
 *
 * ProceduralTerrain.keepSeam moves the player and the camera back a whole tile a few metres past
 * an edge. Two things used to show it:
 *  - the ground cover replanted its whole treadmill over about four frames, so the grass and the
 *    ground's shading under it vanished at every crossing;
 *  - the ground's shading patterns read the unwrapped world position, so the rock, soil and snow
 *    breakup under the whole view changed at the moment of the shift and stayed changed. They now
 *    read it plus the seam shift (seamShift.ts), which the crossing moves back by the tile.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { generateTerrain } from '../../src/world/terrain/generate'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as THREE_CORE from 'three'
import { renderGroup } from 'three/tsl'
import { SEAM_SHIFT_LIMIT, carrySeamShift, resetSeamShift, seamShift } from '../../src/world/terrain/seamShift'
import { meadow } from './meadow'

/** Every plant drawn: (x + dx, z, scale). */
function plants(scene: THREE.Scene, dx = 0): number[][] {
  const out: number[][] = []
  for (const mesh of scene.getObjectByName('groundcover')!.children as THREE.Mesh[]) {
    const g = mesh.geometry as THREE.InstancedBufferGeometry
    const o = g.getAttribute('aOrigin'), p = g.getAttribute('aParam')
    for (let k = 0; k < g.instanceCount; k++) out.push([o.getX(k) + dx, o.getZ(k), p.getY(k)])
  }
  return out
}

/**
 * The same plants, each with a partner within 2 mm and the same size. Origins are 32-bit floats: a
 * plant 336 m along carried a tile to -1712 m keeps its place to about 0.1 mm, not exactly.
 */
function expectSamePlants(a: number[][], b: number[][]): void {
  expect(a.length).toBe(b.length)
  const key = (x: number, z: number) => `${Math.round(x * 10)},${Math.round(z * 10)}`
  const grid = new Map<string, number[][]>()
  for (const p of b) { const k = key(p[0], p[1]); const l = grid.get(k); if (l) l.push(p); else grid.set(k, [p]) }
  let unmatched = 0
  for (const p of a) {
    let found = false
    const ix = Math.round(p[0] * 10), iz = Math.round(p[1] * 10)
    for (let dx = -1; dx <= 1 && !found; dx++) for (let dz = -1; dz <= 1 && !found; dz++) {
      for (const q of grid.get(`${ix + dx},${iz + dz}`) ?? []) {
        if (Math.abs(q[0] - p[0]) < 0.002 && Math.abs(q[1] - p[1]) < 0.002 && Math.abs(q[2] - p[2]) < 1e-4) { found = true; break }
      }
    }
    if (!found) unmatched++
  }
  expect(unmatched).toBe(0)
}

describe('the world seam (#784)', () => {
  it('carries the ground cover across a tile without replanting, the same plants and the same coverage under them', () => {
    const settings = defaultTerrainSettings()
    settings.look = 1
    const data = generateTerrain(7, settings)
    const sampler = new HeightSampler(data)
    const size = data.size
    const start = meadow(sampler)
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(start.x, 0, start.z)
    const scene = new THREE.Scene()
    const cover = new GroundCover(scene, sampler, camera)
    cover.setLevel(2)
    cover.update()
    for (let i = 0; i < 2000 && !cover.stats().settled; i++) cover.update()
    expect(cover.stats().settled).toBe(true)
    const before = plants(scene)
    expect(before.length).toBeGreaterThan(500)
    // What the terrain reads from the coverage map under each plant, before the crossing.
    type Inner = { cover: Uint8Array; coverOff: { x: number; z: number } }
    const inner = cover as unknown as Inner
    const texel = (x: number, z: number) => {
      const w = (g: number) => ((g % 176) + 176) % 176
      return inner.cover[w(Math.floor(z / 0.8) + inner.coverOff.z) * 176 + w(Math.floor(x / 0.8) + inner.coverOff.x)]
    }
    const probes = before.slice(0, 400)
    const shadeBefore = probes.map(([x, z]) => texel(x, z))

    // The seam: the camera is moved back a whole tile, and the cover with it (keepSeam).
    camera.position.x -= size
    cover.shiftTile(-size, 0)
    cover.sliceMs = 0 // the smallest replanting budget: any replant would show as unsettled
    cover.update()
    expect(cover.stats().settled).toBe(true)
    // The same plants, a tile along; and the same coverage under each of them.
    expectSamePlants(plants(scene, size), before)
    expect(probes.map(([x, z]) => texel(x - size, z))).toEqual(shadeBefore)

    // And exactly what a cover started there would plant.
    const fresh = new THREE.Scene()
    const freshCamera = new THREE.PerspectiveCamera()
    freshCamera.position.copy(camera.position)
    const other = new GroundCover(fresh, sampler, freshCamera)
    other.setLevel(2)
    other.update()
    expectSamePlants(plants(fresh), plants(scene))
  })

  it('moves the shading patterns back by every tile the camera is carried, and holds the shift within its limit', () => {
    expect(seamShift.groupNode).toBe(renderGroup)
    const size = 2048
    const shift = seamShift.value as THREE_CORE.Vector2
    resetSeamShift()
    // A point seen at x before the crossing is drawn at x - size after it: x + shift must not change.
    const x = 1020
    const before = x + shift.x
    expect(carrySeamShift(-size, 0, size)).toBe(false)
    expect(x - size + shift.x).toBe(before)
    // Back over the same seam: the shift returns, it never grows.
    expect(carrySeamShift(size, 0, size)).toBe(false)
    expect(shift.x).toBe(0)
    // One way, round the world: held within the limit, where 32-bit precision still resolves the finest grain.
    let resets = 0
    for (let i = 0; i < 3 * SEAM_SHIFT_LIMIT; i++) if (carrySeamShift(-size, 0, size)) resets++
    expect(Math.abs(shift.x)).toBeLessThanOrEqual(SEAM_SHIFT_LIMIT * size)
    expect(resets).toBe(2)
    resetSeamShift()
  })

  it('reads every ground shading noise at the shifted position, never the raw world position', () => {
    // The bug: a pattern of `p` (positionWorld) or of another material's `at` changes at every
    // crossing. Only slowNoise's own body reads `at`, and every caller passes it a shifted point.
    const offenders: string[] = []
    for (const file of ['src/world/terrain/material.ts', 'src/world/terrain/lavaBanks.ts', 'src/world/terrain/graniteRock.ts']) {
      const lines = readFileSync(resolve(import.meta.dirname, '../..', file), 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (/const slowNoise = /.test(lines[i - 1] ?? '') || /const slowNoise = /.test(lines[i - 2] ?? '')) return
        if (/(?:mx_noise_float|fastNoise3)\(\s*(?:vec3\(\s*)?(?:p|at)\.(?:mul|x|add)/.test(line)) offenders.push(`${file}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it("reads every pattern of a cave's stone and of its crystals at the shifted position too", () => {
    // The bug: in a cave near the seam the stone's bands, veins, grain and frost, and the ribs of its crystals, all changed
    // at the crossing, while the hill round the mouth held still. A coordinate or a multiple of the raw position is a
    // pattern; distances and light take it whole.
    const offenders: string[] = []
    for (const [file, shifted] of [['rockMaterial.ts', 'const pN = shadeAt(p)'], ['caveFinds.ts', 'const pN = shadeAt(positionWorld)']]) {
      const text = readFileSync(resolve(import.meta.dirname, '../../src/world/terrain/caves', file), 'utf8')
      expect(text).toContain(shifted)
      // Only the material reads the shader's position; the builders above it have points of their own called `p`.
      const from = text.search(/export function (?:createCaveRock|createCaveFindMaterial)\(/)
      text.slice(from, text.indexOf('\n}\n', from)).split('\n').forEach(line => {
        if (/(?<![\w.])(?:p|positionWorld)\.(?:[xyz]\b|mul\()|(?:stoneLook|fastNoise3|mx_noise_float)\((?:p|positionWorld)\b/.test(line)) offenders.push(`${file}: ${line.trim().slice(0, 80)}`)
      })
    }
    expect(offenders).toEqual([])
  })
})
