/**
 * Contact shadows (issue 488). The owner saw dark speckle on open ground that stayed put on the
 * screen while the world moved under it. These hold what a player would see:
 *   - open flat ground never shadows itself, whatever the sun's height or bearing;
 *   - a real shadow stays on the ground under the rock that casts it as the camera moves;
 *   - ground the sun is below gets nothing, and the march is skipped at zero strength;
 *   - the shader builds for WebGPU and WebGL 2, once.
 * The march is held on its CPU reference (contactShadowModel.ts), which the shader follows step
 * for step; the shader itself is seen only in a browser.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { Node, DepthTexture, DirectionalLight, GLSLNodeBuilder, HalfFloatType, NodeMaterial, PerspectiveCamera, QuadMesh, RenderTarget, Scene, Texture, Vector3, Vector4, WebGPUCoordinateSystem, WebGPURenderer, WGSLNodeBuilder, type NodeBuilder } from 'three/webgpu'
import { lightPosition, lightTargetPosition, texture } from 'three/tsl'
import { contactJitter, contactOcclusion, viewPosition, type ContactSettings, type DepthBuffer } from '../../src/fx/post/contactShadowModel'
import { ContactShadowNode } from '../../src/fx/post/ContactShadowNode'
import { postContact, postContactBias, postContactFar, postContactLength, postContactSteps, postContactThickness } from '../../src/fx/post/params'
import { presetFor, type QualityLevel } from '../../src/core/quality'

const W = 240, H = 136
const deg = Math.PI / 180
const settings = (): ContactSettings => {
  const s = {
    length: postContactLength.value, steps: postContactSteps.value, far: postContactFar.value,
    thickness: postContactThickness.value, normalBias: postContactBias.value,
  }
  for (const v of Object.values(s)) expect(Number.isFinite(v)).toBe(true)
  return s
}

interface Rock { c: Vector3; r: number }
interface View { buf: DepthBuffer; normals: Vector3[]; camera: PerspectiveCamera }

/** Ray casts flat ground (y = 0) and round rocks into a 24-bit depth buffer, as the prepass would. */
function raster(at: Vector3, pitch: number, yaw: number, rocks: Rock[] = []): View {
  const camera = new PerspectiveCamera(60, W / H, 0.1, 20000)
  camera.coordinateSystem = WebGPUCoordinateSystem
  camera.position.copy(at)
  camera.rotation.set(pitch, yaw, 0, 'YXZ')
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld()
  const buf: DepthBuffer = { width: W, height: H, raw: new Float32Array(W * H), near: camera.near, far: camera.far, proj: camera.projectionMatrix.clone(), projInv: camera.projectionMatrixInverse.clone() }
  const normals: Vector3[] = []
  const o = camera.position, dir = new Vector3(), hit = new Vector3(), clip = new Vector4()
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    dir.copy(viewPosition(buf, (x + 0.5) / W, (y + 0.5) / H, 0.999999)).normalize().transformDirection(camera.matrixWorld)
    let best = dir.y < 0 ? -o.y / dir.y : Infinity
    const n = new Vector3(0, 1, 0)
    for (const r of rocks) {
      const oc = o.clone().sub(r.c), b = oc.dot(dir), disc = b * b - oc.lengthSq() + r.r * r.r
      const t = disc > 0 ? -b - Math.sqrt(disc) : -1
      if (t > 0 && t < best) { best = t; n.copy(o).addScaledVector(dir, t).sub(r.c).normalize() }
    }
    const i = y * W + x
    normals.push(n.transformDirection(camera.matrixWorldInverse))
    if (!Number.isFinite(best)) { buf.raw[i] = 1; continue }
    hit.copy(o).addScaledVector(dir, best).applyMatrix4(camera.matrixWorldInverse)
    clip.set(hit.x, hit.y, hit.z, 1).applyMatrix4(camera.projectionMatrix)
    buf.raw[i] = Math.min(1 - 2 ** -24, Math.round((clip.z / clip.w) * 2 ** 24) / 2 ** 24)
  }
  return { buf, normals, camera }
}

const sunToward = (elevation: number, bearing: number) =>
  new Vector3(Math.sin(bearing) * Math.cos(elevation), Math.sin(elevation), -Math.cos(bearing) * Math.cos(elevation))

