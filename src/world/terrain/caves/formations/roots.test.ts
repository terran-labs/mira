import { expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { CavernPlacement } from '../cavernShape'
import { buildCavernWondersGeometry, CavernWondersObject, paletteForCavern } from './index'
import { rockSampler } from './surface'
import { dripstoneAt, lightDripstone } from './wash'
import { glowWormField, NO_WATER } from '../glowWorms/plan'

it('keeps a hanging root inside a thin return of the ceiling', () => {
  const rock = {
    positions: new Float32Array([-1, 9, -1, 1, 9, -1, 0, 9, 1, -1, 9.03, -1, 1, 9.03, -1, 0, 9.03, 1]),
    normals: new Float32Array([0, -1, 0, 0, -1, 0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2, 3, 5, 4]),
    skin: new Float32Array(6), volcanic: new Float32Array(6), glow: new Float32Array(6),
    fill: new Float32Array(6), mouth: new Float32Array(6),
    ao: new Float32Array(6).fill(1), occlusion: new Float32Array(6).fill(0.7),
  }
  const hit = rockSampler(rock)(0, 0, 9, false, 1)!
  expect(hit.y + hit.embed).toBeGreaterThan(9)
  expect(hit.y + hit.embed).toBeLessThan(9.03)
})

function hangingPair() {
  const placement = { centreX: 0, centreZ: 0, dirX: 1, dirZ: 0, x: 0, z: 0, y: 0, length: 42, apron: 5 } as CavernPlacement
  const rock = {
    positions: new Float32Array([-3, 9, -3, 0, 12, -3, 3, 10, -3, -3, 9, 3, 0, 12, 3, 3, 10, 3]),
    normals: new Float32Array([1,-1,0, 0,-1,0, -0.67,-1,0, 1,-1,0, 0,-1,0, -0.67,-1,0]),
    indices: new Uint32Array([0, 1, 3, 3, 1, 4, 1, 2, 4, 4, 2, 5]),
    skin: new Float32Array(6), volcanic: new Float32Array(6), glow: new Float32Array(6),
    fill: new Float32Array(6).fill(0.5), mouth: new Float32Array(6).fill(0.4),
    ao: new Float32Array(6).fill(1), occlusion: new Float32Array(6).fill(0.7),
  }
  return {
    placement, rock, palette: paletteForCavern(6, placement),
    speleothems: [{ kind: 'curtain' as const, x: 0, y: 12, z: 0, length: 3, radius: 0.4, light: 1, seed: 5 }],
  }
}

it('carries the colony light onto dry stone and leaves no lit ghost when the stone goes', () => {
  const plan = hangingPair()
  for (let i = 1; i < plan.rock.positions.length; i += 3) plan.rock.positions[i] = 12
  const scene = new THREE.Scene(), caves = new THREE.Group()
  scene.add(caves)
  const mat = new THREE.MeshBasicMaterial()
  const host = new THREE.Mesh(new THREE.BufferGeometry(), mat)
  const group = new CavernWondersObject(plan, mat, 0, 0, true, 1, [], undefined, host)
  const rebuilt = { ...plan.placement }
  expect(dripstoneAt(scene, rebuilt)).toBeUndefined()
  caves.add(group)
  const stone = dripstoneAt(scene, rebuilt)!
  expect(stone).toBe(group.levelMeshes[0])
  const glowAt = glowWormField(new Float32Array([0, 11.4, 1.1]), new Float32Array([0, 1, 0, NO_WATER]))
  const water = 11.25
  const steps = lightDripstone(stone.geometry, rebuilt, glowAt, () => water)
  let step = steps.next()
  while (!step.done) step = steps.next()
  const wash = step.value!
  expect(wash.glow.some(x => x > 0)).toBe(true)
  for (let i = 1; i < wash.positions.length; i += 3) expect(wash.positions[i]).toBeGreaterThan(water)
  caves.remove(group)
  expect(dripstoneAt(scene, rebuilt)).toBeUndefined()
  caves.add(group)
  group.dispose()
  expect(dripstoneAt(scene, rebuilt)).toBeUndefined()
  host.geometry.dispose()
  mat.dispose()
})

it('narrows from the shared saddle without a projecting ledge on either tip', () => {
  const plan = hangingPair()
  // A flat ceiling gives horizontal sections. Follow the actual triangles up
  // from each pole so a change in the number of sides or rings is harmless.
  for (let i = 1; i < plan.rock.positions.length; i += 3) plan.rock.positions[i] = 12
  for (const lod of [0, 1, 2] as const) for (let seed = 0; seed < 251; seed += 11) {
    plan.speleothems[0].seed = seed
    const { positions: p, indices } = buildCavernWondersGeometry(plan, lod)
    const above = Array.from({ length: p.length / 3 }, () => new Set<number>())
    const tips = new Set(above.keys())
    for (let k = 0; k < indices.length; k++) {
      const i = indices[k], j = indices[k % 3 === 2 ? k - 2 : k + 1]
      if (p[3 * j + 1] > p[3 * i + 1]) above[i].add(j)
      if (p[3 * j + 1] <= p[3 * i + 1]) tips.delete(i)
    }
    expect(tips.size).toBe(2)
    for (const tip of tips) {
      let row = above[tip]
      const widths = [0, 0, 0, 0]
      while (row.size) {
        const next = new Set<number>()
        for (const i of row) for (const j of above[i]) next.add(j)
        for (let k = 0; k < widths.length; k++) {
          const a = k * Math.PI / widths.length
          const along = Array.from(row, i => p[3 * i] * Math.cos(a) + p[3 * i + 2] * Math.sin(a))
          const width = Math.max(...along) - Math.min(...along)
          // Allow the depth of one flute, independent of the size of the stone.
          expect(widths[k]).toBeLessThanOrEqual(width * 1.14)
          widths[k] = width
        }
        row = next
      }
    }
  }
})

it('follows a creased vault as its daylight changes and releases only its own geometry', () => {
  const plan = hangingPair()
  const host = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  const release = vi.spyOn(host.material, 'dispose')
  const finds = new THREE.MeshBasicMaterial()
  for (const lod of [0, 1, 2] as const) {
    const group = new CavernWondersObject(plan, finds, 0, 0, true, lod, [], undefined, host)
    const mesh = group.levelMeshes[0]
    expect(mesh.material).toBe(host.material)
    host.userData.caveSunShare = 0.22 + lod * 0.1
    expect(mesh.userData.caveSunShare).toBe(host.userData.caveSunShare)
    const geo = mesh.geometry
    const drop = vi.spyOn(geo, 'dispose')
    const pos = geo.getAttribute('position')
    const skin = geo.getAttribute('cavernData')
    expect(skin.getX(pos.count - 1)).toBe(-1)
    // Every open edge is at the buried rim, including when the hem forks into two tips.
    const edges = new Set<number>()
    const index = geo.index!
    for (let k = 0; k < index.count; k++) {
      const i = index.getX(k), j = index.getX(k % 3 === 2 ? k - 2 : k + 1)
      if (!edges.delete(j * pos.count + i)) edges.add(i * pos.count + j)
    }
    expect(edges.size).toBeGreaterThan(0)
    for (const edge of edges) {
      const i = edge % pos.count, x = pos.getX(i)
      const roof = 12 + Math.min(x, -2 * x / 3)
      expect(pos.getY(i)).toBeGreaterThan(roof)
      expect(skin.getX(i)).toBe(0)
      expect(geo.getAttribute('caveFill').getX(i)).toBeCloseTo(0.5)
    }
    group.dispose()
    expect(drop).toHaveBeenCalledOnce()
    expect(release).not.toHaveBeenCalled()
  }
  finds.dispose()
  host.geometry.dispose()
  host.material.dispose()
})
