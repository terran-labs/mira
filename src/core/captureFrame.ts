/**
 * Canvas-only frame readback for capture mode (?capture=1, Game.captureFrame, tools/cinema.mjs).
 *
 * `add()` takes the frame just drawn, in the same task as the draw (neither backend keeps a drawn
 * frame readable once the task ends), and adds it to a running sum; `read()` returns the average
 * as tightly packed RGBA bytes, top row first, at the drawing-buffer size, and starts a new sum.
 * One frame added is one frame read back unchanged; several are sub-frames of one shutter
 * interval, which is how the cinema tool makes true motion blur.
 *
 * Only the canvas is read: no page, no interface. The Liquid glass is kept out by drawing the
 * frame through the post chain's withoutGlass (Game.ts), not here.
 *
 * The average is taken in linear light: each sub-frame's sRGB values are decoded before they are
 * summed in 32-bit floats and encoded once at the end, as light adds on a sensor.
 *
 * WebGPU: a copy of the canvas texture and two small compute passes, all on the GPU; the bytes
 * reach the CPU once per read, through a mapped buffer, after the queue has finished the frame's
 * work (mapAsync waits for it). three's readRenderTargetPixelsAsync is not used: it reads render
 * targets, not the canvas, and three issue 31658 reported it returning blank pixels on WebGPU.
 * WebGL 2: the canvas is copied to a 2D canvas in the same task and summed on the CPU, slower but
 * the same result.
 */

import { realNow } from './clock'

export type FrameFormat = 'rgba' | 'rgb'

export interface CapturedFrame {
  width: number
  height: number
  /** Sub-frames averaged into this frame. */
  samples: number
  /** How `pixels` is laid out: 'rgba' (alpha the canvas's, 255 on WebGL 2) or 'rgb', a quarter smaller. */
  format: FrameFormat
  /** 8 bits a channel, sRGB, top row first, tightly packed in `format`. */
  pixels: Uint8Array
  /** Wall milliseconds of the read: waiting for the GPU and the map, then copying the bytes out. */
  timing: { mapMs: number; copyMs: number }
}

const ADD_WGSL = /* wgsl */`
@group(0) @binding(0) var frame: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> sum: array<vec4<f32>>;
@group(0) @binding(2) var<uniform> size: vec4<u32>;
fn toLinear(c: vec3<f32>) -> vec3<f32> {
  return select(pow((c + 0.055) / 1.055, vec3<f32>(2.4)), c / 12.92, c <= vec3<f32>(0.04045));
}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= size.x || id.y >= size.y) { return; }
  let t = textureLoad(frame, vec2<i32>(id.xy), 0);
  let c = clamp(t.rgb, vec3<f32>(0.0), vec3<f32>(1.0));
  let i = id.y * size.x + id.x;
  sum[i] = sum[i] + vec4<f32>(toLinear(c), clamp(t.a, 0.0, 1.0));
}`

const FINISH_WGSL = /* wgsl */`
struct Finish { width: u32, height: u32, scale: f32, pad: f32 }
@group(0) @binding(0) var<storage, read> sum: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read_write> bytes: array<u32>;
@group(0) @binding(2) var<uniform> u: Finish;
fn toSrgb(c: vec3<f32>) -> vec3<f32> {
  return select(1.055 * pow(c, vec3<f32>(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3<f32>(0.0031308));
}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= u.width || id.y >= u.height) { return; }
  let i = id.y * u.width + id.x;
  let c = toSrgb(clamp(sum[i].rgb * u.scale, vec3<f32>(0.0), vec3<f32>(1.0)));
  // Alpha is the canvas's own, averaged: the colour is what the canvas holds (premultiplied, as
  // shown over the page's black), and alpha says whether any of it was see-through.
  bytes[i] = pack4x8unorm(vec4<f32>(c, clamp(sum[i].a * u.scale, 0.0, 1.0)));
}
// Four pixels to three words: RGB with no alpha, a quarter fewer bytes to carry (tools/cinema.mjs).
@compute @workgroup_size(64)
fn packRgb(@builtin(global_invocation_id) id: vec3<u32>) {
  let g = id.x;
  if (g >= (u.width * u.height) / 4u) { return; }
  var b: array<u32, 12>;
  for (var k = 0u; k < 4u; k++) {
    let c = toSrgb(clamp(sum[g * 4u + k].rgb * u.scale, vec3<f32>(0.0), vec3<f32>(1.0)));
    let v = vec3<u32>(c * 255.0 + 0.5);
    b[k * 3u] = v.x; b[k * 3u + 1u] = v.y; b[k * 3u + 2u] = v.z;
  }
  bytes[g * 3u] = b[0] | (b[1] << 8u) | (b[2] << 16u) | (b[3] << 24u);
  bytes[g * 3u + 1u] = b[4] | (b[5] << 8u) | (b[6] << 16u) | (b[7] << 24u);
  bytes[g * 3u + 2u] = b[8] | (b[9] << 8u) | (b[10] << 16u) | (b[11] << 24u);
}`

