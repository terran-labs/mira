import { afterEach, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { vehicleShading } from '../../src/core/quality'
import { GameJet } from '../../src/vehicles/jetgen/GameJet'
import { HoverBody } from '../../src/vehicles/hover/HoverBody'
import { LOWWING_SPEC } from '../../src/vehicles/hover/lowwing'
import { HeritageHover } from '../../src/vehicles/hovergen/HeritageHover'
import { HERITAGE_DESIGNS } from '../../src/vehicles/hovergen/heritage'
import { createLiquidState } from '../../src/vehicles/lava'
import { vehicleDecoration } from '../../src/vehicles/skins/decoration'
import { applyShowroom, setRole } from '../../src/vehicles/skins/showroom'
import { addWetSurface, groundBounceFor, wetDarkening, wetPlaneFor } from '../../src/vehicles/skins/wetSurface'
import { vehicleWetBounce } from '../../src/vehicles/wetBounce'

afterEach(() => {
  params.set(vehicleWetBounce.def.id, vehicleWetBounce.def.default)
  params.set(vehicleShading.def.id, vehicleShading.def.default)
})
function vehicle() {
  const owner = new T.Group(), root = new T.Group()
  const state = { wetness: 1, wetNormal: new T.Vector3(0, 1, 0), wetHeight: 0.35,
    groundColor: new T.Color(1, 0, 0), groundGain: 1, groundHeight: 0 }
  owner.userData.vehicleHeat = createLiquidState()
  owner.userData.vehicleWetBounce = state
  const rubber = setRole(new T.MeshStandardMaterial({ roughness: 0.9 }), 'tyre')
  const wheels = new T.InstancedMesh(new T.BoxGeometry(), rubber, 4)
  root.add(wheels); owner.add(root)
  const dispose = applyShowroom(root, vehicleDecoration)
  return { owner, state, wheels, dispose }
}

it('keeps the recorded waterline attached to a translated and rolled owner and isolates the next draw', () => {
  params.set(vehicleWetBounce.def.id, 1)
  const a = vehicle(), b = vehicle()
  try {
    a.owner.position.set(12, 3, -2); a.owner.rotation.z = Math.PI / 2; a.owner.updateMatrixWorld()
    b.state.wetness = 0
    const p = wetPlaneFor(a.owner, 1)
    const at = (y: number) => {
      const point = a.owner.localToWorld(new T.Vector3(0, y, 0))
      return point.x * p.x + point.y * p.y + point.z * p.z + p.w
    }
    expect(at(a.state.wetHeight)).toBeCloseTo(0, 8)
    expect(at(-1)).toBeLessThan(0)
    expect(at(1)).toBeGreaterThan(0)
    expect(wetPlaneFor(b.owner, 1).w).toBeGreaterThan(1000)
    params.set(vehicleWetBounce.def.id, 0)
    expect(wetPlaneFor(a.owner, 1).w).toBeGreaterThan(1000)
  } finally { a.dispose(); b.dispose() }
})

it('changes dry underside illumination with local terrain and available sunlight', () => {
  params.set(vehicleWetBounce.def.id, 1)
  const { owner, state, dispose } = vehicle()
  state.wetness = 0
  const scene = new T.Scene(), sun = new T.DirectionalLight(0xffffff, 1)
  scene.add(owner, sun)
  const delta = (frameId: number) => groundBounceFor(owner, { scene, frameId }, new T.Vector4())
  try {
    state.groundColor.setRGB(1, 0, 0)
    const red = delta(1)
    state.groundColor.setRGB(0, 0, 1)
    const blue = delta(2)
    expect(red.x).toBeGreaterThan(blue.x)
    expect(red.z).toBeLessThan(blue.z)
    sun.intensity = 0
    expect(delta(3).lengthSq()).toBe(0)
    state.groundGain = 0
    expect(delta(4).w).toBeLessThan(-1e8)
  } finally { dispose() }
})

it('reuses the wheel material and its shader for the two owners across wetting and live toggle changes', () => {
  const a = vehicle(), b = vehicle()
  try {
    for (const tier of [0, 1, 2, 3]) {
      params.set(vehicleShading.def.id, tier)
      const m = a.wheels.material as unknown as T.MeshStandardNodeMaterial
      if (tier > 0) expect(b.wheels.material).toBe(m)
      expect(m.roughnessNode).toBeTruthy()
      const key = m.customProgramCacheKey(), version = m.version, emission = m.emissiveNode
      for (const wetness of [1, 0.4, 0]) {
        a.state.wetness = wetness
        params.set(vehicleWetBounce.def.id, wetness > 0 ? 1 : 0)
        expect(a.wheels.material).toBe(m)
        expect(m.customProgramCacheKey()).toBe(key)
        expect(m.version).toBe(version)
        expect(m.emissiveNode).toBe(emission)
      }
    }
    expect(wetDarkening('tyre', 1)).toBeGreaterThan(wetDarkening('paint', 0.15))
    expect(wetDarkening('trim', 0.8)).toBeCloseTo(wetDarkening('tyre', 1))
  } finally { a.dispose(); b.dispose() }
})

it('keeps one painted draw and shares one graph across the real distant silhouettes', () => {
  const attach = (obj: T.Object3D) => {
    const host = new T.Group()
    host.userData.vehicleHeat = createLiquidState()
    host.userData.registerVehicleDetail = () => () => {}
    host.add(obj)
    return host
  }
  const jet = new GameJet()
  const craft = [new HoverBody(LOWWING_SPEC, 2, true), new HoverBody(LOWWING_SPEC, 2, true, true),
    new HeritageHover(HERITAGE_DESIGNS[0], 2, true)]
  attach(jet.object)
  jet.far; jet.attach()
  for (const c of craft) { attach(c.object); c.showroom() }
  try {
    const paint = jet.far.material as T.MeshStandardNodeMaterial
    expect(paint.roughnessNode).toBeTruthy()
    for (const c of craft) {
      expect(c.object.children).toHaveLength(1)
      const mesh = c.object.children[0] as T.Mesh<T.BufferGeometry, T.MeshStandardNodeMaterial>
      const original = mesh.material
      c.setColors(0xcf613b, 0x441122)
      expect(mesh.material).toBe(original)
      expect(original.roughnessNode).toBe(paint.roughnessNode)
      expect(original.colorNode).toBe(paint.colorNode)
    }
  } finally { jet.dispose(); for (const c of craft) c.dispose() }
})

it.each([['WGSL', T.WGSLNodeBuilder], ['GLSL', T.GLSLNodeBuilder]] as const)(
  'builds the coated material in %s with ground lighting, a guarded waterline and no additional texture reads', (_, Builder) => {
    const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    Object.assign(renderer.backend, { renderer })
    renderer.hasFeature = () => false
    renderer.hasCompatibility = () => false
    const owner = new T.Group(), material = new T.MeshStandardNodeMaterial()
    material.userData.sharedShowroom = true
    const geometry = new T.BoxGeometry(), mesh = new T.Mesh(geometry, material)
    const scene = new T.Scene(), camera = new T.PerspectiveCamera()
    scene.add(owner); owner.add(mesh)
    try {
      const hemisphere = new T.HemisphereLight()
      scene.add(hemisphere)
      const build = (lights: T.Light[] = [hemisphere]) => {
        const b = new Builder(mesh, renderer) as unknown as { scene: T.Scene; camera: T.Camera; lightsNode: T.LightsNode;
          build(): void; fragmentShader: string; vertexShader: string }
        b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights(lights)
        b.build()
        return b
      }
      const reads = (s: string) => [...s.matchAll(/\b(?:texture\w*|texelFetch)\s*\(/g)].map(m => m[0])
      const stock = build(), unlit = build([])
      addWetSurface(material, owner, [wetDarkening('tyre', 1)])
      const builder = build()
      expect(builder.fragmentShader).toMatch(/if\s*\([^\n]*> 0\.001/)
      expect(builder.fragmentShader).toMatch(/smoothstep\(\s*-0\.12/)
      expect(builder.fragmentShader).toMatch(/smoothstep\(\s*0\.45/)
      const samplers = (s: string) => s.match(/\b(?:sampler(?:2D|Cube|Shadow)?|texture_(?:2d|cube)|texture_depth_2d)\b/g) ?? []
      expect(samplers(builder.fragmentShader)).toEqual(samplers(stock.fragmentShader))
      expect(samplers(build([]).fragmentShader)).toEqual(samplers(unlit.fragmentShader))
      expect(reads(builder.fragmentShader)).toEqual(reads(stock.fragmentShader))
      expect(reads(builder.vertexShader)).toEqual(reads(stock.vertexShader))
    } finally { material.dispose(); geometry.dispose() }
  },
)

/**
 * The graph a material's colour builds, as text: node kinds, literal values, and uniform
 * kinds only (a uniform's value is data, not shader code). Equal text, equal shader.
 */
function shapeOf(node: unknown, seen = new Map<unknown, number>()): string {
  if (!node || typeof node !== 'object') return String(node)
  if (seen.has(node)) return `#${seen.get(node)}`
  seen.set(node, seen.size)
  const n = node as { constructor: { name: string }; isConstNode?: boolean; isUniformNode?: boolean; value?: unknown; getChildren?: () => Iterable<unknown> }
  const own = n.isConstNode ? `=${JSON.stringify(n.value)}` : n.isUniformNode ? '(u)' : ''
  const kids = n.getChildren ? [...n.getChildren()].map((c) => shapeOf(c, seen)).join(',') : ''
  return `${n.constructor.name}${own}[${kids}]`
}

it('builds one shader for materials that differ only in how much a film darkens them', () => {
  const coated = (darkening: number[], merged = false) => {
    const m = new T.MeshStandardNodeMaterial({ roughness: 0.5 })
    addWetSurface(m, null, darkening)
    return m
  }
  // A jet's flap, gear and nozzle: one surface each, different amounts.
  const [a, b, c] = [coated([0.1]), coated([0.3025]), coated([0.035])]
  expect(shapeOf(a.colorNode)).toBe(shapeOf(b.colorNode))
  expect(shapeOf(b.colorNode)).toBe(shapeOf(c.colorNode))
  expect(shapeOf(a.roughnessNode)).toBe(shapeOf(c.roughnessNode))
  // Merged bodies: a table by surface, whatever the amounts and however many surfaces.
  const [d, e] = [coated([0.1, 0.34, 0.035]), coated([0.2, 0.1, 0.1, 0.34, 0.035])]
  expect(shapeOf(d.colorNode)).toBe(shapeOf(e.colorNode))
  // The amounts are still there, as uniform values.
  const values = (m: T.MeshStandardNodeMaterial) => {
    const out: unknown[] = []
    const walk = (x: unknown, seen = new Set<unknown>()) => {
      if (!x || typeof x !== 'object' || seen.has(x)) return
      seen.add(x)
      const n = x as { isUniformNode?: boolean; value?: unknown; array?: unknown[]; getChildren?: () => Iterable<unknown> }
      if (n.isUniformNode) out.push(n.array ?? n.value)
      if (n.getChildren) for (const k of n.getChildren()) walk(k, seen)
    }
    walk(m.colorNode)
    return out
  }
  expect(values(b)).toContainEqual(0.3025)
  // Padded with the first amount to the palette's sixteen slots (skins/palette.ts).
  expect(values(e).some((v) => Array.isArray(v) && v.length === 16 && v[0] === 0.2 && v[3] === 0.34 && v[15] === 0.2)).toBe(true)
})
