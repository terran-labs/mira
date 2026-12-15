/**
 * Issue 533: tall sea plants bow under a hull instead of standing up through it, and rise again
 * when it has gone; soft reef pushes back on a vehicle in it without ever lifting, holding or
 * throwing it.
 *
 * Bugs these catch: a 12 m kelp frond or a giant anemone crown standing up through an Omega's
 * cabin and out of its roof (owner playtest, Archipelago at -60 m); a plant left lying flat after
 * the vehicle has driven on; a bow that goes non-finite or lifts a plant; a reef spring that
 * launches, lifts or holds a vehicle.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { KEEL_FLOOR, keelBow, keelClearance, keelWeight, waterPlantKeel, waterPlantKeelGap } from '../../src/world/seabed/keelBend'
import { BenthicReef, reefSpring } from '../../src/world/terrain/BenthicReef'
import { SeabedLife } from '../../src/world/terrain/SeabedLife'
import { REEF_KIND, REEF_KIND_HEIGHT } from '../../src/world/terrain/reefShapes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SHAFT_EASE_SPEED } from '../../src/world/terrain/seaShaft'
import { SeaWake, type WakeMover } from '../../src/world/terrain/seaWake'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { waterPlantWake } from '../../shared/previewParams'
import { plantChainContact } from '../../src/world/terrain/plantChain'
import { sharedTerrain } from './sharedTerrain'

const DT = 1 / 60
const FOOT = -60

/** A truck-sized hull resting on the bed: its keel half a metre up, 3 m tall. */
const truck = (x: number, z: number, vx = 0, vz = 0): WakeMover =>
  ({ x, y: FOOT + 0.5 + 1.5, z, vx, vy: 0, vz, fx: 0, fz: -1, halfLength: 3, halfWidth: 1.3, halfHeight: 1.5, w: 1 })

/**
 * The top of a stalk `height` tall rooted at (x, FOOT, z), drawn as the shaders draw it: leaned
 * aside by the wake up to the shipped 45 degree bow, then bowed to the keel (keelBend.ts).
 */
function tip(wake: SeaWake, x: number, z: number, height: number): { aside: number; height: number } {
  const lean = wake.leanAt(x, z)
  const size = Math.hypot(lean.x, lean.z)
  const aside = Math.min(0.72 * height, size * 0.45 * height)
  const standing = Math.sqrt(height * height - aside * aside)
  const clear = keelClearance(FOOT, wake.touchAt(x, z), wake.spanAt(x, z), waterPlantKeelGap.value)
  return keelBow(height, aside, standing, clear, keelWeight(lean.x, lean.z, waterPlantKeel.value))
}

describe('tall sea plants under a hull (issue 533)', () => {
  it('is enabled by default across channels (#680)', () => {
    expect(waterPlantKeel.def.default).toBe(1)
    expect(reefSpring.def.default).toBe(1)
  })

  it('keeps every point of a stalk under the keel, its length kept, never raised, never not finite', () => {
    for (const arm of [0.5, 3, 12, 20]) for (const lean of [0, 0.3, 0.7]) for (const clear of [KEEL_FLOOR, 0.6, 2, 8, 30]) for (const weight of [0, 0.5, 1]) {
      const aside = lean * arm, height = Math.sqrt(arm * arm - aside * aside)
      const bow = keelBow(arm, aside, height, clear, weight)
      expect(Number.isFinite(bow.aside + bow.height)).toBe(true)
      expect(bow.height).toBeLessThanOrEqual(height + 1e-9)
      expect(bow.height).toBeGreaterThanOrEqual(0)
      expect(bow.aside).toBeGreaterThanOrEqual(aside - 1e-9)
      expect(Math.hypot(bow.aside, bow.height)).toBeCloseTo(Math.max(arm, Math.hypot(aside, height)), 6)
      if (weight === 1) expect(bow.height).toBeLessThanOrEqual(clear + 1e-9)
      if (weight === 0) expect(bow).toEqual({ aside, height })
    }
    expect(keelBow(NaN, 1, 1, 1, 1)).toEqual({ aside: 1, height: 1 })
    // A hull whose middle is below the root is not over the plant.
    expect(keelClearance(FOOT, FOOT - 1, 1)).toBe(Infinity)
    expect(keelWeight(1, 0, 0)).toBe(0)
  })

  it.each([
    ['a 12 m kelp frond', 12],
    ['a giant anemone crown', REEF_KIND_HEIGHT[REEF_KIND.anemoneCrown] * 2.17],
  ])('bows %s under a truck parked over it and stands it back up when the truck has gone', (_, height) => {
    waterPlantKeel.value = 1
    try {
      const wake = new SeaWake()
      // The truck drives up and stops over the plant, a little off its middle line.
      for (let i = 0; i <= 120; i++) wake.update(DT, 0, 0, [truck(0.4, 12 - i * 0.1, 0, -6)], 1)
      for (let i = 0; i < 30; i++) wake.update(DT, 0, 0, [truck(0.4, 0)], 1)
      const keel = truck(0.4, 0).y - truck(0.4, 0).halfHeight - FOOT
      const under = tip(wake, 0, 0, height)
      expect(height).toBeGreaterThan(keel + 2)
      expect(under.height).toBeLessThanOrEqual(keel)
      // It went aside, the way the wake leans it: it lies under the hull, not inside it.
      expect(under.aside).toBeGreaterThan(height * 0.8)
      // Gone: the wake's springs let go and the plant stands back up, wholly, within seconds.
      for (let i = 0; i < 60 * 8; i++) wake.update(DT, 0, 0, [], 0)
      const after = tip(wake, 0, 0, height)
      expect(after.height).toBeGreaterThan(height * 0.95)
    } finally { waterPlantKeel.value = waterPlantKeel.def.default }
  })

  it('leaves a plant beside a hull, out of its reach, standing', () => {
    waterPlantKeel.value = 1
    try {
      const wake = new SeaWake()
      for (let i = 0; i < 60; i++) wake.update(DT, 0, 0, [truck(0, 0)], 1)
      expect(tip(wake, 9, 0, 12).height).toBeCloseTo(12, 6)
    } finally { waterPlantKeel.value = waterPlantKeel.def.default }
  })
})

