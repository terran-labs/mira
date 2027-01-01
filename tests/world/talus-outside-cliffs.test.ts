import { LONG_SWEEPS, sweepName } from '../longSweeps'
import { afterAll, beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { nearestImage } from '../../shared/wrap'
import { createWorld, initPhysics } from '../../src/core/physics'
import { qualityProfile } from '../../src/core/quality'
import { ARCH_FOOTPRINT_RADIUS } from '../../src/world/arch/archClearing'
import type { ArchSite } from '../../src/world/arch/contract'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { DEFAULT_OUTCROP_RECIPES, plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { MAX_PIECES, planBands } from '../../src/world/terrain/alpineCliffs/bands'
import { buildButtress } from '../../src/world/terrain/alpineCliffs/buttress'
import { buildKnob } from '../../src/world/terrain/alpineCliffs/meadow'
import { outsideCliffs, plantTalus, talusCore } from '../../src/world/terrain/graniteBoulders/talus'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { outsideArchClearing, TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)
afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

// #821: some talus fans were planted inside a neighbouring cliff (5 of 113 fans' stones on these
// seeds, 60 buried colliders). The fix filters after planting, so it must never move a stone.
// Since #1033 a meadow outcrop is a knob with its own shell and its own scree: talus is planted
// below walls only, and both kinds of stone stay out of the rock of both kinds of outcrop.
// What a player would hit if this failed: a boulder half swallowed by a cliff or a knob, with a
// collider buried in the rock; a stone drawn that a vehicle drives through; or a collider with no
// stone drawn, which is an invisible wall on open ground. The collider count is there for the
// last of those: every stone collider must belong to a stone that is drawn, and no more.

interface Drawer { stats: { boulders: number; cobbles: number } }

/** Brute-force parity against the cliff shell, independent of the grid in outsideCliffs. */
function insideAny(p: THREE.Vector3, walls: readonly THREE.Matrix4[], shell: THREE.BufferGeometry, reach: number, size: number) {
  const pos = shell.getAttribute('position'), index = shell.index!
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3()
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), h = new THREE.Vector3(), s = new THREE.Vector3(), q = new THREE.Vector3()
  const dirs = [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0.3, 1, 0.2).normalize(), new THREE.Vector3(-0.25, 1, -0.3).normalize()]
  for (const m of walls) {
    const wx = nearestImage(m.elements[12], p.x, size), wz = nearestImage(m.elements[14], p.z, size)
    const at = new THREE.Vector3(wx, m.elements[13], wz)
    if (p.distanceTo(at) > reach * m.getMaxScaleOnAxis()) continue
    const placed = m.clone().setPosition(at), inv = placed.clone().invert()
    const o = p.clone().applyMatrix4(inv)
    let odd = 0
    for (const dir of dirs) {
      const d = dir.clone().transformDirection(inv)
      let n = 0
      for (let i = 0; i < index.count; i += 3) {
        A.fromBufferAttribute(pos, index.getX(i)); B.fromBufferAttribute(pos, index.getX(i + 1)); C.fromBufferAttribute(pos, index.getX(i + 2))
        e1.subVectors(B, A); e2.subVectors(C, A); h.crossVectors(d, e2)
        const det = e1.dot(h); if (Math.abs(det) < 1e-12) continue
        s.subVectors(o, A); const u = s.dot(h) / det; if (u < 0 || u > 1) continue
        q.crossVectors(s, e1); const v = d.dot(q) / det; if (v < 0 || u + v > 1) continue
        if (e2.dot(q) / det > 0) n++
      }
      if (n % 2) odd++
    }
    if (odd >= 2) return true
  }
  return false
}

