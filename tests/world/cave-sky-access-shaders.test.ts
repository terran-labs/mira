/**
 * Issue 715: the cave sky access lookup compiles in every material that uses it, on WebGPU and WebGL 2,
 * when many materials are built by one renderer, as in the game. The bug this holds off: written as a
 * shader function with a layout, three reused its body in later materials with the first one's uniform
 * and texture names, which those never declared, and water spray, foam and every lit surface after the
 * first failed to compile (GL probe, 15 December 2026).
 */
import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { attribute, positionWorld, uniform, renderGroup, vec3, vec4, float } from 'three/tsl'
import { caveAccessAt, fogScaleAt, TerminatorSunLight } from '../../src/world/sky/terminatorNodes'
import { caveSkyAccess, setTerrainSkyHeight } from '../../src/world/terrain/caves/skyAccessNodes'
import { CAVE_SUN_FULL, CAVE_SUN_GONE } from '../../src/world/terrain/caves/skyAccessParams'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'

type Built = { scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; vertexShader: string; fragmentShader: string }
function builder(Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder, light: T.Light = new T.HemisphereLight(), shadows = false) {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  renderer.shadowMap.enabled = shadows
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  scene.add(light)
  return (mesh: T.Mesh) => {
    scene.add(mesh)
    const b = new Builder(mesh, renderer) as unknown as Built
    b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights([light])
    b.build()
    scene.remove(mesh)
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  }
}

it('uses the camera and ray length for haze while sharing the wall lookup (#1360)', () => {
  // Distinct inputs let us see whether the real fog graph drops either
  // term, independent of the names assigned to its uniforms by three.
  const g = new T.PlaneGeometry()
  for (const name of ['eyeAccess', 'rayMetres']) g.setAttribute(name, new T.Float32BufferAttribute([1, 1, 1, 1], 1))
  const rock = new T.MeshBasicNodeMaterial(), fog = new T.MeshBasicNodeMaterial()
  rock.colorNode = vec3(caveAccessAt(positionWorld))
  const air = fogScaleAt(positionWorld, attribute('rayMetres', 'float'), attribute('eyeAccess', 'float'))
  fog.colorNode = vec3(air, caveAccessAt(positionWorld), 0)
  const reads = (code: string) => (code.match(/textureSampleLevel|textureLod/g) ?? []).length
  for (const B of [T.WGSLNodeBuilder, T.GLSLNodeBuilder]) {
    const build = builder(B)
    const wall = build(new T.Mesh(g, rock))
    const both = build(new T.Mesh(g, fog))
    expect(both.vertex).toContain('eyeAccess')
    expect(both.vertex).toContain('rayMetres')
    expect(reads(both.fragment)).toBe(reads(wall.fragment))
  }
})

it('takes the sun off a surface deep in a cave that gets no shadow of the hill (#1028)', () => {
  const g = new T.PlaneGeometry()
  for (const B of [T.WGSLNodeBuilder, T.GLSLNodeBuilder]) {
    const { fragment } = builder(B, new TerminatorSunLight(0xffffff, 1))(new T.Mesh(g, new T.MeshStandardNodeMaterial()))
    expect(fragment.replace(/\s/g, '')).toContain(`smoothstep(${CAVE_SUN_GONE},${CAVE_SUN_FULL},`)
  }
})

