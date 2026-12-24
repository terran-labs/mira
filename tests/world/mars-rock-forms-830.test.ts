/**
 * Two shapes of Mars rock in one draw (#830).
 *
 * Bugs caught: a mixed rock drawn in one shape and lit, or solid, in the other; neighbours that
 * all look alike; and a rock material that asks WebGPU for more vertex inputs or buffers than it
 * allows, which draws no rocks at all; and a deep-set rock given the shape that shows there as a
 * crack in the sand while the other would stand clear.
 */
import { afterAll, beforeAll, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { mrt, nodeObject, output } from 'three/tsl'
import { marsSlabVariant, marsVentifactVariant } from '../../shared/params'
import { createWorld, initPhysics, type RAPIER } from '../../src/core/physics'
import { CurvedVelocity } from '../../src/fx/post/CurvedVelocity'
import { applyPlanet } from '../../src/world/planets'
import { MarsRocks, buildMarsRockGeometry } from '../../src/world/terrain/MarsRocks'
import { marsRockPicks, pairForms, standingArea } from '../../src/world/terrain/marsRockForms'
import { plantMarsRocks } from '../../src/world/terrain/marsRockLayout'
import { terrainBlendWidth } from '../../src/world/terrain/material'
import { marsRockGround } from '../../src/world/terrain/marsRockSurface'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

let world: RAPIER.World, sampler: HeightSampler, system: MarsRocks
beforeAll(async () => {
  await initPhysics()
  marsSlabVariant.value = marsVentifactVariant.value = 4
  applyPlanet('ares', 4)
  world = createWorld(9.81)
  sampler = new HeightSampler(sharedTerrain(4, currentTerrainSettings()))
  system = new MarsRocks(new T.Scene(), world, sampler, new T.PerspectiveCamera(), true)
})
afterAll(() => {
  system.dispose(); world.free()
  marsSlabVariant.value = marsSlabVariant.def.default
  marsVentifactVariant.value = marsVentifactVariant.def.default
  applyPlanet('volcanic', 1)
})

it('carries the second shape exactly, with its own normals', () => {
  for (const kind of [0, 1] as const) for (const detail of [3, 1] as const) {
    const a = buildMarsRockGeometry(kind, detail, 0), b = buildMarsRockGeometry(kind, detail, 1), pair = pairForms(a, b)
    expect(b.index!.array).toEqual(a.index!.array)
    expect(b.getAttribute('position').array).not.toEqual(a.getAttribute('position').array)
    expect(pair.getAttribute('marsOther').array).toEqual(b.getAttribute('position').array)
    const wear = pair.getAttribute('marsWear'), normal = b.getAttribute('normal'), n = new T.Vector3()
    for (let i = 0; i < wear.count; i++) {
      // As the vertex shader unfolds it.
      const x = wear.getZ(i), z = wear.getW(i), y = 1 - Math.abs(x) - Math.abs(z), fold = Math.max(-y, 0)
      n.set(x - (x >= 0 ? fold : -fold), y, z - (z >= 0 ? fold : -fold)).normalize()
      expect(n.distanceTo(new T.Vector3().fromBufferAttribute(normal, i))).toBeLessThan(1e-5)
    }
  }
})

it('mixes both shapes, and never picks one the ground hides', () => {
  const rocks = plantMarsRocks(sampler.data, sampler), grounds = rocks.map(marsRockGround(sampler.data, sampler, terrainBlendWidth.value, false))
  const shapes = ([0, 1] as const).map(k => [buildMarsRockGeometry(k, 3, 0), buildMarsRockGeometry(k, 3, 1)] as const)
  const picks = marsRockPicks(rocks, sampler.data.size, grounds, shapes)
  rocks.forEach((r, i) => {
    if (r.radius < 1) return
    const [a, b] = shapes[r.variant].map(g => standingArea(g, r, grounds[i]))
    expect(picks[i] ? b / a : a / b).toBeGreaterThan(0.7)
  })
  for (const kind of [0, 1]) {
    const own = rocks.map((r, i) => ({ r, pick: picks[i] })).filter(k => k.r.variant === kind)
    const share = own.filter(k => k.pick).length / own.length
    expect(share).toBeGreaterThan(0.25)
    expect(share).toBeLessThan(0.75)
    let differ = 0
    for (const k of own) {
      const near = own.reduce((best, o) => o !== k && Math.hypot(o.r.x - k.r.x, o.r.z - k.r.z) < Math.hypot(best.r.x - k.r.x, best.r.z - k.r.z) ? o : best, own[own[0] === k ? 1 : 0])
      if (near.pick !== k.pick) differ++
    }
    expect(differ / own.length).toBeGreaterThan(0.5)
  }
})

type Built = { camera: T.Camera; scene: T.Scene; build(): void; vertexShader: string }
it.each([['WGSL', T.WGSLNodeBuilder], ['GLSL', T.GLSLNodeBuilder]] as const)('%s draws both shapes within the vertex limits', (name, Builder) => {
  const mesh = (system as unknown as { blocks: { fine: T.InstancedMesh[] }[] }).blocks[0].fine[0]
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  // Generate the shaders without a device or a cache of GPU bind groups.
  Object.assign(renderer, { _bindings: undefined })
  renderer.hasFeature = () => false
  const target = new T.RenderTarget(8, 8, { count: 2 })
  target.textures[0].name = 'output'
  target.textures[1].name = 'velocity'
  const vertex = (material?: T.Material): string => {
    const own = mesh.material
    if (material) mesh.material = material
    try {
      const builder = new Builder(mesh, renderer) as unknown as Built
      builder.camera = new T.PerspectiveCamera()
      builder.scene = new T.Scene()
      builder.build()
      return builder.vertexShader
    } finally { mesh.material = own }
  }
  const inputs = (src: string): number => name === 'WGSL'
    ? (src.slice(src.indexOf('fn main('), src.indexOf('->', src.indexOf('fn main('))).match(/@location\(/g) ?? []).length
    : (src.match(/^\s*(?:layout\s*\([^)]*\)\s*)?in\s+\w+\s+\w+\s*;/gm) ?? []).length
  try {
    // Motion vectors bind last frame's instance matrix beside this one's: the tightest pass.
    for (const velocity of [false, true]) {
      renderer.setRenderTarget(velocity ? target : null)
      renderer.setMRT(velocity ? mrt({ output, velocity: nodeObject(new CurvedVelocity()) }) : null)
      const src = vertex()
      expect(src).toContain('marsOther')
      expect(inputs(src)).toBeGreaterThan(8)
      expect(inputs(src)).toBeLessThanOrEqual(16)
      expect(Object.keys(mesh.geometry.attributes).length + (velocity ? 2 : 1)).toBeLessThanOrEqual(8)
    }
    // The shadow pass draws with a material of its own that takes only the position.
    renderer.setRenderTarget(null)
    renderer.setMRT(null)
    const shadow = new T.NodeMaterial()
    shadow.positionNode = (mesh.material as T.MeshStandardNodeMaterial).positionNode
    const src = vertex(shadow)
    expect(src).toContain('marsOther')
    expect(inputs(src)).toBeLessThanOrEqual(16)
  } finally { target.dispose() }
})
