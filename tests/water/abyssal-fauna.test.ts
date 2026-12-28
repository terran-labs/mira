/**
 * Deep-sea fauna (src/world/water/AbyssalFauna.ts). What must stay true for a player:
 * creatures live only in water deep enough to hold them (never on a beach, in lava or on a dry
 * world), they are the same creatures on both sides of the world's seam, a beam or a wake
 * lights them and a hull never passes through one, and the batches are built once and freed.
 * Depths and reaches come from the module's own constants, so retuning moves these with it.
 */
import { expect, it } from 'vitest'
import { drain } from '../../src/core/sliced'
import type { TerrainData } from '../../src/world/terrain/generate'
import { chartPassages } from '../../src/world/water/seaPassages'
import type { WhaleSharkPlan } from '../../src/world/water/whaleSharks/plan'
import {
  AbyssalField, FAUNA_REACH, JELLY_BODY, JELLY_CAPACITY, LENS_CLEAR, JELLY_MIN_DEPTH, MANTA_CAPACITY, MANTA_MIN_DEPTH,
  layoutCell, stimulusResponse, waterDepthAt, type FaunaStimulus, type FaunaWater,
} from '../../src/world/water/AbyssalFauna'

const SIZE = 880, CELL = 44
const sea = (bed: (x: number, z: number) => number, kind: 'water' | 'lava' = 'water'): FaunaWater => ({
  heightAt: bed,
  liquidKindAt: (x, z) => (bed(x, z) < 0 ? kind : null),
  liquidHeightAt: (x, z) => (bed(x, z) < 0 ? 0 : -Infinity),
  liquidLevelAt: (x, z) => (bed(x, z) < 0 ? 0 : -Infinity),
})
const deep = sea(() => -30)
/** A trench down the middle of the tile, shelving up to beaches and dry land either side. */
const trench = sea((x) => Math.min(6, -34 + Math.abs(x) * 0.12))
const everyCell = (water: FaunaWater) => {
  const jellies = [], mantas = []
  for (let j = 0; j < SIZE / CELL; j++) for (let i = 0; i < SIZE / CELL; i++) {
    const c = layoutCell(water, -SIZE / 2 + i * CELL, -SIZE / 2 + j * CELL, CELL, j * 1000 + i)
    jellies.push(...c.jellies); mantas.push(...c.mantas)
  }
  return { jellies, mantas }
}
const still: FaunaStimulus = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, fx: 0, fy: 0, fz: -1, beam: 0, radius: 2.2 }
const out = { flare: 0, x: 0, y: 0, z: 0 }

it('lives only where the water is deep enough, under the surface and off the bed', () => {
  const { jellies, mantas } = everyCell(trench)
  expect(jellies.length).toBeGreaterThan(20)
  expect(mantas.length).toBeGreaterThan(0)
  for (const j of jellies) {
    expect(waterDepthAt(trench, j.x, j.z)).toBeGreaterThanOrEqual(JELLY_MIN_DEPTH - 1)
    expect(j.y + j.sway + j.scale).toBeLessThan(0)
    expect(j.y - j.sway).toBeGreaterThan(trench.heightAt(j.x, j.z))
  }
  for (const m of mantas) {
    // Its whole circuit, not only its centre.
    for (let k = 0; k < 40; k++) {
      const t = k / 40 * Math.PI * 2, ex = Math.cos(t) * m.a, ez = Math.sin(t) * m.b
      const x = m.cx + ex * Math.cos(m.turn) - ez * Math.sin(m.turn), z = m.cz + ex * Math.sin(m.turn) + ez * Math.cos(m.turn)
      expect(waterDepthAt(trench, x, z)).toBeGreaterThanOrEqual(MANTA_MIN_DEPTH - 4)
      expect(m.y - m.heave).toBeGreaterThan(trench.heightAt(x, z))
    }
    expect(m.y + m.heave).toBeLessThan(0)
  }
  // The same world lays out the same creatures.
  expect(everyCell(trench)).toEqual({ jellies, mantas })
})

