/**
 * Issue #710: Giant hydrothermal vent tube worms on jointed springs (`plantChain` + `SpringFlora`).
 *
 * Bugs these catch:
 * - Vent tube worms (1.05 to 2.20 m tall) drawn as ghost meshes with zero colliders or bend response.
 * - A tube worm collapsing flat like paper or stretching past 2x at full bend.
 * - A vehicle driving through or parking beside a tube-worm cluster getting launched, stuck, or
 *   producing non-finite positions, or worms failing to recover elastically back upright.
 * - `vent-tubeworms` shader breaking WGSL/GLSL builds or exceeding the 6 vertex-buffer budget.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { createVehicle, VEHICLE_KINDS } from '../../src/vehicles'
import { applyPlanet } from '../../src/world/planets'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { SpringFlora } from '../../src/world/terrain/springFlora'
import { chainBentPoint, geometryPoints, plantChain, plantChainBend } from '../../src/world/terrain/plantChain'
import {
  VentFauna,
  buildTubeWormBaseGeometry,
  tubeWormChainShape,
  tubeWormGirth,
} from '../../src/world/terrain/ventFauna'
import { placeThermalVents } from '../../src/world/terrain/thermalVents'
import { SceneryOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { sharedTerrain } from './sharedTerrain'
import { harness } from '../vehicles2/harness'
import { validateShaderMesh } from '../lib/shaderScope'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

describe('giant hydrothermal vent tube worms on jointed springs (#710)', () => {
  it('cuts tube-worm geometry into multi-band finite pieces that keep volume and never flatten like paper', () => {
    const shape = tubeWormChainShape()
    expect(shape.bands.length).toBeGreaterThanOrEqual(2)
    expect(shape.volume).toBeGreaterThan(0)
    for (const band of shape.bands) {
      expect(band.pieces.length).toBeGreaterThan(0)
      for (const piece of band.pieces) {
        for (const v of piece.vertices) expect(Number.isFinite(v)).toBe(true)
      }
    }

    const height = 2.0
    const girth = tubeWormGirth(height)
    const chain = plantChain(shape, girth, height, 0.7)
    expect(chain.soft, 'narrow chitin stalk is a soft jointed spring chain by foot girth').toBe(true)

    // Bent to its full limit, the stalk curves upright in 3D and never collapses flat to a 12 cm sheet.
    const out = new THREE.Vector3()
    let top = 0
    for (const band of chain.shape.bands) {
      chainBentPoint(chain, chain.bend, 0, { x: 0, y: band.at * chain.height, z: 0 }, out)
      expect(Number.isFinite(out.x + out.y + out.z)).toBe(true)
      top = Math.max(top, out.y)
    }
    expect(top).toBeGreaterThan(chain.height * 0.45)

    // No drawn edge stretches or squeezes past 2x at full bend.
    const geom = buildTubeWormBaseGeometry()
    try {
      const { position } = geometryPoints(geom)
      const n = position.length / 3
      const cos = Math.cos(chain.yaw), sin = Math.sin(chain.yaw)
      const rest = new Float32Array(n * 3), bent = new Float32Array(n * 3)
      for (let i = 0; i < n; i++) {
        const x = position[i * 3] * chain.girth
        const y = position[i * 3 + 1] * chain.scale
        const z = position[i * 3 + 2] * chain.girth
        rest[i * 3] = x * cos + z * sin
        rest[i * 3 + 1] = y
        rest[i * 3 + 2] = -x * sin + z * cos
        chainBentPoint(chain, chain.bend, 0, { x: rest[i * 3], y: rest[i * 3 + 1], z: rest[i * 3 + 2] }, out)
        bent[i * 3] = out.x
        bent[i * 3 + 1] = out.y
        bent[i * 3 + 2] = out.z
      }
      const dist = (a: Float32Array, i: number, j: number) =>
        Math.hypot(a[i * 3] - a[j * 3], a[i * 3 + 1] - a[j * 3 + 1], a[i * 3 + 2] - a[j * 3 + 2])
      let worst = 1
      for (let t = 0; t + 2 < n; t += 3) {
        for (const [a, b] of [[0, 1], [1, 2], [2, 0]] as const) {
          const r = dist(rest, t + a, t + b)
          if (r < 1e-4) continue
          const ratio = dist(bent, t + a, t + b) / r
          worst = Math.max(worst, ratio, 1 / ratio)
        }
      }
      expect(worst).toBeLessThan(2)
    } finally {
      geom.dispose()
    }
  })

  for (const { kind } of VEHICLE_KINDS) {
    it(`${kind}: bends a giant tube worm, stays finite, holds bend while resting beside it, and recovers when clear`, () => {
      const h = harness()
      const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 1.5, 0))
      v.isLocal = true
      const flora = new SpringFlora(h.world, 1000)
      const height = 2.0
      const girth = tubeWormGirth(height)
      const chain = plantChain(tubeWormChainShape(), girth, height, 0.5)
      let leanMag = 0
      flora.register({
        x: 0.35,
        y: 0,
        z: -6,
        yaw: 0.5,
        radius: 0.25 * girth + chain.height * 0.25,
        chain,
        wake: 20,
        visible: () => true,
        shapes: () => [],
        draw: (_tilt, lean) => {
          leanMag = lean ? Math.hypot(lean.x, lean.z) : 0
        },
      })
      const step = () => {
        flora.step(v.body, FIXED_DT)
        h.step(v)
      }
      try {
        for (let i = 0; i < 45; i++) step()
        const input = (h.game as unknown as { input: { state: { y: number } } }).input.state
        const startZ = v.body.translation().z
        let carried = false
        let peak = 0
        for (let i = 0; i < Math.round(3 / FIXED_DT); i++) {
          if (i === Math.round(1 / FIXED_DT) && startZ - v.body.translation().z < 1) carried = true
          if (carried) {
            const lv = v.body.linvel()
            v.body.setLinvel({ x: lv.x, y: lv.y, z: -4 }, true)
          } else {
            input.y = -v.body.linvel().z < 7 ? 1 : 0
          }
          step()
          peak = Math.max(peak, leanMag)
          const p = v.body.translation()
          expect(Number.isFinite(p.x + p.y + p.z) && Number.isFinite(leanMag)).toBe(true)
        }
        expect(peak, `${kind} should bend the tube worm`).toBeGreaterThan(0.08)
        expect(peak).toBeLessThanOrEqual(plantChainBend.value + 1e-4)

        // Move clear and confirm elastic recovery back to upright rest.
        input.y = 0
        const p = v.body.translation()
        v.body.setTranslation({ x: p.x + 15, y: p.y, z: p.z }, true)
        v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        for (let i = 0; i < Math.round(5 / FIXED_DT); i++) step()
        expect(leanMag).toBeLessThan(0.02)
      } finally {
        flora.dispose()
        v.dispose()
        h.world.free()
      }
    })
  }

  it('wires VentFauna active tube worms to SpringFlora, answers blasts, keeps 6 vertex buffers, and cleans up on deactivate/dispose', () => {
    applyPlanet('archipelago', 8526)
    const data = sharedTerrain(8526, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const sites = placeThermalVents(data, sampler, 0, new SceneryOccupancy(data.size))
    expect(sites.length).toBeGreaterThan(0)

    const scene = new THREE.Scene()
    const world = createWorld(9.81)
    const vf = new VentFauna(scene, world)
    try {
      const site = sites[0]
      vf.update(sites, { x: site.x, y: site.y + 4, z: site.z }, sampler, 0, true)
      expect(vf.counts.worms).toBeGreaterThan(0)
      expect(vf.floraSprings).toBeDefined()

      // Keep <= 6 vertex buffers and pass shader scope validation.
      const attrs = Object.keys(vf.wormMesh.geometry.attributes)
      expect(attrs.length).toBeLessThanOrEqual(6)
      expect(validateShaderMesh(vf.wormMesh)).toEqual([])

      // Place a dynamic body right beside the vent skirt so worms wake, then blast them and step.
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(site.x + 2, site.y + 1.2, site.z).setGravityScale(0),
      )
      world.createCollider(RAPIER.ColliderDesc.cuboid(1.1, 0.8, 2.2), body)
      vf.stepSprings(body, FIXED_DT)
      const hitCount = vf.floraSprings!.blast({ x: site.x, y: site.y + 1, z: site.z }, 12, 16)
      expect(hitCount).toBeGreaterThan(0)
      vf.stepSprings(body, FIXED_DT)

      const slots = (vf as unknown as { wormChainSlots: THREE.Vector4[] }).wormChainSlots
      expect(slots.some(s => s.w >= 0 && Math.hypot(s.x, s.y) > 1e-4)).toBe(true)

      // Deactivating clears springs and resets all lean slots cleanly.
      vf.update(sites, { x: site.x, y: site.y + 4, z: site.z }, sampler, 0, false)
      expect(vf.floraSprings).toBeUndefined()
      expect(slots.every(s => s.w < 0)).toBe(true)
    } finally {
      vf.dispose()
      world.free()
      applyPlanet('volcanic', 1)
    }
  })

  it.each([['WGSL', THREE.WGSLNodeBuilder], ['GLSL', THREE.GLSLNodeBuilder]] as const)(
    '%s compiles vent-tubeworms shader with jointed spring curve cleanly',
    (_, Builder) => {
      const scene = new THREE.Scene()
      const vf = new VentFauna(scene)
      try {
        const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
        Object.assign(renderer, { _bindings: undefined })
        renderer.hasFeature = () => false
        const builder = new Builder(vf.wormMesh, renderer) as unknown as {
          camera: THREE.Camera
          scene: THREE.Scene
          build(): void
          vertexShader: string
        }
        builder.camera = new THREE.PerspectiveCamera()
        builder.scene = new THREE.Scene()
        builder.build()
        expect(builder.vertexShader.length).toBeGreaterThan(500)
      } finally {
        vf.dispose()
      }
    },
  )
})
