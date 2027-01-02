/**
 * Shared procedural stone shader helpers, solid geometry builders, and opaque reef/cobble
 * material factory. Extracted from `BenthicReef.ts` so caves, natural arches, seabed cobbles,
 * grottos, and sky-floor stones do not pull `BenthicReef` or `reefShapes.ts` into the startup
 * bundle.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, Loop, abs, attribute, cameraPosition, cos, float, instanceIndex, max, min, mix, modelPosition, renderGroup, uniformArray, normalView, normalViewGeometry, normalWorldGeometry, positionGeometry,
  positionLocal, positionPrevious, positionView, positionViewDirection, positionWorld, sin, smoothstep, time, uniform, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { enableF16, fastNoise3 as mx_noise_float, useShaderF16 } from '../../core/shaderF16'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { applyCurve, batchCurvePivot } from '../curve'
import { mineralGlow, polypGlow, wakeFlare } from './bioGlow'
import { KEEL_LEAN_FROM, keelBowNode, keelUniform } from '../seabed/keelBend'
import { waterPlantWake } from '../../../shared/previewParams'
import { useAdaptiveRoughEnvironment } from './vegBlend'
import { curveOntoSpring } from './mushroomBendNode'
import { wakeCoverNode, wakeNode } from './seaWake'
import type { SolidMesh } from './reefShapes'
import {
  reefAnemoneSupple, reefBend, reefFanSupple, reefStaghornSupple, reefSway,
} from './biomeFloraParams'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Polyps to a metre of coral. */
const POLYP_DENSITY = 7.5

/** Numeric reef kind IDs matching `REEF_KIND` in `reefShapes.ts` (avoid static import). */
const REEF_KIND_STAGHORN = 3
const REEF_KIND_FAN = 6
const REEF_KIND_ANEMONE = 9

/** Bedding constants matching `BED` in `reefShapes.ts` (avoid static import). */
const BED = {
  rise: 1.55,
  ax: 0.42, kx: 0.31, px: 1.3,
  az: 0.36, kz: 0.27, pz: 4.1,
  ad: 0.22, kd: 0.63, ky: 0.4,
  uneven: 0.46, ku: 1.7, pu: 2.0,
  hardK: 2.4, hardP: 0.7,
} as const

/** How supple a soft kind is: 1 bends like an anemone's arms, 0 not at all. */
export const suppleOf = (kind: number): number =>
  kind === REEF_KIND_ANEMONE ? reefAnemoneSupple.value
    : kind === REEF_KIND_FAN ? reefFanSupple.value
      : kind === REEF_KIND_STAGHORN ? reefStaghornSupple.value : 0

const REEF_BEND_REACH = 0.45
const REEF_SWAY_REACH = 0.06

/** What one draw of the polyp material is told about its kind (`onObjectUpdate`). */
export interface ReefFlex {
  kind: number; invTop: number; v: THREE.Vector4; chained: boolean
  /** The patch's number, for its forms' keys in the chain slots. */
  patch?: number
  /** A chained form's neck at unit size (plantChain.ts): it bends below it, the rest rides its tangent. */
  neck?: number
}
const NO_FLEX = new THREE.Vector4(0, 0, 0, 0)

export function reefFlexOf(object: THREE.Object3D | undefined): THREE.Vector4 {
  const f = object?.userData.reefFlex as ReefFlex | undefined
  if (!f) return NO_FLEX
  const supple = waterPlantWake.value > 0 ? Math.max(0, Math.min(1.5, suppleOf(f.kind))) : 0
  const bend = f.chained ? 0 : Math.max(0, Math.min(2, reefBend.value)) * supple
  const sway = Math.max(0, Math.min(3, reefSway.value)) * supple
  return f.v.set(Number.isFinite(bend) ? bend : 0, f.invTop, Number.isFinite(sway) ? sway : 0, f.chained ? Math.max(0.05, f.neck ?? 1) : 0)
}

