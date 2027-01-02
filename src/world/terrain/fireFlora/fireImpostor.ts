/**
 * Soft hemi-octahedral impostors for Fire flora (issue 1015).
 *
 * Kept separate from `conifers/coniferImpostor.ts` so Alpine conifer LOD work (#1109/#1256)
 * stays completely untouched while Fire's distant conifers, tree ferns, and cycads get:
 * - 4x4 supersampled soft bakes (128 texels per view by default) so thin branches and fronds stay crisp on phones
 * - below-horizon outer views (`y = 1 - r - FIRE_IMPOSTOR_DROP * r^2`, #2139) with an orthonormal camera
 *   basis so drivers look up into full conifer crowns instead of edge-on shelves, while aerial views stay intact
 * - premultiplied coverage division so filtered edges keep the plant's own colour and night lamps
 * - matched leaf lighting (`useLeafLighting`) and night hold (`holdPlantAtNight`)
 */
import * as THREE from 'three/webgpu'
import { recordStartupPhase } from '../../../core/diagnostics'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import {
  Fn, If, abs, attribute, cameraPosition, cameraViewMatrix, clamp, cos, cross, float, max,
  normalize, positionLocal, sin, sqrt, texture, uniform, uv, vec2, vec3, vec4, vertexColor,
  length, log2, varyingProperty, round, positionPrevious, output,
} from 'three/tsl'
import { CONIFER_ALPHA_CUTOFF } from '../conifers/coniferAtlas'
import {
  IMPOSTOR_FAR_BAND,
  IMPOSTOR_GRID,
  ditherThreshold,
  type ImpostorAtlas,
  type ImpostorUniforms,
  type ImpostorVariant,
} from '../conifers/coniferImpostor'
import { holdPlantAtNight } from '../barkGround'
import { useLeafLighting } from '../surfaceLook'

/** A soft bake reads a texel in this many places across and up, and keeps the share that is covered. */
export const FIRE_SOFT_READS = 4
/** Rows of frames a soft bake draws at a time (2 at <= 80 texels, 1 above so scratch stays <= 4096 px wide). */
const SOFT_ROWS = 2
const softRowsFor = (frame: number) => (frame > 80 ? 1 : SOFT_ROWS)

/** Outer views lie at the map's rim, below horizon, so drivers look up into full crowns (#2139). */
const viewAt = (i: number) => i / (IMPOSTOR_GRID - 1)

/**
 * Quadratic dip of the Fire impostor elevation curve (`y = 1 - r - c * r^2`, #2139).
 * Shifts the 8x8 outer ring from 0° (where parasol conifers collapse into stacked shelves) down to
 * -14°..-19.5° and places the next ring at +12.5°..+17.3°, keeping overhead rings near 51°..60°
 * and 80.5°..83.2° for Jet and Rey's wings without adding views, triangles, or textures.
 */
export const FIRE_IMPOSTOR_DROP = 0.25

/** Decode a Fire impostor grid coordinate (`cx, cy` in `0..1`) into its unit bake direction. */
export function fireImpostorDir(cx: number, cy: number): THREE.Vector3 {
  const u = cx * 2 - 1, v = cy * 2 - 1
  const px = (u + v) / 2, pz = (u - v) / 2
  const r = Math.abs(px) + Math.abs(pz)
  return new THREE.Vector3(px, 1 - r - FIRE_IMPOSTOR_DROP * r * r, pz).normalize()
}

/** Exact inverse of `fireImpostorDir` (CPU mirror of the shader lookup, clamped at the rim). */
export function fireImpostorCoord(d: THREE.Vector3): [number, number] {
  const a = Math.abs(d.x) + Math.abs(d.z)
  const y = Math.max(d.y, -FIRE_IMPOSTOR_DROP * a)
  const b = a + y
  const denom = Math.max(b + Math.sqrt(b * b + 4 * FIRE_IMPOSTOR_DROP * a * a), 1e-6)
  const inv = 2 / denom
  const px = d.x * inv, pz = d.z * inv
  return [(px + pz + 1) * 0.5, (px - pz + 1) * 0.5]
}