describe('soft reef pushes back (issue 533)', () => {
  let world: RAPIER.World
  let reef: BenthicReef
  beforeAll(async () => {
    await initPhysics()
    waterPlantWake.value = 1
    // The soft reef's drag, as before its jointed springs (issue 710): with them on it is solid.
    plantChainContact.value = 0
    applyPlanet('archipelago', 17)
    world = createWorld(9.81)
    reef = new BenthicReef(new T.Scene(), world, new HeightSampler(sharedTerrain(17, currentTerrainSettings())))
  })
  afterAll(() => { reef.dispose(); world.free(); applyPlanet('volcanic', 1); reefSpring.value = reefSpring.def.default; plantChainContact.value = plantChainContact.def.default })

  type Soft = { x: number; y: number; z: number; height: number; reach: number; slot: number; mesh: { count: number } }
  const softForms = (): Soft[] => (reef as unknown as { soft: Soft[][] }).soft.flat().filter(f => f.slot < f.mesh.count)

  it('pushes a truck-sized body out of an anemone crown softly, and never lifts, holds or throws it', () => {
    reefSpring.value = 1
    const form = softForms().find(f => f.height > 3)
    expect(form, 'a soft reef form tall enough to reach a cabin').toBeTruthy()
    const f = form!
    for (const [vx, vz] of [[0, 0], [0, -4], [3, 0]]) {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(f.x + 0.6, f.y + 1.6, f.z).setLinvel(vx, 0, vz))
      world.createCollider(RAPIER.ColliderDesc.cuboid(1.3, 1.5, 3), body)
      const start = Math.hypot(vx, vz)
      let pushedOut = false
      for (let i = 0; i < 30; i++) {
        const before = body.linvel()
        reef.interact(body, DT)
        const v = body.linvel()
        expect(Number.isFinite(v.x + v.y + v.z)).toBe(true)
        expect(v.y).toBeCloseTo(before.y, 9)
        expect(Math.hypot(v.x, v.z)).toBeLessThanOrEqual(Math.max(start, SHAFT_EASE_SPEED) + 1e-6)
        const p = body.translation()
        if ((v.x - before.x) * (p.x - f.x) + (v.z - before.z) * (p.z - f.z) > 0) pushedOut = true
      }
      // At rest or driving past it, it is eased out sideways; driving straight out it is only slowed (never sped up).
      if (vx <= 0) expect(pushedOut, `from velocity ${vx}, ${vz}`).toBe(true)
      world.removeRigidBody(body)
    }
  })
})

describe('the bow builds in the sea plants\' shaders (issue 533)', () => {
  // Bug this catches: a keel bow that does not compile on one backend, so the kelp, seaweed and
  // plumes of every sea go missing.
  it.each([['WGSL', T.WGSLNodeBuilder], ['GLSL', T.GLSLNodeBuilder]] as const)('%s builds the kelp\'s vertex stage with the bow in it', (_, Builder) => {
    applyPlanet('archipelago', 3)
    const scene = new T.Scene()
    const life = new SeabedLife(scene, new HeightSampler(sharedTerrain(3, currentTerrainSettings())))
    try {
      let kelp: T.Mesh | undefined
      scene.traverse(o => { if (!kelp && (o as T.Mesh).isMesh && o.name.startsWith('seabed-kelp')) kelp = o as T.Mesh })
      expect(kelp, 'a kelp mesh').toBeTruthy()
      const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
      Object.assign(renderer, { _bindings: undefined })
      renderer.hasFeature = () => false
      const builder = new Builder(kelp!, renderer) as unknown as { camera: T.Camera; scene: T.Scene; build(): void; vertexShader: string }
      builder.camera = new T.PerspectiveCamera()
      builder.scene = new T.Scene()
      builder.build()
      expect(builder.vertexShader.length).toBeGreaterThan(1000)
    } finally { life.dispose(); applyPlanet('volcanic', 1) }
  })
})
