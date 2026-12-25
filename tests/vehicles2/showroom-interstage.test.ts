import { expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { cubeTexture, mrt, nodeObject, output, screenUV, texture } from 'three/tsl'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { vehicleShading } from '../../src/core/quality'
import { CurvedVelocity } from '../../src/fx/post/CurvedVelocity'
import { sceneGIContext } from '../../src/fx/post/sceneGIContext'
import { createLiquidState } from '../../src/vehicles/lava'
import { ReyRig } from '../../src/vehicles/rey/ReyRig'
import { applySharedPlainShowroom } from '../../src/vehicles/skins/sharedPlain'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { GameJet } from '../../src/vehicles/jetgen/GameJet'
import { HoverBody } from '../../src/vehicles/hover/HoverBody'
import { LOWWING_SPEC } from '../../src/vehicles/hover/lowwing'
import { HeritageHover } from '../../src/vehicles/hovergen/HeritageHover'
import { HERITAGE_DESIGNS } from '../../src/vehicles/hovergen/heritage'
import { createEnvironment } from '../../src/world/Environment'
import type { Terrain } from '../../src/world/Terrain'
import { syncCurveObject } from '../../src/world/curve'

// r187 emits scalar or vector entry-point parameters. Count columns/elements if a
// future generator expands a matrix or fixed array; reject any unrecognised type.
function locationWidth(type: string): number {
  const array = /^array<(.+),\s*(\d+)\s*>$/.exec(type)
  if (array) return Number(array[2]) * locationWidth(array[1].trim())
  if (/^mat[234]x[234]</.test(type)) return Number(type[3])
  if (/^(?:vec[234]<[fiu]\d+>|[fiu]\d+)$/.test(type)) return 1
  throw new Error('Unknown WGSL fragment input type ' + type)
}

function fragmentBudget(shader: string) {
  const inputs = shader.match(/@fragment\s+fn main\((.*?)\)\s*->/s)?.[1]
  if (!inputs) throw new Error('Missing WGSL fragment entry point')
  let locations = 0
  for (const field of inputs.split(/,(?=\s*@(?:location|builtin))/)) {
    if (field.includes('@location')) locations += locationWidth(field.slice(field.lastIndexOf(':') + 1).trim())
  }
  return { locations, total: locations + Number(/@builtin\(\s*front_facing\s*\)/.test(inputs)) }
}

it('fits every vehicle showroom tier in the native colour and velocity fragment interface', async () => {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  renderer.hasCompatibility = () => false
  renderer.shadowMap.enabled = true
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  const environment = createEnvironment({ scene, camera, renderer } as Game, { size: 0 } as Terrain)
  const reflection = new T.CubeRenderTarget(64)
  // Same prefiltered cube input as SkyEnvironmentMap. No pixels are sampled during source generation.
  Object.assign(reflection.texture, { isPMREMTexture: true, mipmaps: [{ width: 64, height: 64 }, { width: 32, height: 32 }] })
  scene.environment = reflection.texture
  const target = new T.RenderTarget(1, 1, { count: 2 })
  target.textures[0].name = 'output'
  target.textures[1].name = 'velocity'
  renderer.setRenderTarget(target)
  renderer.setMRT(mrt({ output, velocity: nodeObject(new CurvedVelocity()) }))
  const gi = new T.DataTexture(), sample = texture(gi).sample(screenUV)
  renderer.contextNode = sceneGIContext(sample.a, sample.rgb)
  const lights = new T.LightsNode().setLights(scene.children.filter(o => o instanceof T.Light))
  const owner = new T.Group()
  owner.userData.vehicleHeat = createLiquidState()
  owner.userData.vehicleColors = { body: new T.Color(), accent: new T.Color() }
  scene.add(owner)
  const buggy = new MiraBuggySkin(), jet = new GameJet()
  owner.add(buggy.object, jet.object)
  jet.attach()
  for (const level of [0, 1, 2] as const) jet.setLevel(level)
  jet.medium(1)
  const hover = ([0, 1, 2] as const).flatMap(level => [
    new HoverBody(LOWWING_SPEC, level, true), new HoverBody(LOWWING_SPEC, level, true, true),
    new HeritageHover(HERITAGE_DESIGNS[0], level, true),
  ])
  for (const craft of hover) { owner.add(craft.object); craft.showroom() }
  // Include the skinned suit with wetness, shadows, sky, GI and velocity active.
  const rey = new ReyRig()
  owner.add(rey.object)
  const releaseRey = applySharedPlainShowroom(rey.object)
  const builder = T.NodeBuilder.prototype as T.NodeBuilder & { getUniformBufferLimit(): number }
  const limit = vi.spyOn(builder, 'getUniformBufferLimit').mockReturnValue(65536)
  const previous = vehicleShading.value
  try {
    await buggy.ready
    const stators = buggy.object.getObjectByName('Stators')
    expect(stators).toBeInstanceOf(T.InstancedMesh)
    for (const tier of [0, 1, 2, 3]) {
      params.set(vehicleShading.def.id, tier)
      syncCurveObject(owner, true)
      const seen = new Set<string>(), failures: string[] = []
      let worst = 0, totalWorst = 0
      let statorInputs: ReturnType<typeof fragmentBudget> | undefined
      owner.traverse(o => {
        if (!(o instanceof T.Mesh) || Array.isArray(o.material)) return
        const material = o.material
        // Match the attributes that go into the draw, so identical wheels do not rebuild the same WGSL.
        const geometry = o.geometry as T.BufferGeometry
        const layout = Object.entries(geometry.attributes).sort(([a], [b]) => a.localeCompare(b)).map(
          ([name, attr]) => [name, attr.itemSize, attr.normalized, attr.array.constructor.name].join(':'),
        )
        const key = [material.id, o.receiveShadow, o instanceof T.InstancedMesh && o.instanceMatrix.count,
          o instanceof T.InstancedMesh && !!o.instanceColor, ...layout,
          Object.keys(geometry.morphAttributes).length ? geometry.id : ''].join('/')
        if (seen.has(key) && o !== stators) return
        seen.add(key)
        const builder = new T.WGSLNodeBuilder(o, renderer) as T.WGSLNodeBuilder & { build(): void; fragmentShader: string }
        Object.assign(builder, { scene, camera, lightsNode: lights, fogNode: scene.fogNode, environmentNode: cubeTexture(reflection.texture) })
        builder.build()
        expect(builder.fragmentShader).toContain('output.m1 =')
        const { locations, total } = fragmentBudget(builder.fragmentShader)
        if (o === stators) {
          if (tier > 0) expect(material.name).toBe('Stators showroom ' + tier)
          statorInputs = { locations, total }
        }
        worst = Math.max(worst, locations)
        totalWorst = Math.max(totalWorst, total)
        if (locations > 15 || total > 16) failures.push(o.name + ' / ' + material.name + ': ' + locations + ' user, ' + total + ' total')
      })
      console.info('Showroom tier', tier, { variants: seen.size, userLocations: worst, totalInputs: totalWorst, statorInputs })
      expect(statorInputs).toBeDefined()
      expect.soft(failures).toEqual([])
    }
  } finally {
    limit.mockRestore()
    releaseRey(); rey.dispose()
    buggy.dispose(); jet.dispose(); for (const craft of hover) craft.dispose()
    params.set(vehicleShading.def.id, previous)
    environment.dispose?.(); target.dispose(); reflection.dispose(); gi.dispose()
  }
})
