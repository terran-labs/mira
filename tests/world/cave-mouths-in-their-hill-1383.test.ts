/**
 * A cave mouth is an opening in its hill, never a shell standing in front of it (#1383).
 *
 * The bug this catches: a band of rock built round a cave's mouth to dress it. The land caves lost theirs in #705,
 * while the tide grottos, the caves under water and the magma chambers kept it, and on public Glacial a scalloped
 * hoop of ice stood alone on the frozen sea with the hill behind it. The owner's words for such mouths: "pre-stamped
 * igloos". So no rock a cave draws may stand above the hillside that was there before the cave was cut.
 *
 * And the hill's own ground runs round the lip: no cave stone in front of the portal, where the roof first covers the
 * way in. Without that the stone meets the hill in a cut, as if stamped with a cookie cutter.
 */
import type { World } from '@dimforge/rapier3d-compat'
import * as THREE from 'three/webgpu'
import { afterAll, describe, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { applyPlanet } from '../../src/world/planets'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { type CavernPlacement, floorAt, groundBefore, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { type SeaCavernPlacement } from '../../src/world/terrain/caves/seaCaveLayout'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

/** The mesh is drawn on a one metre grid, so on a sharp brow it may cut a corner by this much, metres. */
const GRID_ERROR = 0.4
/** Rock this close to the cave's own floor is the floor, which may lie over a dip in front of the mouth, metres. */
const FLOOR_BAND = 1

/** How far in front of its portal a cave's own stone is still drawn, metres. 0 when the hill runs up to the portal. */
function stoneInFront(data: TerrainData, c: CavernPlacement): number {
  const look = createTerrainMaterial(), rock = createCaveRock(look), clip = new THREE.MeshStandardNodeMaterial(), at = { s: 0, t: 0 }
  const caves = new Caverns(new THREE.Scene(), {} as World, new HeightSampler({ ...data, caverns: [c] }),
    new THREE.PerspectiveCamera(), look, rock, true, false, () => clip)
  let far = 0, stones = 0
  try {
    for (const m of caves.precompileMeshes()) {
      if (!m.name.startsWith('cavern-rock-')) continue
      const p = m.geometry.getAttribute('position')
      for (const i of new Set(m.geometry.getIndex()!.array)) {
        const { s } = toLocal(c, p.getX(i) + c.centreX, p.getZ(i) + c.centreZ, at)
        stones++
        far = Math.max(far, c.through && c.exitPortal !== undefined ? Math.max(c.portal - s, s - c.exitPortal) : c.portal - s)
      }
    }
  } finally { caves.dispose(); rock.dispose(); clip.dispose(); look.dispose() }
  expect(stones).toBeGreaterThan(0)
  return far
}

describe('cave mouths lie in their hill (#1383)', () => {
  afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))
  const seen = { grotto: 0, flooded: 0, magma: 0 }

  for (const id of ['alpine', 'ice', 'archipelago', 'swamp', 'volcanic']) {
    it(id, () => {
      const seed = canonicalSeed(id)
      applyPlanet(id, seed, { fresh: true, resetWorld: true })
      const data = generateTerrain(seed, currentTerrainSettings()), at = { s: 0, t: 0 }
      applyRealHoleOpenings(data)
      const here = new Set<string>()
      for (const [i, c] of (data.caverns ?? []).entries()) {
        // The land caves' mouths belong to the ground's own mesh; real-holes-705 holds those.
        if (c.realHole) continue
        const sea = c as SeaCavernPlacement, kind = sea.coastalGrotto ? 'grotto' : sea.submerged ? 'flooded' : c.magmaPool ? 'magma' : null
        // One of each kind a world is enough for the stone at the lip; the rock itself is looked at in every cave.
        if (kind && !here.has(kind)) { here.add(kind); expect(stoneInFront(data, c), `cave ${i}, stone in front of its portal`).toBeLessThan(0.01) }
        if (kind) seen[kind]++
        const p = buildCavernVolume(data, c, 1).rock.positions
        let proud = 0, where = ''
        for (let v = 0; v < p.length; v += 3) {
          const x = c.centreX + p[v], y = p[v + 1], z = c.centreZ + p[v + 2]
          if (y < floorAt(c, toLocal(c, x, z, at).s) + FLOOR_BAND) continue
          const over = y - groundBefore(c, data.cell, data.size / 2, x, z)
          if (over > proud) { proud = over; where = `${at.s.toFixed(0)} m in, ${at.t.toFixed(0)} m across` }
        }
        expect(proud, `cave ${i} stands out of its hill, ${where}`).toBeLessThan(GRID_ERROR)
      }
    }, 60_000)
  }

  it('looked at every kind of cave that had the band', () => {
    expect(seen.grotto).toBeGreaterThan(0)
    expect(seen.flooded).toBeGreaterThan(0)
    expect(seen.magma).toBeGreaterThan(0)
  })
})