it('takes it off a car there too on phones, whose cave rock casts no shadow, and on computers while the shadows are switched off (#1551)', () => {
  const g = new T.PlaneGeometry(), fade = `smoothstep(${CAVE_SUN_GONE},${CAVE_SUN_FULL},`
  const car = (profile: number, lit: boolean, enabled?: T.Node) => {
    params.set(qualityProfile.def.id, profile)
    const light = new TerminatorSunLight(0xffffff, 1), mesh = new T.Mesh(g, new T.MeshStandardNodeMaterial())
    light.castShadow = mesh.receiveShadow = lit
    // As Environment.ts hands it over: a shadow that carries its own switch.
    if (enabled) (light.shadow as unknown as { shadowNode: unknown }).shadowNode = Object.assign(float(0.5).toVar(), { enabled })
    return builder(T.WGSLNodeBuilder, light, true)(mesh).fragment.replace(/\s/g, '')
  }
  try {
    expect(car(1, true)).toContain(fade)
    expect(car(2, true)).not.toContain(fade)
    expect(car(2, false)).toContain(fade)
    // One shader for both: the level's own number decides, so changing it builds nothing.
    const switched = car(2, true, uniform(true).setName('sunShadowsOn') as unknown as T.Node)
    expect(switched).toContain(fade)
    expect(switched).toContain('sunShadowsOn')
    // The car did take the sun's shadow: without it this test would only repeat the one above.
    expect(car(1, true).length).toBeGreaterThan(car(1, false).length)
  } finally { params.set(qualityProfile.def.id, qualityProfile.def.default) }
})

it('declares every uniform it reads, in every material built after the first, in WGSL and GLSL', () => {
  const g = new T.PlaneGeometry()
  const other = uniform(new T.Matrix4()).setGroup(renderGroup)
  const otherF = uniform(1).setGroup(renderGroup)
  const mats: [string, T.Material][] = []
  const plain = new T.MeshBasicNodeMaterial(); plain.colorNode = vec3(otherF).add((other as unknown as { element(i: number): { xyz: never } }).element(0).xyz); mats.push(['plain', plain])
  const a = new T.MeshBasicNodeMaterial(); a.colorNode = vec3(1).mul(caveSkyAccess(positionWorld)); mats.push(['access', a])
  const b2 = new T.MeshBasicNodeMaterial(); b2.colorNode = vec3(otherF).add((other as unknown as { element(i: number): { xyz: never } }).element(1).xyz).mul(caveSkyAccess(positionWorld)); mats.push(['mixed', b2])
  const st = new T.MeshStandardNodeMaterial(); st.colorNode = vec3(float(0.5).mul(caveSkyAccess(positionWorld))); mats.push(['standard', st])
  const terrain = new T.MeshStandardNodeMaterial()
  const field = new ClipmapField()
  terrain.colorNode = vec3(caveSkyAccess(positionWorld))
  setTerrainSkyHeight(terrain, field.nodes().nativeHeight)
  mats.push(['terrain', terrain])
  const lines: string[] = []
  // The lookup adds no uniform buffer of its own to a shader: WebGPU allows 12 a stage, and the
  // heaviest materials (inland water) failed their pipelines when it added three (GL probe, #715).
  const buffers = (src: string) => (src.match(/var<uniform>/g) ?? []).length
  const bufferCounts = new Map<string, number>()
  for (const [lang, B] of [['wgsl', T.WGSLNodeBuilder], ['glsl', T.GLSLNodeBuilder]] as const) {
    const build = builder(B as never)
    for (const [name, m] of mats) {
      const { vertex, fragment } = build(new T.Mesh(g, m))
      if (lang === 'wgsl') bufferCounts.set(name, buffers(fragment))
      for (const [stage, src] of [['vertex', vertex], ['fragment', fragment]] as const) {
        const used = new Set(src.match(/nodeUniform\d+/g) ?? [])
        for (const u of used) {
          const decl = new RegExp(`(^|[\\s{,(])${u}\\s*(:|\\[|;)|\\b\\w+\\s+${u}\\s*(\\[|;)|var<uniform> ${u}\\b|var ${u}\\b`, 'm')
          if (!decl.test(src)) lines.push(`${lang} ${name} ${stage}: ${u} used but not declared`)
        }
      }
    }
  }
  expect(lines).toEqual([])
  expect(bufferCounts.get('access')).toBe(bufferCounts.get('plain'))
  expect(bufferCounts.get('terrain')).toBeLessThanOrEqual(12)
  field.dispose()
})
