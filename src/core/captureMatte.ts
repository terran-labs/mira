/**
 * Subject mattes for capture mode (issue 619, item 5): with a take, a matte clip in which vehicles
 * are white and creatures mid grey on black, and each subject's box in the frame.
 *
 * One extra draw a recorded frame, into a render target of its own, never the canvas: the whole
 * scene through one override material, so every object stands where the beauty frame drew it
 * (three copies each material's position node, alpha test and alpha map into the override, so
 * vertex animation and cut-out leaves hold), and writes a class level and a subject number. Only
 * subjects write anything but black; everything else is black and hides what is behind it, as it
 * does in the picture. See-through things (water, smoke, glass, particles) and objects that refuse
 * an override are left out unless they are a subject, so a dust cloud does not cut a hole in a
 * vehicle's matte. Sky and fog are not drawn. Post passes (volumetric cloud, fog) do not occlude.
 *
 * A compute pass then packs the level into one byte a pixel and takes each subject's box with
 * atomics, and both are read back together, about a quarter of a frame's colour bytes.
 *
 * WebGPU only; loaded with the capture's own chunk (captureFrame.ts re-exports it).
 */

import * as THREE from 'three/webgpu'
import { attribute, cameraPosition, exp, float, floor, mod, positionWorld, smoothstep, uniform, vec4 } from 'three/tsl'
import { liquidDaylightNode } from '../world/water/daylight'

export type MatteKind = 'vehicle' | 'creature'

/** The matte's level for each kind: vehicles white, creatures mid grey (8-bit values). */
export const MATTE_LEVELS: Readonly<Record<MatteKind, number>> = { vehicle: 255, creature: 128 }

/** World meshes that are creatures, by name (src/world/water/AbyssalFauna.ts, SeabedLife.ts). */
export const CREATURE_NAMES = ['abyssal-jellies', 'abyssal-mantas', 'seabed-fish'] as const

/** One subject: a vehicle's object (the player, a bot), with a stable id for the boxes. */
export interface MatteSubject { object: THREE.Object3D; id: string; kind: MatteKind }

/** A subject's box in the frame, device pixels: x and y of its top left, width, height, pixel count. */
export interface MatteBox { id: string; kind: MatteKind; box: [number, number, number, number]; pixels: number }

export interface MatteFrame { width: number; height: number; /** One byte a pixel, top row first. */ pixels: Uint8Array; boxes: MatteBox[] }

/**
 * An instanced creature (faunaTint) is in the matte where the visibility its own shader gives it
 * is above this: its fade, times exp(-range / R) with R 14 m by day to 40 m at night, times the
 * thinning in the last 4 m before the lens (AbyssalFauna's `seen`, recomputed here from world
 * position, camera and daylight). So a creature the picture has faded out is not in the matte
 * (11 December 2026, jellies near a hovercraft). The source material's own opacity cannot be used:
 * drawn through an override it came out near zero for every creature (measured the same day).
 */
export const MATTE_SEEN_MIN = 0.1

/**
 * Instanced creature batches whose animals get boxes of their own: per instance, `faunaAt` holds
 * the position and scale and `faunaTint`'s fourth value its fade (src/world/water/AbyssalFauna.ts).
 * Below this fade an animal is not boxed.
 */
export const INSTANCE_FADE_MIN = 0.01

/** Subjects a matte numbers, at most (the subject number is one byte; 0 is no subject). */
export const MAX_SUBJECTS = 254

const BOX_WGSL = /* wgsl */`
@group(0) @binding(0) var ids: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> bytes: array<u32>;
// Per subject: min x, min y, max x, max y, pixel count.
@group(0) @binding(2) var<storage, read_write> boxes: array<atomic<u32>>;
@group(0) @binding(3) var<uniform> size: vec4<u32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let g = id.x;
  if (g >= (size.x * size.y) / 4u) { return; }
  var word = 0u;
  for (var k = 0u; k < 4u; k++) {
    let p = g * 4u + k;
    let x = p % size.x;
    let y = p / size.x;
    let t = textureLoad(ids, vec2<i32>(i32(x), i32(y)), 0);
    let level = u32(round(clamp(t.r, 0.0, 1.0) * 255.0));
    let subject = u32(round(clamp(t.g, 0.0, 1.0) * 255.0));
    word = word | (level << (k * 8u));
    if (subject > 0u) {
      let b = subject * 5u;
      atomicMin(&boxes[b], x); atomicMin(&boxes[b + 1u], y);
      atomicMax(&boxes[b + 2u], x); atomicMax(&boxes[b + 3u], y);
      atomicAdd(&boxes[b + 4u], 1u);
    }
  }
  bytes[g] = word;
}`