function occlusion(v: View, sunWorld: Vector3, frame = 0, temporal = false): Float32Array {
  const light = sunWorld.clone().normalize().transformDirection(v.camera.matrixWorldInverse)
  const out = new Float32Array(W * H), s = settings()
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    out[y * W + x] = contactOcclusion(v.buf, x, y, v.normals[y * W + x], light, s, contactJitter(x, y, frame, temporal))
  }
  return out
}

function worldAt(v: View, i: number): Vector3 {
  const x = i % W, y = Math.floor(i / W)
  return viewPosition(v.buf, (x + 0.5) / W, (y + 0.5) / H, v.buf.raw[i]).applyMatrix4(v.camera.matrixWorld)
}

describe('contact shadows on open ground', () => {
  it('flat ground does not shadow itself under a grazing or high sun, from any bearing', () => {
    // The chase camera's range of heights and pitches, the Moon's low sun included.
    for (const [height, pitch] of [[1.4, -3], [2.2, -6], [5, -15]] as const) {
      const v = raster(new Vector3(0, height, 0), pitch * deg, 0)
      for (const elevation of [3, 8, 15, 25, 45, 70]) {
        for (let bearing = 0; bearing < 360; bearing += 45) {
          for (const frame of [0, 17]) {
            const occ = occlusion(v, sunToward(elevation * deg, bearing * deg), frame, frame > 0)
            const dark = occ.reduce((n, o) => n + (o > 0 ? 1 : 0), 0)
            expect(dark, `camera ${height} m pitch ${pitch}, sun ${elevation} deg at ${bearing} deg`).toBe(0)
          }
        }
      }
    }
  })

  it('casts a shadow from a rock, and the shadow stays on the ground as the camera drives', () => {
    const rocks = [{ c: new Vector3(0.8, 0.25, -9), r: 0.5 }]
    // The sun ahead and to the left, so the shadow falls on the rock's near side, where a
    // screen-space march can see it (behind the rock the depth buffer has nothing to offer).
    const sun = sunToward(20 * deg, -25 * deg)
    const before = raster(new Vector3(0, 2.2, 0), -6 * deg, 0, rocks)
    const after = raster(new Vector3(0.3, 2.2, -2.5), -6 * deg, 4 * deg, rocks)
    const a = occlusion(before, sun), b = occlusion(after, sun)
    const shadowedGround = (v: View, occ: Float32Array) => [...occ.keys()].filter(i => occ[i] > 0.5 && worldAt(v, i).y < 0.01)
    const inA = shadowedGround(before, a), inB = shadowedGround(after, b)
    expect(inA.length).toBeGreaterThan(5)
    expect(inB.length).toBeGreaterThan(5)
    // The same ground points are in shadow: each ground point shadowed after the drive, seen
    // from where the camera was, lands on or beside a texel that was shadowed then.
    const near = inB.filter(i => {
      const p = worldAt(after, i).applyMatrix4(before.camera.matrixWorldInverse)
      const c = new Vector4(p.x, p.y, p.z, 1).applyMatrix4(before.camera.projectionMatrix)
      const x = Math.floor((c.x / c.w * 0.5 + 0.5) * W), y = Math.floor((0.5 - c.y / c.w * 0.5) * H)
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const j = (y + dy) * W + x + dx
        if (x + dx >= 0 && x + dx < W && y + dy >= 0 && y + dy < H && a[j] > 0.5) return true
      }
      return false
    })
    expect(near.length / inB.length).toBeGreaterThan(0.8)
    // While their screen positions are not the same: the pattern is not fixed to the screen.
    const setA = new Set(inA)
    expect(inB.filter(i => setA.has(i)).length / inB.length).toBeLessThan(0.5)
  })

  it('draws nothing on ground the sun is below', () => {
    // With the sun below the horizon PostChain also takes the strength to zero (sunUp), which
    // skips the pass: see the next block.
    const v = raster(new Vector3(0, 2.2, 0), -6 * deg, 0)
    for (const elevation of [-2, -20]) {
      expect(occlusion(v, sunToward(elevation * deg, 30 * deg)).every(o => o === 0)).toBe(true)
    }
  })
})

