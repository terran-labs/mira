import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel } from '../../src/world/seaLevel'
import { BenthicReef } from '../../src/world/terrain/BenthicReef'
import { BENTHIC_STRIDE, STONY_REEF_KINDS, benthicSoft, benthicSolid, buildBenthicLayout } from '../../src/world/terrain/benthic'
import { buildReefShape } from '../../src/world/terrain/reefShapes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { seaWake } from '../../src/world/terrain/seaWake'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { scenerySpringPhysics } from '../../shared/previewParams'
import { plantChainContact } from '../../src/world/terrain/plantChain'
import { sharedTerrain } from './sharedTerrain'
import { waterPlantWake } from '../../shared/previewParams'
// Issue 465's preview on, as the beta has it: what these hold is its behaviour.
waterPlantWake.value = 1

/**
 * Issue 465: stony corals are rock, soft reef growth flexes in its shader and only drags gently.
 * Each case names the bug a player would meet.
 */
type Patch = { mesh: THREE.InstancedMesh }
type Soft = { mesh: THREE.InstancedMesh; slot: number; x: number; y: number; z: number; height: number }
type Held = { collider: RAPIER.Collider; x: number; z: number }
interface Inside { patches: Patch[]; soft: Soft[][]; colliders: Held[] }

let world: RAPIER.World
let reef: BenthicReef
let inside: Inside
const springWas = scenerySpringPhysics.value
const chainWas = plantChainContact.value

beforeAll(async () => {
  await initPhysics()
  scenerySpringPhysics.value = 1
  // The soft reef as it was before its jointed springs (issue 710, world.plantChain off): a drag
  // and a shader bend. With them on, tests/world/plant-chain.test.ts holds the soft reef.
  plantChainContact.value = 0
  applyPlanet('archipelago', 17)
  const data = sharedTerrain(17, currentTerrainSettings())
  world = createWorld(9.81)
  reef = new BenthicReef(new THREE.Scene(), world, new HeightSampler(data))
  inside = reef as unknown as Inside
})
afterAll(() => {
  reef.dispose()
  world.free()
  seaWake.clear()
  scenerySpringPhysics.value = springWas
  plantChainContact.value = chainWas
  applyPlanet('volcanic', 1)
})

const kinematicBodies = (): number => {
  let n = 0
  world.forEachRigidBody(b => { if (b.isKinematic()) n++ })
  return n
}
const matrices = (): Float32Array[] => inside.patches.map(p => (p.mesh.instanceMatrix.array as Float32Array).slice())
const firstDrawnSoft = (): Soft => {
  for (const list of inside.soft) for (const f of list) if (f.slot < f.mesh.count) return f
  throw new Error('no soft reef form drawn')
}
const car = (x: number, y: number, z: number): RAPIER.RigidBody => {
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z).setGravityScale(0))
  world.createCollider(RAPIER.ColliderDesc.cuboid(1, 0.5, 2), body)
  return body
}

