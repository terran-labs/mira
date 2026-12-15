import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { qualityLevel } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { BenthicReef } from '../../src/world/terrain/BenthicReef'
import { SunkenStructures } from '../../src/world/terrain/SunkenStructureSystem'
import { BENTHIC_KIND, BENTHIC_KIND_COUNT, buildBenthicLayout, type BenthicCollider } from '../../src/world/terrain/benthic'
import { buildReefShape, type SolidMesh } from '../../src/world/terrain/reefShapes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { SUNKEN_KIND, buildSunkenLayout, buildSunkenShape, starshipRearTunnel } from '../../src/world/terrain/sunkenStructures'
import { sharedTerrain } from './sharedTerrain'
import { waterChimneyContact, waterPlantWake } from '../../shared/previewParams'
// Issue 465's preview on, as the beta has it: what these hold is its behaviour.
waterPlantWake.value = 1

beforeAll(initPhysics)

type Held = { collider: RAPIER.Collider }
/** A placed shape: local point (lx, ly, lz) scaled by (girth, scale, girth), turned by yaw. */
interface Placement { x: number; y: number; z: number; scale: number; girth: number; yaw: number }
const toWorld = (p: Placement, lx: number, ly: number, lz: number): { x: number; y: number; z: number } => {
  const c = Math.cos(p.yaw), s = Math.sin(p.yaw), x = lx * p.girth, z = lz * p.girth
  return { x: p.x + x * c + z * s, y: p.y + ly * p.scale, z: p.z - x * s + z * c }
}
const turn = (p: Placement, lx: number, ly: number, lz: number): { x: number; y: number; z: number } => {
  const c = Math.cos(p.yaw), s = Math.sin(p.yaw)
  return { x: lx * c + lz * s, y: ly, z: -lx * s + lz * c }
}

/**
 * Share of the shape's drawn surface above the bed that the physics covers: from 0.7 m
 * outside the centre of each sampled triangle, a ray back along its normal meets a collider
 * within 1.5 m (or starts inside one).
 */
function covered(world: RAPIER.World, shape: SolidMesh, p: Placement, own: (c: RAPIER.Collider) => boolean): number {
  let seen = 0, hit = 0
  // Triangle centres, not corners: a ray at a wrap's exact edge can graze past it.
  const idx = shape.index
  const tris = idx.length / 3
  const step = Math.max(1, Math.floor(tris / 120))
  for (let t = 0; t < tris; t += step) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3
    const lx = (shape.position[a] + shape.position[b] + shape.position[c]) / 3
    const ly = (shape.position[a + 1] + shape.position[b + 1] + shape.position[c + 1]) / 3
    const lz = (shape.position[a + 2] + shape.position[b + 2] + shape.position[c + 2]) / 3
    if (ly < 0.6) continue
    const at = toWorld(p, lx, ly, lz)
    const n = turn(p, shape.normal[a], shape.normal[a + 1], shape.normal[a + 2])
    const ray = new RAPIER.Ray({ x: at.x + n.x * 0.7, y: at.y + n.y * 0.7, z: at.z + n.z * 0.7 }, { x: -n.x, y: -n.y, z: -n.z })
    seen++
    if (world.castRay(ray, 1.5, true, undefined, undefined, undefined, undefined, own)) hit++
  }
  return seen ? hit / seen : 0
}

