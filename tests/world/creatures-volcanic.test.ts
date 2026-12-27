import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { drain } from '../../src/core/sliced'
import type { Game } from '../../src/core/Game'
import { VOLCANIC_CAST } from '../../src/world/creatures/volcanicFauna'
import { basaltTortoise } from '../../src/world/creatures/volcanicFauna/models'
import { planVolcanic } from '../../src/world/creatures/volcanicFauna/plan'
import { newFamilyPose, volcanicPose } from '../../src/world/creatures/volcanicFauna/pose'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'

function world(seed: number) {
  const recipe = PLANETS.find(p => p.id === 'volcanic')!
  const data = sharedTerrain(seed, settingsForRecipe(recipe))
  const sampler = new HeightSampler(data)
  const land = (x: number, z: number) => sampler.heightAt(x, z)
  const liquidHeightAt = (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, 0)
  return { data, sampler, land, liquidHeightAt }
}

function finite(object: object) {
  for (const value of Object.values(object)) {
    if (typeof value === 'number' && !Number.isFinite(value)) throw Error('Nonfinite joint or position')
    if (typeof value === 'object') finite(value)
  }
}

for (const seed of [373048, 1, 4242, 90210]) {
  it('keeps a repeatable herd and its moths on dry, clear ground throughout a circuit on ' + seed, () => {
    const { data, land, liquidHeightAt } = world(seed)
    const plan = planVolcanic(data, land, 0)!
    expect(plan).toBeDefined()
    const copy = planVolcanic(data, land, 0)!
    expect(copy).toEqual(plan)
    const { members, cycle, phase } = plan.groups[0]
    const check = ({ x, y, z }: { x: number; y: number; z: number }, flying: boolean) => {
      const h = land(x, z), water = liquidHeightAt(x, z)
      if (!(h > water && y > water) || (flying && !(y > h))) throw Error('Animal in liquid or moth underground')
      const ix = Math.round((x + data.size / 2) / data.cell), iz = Math.round((z + data.size / 2) / data.cell)
      if (!(data.roadDist[iz * data.resolution + ix] > 10)) throw Error('Animal on road')
      for (const p of data.layout.spawns) if (Math.hypot(p.x - x, p.z - z) < 26) throw Error('Animal on pad')
      for (const b of data.spaceBases ?? []) {
        if (Math.hypot(b.x - x, b.z - z) < Math.max(b.footprintRadius, b.gradeRadius ?? 0)) throw Error('Animal in base')
      }
    }
    for (let i = 0; i < members.length; i++) {
      const frame = newFamilyPose(), other = newFamilyPose()
      let perched = false, airborne = false
      for (const hour of [12, 17.75, 18, 23]) {
        const points = [frame.body, ...frame.moths]
        const previous = points.map(() => new THREE.Vector3())
        for (let k = 0; k <= Math.ceil(cycle * 10); k++) {
          const t = k / 10 - phase
          volcanicPose(plan, i, t, hour, land, frame)
          if (k % 200 === 0) {
            volcanicPose(copy, i, t, hour, land, other)
            expect(other).toEqual(frame)
          }
          finite(frame)
          for (let j = 0; j < points.length; j++) {
            const p = points[j]
            check(p, j > 0)
            // Bound per-frame travel across the leg and takeoff boundaries.
            const last = previous[j]
            if (k && Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z) > (j ? 1 : .25)) throw Error('Motion jumped at ' + t)
            last.set(p.x, p.y, p.z)
          }
          for (const foot of frame.body.feet) check(foot, false)
          if (hour === 12 && frame.moths.every(m => m.wings.spread === 0)) perched = true
          if (hour === 12 && frame.body.moving) {
            if (frame.moths.some(m => !m.wings.spread)) throw Error('A moth missed the departure')
            airborne = true
          }
        }
      }
      expect(perched && airborne).toBe(true)
    }
  })
}