it('leaves beaches, lava seas and dry worlds empty', () => {
  for (const water of [sea(() => -3), sea(() => -30, 'lava'), sea(() => 5)]) {
    const { jellies, mantas } = everyCell(water)
    expect(jellies).toHaveLength(0)
    expect(mantas).toHaveLength(0)
    const field = new AbyssalField(water, SIZE)
    field.step(0.016, { x: 0, y: -2, z: 0 }, [], 1)
    expect(field.jellyCount + field.mantaCount).toBe(0)
  }
})

it('shows more of the population as the share rises, none at zero, within the batches', () => {
  const eye = { x: 0, y: -12, z: 0 }, counts = [0, 0.3, 1].map((share) => {
    const field = new AbyssalField(deep, SIZE)
    field.step(0.016, eye, [], share)
    return field.jellyCount + field.mantaCount
  })
  expect(counts[0]).toBe(0)
  expect(counts[1]).toBeGreaterThan(0)
  expect(counts[2]).toBeGreaterThan(counts[1])
  const field = new AbyssalField(deep, SIZE)
  field.step(0.016, eye, [], 1)
  expect(field.jellyCount).toBeLessThanOrEqual(JELLY_CAPACITY)
  expect(field.mantaCount).toBeLessThanOrEqual(MANTA_CAPACITY)
  for (let i = 0; i < field.jellyCount; i++) {
    const d = Math.hypot(field.jellyAt[i * 4] - eye.x, field.jellyAt[i * 4 + 1] - eye.y, field.jellyAt[i * 4 + 2] - eye.z)
    expect(d).toBeLessThan(FAUNA_REACH)
    for (const buffer of [field.jellyAt, field.jellyPose, field.jellyTint]) for (let k = 0; k < 4; k++) expect(Number.isFinite(buffer[i * 4 + k])).toBe(true)
  }
})

it('is the same population on both sides of the world seam', () => {
  // The same place named from either side of the seam: every creature a whole tile apart.
  const a = new AbyssalField(deep, SIZE), b = new AbyssalField(deep, SIZE)
  a.step(0.5, { x: SIZE / 2 - 1, y: -12, z: 30 }, [], 1)
  b.step(0.5, { x: -SIZE / 2 - 1, y: -12, z: 30 }, [], 1)
  expect(a.jellyCount).toBeGreaterThan(0)
  expect(b.jellyCount).toBe(a.jellyCount)
  expect(b.mantaCount).toBe(a.mantaCount)
  let beyond = 0
  for (let i = 0; i < a.jellyCount; i++) {
    expect(a.jellyAt[i * 4] - b.jellyAt[i * 4]).toBeCloseTo(SIZE, 3)
    expect(a.jellyAt[i * 4 + 1]).toBeCloseTo(b.jellyAt[i * 4 + 1], 4)
    expect(a.jellyAt[i * 4 + 2]).toBeCloseTo(b.jellyAt[i * 4 + 2], 3)
    if (a.jellyAt[i * 4] > SIZE / 2) beyond++
  }
  for (let i = 0; i < a.mantaCount; i++) expect(a.mantaAt[i * 4] - b.mantaAt[i * 4]).toBeCloseTo(SIZE, 3)
  // And the view runs on past the seam: creatures are drawn on its far side.
  expect(beyond).toBeGreaterThan(0)
  expect(beyond).toBeLessThan(a.jellyCount)
})