/** GPUBufferUsage and GPUTextureUsage, as numbers, so this module loads where WebGPU does not exist. */
const B = { MAP_READ: 0x0001, COPY_SRC: 0x0004, COPY_DST: 0x0008, UNIFORM: 0x0040, STORAGE: 0x0080 }
const T = { COPY_DST: 0x02, TEXTURE_BINDING: 0x04 }

class GpuGrabber {
  private width = 0
  private height = 0
  private format = ''
  private frame: GPUTexture | null = null
  private sum: GPUBuffer | null = null
  private bytes: GPUBuffer | null = null
  private readable: GPUBuffer | null = null
  private sizeUniform: GPUBuffer | null = null
  private finishUniform: GPUBuffer | null = null
  private addPipeline: GPUComputePipeline | null = null
  private finishPipeline: GPUComputePipeline | null = null
  private addGroup: GPUBindGroup | null = null
  private finishGroup: GPUBindGroup | null = null
  private rgbPipeline: GPUComputePipeline | null = null
  private rgbGroup: GPUBindGroup | null = null
  samples = 0

  constructor(private readonly device: GPUDevice, private readonly canvas: HTMLCanvasElement) {}

  private context(): GPUCanvasContext {
    const context = this.canvas.getContext('webgpu') as GPUCanvasContext | null
    if (!context) throw new Error('The canvas has no WebGPU context')
    return context
  }