const CHAIN_SLOTS = 16
const chainSlots = Array.from({ length: CHAIN_SLOTS }, () => new THREE.Vector4(0, 0, 0, -1))
const chainSlotOf = new Map<number, number>()
const chainSlotsU = (uniformArray(chainSlots, 'vec4') as N).setGroup(renderGroup)

/** Publish a form's lean for its key, or free its slot when it stands upright. */
export function setChainLean(key: number, x: number, z: number, neck: number): void {
  let slot = chainSlotOf.get(key)
  if (!(x * x + z * z > 1e-10) || !Number.isFinite(x + z + neck)) {
    if (slot !== undefined) { chainSlots[slot].set(0, 0, 0, -1); chainSlotOf.delete(key) }
    return
  }
  if (slot === undefined) {
    slot = chainSlots.findIndex(v => v.w < 0)
    if (slot < 0) return
    chainSlotOf.set(key, slot)
  }
  chainSlots[slot].set(x, z, neck, key)
}

export function clearChainLeans(): void {
  for (const v of chainSlots) v.set(0, 0, 0, -1)
  chainSlotOf.clear()
}

export function reefFlexNode(flex: N, patch: N): N {
  const foot = batchCurvePivot('instance') as N
  return Fn((_: unknown[], builder: N) => {
    const p = positionLocal.toVar()
    If(flex.x.add(flex.z).add(flex.w).greaterThan(0), () => {
      const share = positionGeometry.y.mul(flex.y).clamp(0, 1).toVar()
      If(flex.w.greaterThan(0.001), () => {
        const key = patch.mul(4096).add(float(instanceIndex)).toVar()
        const found = vec4(0, 0, 0, -1).toVar()
        Loop(CHAIN_SLOTS, ({ i }: { i: N }) => {
          const slot = chainSlotsU.element(i)
          If(slot.w.equal(key), () => { found.assign(slot) })
        })
        If(found.z.greaterThan(0), () => {
          const angle = found.xy.length().toVar()
          const dir = found.xy.div(max(angle, 1e-6)).toVar()
          const column = vec3(dir.x.mul(sin(angle)), cos(angle), dir.y.mul(sin(angle))).mul(found.z.div(flex.w))
          curveOntoSpring(p, positionGeometry.y.div(flex.w).clamp(0, 1), flex.w, true, { column, root: foot.sub(modelPosition), tilted: false })
        })
      })
      If(share.greaterThan(0.001), () => {
        const above = max(p.y.sub(foot.y), 0).toVar()
        const tall = above.div(max(share, 0.02)).toVar()
        const curve = share.mul(share).mul(float(3).sub(share)).mul(0.5).mul(tall).toVar()
        const wake = wakeNode(foot.xz).toVar()
        const bottom = wake.z.sub(wake.w), top = wake.z.add(wake.w)
        const gap = max(bottom.sub(foot.y.add(tall)), foot.y.sub(top))
        const reach = float(1).sub(gap.sub(0.5).mul(1 / 2.5)).clamp(0, 1)
        const bent = wake.xy.mul(flex.x.mul(reach).mul(REEF_BEND_REACH))
        const phase = float(instanceIndex).mul(0.6180339887).fract().mul(6.2831853).toVar()
        const lag = share.mul(1.3)
        const swing: N = sin(time.mul(0.9).add(phase).sub(lag)).mul(0.65).add(sin(time.mul(1.57).add(phase.mul(2.1)).sub(lag.mul(0.7))).mul(0.35))
        const across: N = sin(time.mul(0.63).add(phase.mul(1.7)).sub(lag)).mul(0.35)
        const current: N = vec2(swing.mul(0.8).sub(across.mul(0.6)), swing.mul(0.6).add(across.mul(0.8))).mul(flex.z.mul(REEF_SWAY_REACH))
        const off = bent.add(current).mul(curve).toVar()
        const most = above.mul(0.8)
        const size = off.length().toVar()
        If(size.greaterThan(most), () => { off.mulAssign(most.div(max(size, 1e-4))) })
        const drop = off.dot(off).div(max(above, 0.3).mul(2)).min(above.mul(0.5)).toVar()
        If(flex.w.lessThan(0.001).and(keelUniform.x.greaterThan(0.001)).and(wake.xy.dot(wake.xy).mul(reach.mul(reach)).greaterThan(KEEL_LEAN_FROM * KEEL_LEAN_FROM)), () => {
          const asideNow = off.length().toVar()
          const standing = above.sub(drop).toVar()
          const bow = keelBowNode(vec4(wake.xy.mul(reach), wake.z, wake.w), foot.y, above, asideNow, standing, wakeCoverNode(foot.xz)).toVar()
          If(bow.y.lessThan(standing.sub(1e-4)), () => {
            const dir = vec2(wake.xy.normalize()).toVar()
            If(asideNow.greaterThan(1e-4), () => { dir.assign(off.div(asideNow)) })
            off.assign(dir.mul(bow.x))
            drop.assign(above.sub(bow.y))
          })
        })
        p.assign(vec3(p.x.add(off.x), p.y.sub(drop), p.z.add(off.y)))
      })
    })
    if (builder.needsPreviousData()) positionPrevious.addAssign(p.sub(positionLocal))
    return p
  })()
}

