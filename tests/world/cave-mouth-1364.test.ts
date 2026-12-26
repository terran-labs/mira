import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { World } from '@dimforge/rapier3d-compat'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { generateTerrain } from '../../src/world/terrain/generate'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'

it('closes the Desert brow and keeps cave light off the shared terrain edge', () => {
  const data = generateTerrain(645987, settingsForRecipe(planetById('desert')!))
  sealSeam(data)
  const c = data.caverns!.find(v => Math.hypot(v.x - 617.8, v.z + 458.5) < 6)!
  data.caverns = [c]
  const skin = applyRealHoleOpenings(data)!.skins.get(0)!
  const look = createTerrainMaterial(), rock = createCaveRock(look)
  const clip = new THREE.MeshStandardNodeMaterial()
  const caves = new Caverns(new THREE.Scene(), {} as World, new HeightSampler(data),
    new THREE.PerspectiveCamera(), look, rock, true, false, () => clip)
  try {
    const meshes = [...caves.precompileMeshes()]
    const geometry = (name: string) => meshes.find(m => m.name.startsWith(name))!.geometry
    const ground = geometry('cavern-ground-')
    const idx = ground.getIndex()!
    const count = ground.getAttribute('position').count
    // Every edge produced by the cut must also belong to a triangle facing
    // the opening, with the opposite winding and identical vertex indices.
    const edges = new Set<number>()
    for (let i = 0; i < idx.count; i += 3) {
      const a = idx.getX(i), b = idx.getX(i + 1), d = idx.getX(i + 2)
      edges.add(a * count + b); edges.add(b * count + d); edges.add(d * count + a)
    }
    expect(skin.rimEdges.length).toBeGreaterThan(0)
    for (let i = 0; i < skin.rimEdges.length; i += 2) {
      const a = skin.rimEdges[i], b = skin.rimEdges[i + 1]
      expect(edges.has(a * count + b) && edges.has(b * count + a)).toBe(true)
    }

    const inner = geometry('cavern-rock-'), outer = geometry('cavern-outer-rock-')
    const key = (geo: THREE.BufferGeometry, i: number) => {
      const p = geo.getAttribute('position')
      return [p.getX(i), p.getY(i), p.getZ(i)].join(',')
    }
    const rim = new Map<string, number>()
    for (const i of outer.getIndex()!.array) rim.set(key(outer, i), i)
    const frame = outer.getAttribute('insetFrame'), normal = inner.getAttribute('normal')
    let shared = 0, brightest = 0
    const p = inner.getAttribute('position')
    for (const i of new Set(inner.getIndex()!.array)) {
      const s = (p.getX(i) + c.centreX - c.x) * c.dirX + (p.getZ(i) + c.centreZ - c.z) * c.dirZ
      expect(s).toBeGreaterThanOrEqual(c.portal)
      const fill = inner.getAttribute('caveFill').getX(i)
      brightest = Math.max(brightest, fill)
      const j = rim.get(key(inner, i))
      if (j === undefined) continue
      shared++
      expect([normal.getX(i), normal.getY(i), normal.getZ(i)]).toEqual([frame.getX(j), frame.getY(j), frame.getZ(j)])
      // The inset packs shade in 255ths above its one-bit atlas share.
      expect(Math.abs(inner.getAttribute('cavernData').getY(i) - frame.getW(j) / 510)).toBeLessThan(1 / 255)
      expect(fill).toBe(0)
      expect(inner.getAttribute('caveMouth').getX(i)).toBe(0)
    }
    expect(shared).toBeGreaterThan(0)
    expect(brightest).toBeGreaterThan(0)
  } finally {
    caves.dispose()
    clip.dispose()
    rock.dispose()
    look.dispose()
  }
})
