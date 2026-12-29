/**
 * Local variant of Yuksel and Keyser's height-field gather (#1473). Split the
 * transport by axis, projecting onto a shallow reference plane. The second
 * gather bends the first pass's flux at its new column. This approximates the
 * cross slope without seven intermediate images or a second storage buffer.
 */
import * as T from 'three/webgpu'
import {
  Fn, If, float, int, ivec2, localId, mix, packHalf2x16, renderGroup, smoothstep,
  storage, storageBarrier, texture, uniform, unpackHalf2x16, vec2, workgroupId,
} from 'three/tsl'
import { waterWakeCaustics } from '../../../shared/params'
import { deviceClassSync } from '../../core/device'
import { levelNumber, presetCell, qualityLevel } from '../../core/quality'
import { WATER_BEND } from './causticOptics'
import { rippleField } from './ripples'

type N = any // TSL arithmetic, including packed nodes whose types Three leaves opaque.
const SIDE = 128
const PAIRS = SIDE / 2
const WORDS = SIDE * PAIRS
const FOCUS_DEPTH = 4
// Half-metre ripples resolve the narrow folds. A wider simulation window
// still needs that optical strength, even where a texel covers a metre.
const FOCUS_CELLS_PER_METRE = 2
const RADIUS = 3

/** Consult the preset as well as the visit's value. A link cannot opt a lower tier in. */
export function wakeTier(renderer?: T.WebGPURenderer): boolean {
  return webgpu(renderer) && presetCell(waterWakeCaustics.def.id, levelNumber(qualityLevel.value)) === 1
    && deviceClassSync() === 'desktop'
}

