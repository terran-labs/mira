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
  const tris = shape.position.length / 9
  const step = Math.max(1, Math.floor(tris / 120))
  for (let t = 0; t < tris; t += step) {
    const i = t * 9
    const lx = (shape.position[i] + shape.position[i + 3] + shape.position[i + 6]) / 3
    const ly = (shape.position[i + 1] + shape.position[i + 4] + shape.position[i + 7]) / 3
    const lz = (shape.position[i + 2] + shape.position[i + 5] + shape.position[i + 8]) / 3
    if (ly < 0.6) continue
    const at = toWorld(p, lx, ly, lz)
    const n = turn(p, shape.normal[i], shape.normal[i + 1], shape.normal[i + 2])
    const ray = new RAPIER.Ray({ x: at.x + n.x * 0.7, y: at.y + n.y * 0.7, z: at.z + n.z * 0.7 }, { x: -n.x, y: -n.y, z: -n.z })
    seen++
    if (world.castRay(ray, 1.5, true, undefined, undefined, undefined, undefined, own)) hit++
  }
  return seen ? hit / seen : 0
}

describe('seabed colliders (issue #145)', () => {
  it('makes spires, arches and tall corals solid from outside, and leaves the way through an arch open', () => {
    // Bugs this catches: driving inside a coral spire or tube stand (#145), a collider that
    // does not sit where its formation is drawn, and an arch whose gap is walled up.
    applyPlanet('archipelago', 17)
    const data = sharedTerrain(17, currentTerrainSettings())
    const world = createWorld(9.81)
    const reef = new BenthicReef(new THREE.Scene(), world, new HeightSampler(data))
    const visitor = world.createRigidBody(RAPIER.RigidBodyDesc.fixed())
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
        const handles = new Set(held.filter(h => h.x === c.x && h.z === c.z).map(h => h.collider.handle))
        if (kind === BENTHIC_KIND.tubeCoral) {
          // Tube stands carry their hulls on a spring hinge when a vehicle approaches.
          visitor.setTranslation({ x: c.x, y: c.y + 5, z: c.z }, true)
          reef.interact(visitor, 1 / 60)
          world.step()
          world.forEachRigidBody(body => {
            if (!body.isKinematic()) return
            const at = body.translation()
            if (Math.hypot(at.x - c.x, at.y - c.y, at.z - c.z) > 0.001) return
            for (let i = 0; i < body.numColliders(); i++) handles.add(body.collider(i).handle)
          })
        }
        const own = (col: RAPIER.Collider): boolean => handles.has(col.handle)
        const where = `kind ${kind} at ${c.x.toFixed(0)},${c.z.toFixed(0)}`
        expect(handles.size, where).toBe(shape.hulls.length)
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
})