it('flares in a headlight beam at night and at a passing wake, and not otherwise', () => {
  const flare = (s: Partial<FaunaStimulus>, x = 0, y = 0, z = -15) => stimulusResponse(x, y, z, 1, { ...still, ...s }, out).flare
  // Lit and pointed at it; lit and pointed away; pointed at it by day; too far ahead.
  expect(flare({ beam: 1 })).toBeGreaterThan(0.4)
  expect(flare({ beam: 1, fz: 1 })).toBe(0)
  expect(flare({ beam: 0 })).toBe(0)
  expect(flare({ beam: 1 }, 0, 0, -400)).toBe(0)
  // Nearer the beam's axis is brighter than out at its edge.
  expect(flare({ beam: 1 })).toBeGreaterThan(flare({ beam: 1 }, 5, 0, -15))
  // A fast pass close by; the same pass at a distance; a vehicle sitting still beside it.
  expect(flare({ vx: 12 }, -6, 0, -3)).toBeGreaterThan(0.3)
  expect(flare({ vx: 12 }, -6, 0, -60)).toBe(0)
  expect(flare({}, 0, 0, -8)).toBe(0)
})

it('lights up as a beam sweeps over, fades after, and never sits inside a hull', () => {
  const field = new AbyssalField(deep, SIZE), eye = { x: 0, y: -12, z: 0 }
  field.step(0, eye, [], 1)
  const x = field.jellyAt[0], y = field.jellyAt[1], z = field.jellyAt[2], scale = field.jellyAt[3]
  // A lit vehicle 14 m off, facing the first jelly.
  const d = 14, lamp: FaunaStimulus = { ...still, x: x + d, y, z, fx: -1, fy: 0, fz: 0, beam: 1 }
  for (let i = 0; i < 30; i++) field.step(0.016, eye, [lamp], 1)
  const lit = field.jellyPose[3]
  expect(lit).toBeGreaterThan(0.3)
  for (let i = 0; i < 20; i++) field.step(0.1, eye, [], 1)
  expect(field.jellyPose[3]).toBeLessThan(lit * 0.5)
  // Now it drives straight through where the jelly floats, at speed.
  const hull: FaunaStimulus = { ...still, x: x + 20, y, z, vx: -20, fx: -1, fy: 0, fz: 0 }
  let nearest = Infinity
  for (let i = 0; i < 120; i++) {
    hull.x += hull.vx * 0.016
    field.step(0.016, eye, [hull], 1)
    // Its body: the bell and its arms, a ball under the crown it is drawn from.
    nearest = Math.min(nearest, Math.hypot(field.jellyAt[0] - hull.x, field.jellyAt[1] - scale * JELLY_BODY.drop - hull.y, field.jellyAt[2] - hull.z))
    // Pushed aside it stays in the water.
    expect(field.jellyAt[1]).toBeLessThan(0)
    expect(field.jellyAt[1]).toBeGreaterThan(deep.heightAt(0, 0))
  }
  expect(nearest).toBeGreaterThanOrEqual(hull.radius + scale)
  // Left alone, it drifts back to where it was heading.
  for (let i = 0; i < 300; i++) field.step(0.1, eye, [], 1)
  const calm = new AbyssalField(deep, SIZE)
  calm.time = field.time
  calm.step(0, eye, [], 1)
  expect(Math.hypot(field.jellyAt[0] - calm.jellyAt[0], field.jellyAt[1] - calm.jellyAt[1], field.jellyAt[2] - calm.jellyAt[2])).toBeLessThan(0.1)
})