it('stops to watch a passing driver and rejoins the walk without losing ground', () => {
  const { data, land } = world(1)
  const plan = planVolcanic(data, land, 0)!, group = plan.groups[0]
  const stoppedAt = group.members[0].legs[0].start + 6 - group.phase
  const visitor = { stoppedAt, attention: 1, side: .8 }
  const a = newFamilyPose(), b = newFamilyPose()
  volcanicPose(plan, 0, stoppedAt + 1, 12, land, a, visitor)
  volcanicPose(plan, 0, stoppedAt + 2, 12, land, b, visitor)
  expect(a.body).toEqual(b.body)
  for (const foot of a.body.feet) expect(foot.y).toBeCloseTo(land(foot.x, foot.z))
  expect(a.look.pitch).toBeLessThan(0)
  expect(a.look.yaw).toBeGreaterThan(0)
  volcanicPose(plan, 0, stoppedAt + 16, 12, land, a, visitor)
  volcanicPose(plan, 0, stoppedAt + 16, 12, land, b)
  expect(a.body).toEqual(b.body)
})

it('keeps the entire terrain clear when occupied banks are rejected', () => {
  const { data, land } = world(1)
  expect(planVolcanic(data, land, 0, () => false)).toBeUndefined()
})

it('warms on mount, freezes for paused and repeated frames, and releases the scene and registry', () => {
  const ctx = world(373048)
  expect(VOLCANIC_CAST.matches(ctx.data)).toBe(true)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const systems = new Set<{ precompileMeshes(): Iterable<THREE.Mesh> }>()
  const game = { scene, camera, isPaused: false, add: systems.add.bind(systems), remove: systems.delete.bind(systems) }
  const count = wildlifeSourceCount()
  const handle = drain(VOLCANIC_CAST.create({ ...ctx, game: game as unknown as Game }))
  try {
    expect(wildlifeSourceCount()).toBeGreaterThan(count)
    expect([...systems].flatMap(s => Array.from(s.precompileMeshes())).length).toBeGreaterThan(0)
    const start = handle.plan!.groups[0].stops[0]
    camera.position.set(start.x, ctx.land(start.x, start.z) + 1, start.z)
    handle.update(1)
    const before = structuredClone(handle.frames)
    handle.update(1)
    expect(handle.frames).toEqual(before)
    game.isPaused = true
    handle.update(20)
    expect(handle.frames).toEqual(before)
  } finally {
    handle.dispose()
    handle.dispose()
  }
  expect(systems.size).toBe(0)
  expect(scene.children).toHaveLength(0)
  expect(wildlifeSourceCount()).toBe(count)
})

// It once walked off as dark plates with thin glowing joints and turned, six metres away, into a lump of lava.
it('keeps a shell its markings at every distance', () => {
  const shells: THREE.BufferGeometry[] = []
  const batch = { add: (anchor: THREE.Object3D, _: boolean, levels: THREE.BufferGeometry[]) => { if (anchor.name === 'Pillow basalt') shells.push(...levels) } }
  basaltTortoise({ random: () => .5, mobile: false, palette: {}, batch } as unknown as Parameters<typeof basaltTortoise>[0], new THREE.Group())
  expect(shells).toHaveLength(3)
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  const glowing = shells.map(shell => {
    const at = shell.getAttribute('position'), tint = shell.getAttribute('color'), index = shell.index!.array
    let lit = 0, whole = 0
    for (let i = 0; i < index.length; i += 3) {
      a.fromBufferAttribute(at, index[i]); b.fromBufferAttribute(at, index[i + 1]).sub(a); c.fromBufferAttribute(at, index[i + 2]).sub(a)
      const area = b.cross(c).length()
      whole += area
      // The fissures' orange is the only colour with far more red than blue.
      for (let k = 0; k < 3; k++) if (tint.getX(index[i + k]) - tint.getZ(index[i + k]) > .65) lit += area / 3
    }
    return lit / whole
  })
  for (const share of glowing.slice(1)) {
    expect(share).toBeGreaterThan(glowing[0] / 1.5)
    expect(share).toBeLessThan(glowing[0] * 1.5)
  }
})