export interface StoneOptions {
  scale?: number | N
  relief?: number | N
  bedding?: number | N
  silt?: number | N
  bedAt?: N
  on?: N
}

export interface StoneLook {
  gain: N
  paint: (base: N) => N
  roughness: N
  normal: (weight?: N) => N
  anchor: N
}

const stoneBodyRoughF16 = wgslFn(`
fn stoneBodyRoughF16(
  hasBed: f32, toneIn: f32, castIn: f32, partIn: f32, bedSeenIn: f32, edgeIn: f32, lamIn: f32,
  lumpIn: f32, gritIn: f32, sandIn: f32, pitIn: f32, upIn: f32, patinaIn: f32, siltIn: f32
) -> vec4<f32> {
  let bedSeen = f16(bedSeenIn);
  let lump = f16(lumpIn);
  let grit = f16(gritIn);
  let sand = f16(sandIn);
  let pit = f16(pitIn);
  let pat = f16(patinaIn);
  let slt = f16(siltIn);
  let upAO = smoothstep(-1.0h, 0.1h, f16(upIn)) * 0.24h + 0.76h;
  var shade = 1.0h + lump * 0.12h + grit * 0.08h + sand * 0.05h;
  var hue = mix(vec3<f16>(1.0h), vec3<f16>(1.1h, 0.98h, 0.8h), pat * 0.5h);
  let part = f16(partIn);
  if (hasBed > 0.5) {
    let castSeen = f16(castIn) * bedSeen;
    let bedFootAO = mix(1.0h, smoothstep(0.0h, 0.3h, f16(edgeIn)) * 0.24h + 0.76h, bedSeen);
    shade = (shade + (f16(toneIn) - 0.5h) * 0.42h * bedSeen + f16(lamIn) * 0.04h) * (1.0h - part * 0.6h) * bedFootAO;
    hue = hue * vec3<f16>(1.0h + castSeen * 0.07h, 1.0h, 1.0h - castSeen * 0.09h);
  }
  shade = shade * (1.0h - pit * 0.17h) * upAO;
  let rough = clamp(0.9h - pat * 0.2h + slt * 0.1h + grit * 0.05h + part * 0.08h, 0.5h, 1.0h);
  return vec4<f32>(vec3<f32>(hue * shade), f32(rough));
}
`)