const B = { MAP_READ: 0x0001, COPY_SRC: 0x0004, COPY_DST: 0x0008, UNIFORM: 0x0040, STORAGE: 0x0080 }
const BOX_WORDS = (MAX_SUBJECTS + 1) * 5

type Backend = { device?: GPUDevice; get(object: object): { texture?: GPUTexture } }
type RenderObjectFunction = Parameters<THREE.WebGPURenderer['setRenderObjectFunction']>[0]

export class SubjectMatte {
  private target: THREE.RenderTarget | null = null
  private bytes: GPUBuffer | null = null
  private boxes: GPUBuffer | null = null
  private readable: GPUBuffer | null = null
  private sizeUniform: GPUBuffer | null = null
  private pipeline: GPUComputePipeline | null = null
  private readonly material: THREE.MeshBasicNodeMaterial
  /** Each drawn mesh of a subject: its level and subject number, for the draw in progress. */
  private readonly lookup = new Map<THREE.Object3D, [number, number]>()
  private pending: { width: number; height: number; subjects: Array<{ id: string; kind: MatteKind }>; instances: Array<{ id: string; subject: number; rect: [number, number, number, number] }> } | null = null
  /** The override for instanced creatures: the same level and number, cut by their visibility. */
  private readonly creatureMaterial: THREE.MeshBasicNodeMaterial
  private readonly initBoxes = new Uint32Array(BOX_WORDS)

  constructor(private readonly renderer: THREE.WebGPURenderer) {
    const device = (renderer.backend as unknown as Backend).device
    if (!device) throw new Error('Subject mattes need WebGPU')
    for (let i = 0; i < BOX_WORDS; i += 5) this.initBoxes.set([0xffffffff, 0xffffffff, 0, 0, 0], i)
    const lookup = this.lookup
    // Read for each object drawn (an object-scope uniform), so one material serves the whole scene.
    // One uniform carries both, level * 256 + subject, so the two can never come from different objects.
    const id = uniform(0).onObjectUpdate(({ object }) => { const v = object && lookup.get(object); return v ? v[0] * 256 + v[1] : 0 })
    const m = new THREE.MeshBasicNodeMaterial()
    m.colorNode = vec4(floor(id.div(256)).div(255), mod(id, 256).div(255), 0, 1)
    m.fog = false
    m.toneMapped = false
    m.side = THREE.DoubleSide
    // Never blended: three marks the override see-through for a see-through source (a jelly), and a
    // blend over black would dim the level and the subject number, giving its pixels to another
    // subject (11 December 2026, jellies near a hovercraft boxed as the hovercraft).
    m.blending = THREE.NoBlending
    this.material = m
    const c = new THREE.MeshBasicNodeMaterial()
    c.colorNode = m.colorNode
    c.fog = false; c.toneMapped = false; c.side = THREE.DoubleSide; c.blending = THREE.NoBlending
    const range = positionWorld.sub(cameraPosition).length()
    const night = smoothstep(0, 1, float(0.65).sub(liquidDaylightNode).div(0.57))
    const through = exp(range.div(night.mul(26).add(14)).negate())
    // A mask, not an opacity: an opacity below 1 scales the colour written, and with it the level
    // and the subject number (11 December 2026, a manta in the matte but in no box).
    c.maskNode = attribute('faunaTint', 'vec4').w.mul(through).mul(smoothstep(1, 4, range)).greaterThan(MATTE_SEEN_MIN)
    this.creatureMaterial = c
  }

  private get device(): GPUDevice { return (this.renderer.backend as unknown as Backend).device! }