it('builds two batches once, kept in the scene, and frees them on disposal', async () => {
  const T = await import('three/webgpu')
  const { AbyssalFauna, waterAbyssalFauna } = await import('../../src/world/water/AbyssalFauna')
  const { params } = await import('../../shared/params')
  const { qualityLevel } = await import('../../src/core/quality')
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  let regenerate = () => {}, unsubscribed = false
  const fauna = new AbyssalFauna(scene, { ...deep, size: SIZE, wrapSize: SIZE, onRegenerate: (fn) => { regenerate = fn; return () => { unsubscribed = true } } }, camera)
  const level = qualityLevel.value
  try {
    // Present with nothing to draw before any dive, so their pipelines compile at load.
    expect(fauna.meshes).toHaveLength(2)
    for (const mesh of fauna.meshes) {
      expect(scene.children).toContain(mesh)
      expect(mesh.visible).toBe(true)
      expect(mesh.geometry.instanceCount).toBe(0)
      expect((mesh.material as { curved?: boolean }).curved).toBe(true)
    }
    params.set('gfx.quality', 3)
    camera.position.set(0, -12, 0)
    const buffers = fauna.meshes.map((mesh) => mesh.geometry.getAttribute('faunaAt').array)
    fauna.update(0.016, [])
    expect(fauna.jellies.geometry.instanceCount).toBeGreaterThan(0)
    expect(fauna.jellies.geometry.instanceCount).toBeLessThanOrEqual(JELLY_CAPACITY)
    // The camera floats to where a jelly is: it drifts aside, so none fills the view.
    camera.position.set(fauna.field.jellyAt[0], fauna.field.jellyAt[1], fauna.field.jellyAt[2])
    for (let i = 0; i < 60; i++) fauna.update(0.016, [])
    expect(fauna.field.jellyCount).toBeGreaterThan(0)
    for (let i = 0; i < fauna.field.jellyCount; i++) {
      const at = fauna.field.jellyAt
      expect(Math.hypot(at[i * 4] - camera.position.x, at[i * 4 + 1] - at[i * 4 + 3] * JELLY_BODY.drop - camera.position.y, at[i * 4 + 2] - camera.position.z)).toBeGreaterThan(LENS_CLEAR)
    }
    // A new world: nothing is drawn from the old layout, and nothing is reallocated.
    regenerate()
    expect(fauna.field.jellyCount).toBe(0)
    fauna.update(0.016, [])
    expect(fauna.meshes.map((mesh) => mesh.geometry.getAttribute('faunaAt').array)).toEqual(buffers)
    // Turned off by the player, and at the Minimal level.
    params.set('water.abyssalFauna', 0)
    fauna.update(0.016, [])
    expect(fauna.jellies.geometry.instanceCount + fauna.mantas.geometry.instanceCount).toBe(0)
    params.set('water.abyssalFauna', waterAbyssalFauna.def.default)
    params.set('gfx.quality', 0)
    fauna.update(0.016, [])
    expect(fauna.jellies.geometry.instanceCount + fauna.mantas.geometry.instanceCount).toBe(0)
    let freed = 0
    for (const mesh of fauna.meshes) { mesh.geometry.addEventListener('dispose', () => freed++); mesh.material.addEventListener('dispose', () => freed++) }
    fauna.dispose()
    expect(freed).toBe(4)
    expect(unsubscribed).toBe(true)
    for (const mesh of fauna.meshes) expect(scene.children).not.toContain(mesh)
  } finally {
    params.set('gfx.quality', level)
    params.set('water.abyssalFauna', waterAbyssalFauna.def.default)
  }
})