const stonePaintSiltF16 = wgslFn(`
fn stonePaintSiltF16(baseIn: vec3<f32>, bodyIn: vec3<f32>, siltIn: f32, gritIn: f32) -> vec3<f32> {
  let bCol = vec3<f16>(baseIn);
  var result = bCol * vec3<f16>(bodyIn);
  let s = f16(siltIn);
  if (s > 0.001h) {
    let lum = dot(bCol, vec3<f16>(0.3h, 0.55h, 0.15h));
    let pale = vec3<f16>(1.5h, 1.46h, 1.3h);
    result = mix(result, mix(bCol, vec3<f16>(lum), 0.6h) * pale * (f16(gritIn) * 0.1h + 1.0h), s);
  }
  return vec3<f32>(result);
}
`)

export function stoneLook(at: N, opt: StoneOptions = {}): StoneLook {
  const scale = opt.scale ?? 1, relief = opt.relief ?? 1, bedding = opt.bedding ?? 1, siltShare = opt.silt ?? 1
  const mobileStone = resolvedQualityProfile() === 'mobile'
  const q: N = at.mul(scale).toVar()
  const aDx: N = at.dFdx().toVar(), aDy: N = at.dFdy().toVar()
  const footprint: N = max(aDx.dot(aDx), aDy.dot(aDy)).sqrt().mul(scale).toVar()
  const resolved = (frequency: number): N => float(1).sub(smoothstep(0.25, 0.75, footprint.mul(frequency)))

  const hasBedding = typeof bedding === 'number' ? bedding > 0 : true
  let b: N = float(0), bed: N = float(0), through: N = float(0), edge: N = float(0.5), bedPixel: N = float(0), bedSeen: N = float(0)
  if (hasBedding) {
    const bq: N = (opt.bedAt ?? at).mul(scale).toVar()
    const b0: N = bq.y.mul(BED.rise).add(sin(bq.x.mul(BED.kx).add(BED.px)).mul(BED.ax)).add(sin(bq.z.mul(BED.kz).add(BED.pz)).mul(BED.az))
      .add(sin(bq.x.sub(bq.z).mul(BED.kd).add(bq.y.mul(BED.ky))).mul(BED.ad)).toVar()
    b = b0.add(sin(b0.mul(BED.ku).add(BED.pu)).mul(BED.uneven)).toVar()
    bed = b.floor().toVar()
    through = b.fract().toVar()
    edge = min(through, float(1).sub(through)).toVar()
    bedPixel = max(abs(b.dFdx()), abs(b.dFdy())).toVar()
    const seen = float(1).sub(smoothstep(0.25, 0.6, bedPixel)).mul(bedding)
    bedSeen = (opt.on === undefined ? seen : seen.mul(opt.on)).toVar()
  }
  const hardOf = (id: N): N => sin(id.mul(BED.hardK).add(BED.hardP)).mul(0.5).add(0.5)
  const castOf = (id: N): N => sin(id.mul(1.3).add(2.1))
  const broad: N = mx_noise_float(q.mul(0.21)).toVar()
  const fineNoise: N = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const wLump = (opt.on === undefined ? resolved(1.7) : resolved(1.7).mul(opt.on)).toVar()
    If(wLump.greaterThan(0.001), () => {
      out.x.assign(mx_noise_float(q.mul(1.7)).mul(wLump))
      const wPit = resolved(3.1).toVar()
      If(wPit.greaterThan(0.001), () => {
        const pitN = mx_noise_float(q.mul(3.1).add(31))
        out.y.assign(smoothstep(0.42, 0.74, pitN).mul(wPit))
        const wGrit = resolved(6.5).toVar()
        If(wGrit.greaterThan(0.001), () => {
          out.z.assign(mx_noise_float(q.mul(6.5)).mul(wGrit))
          if (!mobileStone) {
            const wSand = resolved(21).toVar()
            If(wSand.greaterThan(0.001), () => {
              out.w.assign(mx_noise_float(q.mul(21)).mul(wSand))
            })
          }
        })
      })
    })
    return out
  })().toVar()
  const lump: N = fineNoise.x
  const pit: N = fineNoise.y
  const grit: N = fineNoise.z
  const sand: N = mobileStone ? float(0) : fineNoise.w
  const bedData: N = hasBedding ? Fn(() => {
    const out = vec4(0.5, 0, 0, 0).toVar()
    const bs = bedSeen.toVar()
    If(bs.greaterThan(0.001), () => {
      const hard: N = hardOf(bed).toVar()
      const tone: N = float(hard).toVar()
      const cast0: N = castOf(bed).toVar()
      const cast: N = float(cast0).toVar()
      const intoW: N = max(float(0.035), bedPixel.mul(1.5)).toVar()
      If(edge.lessThan(intoW), () => {
        const into: N = float(0.5).sub(smoothstep(0, intoW, edge).mul(0.5)).toVar()
        If(into.greaterThan(0.001), () => {
          const beside: N = bed.add(through.sub(0.5).sign()).toVar()
          tone.assign(mix(hard, hardOf(beside), into))
          cast.assign(mix(cast0, castOf(beside), into))
        })
      })
      const part: N = float(0).toVar()
      const partW: N = max(float(0.06), bedPixel.mul(2.5)).toVar()
      If(edge.lessThan(partW), () => {
        const partBand: N = float(1).sub(smoothstep(0.012, partW, edge)).toVar()
        If(partBand.greaterThan(0.001), () => {
          const open: N = sin(b.add(0.5).floor().mul(3.7).add(1.1)).mul(0.4).add(0.6)
          part.assign(partBand.mul(open).mul(smoothstep(-0.45, 0.1, lump)).mul(bs))
        })
      })
      const x: N = through.mul(2).sub(1).toVar(), x2: N = x.mul(x).toVar()
      const nose: N = float(1).sub(x2.mul(x2)).mul(hard.mul(0.55).add(0.45))
      out.assign(vec4(tone, cast, part, nose))
    })
    return out
  })().toVar() : vec4(0.5, 0, 0, 0)
  const tone: N = bedData.x
  const cast: N = bedData.y
  const parting: N = bedData.z
  const nose: N = bedData.w
  const up: N = normalWorldGeometry.y
  const hasLaminae = hasBedding && !mobileStone
  const laminae: N = hasLaminae ? Fn(() => {
    const out = float(0).toVar()
    If(bedSeen.greaterThan(0.001), () => {
      const w = bedSeen.mul(resolved(9)).toVar()
      If(w.greaterThan(0.001), () => {
        const edgeFade = smoothstep(0, 0.18, edge)
        out.assign(sin(b.mul(31).add(lump.mul(5))).mul(sin(bed.mul(4.1).add(0.3)).mul(0.5).add(0.5)).mul(edgeFade).mul(w))
      })
    })
    return out
  })().toVar() : float(0)
  const patina: N = smoothstep(0.1, 0.55, broad.add(lump.mul(0.25))).toVar()
  const hasSilt = typeof siltShare === 'number' ? siltShare > 0 : true
  const silt: N = hasSilt
    ? smoothstep(0.5, 0.95, up.add(lump.mul(0.22)).add(grit.mul(0.08))).mul(float(1).sub(pit.mul(0.5))).mul(float(0.5).mul(siltShare)).toVar()
    : float(0)

  const bodyRough: N = (Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return stoneBodyRoughF16({
        hasBed: float(hasBedding ? 1 : 0), toneIn: tone, castIn: cast, partIn: parting, bedSeenIn: bedSeen, edgeIn: edge, lamIn: laminae,
        lumpIn: lump, gritIn: grit, sandIn: sand, pitIn: pit, upIn: up, patinaIn: patina, siltIn: silt,
      })
    }
    const castSeen: N = hasBedding ? cast.mul(bedSeen).toVar() : float(0)
    const bedFootAO: N = hasBedding ? mix(float(1), smoothstep(0, 0.3, edge).mul(0.24).add(0.76), bedSeen) : float(1)
    const upAO: N = smoothstep(-1.0, 0.1, up).mul(0.24).add(0.76)
    const shade: N = float(1)
      .add(hasBedding ? tone.sub(0.5).mul(0.42).mul(bedSeen) : float(0))
      .add(hasLaminae ? laminae.mul(0.04) : float(0))
      .add(lump.mul(0.12)).add(grit.mul(0.08)).add(mobileStone ? float(0) : sand.mul(0.05))
      .mul(hasBedding ? float(1).sub(parting.mul(0.6)) : float(1)).mul(float(1).sub(pit.mul(0.17)))
      .mul(bedFootAO)
      .mul(upAO)
    const hue: N = hasBedding
      ? mix(vec3(1), vec3(1.1, 0.98, 0.8), patina.mul(0.5))
        .mul(vec3(float(1).add(castSeen.mul(0.07)), 1, float(1).sub(castSeen.mul(0.09))))
      : mix(vec3(1), vec3(1.1, 0.98, 0.8), patina.mul(0.5))
    const rVal: N = float(0.9).sub(patina.mul(0.2)).add(silt.mul(0.1)).add(grit.mul(0.05)).add(parting.mul(0.08)).clamp(0.5, 1)
    return vec4(hue.mul(shade), rVal)
  })() as N).toVar()
  const body: N = bodyRough.xyz
  const pale = vec3(1.5, 1.46, 1.3)
  const paleGain = vec3(1.5 * 0.9, 1.46 * 0.9, 1.3 * 0.9)
  const paint = (base: N): N => {
    if (!hasSilt) return base.mul(body)
    return Fn((_: unknown[], builder: N) => {
      if (useShaderF16(builder)) {
        enableF16(builder)
        return stonePaintSiltF16({ baseIn: base, bodyIn: body, siltIn: silt, gritIn: grit })
      }
      const bCol = base.toVar()
      const out = bCol.mul(body).toVar()
      const s = silt.toVar()
      If(s.greaterThan(0.001), () => {
        const lum = bCol.dot(vec3(0.3, 0.55, 0.15))
        out.assign(mix(out, mix(bCol, vec3(lum), 0.6).mul(pale).mul(grit.mul(0.1).add(1)), s))
      })
      return out
    })()
  }
  const gain: N = hasSilt ? mix(body, paleGain, silt) : body
  const roughness: N = bodyRough.w

  const reliefScale = typeof relief === 'number' && typeof scale === 'number' ? relief / scale : float(relief).div(scale)
  const rawHeight: N = hasLaminae
    ? nose.mul(0.06).mul(bedSeen).add(laminae.mul(0.004)).add(lump.mul(0.03)).add(grit.mul(0.012)).add(sand.mul(0.0035).mul(float(1).sub(silt)))
    : mobileStone
      ? nose.mul(0.06).mul(bedSeen).add(lump.mul(0.03)).add(grit.mul(0.012))
      : nose.mul(0.06).mul(bedSeen).add(lump.mul(0.03)).add(grit.mul(0.012)).add(sand.mul(0.0035).mul(float(1).sub(silt)))
  const height: N = rawHeight.sub(pit.mul(0.022)).mul(reliefScale).toVar()
  const normal = (weight: N = 1): N => Fn(() => {
    const relief: N = (hasLaminae ? fineNoise.x.add(bedData.x).add(laminae) : fineNoise.x.add(bedData.x)).mul(0).add(height)
    const dH = skipInNormalsPrePass(vec2(height.dFdx(), height.dFdy()), vec2(relief.dFdx(), relief.dFdy())).mul(weight).toVar()
    const sx = positionView.dFdx().toVar()
    const sy = positionView.dFdy().toVar()
    const n = normalView
    const out = vec3(n).toVar()
    If(dH.x.abs().add(dH.y.abs()).greaterThan(1e-6), () => {
      const r1 = sy.cross(n).toVar()
      const r2 = n.cross(sx)
      const det = sx.dot(r1).toVar()
      const grad = det.sign().mul(r1.mul(dH.x).add(r2.mul(dH.y)))
      out.assign(det.abs().mul(n).sub(grad).normalize())
    })
    return out
  })()
  const anchor: N = (hasLaminae ? fineNoise.x.add(bedData.x).add(laminae) : fineNoise.x.add(bedData.x)).add(patina).add(silt).add(height).add(bodyRough.w).mul(0)
  return { gain, paint, roughness, normal, anchor }
}