  private fit(width: number, height: number): void {
    if (this.target && this.target.width === width && this.target.height === height) return
    this.disposeTargets()
    const d = this.device
    this.target = new THREE.RenderTarget(width, height, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: true, samples: 0, generateMipmaps: false })
    this.target.texture.minFilter = this.target.texture.magFilter = THREE.NearestFilter
    this.target.texture.colorSpace = THREE.NoColorSpace
    const words = width * height / 4
    this.bytes = d.createBuffer({ label: 'matte bytes', size: words * 4, usage: B.STORAGE | B.COPY_SRC })
    this.boxes = d.createBuffer({ label: 'matte boxes', size: BOX_WORDS * 4, usage: B.STORAGE | B.COPY_SRC | B.COPY_DST })
    this.readable = d.createBuffer({ label: 'matte readback', size: words * 4 + BOX_WORDS * 4, usage: B.MAP_READ | B.COPY_DST })
    this.sizeUniform = d.createBuffer({ label: 'matte size', size: 16, usage: B.UNIFORM | B.COPY_DST })
    d.queue.writeBuffer(this.sizeUniform, 0, new Uint32Array([width, height, 0, 0]))
    this.pipeline ??= d.createComputePipeline({ label: 'matte boxes', layout: 'auto', compute: { module: d.createShaderModule({ code: BOX_WGSL }), entryPoint: 'main' } })
  }

  /**
   * Draw the matte of `scene` from `camera` as it stands (call it without the lens or the jitter),
   * then queue the byte packing and the boxes. `creatures` adds the world's creature meshes.
   */
  render(scene: THREE.Scene, camera: THREE.Camera, subjects: readonly MatteSubject[], creatures = true): void {
    const r = this.renderer
    const size = r.getDrawingBufferSize(new THREE.Vector2())
    const width = size.x, height = size.y
    if ((width * height) % 4) throw new Error(`A ${width} x ${height} matte needs a pixel count divisible by 4`)
    this.fit(width, height)
    const all: MatteSubject[] = subjects.slice(0, MAX_SUBJECTS)
    if (creatures) for (const name of CREATURE_NAMES) for (const object of scene.getObjectsByProperty('name', name)) if (all.length < MAX_SUBJECTS) all.push({ object, id: name, kind: 'creature' })
    const lookup = this.lookup
    lookup.clear()
    all.forEach((s, i) => s.object.traverse((o) => { lookup.set(o, [MATTE_LEVELS[s.kind], i + 1]) }))
    // Everything else opaque draws black; see-through things and objects that refuse the override
    // are left out unless they are a subject.
    // A vehicle's own effects that draw without depth (headlight beams, exhaust, dust) are left out
    // of its matte too; its glass, which writes depth, stays in. Creatures are drawn whole.
    const draw: RenderObjectFunction = (object, sc, cam, geometry, material, group, lights, clipping, passId) => {
      const own = lookup.get(object)
      const effect = (object as THREE.Points).isPoints || (object as THREE.Sprite).isSprite || (object as THREE.Line).isLine
      if (material.allowOverride === false) return
      if (!own && (material.transparent || effect)) return
      if (own && own[0] === MATTE_LEVELS.vehicle && (effect || (material.transparent && !material.depthWrite))) return
      // An instanced creature is cut where its shader fades it out of the picture (MATTE_SEEN_MIN).
      const faded = own && own[0] === MATTE_LEVELS.creature && geometry.getAttribute('faunaTint') !== undefined
      if (faded) sc.overrideMaterial = this.creatureMaterial
      try { r.renderObject(object, sc, cam, geometry, material, group, lights, clipping, passId) }
      finally { if (faded) sc.overrideMaterial = this.material }
    }
    const saved = {
      target: r.getRenderTarget(), drawFn: r.getRenderObjectFunction(), autoClear: r.autoClear,
      clearColor: r.getClearColor(new THREE.Color()), clearAlpha: r.getClearAlpha(),
      background: scene.background, backgroundNode: (scene as { backgroundNode?: unknown }).backgroundNode,
      environment: scene.environment, fog: scene.fog, override: scene.overrideMaterial,
    }
    try {
      r.setRenderTarget(this.target)
      r.setRenderObjectFunction(draw)
      r.autoClear = true
      r.setClearColor(0x000000, 1)
      scene.background = null; (scene as { backgroundNode?: unknown }).backgroundNode = null
      scene.environment = null; scene.fog = null
      scene.overrideMaterial = this.material
      r.render(scene, camera)
    } finally {
      scene.overrideMaterial = saved.override
      scene.background = saved.background; (scene as { backgroundNode?: unknown }).backgroundNode = saved.backgroundNode
      scene.environment = saved.environment; scene.fog = saved.fog
      r.setClearColor(saved.clearColor, saved.clearAlpha)
      r.autoClear = saved.autoClear
      r.setRenderObjectFunction(saved.drawFn)
      r.setRenderTarget(saved.target)
      lookup.clear()
    }
    const d = this.device
    const texture = (r.backend as unknown as Backend).get(this.target!.texture).texture
    if (!texture) throw new Error('The matte target has no GPU texture')
    d.queue.writeBuffer(this.boxes!, 0, this.initBoxes)
    const encoder = d.createCommandEncoder({ label: 'matte' })
    const pass = encoder.beginComputePass()
    pass.setPipeline(this.pipeline!)
    pass.setBindGroup(0, d.createBindGroup({ layout: this.pipeline!.getBindGroupLayout(0), entries: [
      { binding: 0, resource: texture.createView() }, { binding: 1, resource: { buffer: this.bytes! } },
      { binding: 2, resource: { buffer: this.boxes! } }, { binding: 3, resource: { buffer: this.sizeUniform! } }] }))
    pass.dispatchWorkgroups(Math.ceil(width * height / 4 / 64))
    pass.end()
    encoder.copyBufferToBuffer(this.bytes!, 0, this.readable!, 0, width * height)
    encoder.copyBufferToBuffer(this.boxes!, 0, this.readable!, width * height, BOX_WORDS * 4)
    d.queue.submit([encoder.finish()])
    const instances = all.flatMap((s, i) => s.kind === 'creature' ? instanceRects(s.object, camera, width, height).map((x) => ({ id: `${s.id}#${x.index}`, subject: i + 1, rect: x.rect })) : [])
    this.pending = { width, height, subjects: all.map((s) => ({ id: s.id, kind: s.kind })), instances }
  }

  /** The last matte drawn: its bytes and every subject seen in it (creatures merged by name). */
  async read(): Promise<MatteFrame> {
    const p = this.pending
    if (!p) throw new Error('No matte has been drawn to read')
    this.pending = null
    await this.readable!.mapAsync(1 /* GPUMapMode.READ */)
    try {
      const n = p.width * p.height
      const pixels = new Uint8Array(this.readable!.getMappedRange(0, n).slice(0))
      const words = new Uint32Array(this.readable!.getMappedRange(n, BOX_WORDS * 4).slice(0))
      const byId = new Map<string, MatteBox & { x1: number; y1: number }>()
      p.subjects.forEach((s, i) => {
        const b = (i + 1) * 5, count = words[b + 4]
        if (!count) return
        const x0 = words[b], y0 = words[b + 1], x1 = words[b + 2], y1 = words[b + 3]
        const had = byId.get(s.id)
        if (!had) { byId.set(s.id, { id: s.id, kind: s.kind, box: [x0, y0, 0, 0], x1, y1, pixels: count }); return }
        had.box[0] = Math.min(had.box[0], x0); had.box[1] = Math.min(had.box[1], y0)
        had.x1 = Math.max(had.x1, x1); had.y1 = Math.max(had.y1, y1); had.pixels += count
      })
      const boxes = [...byId.values()].map(({ x1, y1, ...b }) => ({ ...b, box: [b.box[0], b.box[1], x1 - b.box[0] + 1, y1 - b.box[1] + 1] as [number, number, number, number] }))
      // A batch with instance data is boxed animal by animal: each one's projected bounds, cut to its
      // batch's box and tightened to the creature pixels inside. Ids are batch#instance, numbered
      // anew each frame (the batch repacks its animals), so they are not a track across frames.
      const split = new Set<string>(), each: MatteBox[] = []
      for (const inst of p.instances) {
        const s = p.subjects[inst.subject - 1], b = inst.subject * 5
        if (!words[b + 4]) continue
        split.add(s.id)
        const x0 = Math.max(inst.rect[0], words[b]), y0 = Math.max(inst.rect[1], words[b + 1])
        const x1 = Math.min(inst.rect[2], words[b + 2]), y1 = Math.min(inst.rect[3], words[b + 3])
        let mx = Infinity, my = Infinity, Mx = -1, My = -1, count = 0
        for (let y = y0; y <= y1; y++) for (let x = x0, o = y * p.width + x0; x <= x1; x++, o++) {
          if (pixels[o] !== MATTE_LEVELS.creature) continue
          count++; if (x < mx) mx = x; if (x > Mx) Mx = x; if (y < my) my = y; if (y > My) My = y
        }
        if (count) each.push({ id: inst.id, kind: 'creature', box: [mx, my, Mx - mx + 1, My - my + 1], pixels: count })
      }
      return { width: p.width, height: p.height, pixels, boxes: [...boxes.filter((b) => !split.has(b.id)), ...each] }
    } finally { this.readable!.unmap() }
  }

  private disposeTargets(): void {
    this.target?.dispose(); this.bytes?.destroy(); this.boxes?.destroy(); this.readable?.destroy(); this.sizeUniform?.destroy()
    this.target = null; this.bytes = this.boxes = this.readable = this.sizeUniform = null
  }

  dispose(): void { this.disposeTargets(); this.material.dispose(); this.creatureMaterial.dispose(); this.pending = null }
}