/** True orthonormal camera basis for all directions, including below-horizon views (`d.y < 0`). */
export function fireFrameBasis(d: THREE.Vector3): { right: THREE.Vector3; up: THREE.Vector3 } {
  const ref = Math.abs(d.y) > 0.999 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0)
  const right = new THREE.Vector3().crossVectors(ref, d).normalize()
  const up = new THREE.Vector3().crossVectors(d, right).normalize()
  return { right, up }
}

/** Shader counterpart of `fireFrameBasis`: stays orthonormal above and below the horizon. */
function fireImpostorBasis(toCam: THREE.Node<'vec3'>) {
  const view = normalize(toCam)
  const ref = abs(view.y).greaterThan(0.999).select(vec3(0, 0, -1), vec3(0, 1, 0))
  const right = normalize(cross(ref, view))
  const up = normalize(cross(view, right))
  return { right, up }
}

/** Octahedral encoding of a unit normal into two channels, y up (bake). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const octEncode = (Fn as any)(([n]: [any]) => {
  const s = abs(n.x).add(abs(n.y)).add(abs(n.z))
  const a = n.x.div(s), b = n.z.div(s)
  const sa = a.greaterThanEqual(0).select(float(1), float(-1)), sb = b.greaterThanEqual(0).select(float(1), float(-1))
  const fa = (float(1) as any).sub(abs(b)).mul(sa), fb = (float(1) as any).sub(abs(a)).mul(sb)
  return n.y.lessThan(0).select(vec2(fa, fb), vec2(a, b))
})

/** The inverse of octEncode (impostor). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const octDecode = (Fn as any)(([e]: [any]) => {
  const y = (float(1) as any).sub(abs(e.x)).sub(abs(e.y))
  const sx = e.x.greaterThanEqual(0).select(float(1), float(-1)), sz = e.y.greaterThanEqual(0).select(float(1), float(-1))
  const x = y.lessThan(0).select((float(1) as any).sub(abs(e.y)).mul(sx), e.x)
  const z = y.lessThan(0).select((float(1) as any).sub(abs(e.x)).mul(sz), e.y)
  return normalize(vec3(x, y, z))
})

/**
 * Bake Fire's three tall plant geometries softly from IMPOSTOR_GRID^2 directions into colour and normal atlases.
 * Alpha holds covered texel share; colour, normal, and baked night lights are stored premultiplied by coverage.
 */