/** Wrap a generated shape's arrays as a geometry. `living` adds what the living glow reads (bioGlow.ts). */
export function solidGeometry(shape: SolidMesh, living = false): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(shape.position, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(shape.normal, 3))
  g.setAttribute('color', new THREE.BufferAttribute(shape.color, 3))
  g.setAttribute('surf', new THREE.BufferAttribute(shape.surf, 2))
  if (living) g.setAttribute('bio', new THREE.BufferAttribute(shape.bio, 4))
  if (shape.index.length > 0) g.setIndex(new THREE.BufferAttribute(shape.index, 1))
  return g
}

export function solidParts(shape: SolidMesh, pick: (firstVertex: number) => boolean): SolidMesh {
  const ranges: [number, number, number, number][] = []
  for (let i = 0; i < shape.parts.length; i += 2) {
    if (pick(shape.parts[i])) {
      ranges.push([shape.parts[i], shape.parts[i + 1], shape.indexParts[i], shape.indexParts[i + 1]])
    }
  }
  const count = ranges.reduce((sum, [a, b]) => sum + b - a, 0)
  const iCount = ranges.reduce((sum, [, , ia, ib]) => sum + ib - ia, 0)
  const take = (from: Float32Array, width: number): Float32Array => {
    const out = new Float32Array(count * width)
    let at = 0
    for (const [a, b] of ranges) { out.set(from.subarray(a * width, b * width), at); at += (b - a) * width }
    return out
  }
  const parts = new Uint32Array(ranges.length * 2)
  const indexParts = new Uint32Array(ranges.length * 2)
  const index = new Uint32Array(iCount)
  let vAt = 0, iAt = 0
  for (let r = 0; r < ranges.length; r++) {
    const [va, vb, ia, ib] = ranges[r]
    const shift = vAt - va
    parts[r * 2] = vAt; vAt += vb - va; parts[r * 2 + 1] = vAt
    indexParts[r * 2] = iAt
    for (let k = ia; k < ib; k++) index[iAt++] = shape.index[k] + shift
    indexParts[r * 2 + 1] = iAt
  }
  return {
    position: take(shape.position, 3), normal: take(shape.normal, 3), color: take(shape.color, 3),
    surf: take(shape.surf, 2), bio: take(shape.bio, 4), index, parts, indexParts, hulls: [], top: shape.top,
  }
}

