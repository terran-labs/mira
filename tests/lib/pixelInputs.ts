/**
 * How many values a material hands from its vertex stage to its pixel stage in the game's own scene: the sun's
 * shadow cascades, both headlights, the fog and the motion vectors a desktop draws with. A browser refuses a pipeline that takes
 * one too many and the thing is not drawn at all, so a bare `buildStages` count, without those, reads low.
 */
import * as T from 'three/webgpu'
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js'
import { mrt, nodeObject, output, uniform } from 'three/tsl'
import { CurvedVelocity } from '../../src/fx/post/CurvedVelocity'
import { HeadlightSpot } from '../../src/vehicles/effects/headlightSpot'
import { TerminatorSkyLight, TerminatorSunLight } from '../../src/world/sky/terminatorNodes'
import { heightFog, weatherFog } from '../../src/world/weather/fog'

/** The most inputs WebGPU promises a pixel shader. Which side of a face it is on takes one of them. */
export const WEBGPU_PIXEL_INPUTS = 16
/** The rows of four numbers every WebGL 2 device has between the stages; many phones have no more. */
export const WEBGL2_VARYING_ROWS = 15

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Rows of four numbers that `types` (GLSL) fill once packed as the WebGL rules pack them. */
export function packedRows(types: readonly string[]): number {
  const wide = [0, 0, 0, 0, 0]
  for (const type of types) {
    const mat = /^mat(\d)(?:x(\d))?$/.exec(type)
    if (mat) wide[Number(mat[2] ?? mat[1])] += Number(mat[1])
    else wide[Number(/vec(\d)$/.exec(type)?.[1] ?? 1)]++
  }
  const spare = wide[3] + (wide[2] % 2 ? 2 : 0)
  return wide[4] + wide[3] + Math.ceil(wide[2] / 2) + Math.ceil(Math.max(0, wide[1] - spare) / 4)
}

/** What `mesh`'s pixel shader takes in: `used` against `limit`, and each input by name. */
export function pixelInputs(mesh: T.Mesh, backend: 'webgpu' | 'webgl2'): { used: number; limit: number; names: string[] } {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement }) as N
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  renderer.hasCompatibility = () => false
  renderer.shadowMap.enabled = true
  const target = new T.RenderTarget(4, 4, { count: 2 })
  target.textures[0].name = 'output'; target.textures[1].name = 'velocity'
  renderer.getRenderTarget = () => target
  const targets = mrt({ output, velocity: nodeObject(new CurvedVelocity() as N) as N })
  renderer.getMRT = () => targets
  const scene = new T.Scene(), sky = new TerminatorSkyLight(), sun = new TerminatorSunLight(), lamps = [new HeadlightSpot(), new HeadlightSpot()]
  sun.castShadow = true
  const cascades = new CSMShadowNode(sun, { cascades: 3, maxFar: 400, mode: 'practical' })
  cascades.fade = true
  ;(sun.shadow as N).shadowNode = cascades
  const haze: N = uniform(new T.Color(0x88aacc)), toSun = new T.Vector3(0.4, 0.5, 0.7).normalize(), light = new T.Color(1, 0.96, 0.9)
  const fog = weatherFog(heightFog(haze, uniform(0.0002), { direction: () => toSun, color: () => light, sky: () => sky.color, fxColor: haze } as N))
  scene.fogNode = fog
  mesh.receiveShadow = true
  scene.add(mesh, sky, sun, ...lamps)
  try {
    const b = new (backend === 'webgpu' ? T.WGSLNodeBuilder : T.GLSLNodeBuilder)(mesh, renderer) as N
    b.getUniformBufferLimit = () => 65536
    b.scene = scene; b.camera = new T.PerspectiveCamera(); b.lightsNode = new T.LightsNode().setLights([sky, sun, ...lamps]); b.fogNode = fog
    b.build()
    const pixel: string = b.fragmentShader
    if (backend === 'webgpu') {
      const head = pixel.slice(pixel.indexOf('@fragment')).split('->')[0]
      const names = [...head.matchAll(/@(?:location\(\s*\d+\s*\)(?:\s*@interpolate\([^)]*\))?|builtin\(\s*(?:front_facing|sample_index|sample_mask)\s*\))\s*(\w+)/g)].map((m) => m[1])
      return { used: names.length, limit: WEBGPU_PIXEL_INPUTS, names }
    }
    // WebGL counts only what the pixel stage reads, and packs flat values apart from smooth ones.
    const read = [...pixel.matchAll(/^\s*((?:(?:flat|smooth|centroid)\s+)*)in\s+(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+(\w+)\s*;/gm)]
      .filter((m) => (pixel.match(new RegExp(`\\b${m[3]}\\b`, 'g')) ?? []).length > 1)
    const rows = (flat: boolean) => packedRows(read.filter((m) => /flat/.test(m[1]) === flat).map((m) => m[2]))
    return { used: rows(true) + rows(false), limit: WEBGL2_VARYING_ROWS, names: read.map((m) => m[3]) }
  } finally { scene.remove(mesh); target.dispose() }
}