// Two seeds block a beta; three more run with the long sweeps (#1103).
for (const [run, seeds] of [[true, [894493, 373048]], [LONG_SWEEPS, [4, 7, 12345]]] as [boolean, number[]][]) it.runIf(run).each(seeds)(sweepName(seeds.length === 3, 'plants no talus inside a cliff and moves none on seed %i'), seed => {
  const previous = qualityProfile.value
  params.set(qualityProfile.def.id, 2)
  applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
  const data = generateTerrain(seed, currentTerrainSettings())
  const sampler = new HeightSampler(data)
  const cliffs = new TerrainOutcroppings(new THREE.Scene(), createWorld(9.81), sampler, new THREE.PerspectiveCamera(), DEFAULT_OUTCROP_RECIPES, false)
  try {
    const { standing: items, planned } = planBands(sampler, plantAlpineOutcroppings(data, sampler))
    const wallItems = items.filter(it => !it.variant), knobItems = items.filter(it => it.variant)
    const shell = buildButtress(0), knobShell = buildKnob(0)
    const t0 = performance.now()
    // From the whole plan, cliffs left out by #1169 included: planted from the standing ones alone, new
    // boulders appeared on open ground at the foot of cliffs that had none, where someone may be parked.
    const raw = plantTalus(data, sampler, planned)
    const t1 = performance.now()
    outsideCliffs(outsideCliffs(raw, wallItems, shell, data.size), knobItems, knobShell, data.size)
    const t2 = performance.now()
    const kept = cliffs.talusStones

    // Filter, never re-plant: survivors are the planted stones, in order, with identical poses.
    let at = 0
    for (const stone of kept) {
      while (at < raw.length && (raw[at].x !== stone.x || raw[at].z !== stone.z)) at++
      expect(at, 'a kept stone was not planted there').toBeLessThan(raw.length)
      expect(stone).toEqual(raw[at++])
    }

    // No kept stone's core inside any cliff or knob, by brute force, and no knob's scree either.
    const reachOf = (g: THREE.BufferGeometry) => {
      const pos = g.getAttribute('position')
      let reach = 0
      for (let i = 0; i < pos.count; i++) reach = Math.max(reach, Math.hypot(pos.getX(i), pos.getY(i), pos.getZ(i)))
      return reach
    }
    const placed = (list: typeof items) => list.map(it => new THREE.Matrix4().compose(new THREE.Vector3(it.x, it.y, it.z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(it.pitch, it.yaw, it.roll, 'YXZ')), new THREE.Vector3(it.sx, it.sy, it.sz)))
    const walls = placed(wallItems), knobs = placed(knobItems)
    const wallReach = reachOf(shell), knobReach = reachOf(knobShell)
    const scree = cliffs.knobStones
    for (const stone of [...kept, ...scree]) {
      if (!stone.solid) continue
      const c = talusCore(stone), p = new THREE.Vector3(c.x, c.y, c.z)
      expect(insideAny(p, walls, shell, wallReach, data.size), `solid stone inside a cliff at ${c.x}, ${c.z}`).toBe(false)
      expect(insideAny(p, knobs, knobShell, knobReach, data.size), `solid stone inside a knob at ${c.x}, ${c.z}`).toBe(false)
    }

    // Drawn, collided and listed for bots: the same stones.
    const internal = cliffs as unknown as { solidSpecs: { item: object }[]; talus?: Drawer; knobScree?: Drawer }
    const solid = kept.filter(s => s.solid), screeSolid = scree.filter(s => s.solid)
    const stoneSpecs = internal.solidSpecs.filter(spec => 'kind' in spec.item)
    expect(stoneSpecs.length).toBe(solid.length + screeSolid.length)
    for (const spec of stoneSpecs) expect([...kept, ...scree] as readonly object[]).toContain(spec.item)
    const obstacles = cliffs.obstacles()
    for (const s of [...solid, ...screeSolid]) expect(obstacles.some(o => o.x === s.x && o.z === s.z && o.radius === s.radius)).toBe(true)
    const keptAt = new Set(kept.map(s => `${s.x},${s.z}`))
    const dropped = raw.filter(s => !keptAt.has(`${s.x},${s.z}`))
    for (const s of dropped) if (s.solid) expect(obstacles.some(o => o.x === s.x && o.z === s.z && o.radius === s.radius)).toBe(false)
    const drawnBy = (d?: Drawer) => d ? d.stats.boulders + d.stats.cobbles : 0
    expect(drawnBy(internal.talus)).toBe(kept.length + cliffs.mouthStones.length)
    expect(drawnBy(internal.knobScree)).toBe(scree.length)

    console.log(`Talus seed ${seed}: planted ${raw.length}, kept ${kept.length}, dropped ${dropped.length} (${dropped.filter(s => s.solid).length} solid), knob scree ${scree.length} (${screeSolid.length} solid); plant ${(t1 - t0).toFixed(1)} ms, filter ${(t2 - t1).toFixed(1)} ms`)
  } finally {
    params.set(qualityProfile.def.id, previous)
  }
}, 120_000)