const _sphere = new THREE.Sphere(), _p = new THREE.Vector3(), _n = new THREE.Vector3()

/**
 * Each visible animal of an instanced creature batch (faunaAt and faunaTint, see INSTANCE_FADE_MIN)
 * as a pixel rectangle [x0, y0, x1, y1], inclusive and inside the frame: its shape's bounding
 * sphere, scaled and padded for the shader's swim, projected through `camera`. [] for any other mesh.
 */
export function instanceRects(object: THREE.Object3D, camera: THREE.Camera, width: number, height: number): Array<{ index: number; rect: [number, number, number, number] }> {
  const geometry = (object as THREE.Mesh).geometry as THREE.InstancedBufferGeometry | undefined
  const at = geometry?.getAttribute?.('faunaAt') as THREE.BufferAttribute | undefined
  const tint = geometry?.getAttribute?.('faunaTint') as THREE.BufferAttribute | undefined
  if (!geometry || !at || !tint) return []
  if (!geometry.boundingSphere) geometry.computeBoundingSphere()
  const shape = _sphere.copy(geometry.boundingSphere!)
  camera.updateMatrixWorld()
  const view = camera.matrixWorldInverse, proj = camera.projectionMatrix
  const out: Array<{ index: number; rect: [number, number, number, number] }> = []
  const count = Math.min(geometry.instanceCount ?? 0, at.count)
  for (let i = 0; i < count; i++) {
    if (!(tint.getW(i) > INSTANCE_FADE_MIN)) continue
    const scale = at.getW(i), radius = shape.radius * scale * 1.3
    _p.set(at.getX(i) + shape.center.x * scale, at.getY(i) + shape.center.y * scale, at.getZ(i) + shape.center.z * scale).applyMatrix4(view)
    const depth = -_p.z
    if (depth <= radius * 0.5) continue
    // Pixels per metre at this depth along each axis, from the projection's own scale.
    const sx = proj.elements[0] * width / 2 / depth, sy = proj.elements[5] * height / 2 / depth
    _n.copy(_p).applyMatrix4(proj)
    const cx = (_n.x + 1) / 2 * width, cy = (1 - _n.y) / 2 * height
    const x0 = Math.max(0, Math.floor(cx - radius * sx)), x1 = Math.min(width - 1, Math.ceil(cx + radius * sx))
    const y0 = Math.max(0, Math.floor(cy - radius * sy)), y1 = Math.min(height - 1, Math.ceil(cy + radius * sy))
    if (x1 >= x0 && y1 >= y0) out.push({ index: i, rect: [x0, y0, x1, y1] })
  }
  return out
}