describe('contact shadow pass', () => {
  const light = () => { const l = new DirectionalLight(); l.position.set(1, 2, 1); return l }

  it('is skipped at zero strength once built, and drawn while the screen is covered', () => {
    let covered = false
    const node = new ContactShadowNode(texture(new DepthTexture(16, 16)), texture(new Texture()), new PerspectiveCamera(), light(), { temporal: true, covered: () => covered })
    try {
      node.strength.value = 0
      expect(node.shouldDraw()).toBe(true) // the first frame builds the pipeline
      ;(node as unknown as { warmed: boolean }).warmed = true
      expect(node.shouldDraw()).toBe(false)
      covered = true
      expect(node.shouldDraw()).toBe(true)
      covered = false
      node.strength.value = 0.4
      expect(node.shouldDraw()).toBe(true)
    } finally { node.dispose() }
  })

  describe.each([['WGSL', WGSLNodeBuilder], ['GLSL', GLSLNodeBuilder]] as const)('in %s', (_name, Builder) => {
    it('builds, and a second reader does not rebuild it', () => {
      const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
      Object.assign(renderer, { _bindings: undefined })
      Object.assign(renderer.backend, { renderer })
      renderer.hasFeature = () => false
      renderer.hasCompatibility = () => false
      const camera = new PerspectiveCamera()
      const node = new ContactShadowNode(texture(new DepthTexture(16, 16)), texture(new Texture()), camera, light(), { temporal: true })
      const { _material: material } = node as unknown as { _material: NodeMaterial }
      expect(material.name).toBe('SSS') // covered entry builds it under this name (coveredPipelines.ts)
      const reader = () => {
        const builder = new Builder(new QuadMesh(new NodeMaterial()), renderer)
        Object.assign(builder, { camera, scene: new Scene() })
        return builder as unknown as NodeBuilder
      }
      try {
        const out = node.setup(reader())
        const version = material.version
        const builder = new Builder(new QuadMesh(material), renderer)
        Object.assign(builder, { camera, scene: new Scene() })
        const native = builder as unknown as { build(): void; fragmentShader: string }
        native.build()
        expect(native.fragmentShader.length).toBeGreaterThan(500)
        expect(node.setup(reader())).toBe(out)
        expect(material.version).toBe(version)
      } finally { node.dispose() }
    })
  })
})

/**
 * The march's inputs as the game provides them, checked against what contactShadowModel assumes.
 * Round 2 of issue 488: the first capture showed a blank contact buffer and these were the
 * suspects. What a CPU cannot check: the values a GPU actually writes and reads.
 */