// In a world of the first Alpine revision the lone rocks became knobs (#1033), which take no boulders from
// the walls' supply. Only 24 outcrops get any, so a turn given up there went to a later cliff. What a player
// would hit: a pile of boulders where they had parked on open ground, after the update (#1169). With the
// turns given up, seed 349433 grew 30 solid ones and 4242 grew 10; the other four seeds tried grew none.
it.each([349433, 4242])('gives a first-revision world no boulder it did not have, seed %i', seed => {
  applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
  const data = generateTerrain(seed, { ...currentTerrainSettings(), alpineRevision: 1 })
  const sampler = new HeightSampler(data)
  const anchors = plantAlpineOutcroppings(data, sampler)
  const before = new Set(plantTalus(data, sampler, anchors.slice(0, MAX_PIECES)).map(s => JSON.stringify(s)))
  const { planned } = planBands(sampler, anchors)
  expect(planned.some(it => it.variant), 'a world with lone rocks').toBe(true)
  for (const stone of plantTalus(data, sampler, planned)) expect(before.has(JSON.stringify(stone)), `new boulder at ${stone.x}, ${stone.z}`).toBe(true)
}, 60_000)

// The world arch clears its ground of cliffs (#993), and the stones below a cliff fell from it. With the cliff gone
// they lay beside the arch in a heap on an open slope, for a driver to run into.
it('leaves nothing of the loose rock below a cliff the world arch took', () => {
  const previous = qualityProfile.value
  params.set(qualityProfile.def.id, 2)
  try {
    applyPlanet('alpine', 894493, { nameSeed: 1, fresh: true })
    const data = sharedTerrain(894493, currentTerrainSettings()), sampler = new HeightSampler(data)
    const { standing, planned } = planBands(sampler, plantAlpineOutcroppings(data, sampler))
    const place = (s: { x: number; z: number }) => `${s.x},${s.z}`
    const stones = (worldArch?: ArchSite) => new Set(new TerrainOutcroppings(new THREE.Scene(), createWorld(9.81),
      new HeightSampler({ ...data, worldArch }), new THREE.PerspectiveCamera(), DEFAULT_OUTCROP_RECIPES, false).talusStones.map(place))
    const before = stones()
    // Each cliff's own stones are what the plan has with it and not without it.
    const upTo = (n: number) => plantTalus(data, sampler, planned.slice(0, n))
    const at = planned.findIndex((it, i) => standing.some(s => place(s) === place(it)) && upTo(i + 1).slice(upTo(i).length).some(s => before.has(place(s))))
    const cliff = planned[at], own = upTo(at + 1).slice(upTo(at).length)
    // An arch behind it, across the slope: its ground takes the cliff and comes nowhere near the stones.
    const down = new THREE.Vector2(own[0].x - cliff.x, own[0].z - cliff.z).normalize()
    const off = ARCH_FOOTPRINT_RADIUS + Math.max(cliff.radius, Math.max(cliff.sx, cliff.sz) * 0.56) / 2
    const site: ArchSite = { pose: { p: [cliff.x - down.x * off, cliff.y, cliff.z - down.y * off], n: [-down.y, 0, down.x], up: [0, 1, 0] }, groundY: cliff.y, wet: false }
    expect(outsideArchClearing([cliff], site, data.size)).toEqual([])
    const after = stones(site)
    expect(own.filter(s => after.has(place(s)))).toEqual([])
    expect(after.size, 'the other cliffs keep theirs').toBeGreaterThan(0)
  } finally {
    params.set(qualityProfile.def.id, previous)
  }
}, 120_000)
