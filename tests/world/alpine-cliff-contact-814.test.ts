import { expect, it } from 'vitest'
import { Matrix4, Vector3 } from 'three/webgpu'
import { buildButtress, CONTACT_STRIDE } from '../../src/world/terrain/alpineCliffs/buttress'
import { bakeContacts } from '../../src/world/terrain/alpineCliffs/contact'
import { buildKnob } from '../../src/world/terrain/alpineCliffs/meadow'
import { AO_LEAST } from '../../src/world/terrain/cavity'
import { generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'
import type { TerrainOutcropping } from '../../src/world/terrain/TerrainOutcroppings'

// A stale instance slot or a coarse ring reading its own ordinal would move
// the snow and lighting boundary when another cliff enters the view. A meadow
// knob (#1033) has a shell of its own, and its ground is read under that one.
it('anchors the granite and snow blend to the same ground on rotated and wrapped cliffs at every LOD', () => {
  const data = generateTerrain(894493, {
    ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE,
    alpineAscent: 1, alpineRelief: 4, alpineRevision: 2, alpineGeomorph: 1,
  })
  const before = terrainChecksum(data)
  const sampler = new HeightSampler(data)
  const sites: TerrainOutcropping[] = [92, data.size / 2 - 1].map((x, i) => ({
    x, y: 310, z: -345, yaw: i ? -1.2 : 0.63, pitch: 0, roll: 0, sx: 41, sy: 72, sz: 17,
    radius: 45, archetype: 0, solid: true, footMinY: 270, footMaxY: 350, topY: 382, skirtBottomY: 256,
  }))
  sites.push({ ...sites[0], x: 260, yaw: 2.1, sx: 14, sy: 9, sz: 10, radius: 16, variant: 1 })
  const shells = [0, 1, 2, 3].map(buildButtress), knobs = [0, 1, 2, 3].map(buildKnob)
  const table = new Float32Array(CONTACT_STRIDE * sites.length * 4).fill(NaN)
  bakeContacts(sampler, sites, shells[0], table, knobs[0])
  expect(terrainChecksum(data)).toBe(before)
  const p = new Vector3()
  let error = 0, minAo = 1, maxAo = 0
  for (const site of sites.reverse()) {
    const transform = new Matrix4().makeRotationY(site.yaw)
      .scale(new Vector3(site.sx, site.sy, site.sz)).setPosition(site.x, site.y, site.z)
    for (const shell of site.variant ? knobs : shells) {
      const position = shell.getAttribute('position'), sample = shell.getAttribute('cliffCavity')
      for (let j = 0; j < position.count; j++) {
        p.fromBufferAttribute(position, j).applyMatrix4(transform)
        const k = 4 * (site.ground!.x + sample.getZ(j))
        const x = p.x - data.size, z = p.z, d = data.cell
        const dx = (sampler.heightAt(x + d, z) - sampler.heightAt(x - d, z)) / (2 * d)
        const dz = (sampler.heightAt(x, z + d) - sampler.heightAt(x, z - d)) / (2 * d)
        error = Math.max(error, Math.abs(table[k] - sampler.heightAt(x, z)),
          Math.abs(table[k + 1] - dx), Math.abs(table[k + 2] - dz))
        minAo = Math.min(minAo, table[k + 3])
        maxAo = Math.max(maxAo, table[k + 3])
      }
    }
  }
  for (const shell of [...shells, ...knobs]) shell.dispose()
  expect(error).toBeLessThan(0.0001)
  expect(minAo).toBeGreaterThanOrEqual(Math.fround(AO_LEAST))
  expect(maxAo).toBeLessThanOrEqual(1)
})