function webgpu(renderer?: { backend: unknown }): boolean {
  return (renderer?.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend === true
}

function kernels(buffer: T.StorageBufferAttribute, initial: T.Texture) {
  const source = texture(initial)
  const bend = uniform(0)
  const reach = uniform(0)
  const correction = uniform(0)
  const offset = uniform(0, 'int')
  const flux = storage(buffer, 'uint')
  // Two adjacent X cells per word. One workgroup owns both entire columns,
  // so the vertical pass can finish all its reads before overwriting them.
  const kernel = (vertical: boolean) => Fn((builder) => {
    // As in sharedSampler.ts, Three infers a sampler from linear filtering
    // even for textureLoad. Only this compute builder reads the field unfiltered.
    const wgsl = builder as unknown as { isUnfilterable(map: T.Texture): boolean }
    const previous = wgsl.isUnfilterable.bind(wgsl)
    wgsl.isUnfilterable = map => map === source.value || previous(map)
    const pair: N = int(workgroupId.x)
    const row: N = int(localId.x)
    const index = row.mul(PAIRS).add(pair)
    const x = pair.mul(2)
    const axis = vertical ? row : x
    const step = vertical ? ivec2(0, 1) : ivec2(1, 0)
    const base = ivec2(x, row).add(ivec2(offset))
    const last = ivec2(offset.mul(2).add(SIDE - 1))
    const height = (k: number): N => {
      const p: N = base.add(step.mul(k)) // Three omits integer clamp from its node declarations.
      // Exact texel loads, including both hull and splash waves, with no sampler.
      // A source as small as the patch has no halo for the outer taps.
      const a = source.load(p.clamp(ivec2(0), last)).r
      const b = source.load(p.add(ivec2(1, 0)).clamp(ivec2(0), last)).r
      return vec2(a, b).toVar()
    }
    const h = Array.from({ length: 2 * RADIUS + 5 }, (_, i) => height(i - RADIUS - 2))
    const sum: N = vec2(0).toVar()
    for (let k = -RADIUS; k <= RADIUS; k++) {
      const i = k + RADIUS
      const at: N = vec2(float(axis.add(k))).add(vertical ? vec2(0) : vec2(0, 1))
      // Taper the displacement itself. Border cells keep their own light.
      const edge = at.min(vec2(SIDE - 1).sub(at))
      // On coarse fields the two nearest samples flatten narrow crests.
      // Fourth-order central differences recover slope from the outer pair.
      const near = h[i + 3].sub(h[i + 1]).toVar()
      const far = h[i + 4].sub(h[i])
      const slope = near.add(near.mul(2).sub(far).mul(correction))
      const shift = slope.mul(bend).clamp(reach.negate(), reach)
        .mul(smoothstep(vec2(RADIUS), vec2(12), edge))
      // Overlap of a shifted unit cell with this destination. The two
      // destination weights of every source sum to one, even at a fold.
      const weight = vec2(1).sub(shift.add(k).abs()).max(0)
      if (vertical) {
        const j = row.add(k).clamp(0, SIDE - 1).mul(PAIRS).add(pair)
        sum.addAssign(weight.mul(unpackHalf2x16(flux.element(j)) as N))
      } else {
        sum.addAssign(weight)
      }
    }
    if (vertical) storageBarrier()
    flux.element(index).assign(packHalf2x16(sum) as N)
  })().computeKernel([SIDE, 1, 1])
  const pass = (vertical: boolean) => {
    // A fixed dispatch keeps every lane at the storage barrier. A count
    // would let Three insert an early return before it.
    const node = kernel(vertical)
    node.dispatchSize = [PAIRS, 1, 1]
    return node
  }
  return { source, bend, reach, correction, offset, passes: [pass(false), pass(true)] }
}

export class WakeCaustics {
  private readonly buffer = new T.StorageBufferAttribute(new Uint32Array(WORDS), 1)
  private readonly read = storage(this.buffer, 'uint').toReadOnly()
  // Centre in simulation coordinates, cells per metre (zero asleep), world width.
  private readonly patch = uniform(new T.Vector4(0, 0, 0, 0)).setGroup(renderGroup)
  private job?: ReturnType<typeof kernels>
  private ready = false
  private lastPass = -1

  /** Compile without dispatch. The ripple targets have already been prepared under cover. */
  prepare(renderer: T.WebGPURenderer) {
    if (this.job || !wakeTier(renderer)) return
    const job = this.job = kernels(this.buffer, rippleField.causticSource.texture)
    void renderer.compileComputeAsync(job.passes).then(() => {
      if (this.job === job) this.ready = true
    }).catch(error => console.warn('Wake caustics unavailable', error))
  }

  update(renderer: T.WebGPURenderer, lit: boolean) {
    const patch = this.patch.value
    patch.z = 0
    const job = this.job
    if (!job || !this.ready || !lit || !waterWakeCaustics.value || !wakeTier(renderer)) return
    const field = rippleField.causticSource
    if (!field.active) return
    const cells = field.texture.width
    if (cells < SIDE) return
    const offset = Math.floor((cells - SIDE) / 2)
    const scale = cells / field.extent
    if (this.lastPass !== rippleField.stats.passes || job.offset.value !== offset) {
      job.source.value = field.texture
      job.offset.value = offset
      // Using the coarse pitch twice would quarter the displacement when
      // the field doubles in metres. Keep reach and filtering at native pitch.
      const focusScale = Math.max(scale, FOCUS_CELLS_PER_METRE)
      job.bend.value = 0.5 * focusScale * focusScale * WATER_BEND * FOCUS_DEPTH
      // Keep the outermost fold within the same physical radius on both grids.
      job.reach.value = RADIUS * scale / focusScale
      job.correction.value = Math.min(1, focusScale - scale) / 6
      renderer.compute(job.passes)
      this.lastPass = rippleField.stats.passes
    }
    patch.set(field.center.x, field.center.y, scale, field.wrap)
  }

  /** Use the physical surface entry point. Shading's seam offset and river
   * drift belong to the repeating wave pattern, never to a world-space hit. */
  apply(renderer: { backend: unknown }, entry: N, depth: N, footprint: N, light: N) {
    if (!webgpu(renderer)) return
    const patch: N = this.patch
    If(patch.z.greaterThan(0).and(depth.lessThan(12)), () => {
      const delta = entry.sub(patch.xy).toVar()
      delta.subAssign(delta.div(patch.w.max(1)).add(0.5).floor().mul(patch.w))
      const local = delta.mul(patch.z).toVar()
      const distance = local.abs().x.max(local.abs().y).toVar()
      If(distance.lessThan(SIDE / 2 - 1), () => {
        const pos = local.add(SIDE / 2 - 0.5).toVar()
        const cell = ivec2(pos)
        // Ease the interpolation on the coarser grid to keep folds distinct.
        // The two weights still sum to one and are symmetric about the midpoint.
        const f = pos.fract().toVar()
        const coarse = float(FOCUS_CELLS_PER_METRE).sub(patch.z).clamp(0, 1)
        const t: N = mix(f, smoothstep(vec2(0), vec2(1), f), coarse).toVar()
        const x = cell.x.div(int(2))
        const odd = cell.x.mod(int(2)).equal(1)
        const sample = (dy: number) => {
          const at = cell.y.add(dy).mul(PAIRS).add(x)
          const a: N = unpackHalf2x16(this.read.element(at))
          const b: N = unpackHalf2x16(this.read.element(at.add(1)))
          return mix(odd.select(a.y, a.x), odd.select(b.x, a.y), t.x)
        }
        const focus: N = mix(sample(0), sample(1), t.y)
        const fade = float(1).sub(smoothstep(50, 63, distance))
          .mul(float(1).sub(smoothstep(5, 12, depth)))
          .mul(float(1).sub(smoothstep(0.4, 1, footprint.mul(patch.z))))
        light.mulAssign(focus.sub(1).mul(fade).add(1))
      })
    })
  }

  reset() { this.patch.value.z = 0; this.lastPass = -1 }

  dispose() {
    this.reset()
    for (const pass of this.job?.passes ?? []) pass.dispose()
    this.job = undefined
    this.ready = false
    this.buffer.dispose()
  }
}