export function bakeFireImpostors(
  renderer: THREE.WebGPURenderer,
  geometries: THREE.BufferGeometry[],
  sprays: THREE.Texture,
  frame: number,
  lights?: THREE.Node<'float'>,
): ImpostorAtlas {
  const t0 = performance.now()
  const n = IMPOSTOR_GRID, softRows = softRowsFor(frame)
  const blockRows = geometries.length > 12 ? 4 : geometries.length > 8 ? 3 : geometries.length > 3 ? 2 : 1
  const cols = Math.ceil(geometries.length / blockRows)
  const rows = Math.ceil(geometries.length / cols)
  const width = cols * n * frame, height = rows * n * frame
  const make = (srgb: boolean) => {
    // Depth lives on the soft-bake scratch target, not the final atlas.
    const target = new THREE.RenderTarget(width, height, { depthBuffer: false, generateMipmaps: true })
    target.texture.minFilter = THREE.LinearMipmapLinearFilter
    target.texture.magFilter = THREE.LinearFilter
    if (srgb) target.texture.colorSpace = THREE.SRGBColorSpace
    return target
  }
  const colorTarget = make(true), normalTarget = make(false)
  colorTarget.texture.name = 'Fire impostor colour'
  normalTarget.texture.name = 'Fire impostor normal'

  const colour = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide })
  const tex = texture(sprays, uv())
  colour.colorNode = tex.rgb.mul(vertexColor())
  colour.opacityNode = tex.a
  colour.alphaTest = CONIFER_ALPHA_CUTOFF

  const normals = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  normals.colorNode = vec3(octEncode(attribute('normal', 'vec3')).mul(0.5).add(0.5) as any, attribute('leafWarmth', 'vec2').x)
  normals.opacityNode = texture(sprays, uv()).a
  normals.alphaTest = CONIFER_ALPHA_CUTOFF
  if (lights) normals.outputNode = vec4(output.rgb, lights)

  const scene = new THREE.Scene()
  const variants: ImpostorVariant[] = []
  const m = new THREE.Matrix4(), basis = new THREE.Matrix4(), shift = new THREE.Matrix4(), place = new THREE.Matrix4()
  const meshes: THREE.InstancedMesh[] = []
  const parts: { mesh: THREE.InstancedMesh; variant: number; from: number }[] = []

  geometries.forEach((geometry, i) => {
    geometry.computeBoundingBox()
    const box = geometry.boundingBox!
    const centerY = (box.min.y + box.max.y) / 2
    const pos = geometry.getAttribute('position')
    let radius = 0
    for (let k = 0; k < pos.count; k++) {
      radius = Math.max(radius, Math.hypot(pos.getX(k), pos.getY(k) - centerY, pos.getZ(k)))
    }
    const halfWidth = radius
    const col = i % cols, row = Math.floor(i / cols)
    variants.push({ radius, halfWidth, centerY, col, row, upright: false })
    for (let from = 0; from < n; from += softRows) {
      const mesh = new THREE.InstancedMesh(geometry, colour, n * softRows)
      for (let fy = from; fy < from + softRows; fy++) for (let fx = 0; fx < n; fx++) {
        const d = fireImpostorDir(viewAt(fx), viewAt(fy))
        const { right, up } = fireFrameBasis(d)
        basis.set(right.x, right.y, right.z, 0, up.x, up.y, up.z, 0, d.x, d.y, d.z, 0, 0, 0, 0, 1)
        shift.makeTranslation(0, -centerY, 0)
        const cell = frame / (2 * radius)
        place.makeTranslation((col * n + fx + 0.5) * frame, (row * n + fy + 0.5) * frame, 0)
        m.copy(place).multiply(new THREE.Matrix4().makeScale(frame / (2 * halfWidth), cell, cell)).multiply(basis).multiply(shift)
        mesh.setMatrixAt((fy - from) * n + fx, m)
      }
      mesh.frustumCulled = false
      meshes.push(mesh)
      parts.push({ mesh, variant: i, from })
      scene.add(mesh)
    }
  })

  const depth = Math.max(...variants.map(v => v.radius)) * frame
  const camera = new THREE.OrthographicCamera(0, width, height, 0, -depth * 4, depth * 4)
  camera.position.z = depth * 2
  camera.updateProjectionMatrix()

  const previous = renderer.getRenderTarget()
  const clear = renderer.getClearColor(new THREE.Color()), clearAlpha = renderer.getClearAlpha()
  const autoClear = renderer.autoClear
  try {
    renderer.autoClear = true
    // Black with zero alpha adds nothing, so the block mean is premultiplied colour/normal/light.
    renderer.setClearColor(0x000000, 0)
    softBake(renderer, colorTarget, true, scene, camera, parts, variants, frame, softRows)
    for (const mesh of meshes) mesh.material = normals
    softBake(renderer, normalTarget, false, scene, camera, parts, variants, frame, softRows)
  } catch (error) {
    deferTextureDispose(colorTarget)
    deferTextureDispose(normalTarget)
    throw error
  } finally {
    // Restore the renderer even if a bake fails so the screen is never left bound to a bake target.
    renderer.setRenderTarget(previous)
    renderer.setClearColor(clear, clearAlpha)
    renderer.autoClear = autoClear
    for (const mesh of meshes) mesh.dispose()
    colour.dispose()
    normals.dispose()
  }
  // CPU time to submit all views. The GPU can finish alongside entry work.
  const end = recordStartupPhase('Fire tree picture submission', t0, `${variants.length} species at ${frame} texels`)
  return {
    color: colorTarget.texture, normal: normalTarget.texture, variants, cols, rows, frame, bakeMs: end - t0,
    dispose() { deferTextureDispose(colorTarget); deferTextureDispose(normalTarget) },
  }
}

