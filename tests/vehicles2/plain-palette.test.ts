// Unmerged plain parts and distant silhouettes drawn by the merged bodies' palette shader
// (skins/sharedPlain.ts). Bugs it catches: an unmerged part, a far faced copy or a silhouette
// building a program of its own (70 to 80 KB of WGSL each on a cold entry); a part drawn with a
// colour copied when it was made, so a later recolour misses it; a textured or see-through part
// forced into the palette, which cannot draw it; a second vehicle's glass building the shader again.
import { afterEach, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { vehicleShading } from '../../src/core/quality'
import { HoverBody } from '../../src/vehicles/hover/HoverBody'
import { LOWWING_SPEC } from '../../src/vehicles/hover/lowwing'
import { GameJet } from '../../src/vehicles/jetgen/GameJet'
import { createLiquidState } from '../../src/vehicles/lava'
import { mergeStatic, type VehicleDetail } from '../../src/vehicles/skins/mergeStatic'
import { applySharedPlainShowroom, getPackedSources } from '../../src/vehicles/skins/sharedPlain'
import { setRole } from '../../src/vehicles/skins/showroom'
import { isWaterHalfMaterial } from '../../src/world/water/sideOfSurface'

afterEach(() => { params.set(vehicleShading.def.id, vehicleShading.def.default) })

type Drawn = T.Mesh<T.BufferGeometry, T.MeshStandardNodeMaterial>

function owner() {
  const owner = new T.Group()
  owner.userData.vehicleHeat = createLiquidState()
  const callbacks = new Set<VehicleDetail>()
  owner.userData.registerVehicleDetail = (fn: VehicleDetail) => { callbacks.add(fn); return () => callbacks.delete(fn) }
  const at = (distance: number, remote: boolean) => callbacks.forEach(fn => fn(distance, remote, 2))
  return { owner, at }
}

function craft() {
  const { owner: vehicle, at } = owner(), root = new T.Group(), body = new T.Group()
  const plain = (color: number, role: Parameters<typeof setRole>[1], extra: T.MeshStandardMaterialParameters = {}) =>
    new T.Mesh(new T.BoxGeometry(), setRole(new T.MeshStandardMaterial({ color, roughness: .5, ...extra }), role))
  body.add(plain(0x3355aa, 'paint'), plain(0x222222, 'trim', { roughness: .8 }))
  mergeStatic(body)
  const fin = plain(0xaa3322, 'paint', { roughness: .3, metalness: .6 })
  const nozzle = plain(0xc0c8d0, 'chrome', { metalness: 1, roughness: .14, side: T.DoubleSide })
  const decal = plain(0xffffff, 'paint', { map: new T.DataTexture(new Uint8Array(4), 1, 1) })
  const glass = plain(0xffffff, 'glass', { transparent: true, opacity: .4 })
  root.add(body, fin, nozzle, decal, glass); vehicle.add(root)
  const sources = { fin: fin.material, nozzle: nozzle.material }
  const dispose = applySharedPlainShowroom(root)
  const merged = body.getObjectByName('Merged static surfaces') as Drawn
  return { merged, fin: fin as T.Mesh as Drawn, nozzle: nozzle as T.Mesh as Drawn, decal, glass, sources, at, dispose }
}

/** Both shaders a mesh builds, in WGSL, with a sky light (the wet film adds ground bounce for it). */
function wgsl(mesh: T.Mesh): string {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  renderer.hasCompatibility = () => false
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(), sky = new T.HemisphereLight()
  let top: T.Object3D = mesh
  while (top.parent) top = top.parent
  scene.add(top, sky)
  try {
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as { scene: T.Scene; camera: T.Camera; lightsNode: T.LightsNode; build(): void; fragmentShader: string; vertexShader: string }
    b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights([sky])
    b.build()
    return b.vertexShader + '\n' + b.fragmentShader
  } finally { scene.remove(top) }
}

it('draws an unmerged plain part with the merged body\'s shader, reading its own live paint', () => {
  params.set(vehicleShading.def.id, 0)
  const { merged, fin, decal, glass, sources, at, dispose } = craft()
  try {
    at(5, false)
    expect(merged).toBeTruthy()
    expect(fin.material.userData.paletteDrawn).toBe(true)
    expect(fin.material.side).toBe(T.FrontSide)
    expect(wgsl(fin)).toBe(wgsl(merged))
    expect(Array.from(fin.geometry.getAttribute('surfaceId').array).every(v => v === 0)).toBe(true)
    // Recolouring the vehicle recolours the part: the shared palette reads the part's own live source.
    expect(fin.material).toBe(merged.material)
    expect(getPackedSources(fin)?.[0].color).toBe(sources.fin.color)
    // Parts the palette cannot draw keep a material of their own.
    for (const m of [decal.material, glass.material] as T.Material[]) expect(m.userData.paletteDrawn).toBeUndefined()
  } finally { dispose() }
})

it('gives every vehicle\'s own see-through part one shader graph, each with its own colour', () => {
  params.set(vehicleShading.def.id, 0)
  const pane = (color: number) => {
    const { owner: vehicle, at } = owner(), root = new T.Group()
    const mesh = new T.Mesh(new T.BoxGeometry(), setRole(new T.MeshStandardMaterial({ color, transparent: true, opacity: .86 }), 'trim'))
    root.add(mesh); vehicle.add(root)
    const source = mesh.material, dispose = applySharedPlainShowroom(root)
    at(5, false)
    return { material: mesh.material as T.Material as T.MeshStandardNodeMaterial, source, dispose }
  }
  const a = pane(0x030508), b = pane(0x884422)
  try {
    expect(a.material).not.toBe(b.material)
    expect(isWaterHalfMaterial(a.material)).toBe(true)
    // Three looks a built shader up by this key.
    expect(b.material.customProgramCacheKey()).toBe(a.material.customProgramCacheKey())
    expect(b.material.color).toBe(b.source.color)
    expect(b.material.emissive).toBe(b.source.emissive)
  } finally { a.dispose(); b.dispose() }
})

it('draws a far faced copy with the same shader, reading the part it copies', () => {
  params.set(vehicleShading.def.id, 0)
  const { merged, nozzle, sources, at, dispose } = craft()
  try {
    at(5, false)
    expect(nozzle.material.side).toBe(T.DoubleSide)
    at(200, true)
    const faced = nozzle.material
    expect(faced.side).toBe(T.FrontSide)
    expect(faced.userData.paletteDrawn).toBe(true)
    expect(wgsl(nozzle)).toBe(wgsl(merged))
    expect(faced).toBe(merged.material)
    expect(getPackedSources(nozzle)?.[0].color).toBe(sources.nozzle.color)
    at(5, true)
    expect(nozzle.material.side).toBe(T.DoubleSide)
  } finally { dispose() }
})

it('draws the distant silhouettes, dressed once attached, with the plain parts\' shader at shading 0 and pooled merged showroom at shading >= 1', () => {
  params.set(vehicleShading.def.id, 0)
  const part = craft()
  const hover = new HoverBody(LOWWING_SPEC, 2, true), jet = new GameJet()
  const a = owner(), b = owner()
  a.owner.add(hover.object); b.owner.add(jet.object)
  try {
    part.at(5, false)
    hover.showroom()
    jet.far; jet.attach()
    a.at(200, true); b.at(200, true)
    hover.setColors(0x123456, 0x654321); jet.setColors('#abcdef', '#fedcba')
    const outlines = [hover.object.children[0] as Drawn, jet.far as unknown as Drawn]
    for (const outline of outlines) {
      expect(outline.receiveShadow).toBe(true)
      expect(outline.material.userData.nightReadable).toBe(true)
      expect(outline.material.userData.lavaGlow).toBe(true)
      expect(wgsl(outline)).toBe(wgsl(part.fin))
    }
    expect(getPackedSources(outlines[0])?.[0].color.getHex()).toBe(0x123456)
    expect(getPackedSources(outlines[1])?.[0].color.getHexString()).toBe('abcdef')

    // At shading >= 1, distant silhouettes stay on the compiled merged showroom pipeline (#151).
    params.set(vehicleShading.def.id, 2)
    a.at(200, true); b.at(200, true)
    for (const outline of outlines) {
      expect(outline.material.userData.mergedPalette).toBe(true)
    }
  } finally { part.dispose(); hover.dispose(); jet.dispose() }
})

/** A merged body of `n` surfaces (distinct colours), dressed with the shared plain paint. */
function bodyOf(n: number) {
  const { owner: vehicle, at } = owner(), root = new T.Group(), body = new T.Group()
  for (let i = 0; i < n; i++) {
    const mesh = new T.Mesh(new T.BoxGeometry(), setRole(new T.MeshStandardMaterial({ color: new T.Color(i / n, 1 - i / n, .5), roughness: .2 + i * .03 }), i % 3 ? 'paint' : 'trim'))
    mesh.position.x = i * 2
    body.add(mesh)
  }
  mergeStatic(body)
  root.add(body); vehicle.add(root)
  const dispose = applySharedPlainShowroom(root)
  return { merged: body.getObjectByName('Merged static surfaces') as Drawn, at, dispose }
}

it('draws a body of up to sixteen surfaces (Omega\'s has fourteen) with the one palette shader', () => {
  params.set(vehicleShading.def.id, 0)
  const small = bodyOf(2), omegaLike = bodyOf(14), over = bodyOf(17)
  try {
    for (const b of [small, omegaLike, over]) b.at(5, false)
    const shared = wgsl(small.merged)
    expect(shared).toContain('vPackColor')
    expect(wgsl(omegaLike.merged)).toBe(shared)
    // Past the palette a body still draws, with a graph of its own.
    expect(wgsl(over.merged)).not.toBe(shared)
    expect(Math.max(...Array.from(omegaLike.merged.geometry.getAttribute('surfaceId').array as ArrayLike<number>))).toBe(13)
  } finally { small.dispose(); omegaLike.dispose(); over.dispose() }
})

it('gives a far vehicle\'s instanced parts the palette and its coated glass the plain glass shader, and leaves them near', () => {
  // Omega's wheels and the Cyber's spinning parts are instanced; the Cyber's glass is clear-coated,
  // Omega's is not. Far away both glasses draw one shader and the wheels the body's palette.
  params.set(vehicleShading.def.id, 0)
  const { owner: vehicle, at } = owner(), root = new T.Group(), body = new T.Group()
  body.add(new T.Mesh(new T.BoxGeometry(), setRole(new T.MeshStandardMaterial({ color: 0x3355aa }), 'paint')), new T.Mesh(new T.BoxGeometry(), setRole(new T.MeshStandardMaterial({ color: 0x222222 }), 'trim')))
  mergeStatic(body)
  const wheelSource = setRole(new T.MeshStandardMaterial({ color: 0x909090, roughness: .3, metalness: .9 }), 'chrome')
  const wheels = new T.InstancedMesh(new T.BoxGeometry(), wheelSource, 4)
  const coated = setRole(new T.MeshPhysicalMaterial({ color: 0x030508, roughness: .04, metalness: .16, clearcoat: 1, clearcoatRoughness: .02, ior: 1.52, transparent: true, opacity: .88, depthWrite: false, side: T.DoubleSide }), 'trim')
  const plainGlass = setRole(new T.MeshStandardMaterial({ color: 0x030508, roughness: .04, metalness: .16, transparent: true, opacity: .86, depthWrite: false, side: T.DoubleSide }), 'trim')
  coated.userData.glass = plainGlass.userData.glass = true
  const cyberGlass = new T.Mesh(new T.BoxGeometry(), coated), omegaGlass = new T.Mesh(new T.BoxGeometry(), plainGlass)
  root.add(body, wheels, cyberGlass, omegaGlass); vehicle.add(root)
  const dispose = applySharedPlainShowroom(root)
  try {
    at(5, true)
    const nearWheels = wheels.material as T.Material, nearGlass = cyberGlass.material as T.Material
    expect(nearWheels.userData.paletteDrawn).toBeUndefined()
    expect(nearGlass).toBeInstanceOf(T.MeshPhysicalNodeMaterial)
    at(200, true)
    const merged = body.getObjectByName('Merged static surfaces') as Drawn
    const fragment = (mesh: T.Mesh) => { const all = wgsl(mesh); return all.slice(all.indexOf('@fragment')).replace(/node(Uniform|Const|Var)\d+/g, 'node$1') }
    // The wheels: the body's palette, reading the wheels' own paint.
    const farWheels = wheels.material as unknown as T.MeshStandardNodeMaterial
    expect(farWheels.userData.paletteDrawn).toBe(true)
    expect(farWheels).toBe(merged.material)
    expect(getPackedSources(wheels)?.[0].color).toBe(wheelSource.color)
    expect(fragment(wheels)).toBe(fragment(merged))
    // The coated glass: a standard material, no coat, the same shader as the uncoated glass.
    const farGlass = cyberGlass.material as unknown as T.MeshStandardNodeMaterial
    expect(farGlass).not.toBeInstanceOf(T.MeshPhysicalNodeMaterial)
    expect(farGlass.transparent).toBe(true); expect(farGlass.side).toBe(T.DoubleSide); expect(farGlass.opacity).toBe(.88)
    expect(farGlass.color.getHex()).toBe(coated.color.getHex())
    expect(isWaterHalfMaterial(farGlass)).toBe(true)
    expect(isWaterHalfMaterial(omegaGlass.material)).toBe(true)
    expect(wgsl(cyberGlass)).toBe(wgsl(omegaGlass))
    // Near again: the parts' own materials, as they were.
    at(5, true)
    expect(wheels.material).toBe(nearWheels); expect(cyberGlass.material).toBe(nearGlass)
  } finally { dispose() }
})