  /** (Re)make the targets for this size and format; drops any sum in progress. */
  private fit(width: number, height: number, format: GPUTextureFormat): void {
    if (width === this.width && height === this.height && format === this.format && this.sum) return
    this.dispose()
    const pixels = width * height
    const limit = this.device.limits.maxStorageBufferBindingSize
    if (pixels * 16 > limit) throw new Error(`A ${width} x ${height} sum needs ${pixels * 16} bytes of storage; this device binds at most ${limit}`)
    const d = this.device
    this.width = width; this.height = height; this.format = format
    this.frame = d.createTexture({ label: 'capture frame', size: [width, height], format, usage: T.COPY_DST | T.TEXTURE_BINDING })
    this.sum = d.createBuffer({ label: 'capture sum', size: pixels * 16, usage: B.STORAGE | B.COPY_DST })
    this.bytes = d.createBuffer({ label: 'capture bytes', size: pixels * 4, usage: B.STORAGE | B.COPY_SRC })
    this.readable = d.createBuffer({ label: 'capture readback', size: pixels * 4, usage: B.MAP_READ | B.COPY_DST })
    this.sizeUniform = d.createBuffer({ label: 'capture size', size: 16, usage: B.UNIFORM | B.COPY_DST })
    this.finishUniform = d.createBuffer({ label: 'capture finish', size: 16, usage: B.UNIFORM | B.COPY_DST })
    d.queue.writeBuffer(this.sizeUniform, 0, new Uint32Array([width, height, 0, 0]))
    this.addPipeline ??= d.createComputePipeline({ label: 'capture add', layout: 'auto', compute: { module: d.createShaderModule({ code: ADD_WGSL }), entryPoint: 'main' } })
    const finish = d.createShaderModule({ code: FINISH_WGSL })
    this.finishPipeline ??= d.createComputePipeline({ label: 'capture finish', layout: 'auto', compute: { module: finish, entryPoint: 'main' } })
    this.rgbPipeline ??= d.createComputePipeline({ label: 'capture finish rgb', layout: 'auto', compute: { module: finish, entryPoint: 'packRgb' } })
    this.addGroup = d.createBindGroup({ layout: this.addPipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: this.frame.createView() }, { binding: 1, resource: { buffer: this.sum } }, { binding: 2, resource: { buffer: this.sizeUniform } }] })
    this.finishGroup = d.createBindGroup({ layout: this.finishPipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.sum } }, { binding: 1, resource: { buffer: this.bytes } }, { binding: 2, resource: { buffer: this.finishUniform } }] })
    this.rgbGroup = d.createBindGroup({ layout: this.rgbPipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.sum } }, { binding: 1, resource: { buffer: this.bytes } }, { binding: 2, resource: { buffer: this.finishUniform } }] })
    this.samples = 0
  }

  add(): void {
    const texture = this.context().getCurrentTexture()
    this.fit(texture.width, texture.height, texture.format)
    const encoder = this.device.createCommandEncoder({ label: 'capture add' })
    if (this.samples === 0) encoder.clearBuffer(this.sum!)
    encoder.copyTextureToTexture({ texture }, { texture: this.frame! }, [this.width, this.height])
    const pass = encoder.beginComputePass()
    pass.setPipeline(this.addPipeline!); pass.setBindGroup(0, this.addGroup!)
    pass.dispatchWorkgroups(Math.ceil(this.width / 8), Math.ceil(this.height / 8))
    pass.end()
    this.device.queue.submit([encoder.finish()])
    this.samples++
  }

  async read(format: FrameFormat = 'rgba'): Promise<CapturedFrame> {
    if (!this.samples) throw new Error('Nothing has been added to read')
    const samples = this.samples, width = this.width, height = this.height
    // Four pixels to three words: an RGB frame needs a pixel count divisible by 4 (any even size).
    const rgb = format === 'rgb' && (width * height) % 4 === 0
    const length = width * height * (rgb ? 3 : 4)
    this.samples = 0
    const d = this.device
    const scale = new Float32Array([0, 0, 1 / samples, 0]); new Uint32Array(scale.buffer).set([width, height], 0)
    d.queue.writeBuffer(this.finishUniform!, 0, scale)
    const encoder = d.createCommandEncoder({ label: 'capture finish' })
    const pass = encoder.beginComputePass()
    if (rgb) {
      pass.setPipeline(this.rgbPipeline!); pass.setBindGroup(0, this.rgbGroup!)
      pass.dispatchWorkgroups(Math.ceil(width * height / 4 / 64))
    } else {
      pass.setPipeline(this.finishPipeline!); pass.setBindGroup(0, this.finishGroup!)
      pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8))
    }
    pass.end()
    encoder.copyBufferToBuffer(this.bytes!, 0, this.readable!, 0, length)
    d.queue.submit([encoder.finish()])
    // mapAsync resolves only once every submitted command before it, the frame's included, is done.
    const t0 = realNow()
    await this.readable!.mapAsync(1 /* GPUMapMode.READ */)
    const t1 = realNow()
    try {
      const pixels = new Uint8Array(this.readable!.getMappedRange(0, length).slice(0))
      return { width, height, samples, format: rgb ? 'rgb' : 'rgba', pixels, timing: { mapMs: t1 - t0, copyMs: realNow() - t1 } }
    } finally { this.readable!.unmap() }
  }

  dispose(): void {
    for (const b of [this.sum, this.bytes, this.readable, this.sizeUniform, this.finishUniform]) b?.destroy()
    this.frame?.destroy()
    this.frame = this.sum = this.bytes = this.readable = this.sizeUniform = this.finishUniform = null
    this.addGroup = this.finishGroup = this.rgbGroup = null
    this.width = this.height = 0; this.format = ''; this.samples = 0
  }
}