it('swims on through a brush stroke, still lit, and leaves only water that became too shallow (#1508)', async () => {
  const T = await import('three/webgpu')
  const { AbyssalFauna } = await import('../../src/world/water/AbyssalFauna')
  const { params } = await import('../../shared/params')
  const { qualityLevel } = await import('../../src/core/quality')
  let bed = (_x: number, _z: number) => -30, data = {} as TerrainData, version = 1, tell = () => {}
  /** The big swimmers' routes, which come some time after the ground: the others keep out of their depth. */
  const chart = () => drain(chartPassages(data, { size: SIZE, sea: 0, families: [], watch: { x: 300, z: 0, radius: 60 } } as unknown as WhaleSharkPlan))
  const water = {
    ...sea((x, z) => bed(x, z)), get data() { return data }, size: SIZE, wrapSize: SIZE, mapColourKey: () => `${version}:0:1`,
    regeneratedByReshape: () => true, onRegenerate: (run: () => void) => { tell = run; return () => {} },
  }
  const level = qualityLevel.value, camera = new T.PerspectiveCamera(), places = (f: AbyssalField) => Array.from({ length: (SIZE / CELL) ** 2 }, (_, k) => {
    const { jellies, mantas } = f.cellAt(k % (SIZE / CELL), Math.floor(k / (SIZE / CELL)))
    return [...jellies.map(j => [j.x, j.y, j.z]), ...mantas.map(m => [m.cx, m.y, m.cz, m.a])]
  })
  const without = places(new AbyssalField(water, SIZE))
  chart()
  const fauna = new AbyssalFauna(new T.Scene(), water, camera), { field } = fauna, homes = places(new AbyssalField(water, SIZE))
  expect(homes, 'the big swimmers have some of them make room').not.toEqual(without)
  try {
    params.set('gfx.quality', 3)
    camera.position.set(0, -12, 0)
    fauna.update(0.016, [])
    const [x, y, z] = field.jellyAt, lamp: FaunaStimulus = { ...still, x: x + 14, y, z, fx: -1, fy: 0, fz: 0, beam: 1 }
    for (let i = 0; i < 30; i++) fauna.update(0.016, [lamp])
    const drawn = () => [fauna.jellies.geometry.instanceCount, field.mantaCount], before = drawn(), lit = field.jellyPose[3], at = [...field.jellyAt.slice(0, 3)]
    expect(lit).toBeGreaterThan(0.3)
    // Two strokes somewhere else. The map follows the ground a few frames later, and the chart after that.
    for (let frame = 0; frame < 40; frame++) {
      if (frame % 20 === 0) { data = {} as TerrainData; tell() }
      if (frame % 20 === 6) version++
      if (frame % 20 === 12) chart()
      fauna.update(0.016, [lamp])
      expect(drawn(), `frame ${frame}`).toEqual(before)
      expect(field.jellyPose[3], `frame ${frame}`).toBeGreaterThan(lit * 0.9)
      for (let k = 0; k < 3; k++) expect(Math.abs(field.jellyAt[k] - at[k]), `frame ${frame}`).toBeLessThan(0.5)
      expect(places(field), `where they all live, frame ${frame}`).toEqual(homes)
    }
    // A bank raised under the lit one: its swarm is gone, and everybody is where somebody who comes now sees them.
    bed = (a, b) => Math.hypot(a - x, b - z) < 20 ? -2 : -30
    data = {} as TerrainData; tell(); version++; chart()
    fauna.update(0.016, [lamp])
    expect(drawn()[0]).toBeLessThan(before[0])
    expect(drawn()[0]).toBeGreaterThan(0)
    expect(places(field)).toEqual(places(new AbyssalField(water, SIZE)))
  } finally {
    fauna.dispose()
    params.set('gfx.quality', level)
  }
})

it('surveys the whole world for Search without changing what is drawn, and forgets it with the world', () => {
  const field = new AbyssalField(deep, SIZE), eye = { x: 0, y: -12, z: 0 }
  field.step(0.016, eye, [], 1)
  const drawn = [field.jellyCount, field.mantaCount]
  let steps = 0
  while (!field.survey(7)) if (++steps > 10_000) throw new Error('the survey never ends')
  expect([field.jellyCount, field.mantaCount]).toEqual(drawn)
  const count = (share: number) => { const n = { manta: 0, jelly: 0 }; field.visitHomes(share, (kind, x, y, z) => { expect(Number.isFinite(x + y + z)).toBe(true); n[kind]++ }); return n }
  // One jellyfish stands for its swarm, so there are at most as many finds as animals.
  let mantas = 0, jellies = 0
  for (let j = 0; j < SIZE / CELL; j++) for (let i = 0; i < SIZE / CELL; i++) { const c = field.cellAt(i, j); mantas += c.mantas.length; jellies += c.jellies.length }
  expect(mantas).toBeGreaterThan(0)
  expect(count(2).manta, 'found where they are drawn').toBe(mantas)
  expect(count(2).jelly).toBeGreaterThan(0); expect(count(2).jelly).toBeLessThanOrEqual(jellies)
  expect(count(0)).toEqual({ manta: 0, jelly: 0 })
  field.clear()
  expect(count(2)).toEqual({ manta: 0, jelly: 0 })
})