function softBake(
  renderer: THREE.WebGPURenderer,
  target: THREE.RenderTarget,
  srgb: boolean,
  scene: THREE.Scene,
  camera: THREE.OrthographicCamera,
  parts: readonly { mesh: THREE.InstancedMesh; variant: number; from: number }[],
  variants: readonly ImpostorVariant[],
  frame: number,
  softRows: number,
): void {
  const n = IMPOSTOR_GRID, wide = n * frame, high = softRows * frame
  const scratch = new THREE.RenderTarget(wide * FIRE_SOFT_READS, high * FIRE_SOFT_READS, { depthBuffer: true, generateMipmaps: false })
  scratch.texture.name = 'Fire impostor soft bake'
  if (srgb) scratch.texture.colorSpace = THREE.SRGBColorSpace
  const mean = new THREE.NodeMaterial()
  mean.name = 'Fire impostor soft bake mean'
  mean.depthTest = false
  mean.depthWrite = false
  // Four bilinear reads on the centres of four 2x2 sub-blocks average all 16 scratch samples.
  const at = vec2(uv().x, uv().y.oneMinus()), dx = 1 / scratch.width, dy = 1 / scratch.height
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const read = (x: number, y: number): any => texture(scratch.texture, at.add(vec2(x * dx, y * dy)))
  mean.fragmentNode = read(-1, -1).add(read(1, -1)).add(read(-1, 1)).add(read(1, 1)).mul(0.25)
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(wide, high), mean)
  quad.frustumCulled = false
  const flat = new THREE.Scene()
  flat.add(quad)
  const close = camera.clone()
  try {
    parts.forEach(({ mesh, variant, from }, k) => {
      const { col, row } = variants[variant], left = col * wide, bottom = (row * n + from) * frame
      for (const part of parts) part.mesh.visible = part.mesh === mesh
      close.left = left; close.right = left + wide; close.bottom = bottom; close.top = bottom + high
      close.updateProjectionMatrix()
      renderer.autoClear = true
      renderer.setRenderTarget(scratch)
      renderer.render(scene, close)
      quad.position.set(left + wide / 2, bottom + high / 2, 0)
      renderer.autoClear = k === 0
      // Generate mipmaps only once on the final block.
      target.texture.mipmapsAutoUpdate = k === parts.length - 1
      renderer.setRenderTarget(target)
      renderer.render(flat, camera)
    })
  } finally {
    for (const part of parts) part.mesh.visible = true
    mean.dispose()
    quad.geometry.dispose()
    deferTextureDispose(scratch)
  }
}

/**
 * Material for Fire's soft-baked distant plants: divides premultiplied colour/normals/lights by coverage,
 * applies the complementary LOD dither mask (`keep`), and lights leaves & night lamps to match the 3D meshes.
 */