describe('seabed colliders (issue #145)', () => {
  it('gives the reported Alpine chimney solid walls without capping its mouth (#566)', () => {
    const previous = waterChimneyContact.value
    applyPlanet('alpine', 373048)
    const data = sharedTerrain(373048, currentTerrainSettings())
    const world = createWorld(9.81)
    waterChimneyContact.value = 0
    const reef = new BenthicReef(new THREE.Scene(), world, new HeightSampler(data))
    const near = (p: { x: number; z: number }): boolean => Math.hypot(p.x - 781.9, p.z + 195.8) < 2
    const held = () => (reef as unknown as { colliders: (Held & { x: number; z: number })[] }).colliders.filter(near)
    try {
      expect(held()).toHaveLength(0)
      waterChimneyContact.value = 1
      reef.update()
      world.step()
      const layout = buildBenthicLayout(data, 0, 1)
      const c = layout.colliders.find(item => item.kind === BENTHIC_KIND.hydroChimney && near(item))!
      expect(c).toBeDefined()
      expect(c.scale).toBeLessThan(1)
      const active = held()
      expect(active).toHaveLength(1)
      const own = (col: RAPIER.Collider): boolean => col.handle === active[0].collider.handle
      const shape = buildReefShape(c.kind, layout.shapeSeed, layout.look)
      expect(covered(world, shape, c, own)).toBeGreaterThan(0.95)
      const ray = new RAPIER.Ray(toWorld(c, 0, shape.top + 1, 0), { x: 0, y: -1, z: 0 })
      const hit = world.castRay(ray, (shape.top + 1) * c.scale, true, undefined, undefined, undefined, undefined, own)
      expect(hit).not.toBeNull()
      expect(hit!.timeOfImpact).toBeGreaterThan(1.25 * c.scale)
    } finally {
      reef.dispose()
      world.free()
      waterChimneyContact.value = previous
      applyPlanet('volcanic', 1)
    }
  })

  it('makes spires, arches and tall corals solid from outside, and leaves the way through an arch open', () => {
    // Bugs this catches: driving inside a coral spire or tube stand (#145), a collider that
    // does not sit where its formation is drawn, and an arch whose gap is walled up.
    applyPlanet('archipelago', 17)
    const data = sharedTerrain(17, currentTerrainSettings())
    const world = createWorld(9.81)
    const reef = new BenthicReef(new THREE.Scene(), world, new HeightSampler(data))
    const held = (reef as unknown as { colliders: (Held & { x: number; z: number })[] }).colliders
    world.step()
    const layout = buildBenthicLayout(data, 0, 1)
    expect(held.length).toBeGreaterThanOrEqual(layout.colliders.length)
    expect(held.every(h => h.collider.isValid())).toBe(true)

    const byKind: BenthicCollider[][] = Array.from({ length: BENTHIC_KIND_COUNT }, () => [])
    for (const c of layout.colliders) if (byKind[c.kind].length < 4) byKind[c.kind].push(c)
    for (const kind of [
      BENTHIC_KIND.rockSpire, BENTHIC_KIND.boulderCluster, BENTHIC_KIND.tableCoral, BENTHIC_KIND.tubeCoral,
      BENTHIC_KIND.coralArch, BENTHIC_KIND.brainCoral, BENTHIC_KIND.crystalCluster,
      BENTHIC_KIND.hydroChimney,
    ]) {
      expect(byKind[kind].length, `kind ${kind} has solid instances`).toBeGreaterThan(0)
      const shape = buildReefShape(kind, layout.shapeSeed, layout.look)
      for (const c of byKind[kind]) {
        // Stony corals stand on fixed wraps of their own, like the rock (issue 465).
        const handles = new Set(held.filter(h => h.x === c.x && h.z === c.z).map(h => h.collider.handle))
        const own = (col: RAPIER.Collider): boolean => handles.has(col.handle)
        const where = `kind ${kind} at ${c.x.toFixed(0)},${c.z.toFixed(0)}`
        const expectedCount = waterChimneyContact.value > 0 && shape.chimneyContact ? 1 : shape.hulls.length
        expect(handles.size, where).toBe(expectedCount)
        expect(covered(world, shape, c, own), `${where}: drawn surface the physics covers`).toBeGreaterThan(0.85)
        if (kind === BENTHIC_KIND.coralArch) {
          // Along the way through, at buggy height, from one side of the arch to the other.
          const from = toWorld(c, 0, 2, -7), dir = turn(c, 0, 0, 1)
          expect(world.castRay(new RAPIER.Ray(from, dir), 14 * c.girth, true, undefined, undefined, undefined, undefined, own), `${where}: way through`).toBeNull()
          // The crown overhead and a foot to the side are there to hit.
          const crown = world.castRay(new RAPIER.Ray(toWorld(c, 0, 16, 0), { x: 0, y: -1, z: 0 }), 16 * c.scale, true, undefined, undefined, undefined, undefined, own)
          expect(crown, `${where}: crown`).not.toBeNull()
          expect(16 * c.scale - crown!.timeOfImpact, `${where}: clear height under the crown`).toBeGreaterThan(6.5 * c.scale)
          expect(world.castRay(new RAPIER.Ray(toWorld(c, 0, 1.5, 0), turn(c, 1, 0, 0)), 12 * c.girth, true, undefined, undefined, undefined, undefined, own), `${where}: foot`).not.toBeNull()
        } else {
          // From outside, a ray at the formation's axis stops at its skin, not inside it.
          const top = shape.top * c.scale
          const ray = new RAPIER.Ray({ x: c.x + 20, y: c.y + Math.min(1.2, top * 0.3), z: c.z }, { x: -1, y: 0, z: 0 })
          const hit = world.castRay(ray, 20, true, undefined, undefined, undefined, undefined, own)
          expect(hit, `${where}: exterior hit`).not.toBeNull()
          expect(hit!.timeOfImpact, `${where}: hit from outside`).toBeGreaterThan(8)
          expect(hit!.timeOfImpact, `${where}: hit before the axis`).toBeLessThan(19.8)
        }
      }
    }
    const prevQ = qualityLevel.value
    try {
      qualityLevel.value = 0
      reef.update()
      const patches = (reef as unknown as { patches: { mesh: { count: number }; solidCount: number }[] }).patches
      expect(patches.length).toBeGreaterThan(0)
      expect(patches.every(p => p.mesh.count >= p.solidCount)).toBe(true)
    } finally {
      qualityLevel.value = prevQ
    }
    reef.dispose()
    expect(held.some(h => h.collider.isValid())).toBe(false)
    world.free()
    applyPlanet('volcanic', 1)
  })

  it('streams benthic colliders around the player on demand, prunes distant hulls, wraps seams, and re-syncs chimney toggles (#151, #445)', () => {
    // 1. Archipelago seed 17: 0 colliders at boot vs > 1,000 eager specs.
    applyPlanet('archipelago', 17)
    const data = sharedTerrain(17, currentTerrainSettings())
    const layout = buildBenthicLayout(data, 0, 1)
    expect(layout.colliders.length).toBeGreaterThan(500)
    // Eager mode creates multiple convex hulls per formation (> 1,000 Rapier colliders).
    const eagerHulls = layout.colliders.reduce((sum, c) => sum + buildReefShape(c.kind, layout.shapeSeed, layout.look).hulls.length, 0)
    expect(eagerHulls).toBeGreaterThan(1000)

    const world = createWorld(9.81)
    const reef = new BenthicReef(new THREE.Scene(), world, new HeightSampler(data), undefined, true)
    const getHeld = () => (reef as unknown as { colliders: (Held & { x: number; z: number; wx: number; wz: number })[] }).colliders
    try {
      expect(getHeld()).toHaveLength(0)
      expect(world.colliders.len()).toBe(0)

      // 2. Sync near a coralArch and a rockSpire: exact colliders stream in, total live colliders stay < 250.
      const arch = layout.colliders.find(c => c.kind === BENTHIC_KIND.coralArch)!
      const spire = layout.colliders.find(c => c.kind === BENTHIC_KIND.rockSpire)!
      expect(arch).toBeDefined()
      expect(spire).toBeDefined()

      reef.syncColliders(arch.x, arch.z)
      world.step()
      const archLive = getHeld()
      expect(archLive.length).toBeGreaterThan(0)
      expect(archLive.length).toBeLessThan(250)
      const archShape = buildReefShape(BENTHIC_KIND.coralArch, layout.shapeSeed, layout.look)
      const archHeld = archLive.filter(h => h.x === arch.x && h.z === arch.z)
      expect(archHeld).toHaveLength(archShape.hulls.length)
      const archOwn = (col: RAPIER.Collider) => archHeld.some(h => h.collider.handle === col.handle)
      expect(covered(world, archShape, arch, archOwn)).toBeGreaterThan(0.85)
      // Open way through the coral arch remains clear.
      expect(world.castRay(new RAPIER.Ray(toWorld(arch, 0, 2, -7), turn(arch, 0, 0, 1)), 14 * arch.girth, true, undefined, undefined, undefined, undefined, archOwn)).toBeNull()

      // Move > 200 m away: old arch colliders are pruned and invalidated.
      reef.syncColliders(arch.x + 260, arch.z)
      expect(archHeld.every(h => !h.collider.isValid())).toBe(true)

      // Sync near rockSpire: solid exterior coverage > 0.85 and bounded total count.
      reef.syncColliders(spire.x, spire.z)
      world.step()
      const spireLive = getHeld()
      expect(spireLive.length).toBeGreaterThan(0)
      expect(spireLive.length).toBeLessThan(250)
      const spireShape = buildReefShape(BENTHIC_KIND.rockSpire, layout.shapeSeed, layout.look)
      const spireHeld = spireLive.filter(h => h.x === spire.x && h.z === spire.z)
      expect(spireHeld).toHaveLength(spireShape.hulls.length)
      const spireOwn = (col: RAPIER.Collider) => spireHeld.some(h => h.collider.handle === col.handle)
      expect(covered(world, spireShape, spire, spireOwn)).toBeGreaterThan(0.85)

      // 3. Toroidal seam wrap: pick a formation within 90 m of the -halfSize X edge and approach from +halfSize.
      const half = data.size * 0.5
      const seamCol = layout.colliders.find(c => c.x < -half + 90) ?? layout.colliders.find(c => c.x > half - 90)!
      expect(seamCol).toBeDefined()
      const pxAcross = seamCol.x < 0 ? half - 10 : -half + 10
      reef.syncColliders(pxAcross, seamCol.z)
      const seamHeld = getHeld().filter(h => h.x === seamCol.x && h.z === seamCol.z)
      expect(seamHeld.length).toBeGreaterThan(0)
      const expectedWx = seamCol.x < 0 ? seamCol.x + data.size : seamCol.x - data.size
      expect(seamHeld[0].wx).toBeCloseTo(expectedWx, 5)
      expect(seamHeld[0].collider.translation().x).toBeCloseTo(expectedWx, 3)

      // 4. dispose() removes every active streamed collider cleanly.
      const beforeDispose = [...getHeld()]
      expect(beforeDispose.length).toBeGreaterThan(0)
      reef.dispose()
      expect(beforeDispose.every(h => !h.collider.isValid())).toBe(true)
      expect(world.colliders.len()).toBe(0)
    } finally {
      if (world.colliders.len() > 0) reef.dispose()
      world.free()
    }

    // 5. waterChimneyContact toggle 0 -> 1 in update() immediately re-materializes the streamed Alpine chimney shell.
    const prevChimney = waterChimneyContact.value
    applyPlanet('alpine', 373048)
    const alpineData = sharedTerrain(373048, currentTerrainSettings())
    const alpineWorld = createWorld(9.81)
    waterChimneyContact.value = 0
    const alpineReef = new BenthicReef(new THREE.Scene(), alpineWorld, new HeightSampler(alpineData), undefined, true)
    const nearChimney = (p: { x: number; z: number }): boolean => Math.hypot(p.x - 781.9, p.z + 195.8) < 2
    const heldAlpine = () => (alpineReef as unknown as { colliders: (Held & { x: number; z: number })[] }).colliders.filter(nearChimney)
    try {
      expect(alpineWorld.colliders.len()).toBe(0)
      alpineReef.syncColliders(781.9, -195.8)
      expect(heldAlpine()).toHaveLength(0)

      waterChimneyContact.value = 1
      alpineReef.update()
      alpineWorld.step()
      const alpineLayout = buildBenthicLayout(alpineData, 0, 1)
      const c = alpineLayout.colliders.find(item => item.kind === BENTHIC_KIND.hydroChimney && nearChimney(item))!
      const active = heldAlpine()
      expect(active).toHaveLength(1)
      const own = (col: RAPIER.Collider): boolean => col.handle === active[0].collider.handle
      const shape = buildReefShape(c.kind, alpineLayout.shapeSeed, alpineLayout.look)
      expect(covered(alpineWorld, shape, c, own)).toBeGreaterThan(0.95)
      const ray = new RAPIER.Ray(toWorld(c, 0, shape.top + 1, 0), { x: 0, y: -1, z: 0 })
      const hit = alpineWorld.castRay(ray, (shape.top + 1) * c.scale, true, undefined, undefined, undefined, undefined, own)
      expect(hit).not.toBeNull()
      expect(hit!.timeOfImpact).toBeGreaterThan(1.25 * c.scale)
    } finally {
      alpineReef.dispose()
      expect(alpineWorld.colliders.len()).toBe(0)
      alpineWorld.free()
      waterChimneyContact.value = prevChimney
      applyPlanet('volcanic', 1)
    }
  })

  it('makes every sunken structure solid where it is drawn, and leaves the starship tunnel, alien gate and nave open', () => {
    // Bugs this catches: a wreck with no collision, colliders left behind when the world
    // changes, and a drive-through design that cannot be driven through.
    for (const [planet, seed] of [['archipelago', 17], ['swamp', 9], ['alpine', 4]] as const) {
      applyPlanet(planet, seed)
      const data = sharedTerrain(seed, currentTerrainSettings())
      const world = createWorld(9.81)
      const system = new SunkenStructures(new THREE.Scene(), world, new HeightSampler(data))
      const placed = (system as unknown as { placed: { colliders: Held[] }[] }).placed
      world.step()
      const sites = buildSunkenLayout(data, 0)
      expect(placed.length).toBe(sites.length)
      expect(system.sites().map(s => [s.x, s.z])).toEqual(sites.map(s => [s.x, s.z]))
      sites.forEach((site, i) => {
        const shape = buildSunkenShape(site)
        const p: Placement = { x: site.x, y: site.y, z: site.z, scale: site.scale, girth: site.scale, yaw: Math.atan2(site.dirX, site.dirZ) }
        const handles = new Set(placed[i].colliders.map(h => h.collider.handle))
        const own = (col: RAPIER.Collider): boolean => handles.has(col.handle)
        const where = `${planet} site ${i} kind ${site.kind}`
        expect(handles.size, where).toBeGreaterThan(4)
        expect(covered(world, shape, p, own), `${where}: drawn surface the physics covers`).toBeGreaterThan(0.85)
        if (
          site.kind === SUNKEN_KIND.ringGate
          || site.kind === SUNKEN_KIND.ribs
          || site.kind === SUNKEN_KIND.sunkenTemple
          || site.kind === SUNKEN_KIND.hydroObservatory
          || site.kind === SUNKEN_KIND.sporeSpire
        ) {
          const reach = site.kind === SUNKEN_KIND.ribs
            ? 19
            : site.kind === SUNKEN_KIND.sunkenTemple
              ? 14
              : site.kind === SUNKEN_KIND.hydroObservatory || site.kind === SUNKEN_KIND.sporeSpire
                ? 11
                : 8
          const ray = new RAPIER.Ray(toWorld(p, 0, 1.6, -reach), turn(p, 0, 0, 1))
          expect(world.castRay(ray, 2 * reach * site.scale, true, undefined, undefined, undefined, undefined, own), `${where}: way through`).toBeNull()
        } else if (site.kind === SUNKEN_KIND.starship) {
          const t = starshipRearTunnel(site)
          const start = {
            x: t.center[0] - t.along[0] * 11,
            y: t.center[1] - t.along[1] * 11,
            z: t.center[2] - t.along[2] * 11,
          }
          const ray = new RAPIER.Ray(toWorld(p, start.x, start.y, start.z), turn(p, t.along[0], t.along[1], t.along[2]))
          expect(world.castRay(ray, 22 * site.scale, true, undefined, undefined, undefined, undefined, own), `${where}: rear tunnel through`).toBeNull()
        }
      })
      system.dispose()
      expect(placed.some(site => site.colliders.some(h => h.collider.isValid()))).toBe(false)
      world.free()
    }
    applyPlanet('volcanic', 1)
  })

  it('streams sunken structure colliders around the player on demand and prunes distant wrecks cleanly (#151, #445)', () => {
    applyPlanet('archipelago', 4)
    const data = sharedTerrain(4, currentTerrainSettings())
    const sites = buildSunkenLayout(data, 0)
    const eagerHulls = sites.reduce((sum, site) => sum + buildSunkenShape(site).hulls.length, 0)
    expect(eagerHulls).toBeGreaterThan(100)

    const starshipIdx = sites.findIndex(s => s.kind === SUNKEN_KIND.starship)
    expect(starshipIdx).toBeGreaterThanOrEqual(0)
    const wreck = sites[starshipIdx]

    const world = createWorld(9.81)
    const system = new SunkenStructures(new THREE.Scene(), world, new HeightSampler(data), undefined, true)
    const placed = (system as unknown as { placed: { colliders: Held[] }[] }).placed
    try {
      // 1. Zero eager colliders at boot vs > 100 in eager mode.
      expect(world.colliders.len()).toBe(0)
      expect(placed.every(p => p.colliders.length === 0)).toBe(true)

      // 2. Sync at the starship wreck: exact hull colliders stream in, exterior coverage > 0.85, rear tunnel open.
      system.syncColliders(wreck.x, wreck.z)
      world.step()
      const wreckCols = [...placed[starshipIdx].colliders]
      const shape = buildSunkenShape(wreck)
      expect(wreckCols).toHaveLength(shape.hulls.length)
      expect(world.colliders.len()).toBeGreaterThanOrEqual(shape.hulls.length)
      const handles = new Set(wreckCols.map(h => h.collider.handle))
      const own = (col: RAPIER.Collider): boolean => handles.has(col.handle)
      const p: Placement = {
        x: wreck.x, y: wreck.y, z: wreck.z, scale: wreck.scale, girth: wreck.scale,
        yaw: Math.atan2(wreck.dirX, wreck.dirZ),
      }
      expect(covered(world, shape, p, own)).toBeGreaterThan(0.85)
      const t = starshipRearTunnel(wreck)
      const start = {
        x: t.center[0] - t.along[0] * 11,
        y: t.center[1] - t.along[1] * 11,
        z: t.center[2] - t.along[2] * 11,
      }
      const ray = new RAPIER.Ray(toWorld(p, start.x, start.y, start.z), turn(p, t.along[0], t.along[1], t.along[2]))
      expect(world.castRay(ray, 22 * wreck.scale, true, undefined, undefined, undefined, undefined, own)).toBeNull()

      // 3. Move > 320 m away from every site (or > 320 m from this starship): starship colliders prune cleanly.
      system.syncColliders(wreck.x + 350, wreck.z)
      expect(placed[starshipIdx].colliders).toHaveLength(0)
      expect(wreckCols.every(h => !h.collider.isValid())).toBe(true)

      // 4. Re-enter and dispose: zero leaked Rapier handles.
      system.syncColliders(wreck.x, wreck.z)
      expect(placed[starshipIdx].colliders.length).toBeGreaterThan(0)
      const active = placed.flatMap(entry => entry.colliders)
      system.dispose()
      expect(active.every(h => !h.collider.isValid())).toBe(true)
      expect(world.colliders.len()).toBe(0)
    } finally {
      if (world.colliders.len() > 0) system.dispose()
      world.free()
      applyPlanet('volcanic', 1)
    }
  })
})