describe('contact shadow inputs', () => {
  const renderer = (forceWebGL = false) => {
    const r = new WebGPURenderer({ canvas: {} as HTMLCanvasElement, forceWebGL })
    Object.assign(r, { _bindings: undefined })
    Object.assign(r.backend, { renderer: r })
    r.hasFeature = () => false
    r.hasCompatibility = () => false
    return r
  }
  const fragment = (r: WebGPURenderer, Builder: typeof WGSLNodeBuilder | typeof GLSLNodeBuilder) => {
    const camera = new PerspectiveCamera()
    const depth = new DepthTexture(16, 16)
    const normals = new RenderTarget(16, 16, { depthTexture: depth }).texture
    const node = new ContactShadowNode(texture(depth), texture(normals), camera, new DirectionalLight(), { temporal: true })
    const reader = new Builder(new QuadMesh(new NodeMaterial()), r)
    Object.assign(reader, { camera, scene: new Scene() })
    node.setup(reader as unknown as NodeBuilder)
    const builder = new Builder(new QuadMesh((node as unknown as { _material: NodeMaterial })._material), r)
    Object.assign(builder, { camera, scene: new Scene() })
    const native = builder as unknown as { build(): void; fragmentShader: string }
    native.build()
    node.dispose()
    return native.fragmentShader
  }

  it('shadows no member of three\'s Node with its own fields', () => {
    // A field named like a Node method (debug, length, and the other chained TSL methods) hides
    // that method from three's own code that calls it on any node.
    const node = new ContactShadowNode(texture(new DepthTexture(16, 16)), texture(new Texture()), new PerspectiveCamera(), new DirectionalLight(), { temporal: false })
    const probe = new Node()
    try {
      const clashes = Object.keys(node).filter(k => k in probe && !Object.hasOwn(probe, k))
      expect(clashes).toEqual([])
    } finally { node.dispose() }
  })

  it('reads the light in world space and turns it to view space once', () => {
    // lightPosition and lightTargetPosition are world positions (three's Lights.js reads
    // matrixWorld), so a light under a moved parent still gives the true direction.
    const parent = new Scene(), light = new DirectionalLight()
    parent.position.set(40, -7, 12)
    light.position.set(300, 400, 0)
    parent.add(light, light.target)
    parent.updateMatrixWorld(true)
    const position = lightPosition(light) as unknown as { value: Vector3; update(frame: object): void }
    const target = lightTargetPosition(light) as unknown as { value: Vector3; update(frame: object): void }
    position.update({}); target.update({})
    expect(position.value.clone().sub(target.value).normalize().distanceTo(new Vector3(3, 4, 0).normalize())).toBeLessThan(1e-9)
    // and the shader multiplies that difference by the view matrix once, nothing else.
    const wgsl = fragment(renderer(), WGSLNodeBuilder)
    expect(wgsl.match(/vec4<f32>\(\s*\(\s*[\w.]+\s*-\s*[\w.]+\s*\),\s*0\.0\s*\)/g)?.length).toBe(1)
  })

  it('takes normals from a signed float target, as written', () => {
    // The prepass writes normalView into its own colour target, typed by the renderer's output
    // buffer type: half float by default, so negative components survive. The game never sets
    // another type. The march reads the normal raw (no unpacking), as GTAO does.
    expect(renderer().getOutputBufferType()).toBe(HalfFloatType)
    for (const file of ['src/core/Game.ts', 'src/fx/post/PostChain.ts']) {
      expect(readFileSync(file, 'utf8')).not.toMatch(/outputBufferType\s*:/)
    }
    expect(fragment(renderer(), WGSLNodeBuilder)).not.toMatch(/\*\s*2\.0\s*\)\s*-\s*vec3<f32>\(\s*1\.0\s*\)/)
  })

  it('loads depth texels from the same rows it samples on WebGL', () => {
    // On WebGL three flips a render target's rows for sample() and load() alike (TextureNode
    // flipY); every depth load in the march must take that flip, or it reads the mirrored row.
    const glsl = fragment(renderer(true), GLSLNodeBuilder)
    const loads = glsl.match(/texelFetch\(/g)?.length ?? 0
    const flips = glsl.match(/int\(\s*textureSize\(\s*\w+,\s*0\s*\)\.y\s*\)\s*-\s*(?:int\(\s*)?\w+\.y\s*\)?\s*\)\s*-\s*1\b/g)?.length ?? 0
    expect(loads).toBe(6) // the centre's depth and normal, and four depth texels per step
    expect(flips).toBe(loads)
  })

  it('defaults post.contact OFF on every quality tier including Cinematic and Ultra, while fading smoothly when opted in (#672)', () => {
    expect(postContact.def.default).toBe(0)
    for (const level of [0, 1, 2, 3, 4, 5] as QualityLevel[]) {
      expect(presetFor(level)['post.contact'], `level ${level}`).toBe(0)
    }
    // When manually opted in, ray-distance attenuation softens the far edge instead of a binary cliff.
    const rocks = [{ c: new Vector3(0.8, 0.25, -9), r: 0.5 }]
    const sun = sunToward(20 * deg, -25 * deg)
    const v = raster(new Vector3(0, 2.2, 0), -6 * deg, 0, rocks)
    const occ = occlusion(v, sun)
    const groundHits = [...occ.keys()]
      .filter(i => occ[i] > 0 && worldAt(v, i).y < 0.01)
      .map(i => occ[i])
    expect(groundHits.length).toBeGreaterThan(5)
    const minHit = Math.min(...groundHits)
    const maxHit = Math.max(...groundHits)
    expect(maxHit).toBeGreaterThan(0.5)
    expect(minHit).toBeLessThan(maxHit * 0.65)
  })
})