export function fireImpostorMaterial(
  atlas: ImpostorAtlas,
  uniforms: ImpostorUniforms,
  views: 2 | 3 = 3,
  keep?: THREE.Node<'bool'>,
  own?: (lights: THREE.Node<'float'>, colour: THREE.Node<'vec3'>, leaf: THREE.Node<'float'>, variant: THREE.Node<'float'>) => THREE.Node<'vec3'>,
  night?: { bounce?: number; leafFill?: number },
): THREE.MeshStandardNodeMaterial {
  const n = IMPOSTOR_GRID
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.82, metalness: 0, side: THREE.DoubleSide })
  material.name = 'Fire plant impostors'
  material.userData.foliage = true
  const tree = attribute('tree', 'vec4'), form = attribute('form', 'vec4')
  const near = uniform(uniforms.near.value).onRenderUpdate(() => uniforms.near.value)
  const band = uniform(uniforms.band.value).onRenderUpdate(() => uniforms.band.value)
  const worldSize = uniform(uniforms.worldSize.value).onRenderUpdate(() => uniforms.worldSize.value)
  const far = uniform(uniforms.far.value).onRenderUpdate(() => uniforms.far.value)

  const table = atlas.variants
  const pick = (f: (v: ImpostorVariant) => number) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let node: any = float(f(table[0]))
    for (let i = 1; i < table.length; i++) node = form.z.greaterThan(i - 0.5).select(float(f(table[i])), node)
    return node
  }
  const radius = pick(v => v.radius), halfWidth = pick(v => v.halfWidth), centerY = pick(v => v.centerY)
  const col = pick(v => v.col), row = pick(v => v.row)

  const uvA = varyingProperty('vec2', 'vImpostorUVA')
  const uvB = varyingProperty('vec2', 'vImpostorUVB')
  const uvC = views === 3 ? varyingProperty('vec2', 'vImpostorUVC') : null
  const weights = varyingProperty(views === 3 ? 'vec3' : 'vec2', 'vImpostorWeights')
  const fade = varyingProperty('float', 'vImpostorFade')
  const yawV = varyingProperty('float', 'vImpostorYaw')
  const coverageGain = varyingProperty('float', 'vImpostorCoverage')
  const tinted = varyingProperty('vec2', 'vImpostorTint')
  const tint = tinted.x

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  material.positionNode = Fn((_: unknown[], builder: any) => {
    const girth = form.x, height = form.y, yaw = tree.w
    const base = tree.xyz.toVar()
    If(worldSize.greaterThan(0), () => {
      base.x.addAssign(worldSize.mul(round(cameraPosition.x.sub(base.x).div(worldSize))))
      base.z.addAssign(worldSize.mul(round(cameraPosition.z.sub(base.z).div(worldSize))))
    })
    const center = base.add(vec3(0, centerY.mul(height), 0))
    const toCam = cameraPosition.sub(center).toVar()
    const dist = length(cameraPosition.sub(base))
    const c = cos(yaw), s = sin(yaw)
    const local = vec3(c.mul(toCam.x).sub(s.mul(toCam.z)), toCam.y, s.mul(toCam.x).add(c.mul(toCam.z)))
    const d = normalize(local.div(vec3(girth, height, girth)))
    const a = abs(d.x).add(abs(d.z))
    const y = max(d.y, a.mul(-FIRE_IMPOSTOR_DROP))
    const b = a.add(y)
    const inv = float(2).div(max(b.add(sqrt(b.mul(b).add(a.mul(a).mul(4 * FIRE_IMPOSTOR_DROP)))), 1e-6))
    const px = d.x.mul(inv), pz = d.z.mul(inv)
    // Soft atlas places outer views right on the rim (0..n-1), below horizon so drivers look up into full crowns (#2139).
    const place = vec2(px.add(pz).add(1).mul(0.5), px.sub(pz).add(1).mul(0.5))
    const g = clamp(place.mul(n - 1), 0, n - 1).toVar()
    const c0 = clamp(g.floor(), 0, n - 2), f = g.sub(c0).clamp(0, 1)
    const upper = f.x.add(f.y).greaterThan(1)
    const cellA = upper.select(c0.add(vec2(1, 1)), c0)
    const cellB = c0.add(vec2(1, 0)), cellC = c0.add(vec2(0, 1))
    const wA = upper.select(f.x.add(f.y).sub(1), float(1).sub(f.x).sub(f.y))
    const wB = upper.select(float(1).sub(f.y), f.x)
    const wC = upper.select(float(1).sub(f.x), f.y)

    const { right, up } = fireImpostorBasis(toCam)
    const corner = positionLocal.xy
    const shown = dist.greaterThan(near).and(dist.lessThan(far)).select(float(1), float(0))
    const world = center.add(right.mul(corner.x.mul(halfWidth).mul(girth).mul(shown))).add(up.mul(corner.y.mul(radius).mul(height).mul(shown)))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const frameUV = (cell: any) => {
      const xy = vec2(col, row).mul(n).add(cell).add(corner.mul(0.5).add(0.5)).div(vec2(atlas.cols * n, atlas.rows * n))
      return vec2(xy.x, xy.y.oneMinus())
    }
    if (views === 3) {
      uvA.assign(frameUV(cellA))
      uvB.assign(frameUV(cellB))
      uvC!.assign(frameUV(cellC))
      weights.assign(vec3(wA, wB, wC))
    } else {
      const dropA = wA.lessThan(wB).and(wA.lessThan(wC)), dropB = wB.lessThanEqual(wA).and(wB.lessThan(wC))
      const first = dropA.select(cellB, cellA), second = dropA.or(dropB).select(cellC, cellB)
      const w1 = dropA.select(wB, wA), w2 = dropA.or(dropB).select(wC, wB)
      const dropped = dropA.select(wA, dropB.select(wB, wC))
      const firstWeight = w1.sub(dropped).max(1e-5)
      const secondWeight = w2.sub(dropped).max(1e-5)
      const total = firstWeight.add(secondWeight)
      uvA.assign(frameUV(first))
      uvB.assign(frameUV(second))
      // Quintic smoothstep holds the dominant view crisp near 15 to 25 m while keeping C2 smooth
      // rotation across hemi-octahedral seams (#1700).
      const t = firstWeight.div(total)
      const w = t.mul(t).mul(t).mul(t.mul(t.mul(6).sub(15)).add(10))
      weights.assign(vec2(w, w.oneMinus()))
    }
    const farBand = far.mul(IMPOSTOR_FAR_BAND.share).clamp(IMPOSTOR_FAR_BAND.min, IMPOSTOR_FAR_BAND.max)
    fade.assign(clamp(dist.sub(near).div(band), 0, 1).mul(clamp(far.sub(dist).div(farBand), 0, 1)))
    yawV.assign(yaw)
    tinted.assign(vec2(form.w, form.z))
    const pixels = radius.mul(height).mul(2).div(dist).mul(400)
    const level = max(float(0), log2(float(atlas.frame).div(max(pixels, 1))))
    coverageGain.assign(level.mul(0.15).add(1))
    if (builder.needsPreviousData()) positionPrevious.assign(world)
    return world
  })()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const blend = (map: THREE.Texture): any => {
    const two = texture(map, uvA).mul(weights.x).add(texture(map, uvB).mul(weights.y))
    return uvC ? two.add(texture(map, uvC).mul((weights as any).z)) : two
  }
  const colorTex = blend(atlas.color)
  const share = max(colorTex.a, 1 / 255)
  const albedo = colorTex.rgb.div(share)
  const normalTex = blend(atlas.normal).div(share)

  material.colorNode = albedo.mul(vec3(tint, tint.mul(0.98), tint.mul(0.94)))
  const shown = fade.greaterThanEqual(ditherThreshold())
  material.maskNode = keep ? keep.and(shown) : shown
  material.opacityNode = colorTex.a.mul(coverageGain)
  material.alphaTest = CONIFER_ALPHA_CUTOFF
  material.alphaToCoverage = true
  material.normalNode = Fn(() => {
    const local = octDecode(normalTex.xy.mul(2).sub(1))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c: any = cos(yawV), s: any = sin(yawV)
    const world = vec3(c.mul(local.x).add(s.mul(local.z)), local.y, s.mul(local.x).negate().add(c.mul(local.z)))
    return normalize(cameraViewMatrix.mul(vec4(normalize(world), 0)).xyz)
  })()
  if (own) {
    material.emissiveNode = own(normalTex.a, albedo, normalTex.z, tinted.y)
    useLeafLighting(material, normalTex.z)
    holdPlantAtNight(
      material,
      normalTex.z,
      undefined,
      night?.bounce ?? 0,
      night?.leafFill !== undefined ? float(night.leafFill) : undefined,
    )
  }
  return material
}