export const bareSolid = (shape: SolidMesh, firstVertex: number): boolean => shape.surf[firstVertex * 2 + 1] > 0.5

export function createOpaqueStoneMaterial(opts: {
  isPolyp?: number
  scale?: number
  relief?: number
  bedding?: number
  silt?: number
  roughBias?: number
  cobbleVariety?: number
  name?: string
} = {}): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ vertexColors: false, roughness: 0.88, metalness: 0.03 })
  mat.name = opts.name ?? 'benthic-stone'
  mat.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(mat, 0.84)
  const stoneU = uniform(new THREE.Vector4(opts.scale ?? 1, opts.relief ?? 1, opts.bedding ?? 1, opts.silt ?? 1))
  const modeU = uniform(new THREE.Vector4(opts.isPolyp ?? 0, opts.roughBias ?? 0, opts.cobbleVariety ?? 0, 0))
  const isPolyp = modeU.x.greaterThan(0.5)
  const roughBias = modeU.y
  const cobbleVar = modeU.z
  const flex = (uniform(new THREE.Vector4()) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => reefFlexOf(object))
  const patch = (uniform(-1) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.reefFlex as ReefFlex | undefined)?.patch ?? -1)
  mat.positionNode = reefFlexNode(flex, patch)
  Object.assign(mat, { stationaryPositionHistory: flex.x.add(flex.z).add(flex.w).greaterThan(0) })
  const viewDist = positionView.length().toVar()
  const vReefVert = vec3(
    float(1).sub(smoothstep(35, 75, viewDist)),
    float(instanceIndex).mul(0.6180339887).fract(),
    wakeFlare(positionWorld),
  ).toVarying('vReefVert')
  const fineMottleW = vReefVert.x
  const colony = vReefVert.y
  const flare = vReefVert.z
  const mobileStone = resolvedQualityProfile() === 'mobile'
  const makeMottle = (() => {
    if (mobileStone) {
      const fn = Fn(([pos]: [N]) => mx_noise_float(pos.mul(1.7)).mul(0.16).add(1), { pos: 'vec3', return: 'float' })
      return () => fn(positionLocal)
    }
    const fn = Fn(([pos, w]: [N, N]) => {
      const fine = float(0).toVar()
      If(w.greaterThan(0.001), () => { fine.assign(mx_noise_float(pos.mul(6.5)).mul(0.07).mul(w)) })
      return mx_noise_float(pos.mul(1.7)).mul(0.16).add(fine).add(1)
    }, { pos: 'vec3', w: 'float', return: 'float' })
    return () => fn(positionLocal, fineMottleW)
  })()
  const tint = attribute('color', 'vec3')
  const surf = attribute('surf', 'vec2')
  const bio = attribute('bio', 'vec4')
  const polypF = modeU.x
  const bare = surf.y.mul(float(1).sub(polypF)).toVar()
  const stone = stoneLook(positionLocal, {
    bedAt: positionGeometry, scale: stoneU.x, relief: stoneU.y, bedding: stoneU.z, silt: stoneU.w, on: float(1).sub(polypF),
  })
  mat.colorNode = skipInNormalsPrePass(Fn(() => {
    const out = vec3(stone.anchor, stone.anchor, stone.anchor).toVar()
    If(isPolyp, () => {
      out.assign(tint.mul(makeMottle()))
    }).Else(() => {
      const b = bare.toVar()
      const baseTint = vec3(tint).toVar()
      If(cobbleVar.greaterThan(0.001).and(fineMottleW.greaterThan(0.001)), () => {
        baseTint.mulAssign(float(1).add(mx_noise_float(positionLocal.mul(1.9).add(41)).mul(0.14).mul(fineMottleW)))
      })
      const painted = stone.paint(baseTint).toVar()
      out.assign(painted)
      If(b.lessThan(0.999), () => {
        out.assign(mix(baseTint.mul(makeMottle()), painted, b))
      })
    })
    return out
  })(), vec3(0.5))
  mat.roughnessNode = skipInNormalsPrePass(mix(mix(float(0.38), stone.roughness, bare), float(0.62), polypF).add(roughBias), float(1))
  mat.metalnessNode = skipInNormalsPrePass(mix(mix(float(0.1), float(0.03), bare), float(0.04), polypF), float(0))
  mat.normalNode = stone.normal(bare)
  const glow = surf.x
  const sight = positionWorld.sub(cameraPosition).normalize().toVar()
  const facing = normalViewGeometry.dot(positionViewDirection).toVar()
  mat.emissiveNode = skipInNormalsPrePass(Fn(() => {
    const out = vec3(0).toVar()
    If(glow.greaterThan(0.001), () => {
      If(isPolyp, () => {
        out.assign(polypGlow({
          color: tint.mul(1.0), mask: glow, cells: positionGeometry.mul(POLYP_DENSITY),
          along: bio.x, organ: bio.z, colony, dots: bio.w, world: positionWorld, flare,
        }))
      }).Else(() => {
        out.assign(mineralGlow({
          color: tint.mul(1.1), mask: glow, world: positionWorld, sight,
          along: bio.x, organ: bio.z.add(colony), vent: bio.w, facing,
        }))
      })
    })
    return out
  })(), vec3(0))
  applyCurve(mat, 'instance')
  return mat
}