describe('reef flora (issue 465)', () => {
  it('makes every stony coral a fixed obstacle at any size, wrapped as drawn', () => {
    // Bugs this catches: a small stone table or dome driven through, or rocked on a spring.
    const data = sharedTerrain(17, currentTerrainSettings())
    const layout = buildBenthicLayout(data, 0, 1)
    const stony = new Set(STONY_REEF_KINDS)
    let seen = 0
    for (let i = 0; i < layout.instances.length; i += BENTHIC_STRIDE) {
      const kind = layout.instances[i + 5], scale = layout.instances[i + 3]
      if (!stony.has(kind)) continue
      seen++
      expect(benthicSolid(kind, scale), `stony kind ${kind} at scale ${scale}`).toBe(true)
      const x = layout.instances[i], z = layout.instances[i + 2]
      const wraps = inside.colliders.filter(h => Math.fround(h.x) === x && Math.fround(h.z) === z)
      expect(wraps.length, `stony kind ${kind} wraps`).toBe(buildReefShape(kind, layout.shapeSeed, layout.look).hulls.length)
      expect(wraps.every(h => h.collider.isValid() && h.collider.parent() === null)).toBe(true)
    }
    expect(seen).toBeGreaterThan(0)
  })

  it('never tilts a coral on a spring, stony or soft, however a vehicle passes', () => {
    // Bugs this catches: a stone coral that rocks like a reed, and soft growth that swings as a
    // rigid statue (a per-frame instance rewrite) instead of flexing.
    const f = firstDrawnSoft()
    const body = car(f.x, f.y + 1, f.z)
    body.setLinvel({ x: 9, y: 0, z: 2 }, true)
    const before = matrices()
    for (let i = 0; i < 60; i++) reef.interact(body, 1 / 60)
    expect(kinematicBodies()).toBe(0)
    const after = matrices()
    after.forEach((m, i) => expect(m, `patch ${i} instance matrices`).toEqual(before[i]))
    // Soft patches flex in the shader; nothing stony is told to.
    for (const p of inside.patches) {
      const flex = p.mesh.userData.reefFlex as { kind: number } | undefined
      if (flex) expect(benthicSoft(flex.kind)).toBe(true)
    }
    expect(inside.patches.some(p => p.mesh.userData.reefFlex)).toBe(true)
    world.removeRigidBody(body)
  })

  it('only ever slows a vehicle brushing soft growth: never lifts, turns or speeds it', () => {
    // Bug this catches: brush that launches or shoves a vehicle (AGENTS.md: nothing but physics moves a player).
    const f = firstDrawnSoft()
    const body = car(f.x, f.y + Math.min(1, f.height * 0.4), f.z)
    const start = { x: 7, y: 0.4, z: -3 }
    body.setLinvel(start, true)
    for (let i = 0; i < 30; i++) {
      const v0 = body.linvel()
      reef.interact(body, 1 / 60)
      const v = body.linvel()
      expect(Number.isFinite(v.x + v.y + v.z)).toBe(true)
      // Graduated water.reefSpring (#533) applies gentle drag on vertical motion too, never lifting, sinking, or reversing it.
      expect(v.y * v0.y).toBeGreaterThanOrEqual(0)
      expect(Math.abs(v.y)).toBeLessThanOrEqual(Math.abs(v0.y) + 1e-9)
      expect(Math.hypot(v.x, v.z)).toBeLessThanOrEqual(Math.hypot(v0.x, v0.z) + 1e-9)
      // The same heading: a drag, not a shove.
      expect((v.x * start.z - v.z * start.x) / (Math.hypot(v.x, v.z) * Math.hypot(start.x, start.z))).toBeCloseTo(0, 5)
    }
    expect(Math.hypot(body.linvel().x, body.linvel().z), 'it brushed something').toBeLessThan(Math.hypot(start.x, start.z))
    body.setLinvel({ x: 0, y: 0, z: 0 }, true)
    reef.interact(body, 1 / 60)
    expect(body.linvel()).toEqual({ x: 0, y: 0, z: 0 })
    world.removeRigidBody(body)
  })

  it('stirs the shared wake from its hooks, and ignores non-finite input and the air', () => {
    // Bugs this catches: a blast in the reef that moves nothing, and a NaN or a blast in the sky
    // reaching the wake the plant shaders read.
    const sea = seaLevel()
    const at = { x: seaWake.centre.x, y: sea - 6, z: seaWake.centre.y }
    const dir = { x: 1, y: 0, z: 0.3 }
    const stirs: [string, () => void][] = [
      ['blast', () => reef.applyRadialBlast(at, 6, 1)],
      ['gust', () => reef.applyConeGust(at, dir, 10, 0.7, 1)],
      ['impulse', () => reef.impulseAt(at, dir, 1)],
    ]
    for (const [name, stir] of stirs) {
      seaWake.clear()
      stir()
      expect(seaWake.active, name).toBeGreaterThan(0)
    }
    const air = { ...at, y: sea + 5 }
    const bad = { ...at, x: NaN }
    const ignored: [string, () => void][] = [
      ['blast in the air', () => reef.applyRadialBlast(air, 6, 1)],
      ['blast at NaN', () => reef.applyRadialBlast(bad, 6, 1)],
      ['blast of NaN radius', () => reef.applyRadialBlast(at, NaN, 1)],
      ['gust in the air', () => reef.applyConeGust(air, dir, 10, 0.7, 1)],
      ['gust along NaN', () => reef.applyConeGust(at, { x: NaN, y: 0, z: 1 }, 10, 0.7, 1)],
      ['impulse in the air', () => reef.impulseAt(air, dir, 1)],
      ['impulse of Infinity', () => reef.impulseAt(at, dir, Infinity)],
    ]
    for (const [name, stir] of ignored) {
      seaWake.clear()
      stir()
      expect(seaWake.active, name).toBe(0)
    }
    seaWake.clear()
  })
})