/** sRGB byte to linear light, for the WebGL 2 sum. */
const TO_LINEAR = new Float32Array(256)
for (let i = 0; i < 256; i++) { const c = i / 255; TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) }
const toSrgbByte = (v: number) => {
  const c = v <= 0 ? 0 : v >= 1 ? 1 : v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055
  return Math.round(c * 255)
}

class CanvasGrabber {
  private copy: HTMLCanvasElement | null = null
  private context: CanvasRenderingContext2D | null = null
  private sum: Float32Array | null = null
  private first: Uint8Array | null = null
  private width = 0
  private height = 0
  samples = 0

  constructor(private readonly canvas: HTMLCanvasElement) {}

  add(): void {
    const { width, height } = this.canvas
    if (!this.copy || width !== this.width || height !== this.height) {
      this.copy = document.createElement('canvas'); this.copy.width = width; this.copy.height = height
      this.context = this.copy.getContext('2d', { willReadFrequently: true })
      if (!this.context) throw new Error('No 2D canvas to copy the frame into')
      this.width = width; this.height = height; this.samples = 0
    }
    this.context!.drawImage(this.canvas, 0, 0)
    const data = this.context!.getImageData(0, 0, width, height).data
    if (this.samples === 0) { this.first = new Uint8Array(data.buffer.slice(0)); this.sum = null; this.samples = 1; return }
    if (!this.sum) {
      this.sum = new Float32Array(width * height * 3)
      const f = this.first!
      for (let i = 0, j = 0; i < f.length; i += 4, j += 3) { this.sum[j] = TO_LINEAR[f[i]]; this.sum[j + 1] = TO_LINEAR[f[i + 1]]; this.sum[j + 2] = TO_LINEAR[f[i + 2]] }
    }
    const s = this.sum
    for (let i = 0, j = 0; i < data.length; i += 4, j += 3) { s[j] += TO_LINEAR[data[i]]; s[j + 1] += TO_LINEAR[data[i + 1]]; s[j + 2] += TO_LINEAR[data[i + 2]] }
    this.samples++
  }

  async read(format: FrameFormat = 'rgba'): Promise<CapturedFrame> {
    const frame = await this.readRgba()
    if (format !== 'rgb') return frame
    const rgba = frame.pixels, pixels = new Uint8Array(frame.width * frame.height * 3)
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) { pixels[j] = rgba[i]; pixels[j + 1] = rgba[i + 1]; pixels[j + 2] = rgba[i + 2] }
    return { ...frame, format: 'rgb', pixels }
  }

  private async readRgba(): Promise<CapturedFrame> {
    if (!this.samples) throw new Error('Nothing has been added to read')
    const samples = this.samples, width = this.width, height = this.height
    this.samples = 0
    if (samples === 1) {
      const pixels = this.first!; this.first = null
      for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255
      return { width, height, samples, format: 'rgba', pixels, timing: { mapMs: 0, copyMs: 0 } }
    }
    const pixels = new Uint8Array(width * height * 4), s = this.sum!, k = 1 / samples
    for (let i = 0, j = 0; i < pixels.length; i += 4, j += 3) {
      pixels[i] = toSrgbByte(s[j] * k); pixels[i + 1] = toSrgbByte(s[j + 1] * k); pixels[i + 2] = toSrgbByte(s[j + 2] * k); pixels[i + 3] = 255
    }
    this.sum = null; this.first = null
    return { width, height, samples, format: 'rgba', pixels, timing: { mapMs: 0, copyMs: 0 } }
  }

  dispose(): void { this.copy = null; this.context = null; this.sum = null; this.first = null; this.samples = 0 }
}

export interface FrameGrabber {
  /** Sub-frames added since the last read. */
  readonly samples: number
  /** Add the frame just drawn; call in the same task as the draw. */
  add(): void
  /** The average of what was added, and a fresh start. */
  read(format?: FrameFormat): Promise<CapturedFrame>
  dispose(): void
}

/** A grabber for the renderer's backend: the GPU path on WebGPU, the 2D canvas path on WebGL 2. */
export function frameGrabber(canvas: HTMLCanvasElement, device: GPUDevice | undefined): FrameGrabber {
  return device ? new GpuGrabber(device, canvas) : new CanvasGrabber(canvas)
}
