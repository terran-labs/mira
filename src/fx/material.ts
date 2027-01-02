import type { Node, Texture } from 'three/webgpu'
import { Color, DoubleSide, MeshBasicNodeMaterial, Vector2, Vector3, Vector4 } from 'three/webgpu'
import {
  Break, Discard, Fn, If, Loop, abs, attribute, cameraPosition, dFdx, dFdy, exp, faceDirection, float, floor, fract, inverseSqrt, length, max, min, mix, modelWorldMatrix, positionGeometry, positionLocal, positionWorld, renderGroup, select, sin,
  smoothstep, texture, uniform, uniformArray, uv, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { compact, enableF16, useShaderF16 } from '../core/shaderF16'
import { NO_BED } from '../world/water/bed'
import { cameraInLavaNode } from '../world/water/daylight'
import { lavaSurfaceMaterials } from '../world/water/underwater'
import { cutCockpit } from '../world/water/vehicleCutout'
import { fireNoise, fireRamp, valueNoiseGraph } from '../vehicles/effects/sprites'
import { blackbodySootChromaticityNode, fireBlackbodyCurveNode } from './blackbody'
import { clipmapNodes } from '../world/water/clipmap'
import type { WaveSource } from '../world/water/surface'
import * as p from './params'
import { fallGrain, raftSurface } from './lavaRafts'
import { emptyLavaLight, lavaLight } from './lavaLight'
import { qualityLevel } from '../core/quality'
import { lavaCrustCracks, lavaFarTexture } from '../../shared/previewParams'
import { BANK_CRUST_RGB, type BankLook, bankLightNow, bankLookNow } from '../world/terrain/lavaBanks'

/** Smooth value noise keeps both backends on ordinary arithmetic and interpolation. */
const hash = (v: Node<'vec2'>) => fract(sin(v.dot(vec2(127.1, 311.7))).mul(43758.5453))
// The lava's own shader function over the graph it shares with fire (sprites.ts valueNoiseGraph,
// which says why each corner is hashed from its own coordinates: issue 362). On shader-f16 WebGPU
// devices, keep exact f32 corner hashing for continuity and run smoothstep/bilinear interpolation in f16.
const noiseFp32 = Fn(([v]: [Node<'vec2'>]) => valueNoiseGraph(v), { v: 'vec2', return: 'float' }) as (v: Node<'vec2'>) => Node<'float'>
const lavaNoiseF16 = wgslFn(compact(`
fn lavaNoiseF16(v: vec2<f32>) -> f32 {
  let i = floor(v);
  let f = vec2<f16>(fract(v));
  let u = f * f * (vec2<f16>(3.0h) - f * 2.0h);
  let cx = i.xxxx + vec4<f32>(0.0, 1.0, 0.0, 1.0);
  let cy = i.yyyy + vec4<f32>(0.0, 0.0, 1.0, 1.0);
  let h = vec4<f16>(fract(sin(cx * 127.1 + cy * 311.7) * 43758.5453));
  let lo = mix(h.x, h.y, u.x);
  let hi = mix(h.z, h.w, u.x);
  return f32(mix(lo, hi, u.y));
}
`))
const noise = (v: Node<'vec2'>): Node<'float'> => Fn((_: unknown[], builder: unknown) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return lavaNoiseF16({ v })
  }
  return noiseFp32(v)
})() as unknown as Node<'float'>

const lavaMeltRampF16 = wgslFn(compact(`
fn lavaMeltRampF16(
  meltIn: f32, bubbleIn: f32, maxRimIn: f32, hullCoreIn: f32,
  hotColIn: vec3<f32>, amberColIn: vec3<f32>, whiteColIn: vec3<f32>,
  bbCurveIn: vec4<f32>
) -> vec3<f32> {
  let heat = f16(clamp(max(max(meltIn, bubbleIn * 0.95), maxRimIn), 0.0, 1.0));
  let hotC = vec3<f16>(min(hotColIn, vec3<f32>(60000.0)));
  if (bbCurveIn.w > 0.5) {
    let hc = f16(clamp(hullCoreIn, 0.0, 1.0));
    let hEff = clamp(max(heat, hc * 0.96h), 0.0h, 1.0h);
    let kelvin = clamp(bbCurveIn.x + f32(hEff) * bbCurveIn.y, 600.0, 3600.0);
    let ug = f16(clamp((kelvin - 740.0) * (1.0 / 2860.0), 0.0, 1.0));
    let gRaw = clamp(0.005669h + ug * (0.620191h + ug * (0.359434h - 0.249942h * ug)), 0.0h, 1.0h);
    let g = select(0.0h, gRaw, kelvin > 740.0);
    let ub = f16(clamp((kelvin - 1760.0) * (1.0 / 1840.0), 0.0, 1.0));
    let bRaw = clamp(0.002050h + ub * (0.169205h + ub * (0.395761h - 0.084872h * ub)), 0.0h, 1.0h);
    let b = select(0.0h, bRaw, kelvin > 1760.0);
    let baseGain = max(hotC.x, max(hotC.y, hotC.z));
    let variantGain = f16(bbCurveIn.z * (1.0 / 3.45));
    let rad = baseGain * variantGain * (0.10h + 1.15h * hEff * hEff);
    return vec3<f32>(vec3<f16>(1.0h, g, b) * rad);
  }
  let ambC = vec3<f16>(min(amberColIn, vec3<f32>(60000.0)));
  var lit = ambC;
  if (heat < 0.34h) {
    let t = clamp(heat * f16(1.0 / 0.34), 0.0h, 1.0h);
    lit = hotC * (t * t * (3.0h - t * 2.0h) * 0.4h + 0.1h);
  } else if (heat < 0.62h) {
    let t = clamp((heat - 0.34h) * f16(1.0 / 0.28), 0.0h, 1.0h);
    lit = hotC * (t * t * (3.0h - t * 2.0h) * 0.5h + 0.5h);
  } else if (heat < 0.86h) {
    let t = clamp((heat - 0.62h) * f16(1.0 / 0.24), 0.0h, 1.0h);
    lit = mix(hotC, ambC, t * t * (3.0h - t * 2.0h));
  }
  let hc = f16(hullCoreIn);
  if (heat > 0.88h || hc > 0.001h) {
    var wMix: f16 = 0.0h;
    if (heat > 0.88h) {
      let t = clamp((heat - 0.88h) * f16(1.0 / 0.12), 0.0h, 1.0h);
      wMix = t * t * (3.0h - t * 2.0h) * 0.8h;
    }
    let wC = vec3<f16>(min(whiteColIn, vec3<f32>(60000.0)));
    lit = mix(lit, wC, max(wMix, hc * 0.9h));
  }
  return vec3<f32>(lit);
}
`))

const lavaFarMacroColorF16 = wgslFn(compact(`
fn lavaFarMacroColorF16(
  styleIn: f32, n1In: f32, n2In: f32, bendIn: vec2<f32>, footIn: f32,
  coverIn: f32, crustDimIn: f32, keepIn: f32,
  baseFarIn: vec3<f32>, hotColIn: vec3<f32>, goldIn: vec3<f32>, crustBaseIn: vec3<f32>, underglowIn: vec3<f32>
) -> vec3<f32> {
  let n1 = f16(n1In);
  let n2 = f16(n2In);
  let bend = vec2<f16>(bendIn);
  let foot = f16(min(footIn, 16.0));
  let cover = f16(coverIn);
  let keep = f16(keepIn);
  let baseFar = vec3<f16>(min(baseFarIn, vec3<f32>(60000.0)));
  let hotC = vec3<f16>(min(hotColIn, vec3<f32>(60000.0)));
  let gold = vec3<f16>(min(goldIn, vec3<f32>(60000.0)));
  let crustBase = vec3<f16>(min(crustBaseIn, vec3<f32>(60000.0)));
  let underglow = vec3<f16>(min(underglowIn, vec3<f32>(60000.0)));
  var res = baseFar;
  if (styleIn < 1.5) {
    let gap1 = abs(n1 - 0.5h);
    let gap2 = abs(n2 - 0.5h);
    let half1 = 0.012h + n2 * 0.05h + foot * 0.5h;
    let half2 = 0.01h + n1 * 0.03h + foot * 0.6h;
    var major: f16 = 0.0h;
    if (gap1 < half1) {
      major = 1.0h - smoothstep(half1 * 0.25h, half1, gap1);
    }
    var minor: f16 = 0.0h;
    if (gap2 < half2 && n1 > 0.5h) {
      let s1 = clamp((n1 - 0.5h) * f16(1.0 / 0.12), 0.0h, 1.0h);
      let sb = clamp((bend.y + 0.35h) * f16(1.0 / 0.6), 0.0h, 1.0h);
      minor = (1.0h - smoothstep(half2 * 0.2h, half2, gap2)) * (s1 * s1 * (3.0h - 2.0h * s1)) * (sb * sb * (3.0h - 2.0h * sb)) * 0.75h;
    }
    let rift = max(major, minor);
    var halo: f16 = 0.0h;
    if (gap1 < 0.16h) {
      let sh = clamp(gap1 * f16(1.0 / 0.16), 0.0h, 1.0h);
      halo = 1.0h - sh * sh * (3.0h - 2.0h * sh);
    }
    let halo2 = halo * halo;
    var t1: f16 = 0.0h;
    if (n1 > 0.47h) {
      if (n1 < 0.53h) {
        let s = clamp((n1 - 0.47h) * f16(1.0 / 0.06), 0.0h, 1.0h);
        t1 = s * s * (3.0h - 2.0h * s);
      } else { t1 = 1.0h; }
    }
    var t2: f16 = 0.0h;
    if (n2 > 0.47h) {
      if (n2 < 0.53h) {
        let s = clamp((n2 - 0.47h) * f16(1.0 / 0.06), 0.0h, 1.0h);
        t2 = s * s * (3.0h - 2.0h * s);
      } else { t2 = 1.0h; }
    }
    let tone = t1 * 0.6h + t2 * 0.4h;
    var plate = mix(hotC * 0.26h, crustBase * (tone * 1.8h + 0.5h), cover)
      + underglow * (halo2 * 0.5h + tone * 0.12h)
      + hotC * (halo2 * 0.2h + tone * 0.05h);
    if (rift > 0.001h) {
      plate = mix(plate, mix(hotC, gold, rift * rift), rift);
    }
    res = mix(baseFar, plate, keep);
  } else if (styleIn < 2.5) {
    let bands = f16(sin((n1In * 2.1 + n2In * 0.9) * 6.283) * 0.5 + 0.5);
    var upwell: f16 = 0.0h;
    if (n2 > 0.52h) {
      let s = clamp((n2 - 0.52h) * f16(1.0 / 0.34), 0.0h, 1.0h);
      upwell = s * s * (3.0h - 2.0h * s);
    }
    var eddy: f16 = 0.0h;
    if (n1 < 0.6h) {
      let s = clamp((n1 - 0.22h) * f16(1.0 / 0.38), 0.0h, 1.0h);
      eddy = 1.0h - s * s * (3.0h - 2.0h * s);
    }
    let heat = clamp(0.42h + (bands - 0.5h) * 0.5h + upwell * 0.5h - eddy * 0.42h * (cover + 0.4h), 0.0h, 1.0h);
    var ramp = hotC * 0.95h;
    if (heat < 0.35h) {
      let cool = mix(hotC * 0.16h, crustBase + underglow * 0.2h, cover * 0.7h);
      let s = clamp(heat * f16(1.0 / 0.35), 0.0h, 1.0h);
      ramp = mix(cool, hotC * 0.42h, s * s * (3.0h - 2.0h * s));
    } else if (heat < 0.68h) {
      let s = clamp((heat - 0.35h) * f16(1.0 / 0.33), 0.0h, 1.0h);
      ramp = mix(hotC * 0.42h, hotC * 0.95h, s * s * (3.0h - 2.0h * s));
    } else if (heat > 0.72h) {
      let s = clamp((heat - 0.72h) * f16(1.0 / 0.28), 0.0h, 1.0h);
      ramp = mix(hotC * 0.95h, gold, s * s * (3.0h - 2.0h * s) * 0.85h);
    }
    res = mix(baseFar, ramp, keep);
  } else {
    let trunkGap = abs(n1 - 0.5h);
    let halfW = 0.011h + foot * 0.45h;
    var near1: f16 = 0.0h;
    if (trunkGap < 0.3h) {
      if (trunkGap > 0.04h) {
        let s = clamp((trunkGap - 0.04h) * f16(1.0 / 0.26), 0.0h, 1.0h);
        near1 = 1.0h - s * s * (3.0h - 2.0h * s);
      } else { near1 = 1.0h; }
    }
    let near1Sq = near1 * near1;
    var vein: f16 = 0.0h;
    if (near1 > 0.001h || trunkGap < halfW) {
      let invHalf = 1.0h / halfW;
      let tNorm = trunkGap * invHalf;
      var trunk: f16 = 0.0h;
      if (tNorm < 1.0h) {
        if (tNorm > 0.2h) {
          let s = clamp((tNorm - 0.2h) * 1.25h, 0.0h, 1.0h);
          trunk = 1.0h - s * s * (3.0h - 2.0h * s);
        } else { trunk = 1.0h; }
      }
      var branch: f16 = 0.0h;
      var twig: f16 = 0.0h;
      if (near1 > 0.001h) {
        let bNorm = abs(n2 - 0.5h) * invHalf;
        if (bNorm < 0.8h) {
          var bh: f16 = 1.0h;
          if (bNorm > 0.15h) {
            let s = clamp((bNorm - 0.15h) * f16(1.0 / 0.65), 0.0h, 1.0h);
            bh = 1.0h - s * s * (3.0h - 2.0h * s);
          }
          branch = bh * near1;
        }
        let wNorm = abs(n1 - n2) * invHalf;
        if (wNorm < 0.7h) {
          var wh: f16 = 1.0h;
          if (wNorm > 0.15h) {
            let s = clamp((wNorm - 0.15h) * f16(1.0 / 0.55), 0.0h, 1.0h);
            wh = 1.0h - s * s * (3.0h - 2.0h * s);
          }
          twig = wh * near1Sq;
        }
      }
      vein = max(trunk, max(branch * 0.8h, twig * 0.55h));
    }
    let pIn = n2 * 0.6h + n1 * 0.4h + bend.x * 0.07h;
    var pocket: f16 = 0.0h;
    if (pIn > 0.56h) {
      if (pIn < 0.9h) {
        let s = clamp((pIn - 0.56h) * f16(1.0 / 0.34), 0.0h, 1.0h);
        pocket = s * s * (3.0h - 2.0h * s);
      } else { pocket = 1.0h; }
    }
    var ashH: f16 = 0.0h;
    if (n2 > 0.3h) {
      if (n2 < 0.75h) {
        let s = clamp((n2 - 0.3h) * f16(1.0 / 0.45), 0.0h, 1.0h);
        ashH = s * s * (3.0h - 2.0h * s);
      } else { ashH = 1.0h; }
    }
    let ash = vec3<f16>(0.06h, 0.054h, 0.056h) * f16(crustDimIn) * ashH * cover;
    var glass = crustBase * 1.3h + ash + underglow * 0.06h + hotC * mix(0.1h, 0.02h, cover)
      + hotC * (pocket * pocket) * 0.32h + hotC * near1Sq * 0.07h;
    if (vein > 0.001h) {
      glass = mix(glass, mix(hotC, gold, vein * vein) * 1.15h, vein);
    }
    res = mix(baseFar, glass, keep);
  }
  return vec3<f32>(res);
}
`))
const hermite = (x: Node<'float'>, lo: number | Node<'float'>, invSpan: number | Node<'float'>): Node<'float'> => {
  if (typeof lo === 'number' && typeof invSpan === 'number' && invSpan > 0) return smoothstep(lo, lo + 1 / invSpan, x)
  const shifted = lo === 0 ? x : x.sub(lo)
  return smoothstep(0, 1, invSpan === 1 ? shifted : shifted.mul(invSpan))
}
const invHermite = (x: Node<'float'>, lo: number | Node<'float'>, invSpan: number | Node<'float'>): Node<'float'> =>
  float(1).sub(hermite(x, lo, invSpan))

/** World-space flow-map advection constants for unified lava river-to-pool blending (#212). */
export const LAVA_RIVER_FLOW = {
  /** Downstream advection speed multiplier along a free lava river relative to still lava creep. */
  speedBoost: 2.0,
  /** Cyclic flow-map period in noise-cell flow units (~15 s at default speed). */
  cyclePeriod: 2.0,
  /** Organic world-space noise amplitude modulating mid-confluence settle (0 at endpoints 0 and 1). */
  organicBreakup: 1.2,
} as const

/**
 * Pure CPU reference matching the continuous world-space flow-map blend in `createLavaMaterial` (#212).
 * At `settle = 1` (pool/lake/sea), excess flow is identically `(0, 0)`, direction matches `stillDir`,
 * both advection phases collapse to `stillFlowOffset`, and variance gain is exact `1.0`.
 */
export function lavaConfluenceFlow(
  settle: number,
  riverDir: readonly [number, number],
  stillDir: readonly [number, number],
  flowMag: number,
  worldNoise = 0.5,
): {
  settleOrganic: number
  flowAmt: number
  dir: [number, number]
  excess: [number, number]
  phaseWeight: number
  varianceGain: number
  off0: [number, number]
  off1: [number, number]
} {
  const s = Math.max(0, Math.min(1, settle))
  const settleOrganic = Math.max(0, Math.min(1, s + (worldNoise - 0.5) * s * (1 - s) * LAVA_RIVER_FLOW.organicBreakup))
  const flowAmt = 1 - settleOrganic
  const rx = riverDir[0], rz = riverDir[1], sx = stillDir[0], sz = stillDir[1]
  const bx = sx + (rx - sx) * flowAmt
  const bz = sz + (rz - sz) * flowAmt
  const bLen = Math.hypot(bx, bz)
  const dir: [number, number] = bLen > 1e-6 ? [bx / bLen, bz / bLen] : [sx, sz]
  const ex = ((rx * LAVA_RIVER_FLOW.speedBoost - sx) * flowAmt) || 0
  const ez = ((rz * LAVA_RIVER_FLOW.speedBoost - sz) * flowAmt) || 0
  const period = LAVA_RIVER_FLOW.cyclePeriod
  const frac = (x: number) => x - Math.floor(x)
  const p0 = frac(flowMag / period)
  const p1 = frac(flowMag / period + 0.5)
  const tri = Math.abs(p0 * 2 - 1)
  const phaseWeight = tri * tri * (3 - 2 * tri)
  const tFlow = Math.max(0, Math.min(1, flowAmt / 0.45))
  const sFlow = tFlow * tFlow * (3 - 2 * tFlow)
  const varSum = (1 - phaseWeight) * (1 - phaseWeight) + phaseWeight * phaseWeight
  const varianceGain = 1 / Math.sqrt(1 + (varSum - 1) * sFlow)
  const sOffX = sx * flowMag, sOffZ = sz * flowMag
  const off0: [number, number] = [sOffX + ex * ((p0 - 0.5) * period), sOffZ + ez * ((p0 - 0.5) * period)]
  const off1: [number, number] = [sOffX + ex * ((p1 - 0.5) * period), sOffZ + ez * ((p1 - 0.5) * period)]
  return { settleOrganic, flowAmt, dir, excess: [ex, ez], phaseWeight, varianceGain, off0, off1 }
}

/** Shoreline chill apron depth parameters (metres of lava depth over bed, #685). */
export const LAVA_SHORE_CHILL = {
  /** Depth (m) at which the organic chilled crust reaches full 1.0 coverage. */
  innerDepth: 0.45,
  /** Depth (m) where the outer cooled-crust apron fades back into open molten lava. */
  outerDepth: 4.2,
  /** Contact-lock inner/outer depths (m) bridging bedMap quantization right across the polygon seam. */
  lockInner: 0.45,
  lockOuter: 1.8,
  /** Maximum organic noise displacement (m) on the crust boundary (tapered to 0 at the contact). */
  warpAmp: 0.95,
  /** Compact scale factor for narrow free-flowing lava rivers so river centers stay blazing molten. */
  riverScale: 0.16,
  /** Exact linear contact radiance matching terrain/material.ts shoreGlow(h = 0): (20/27)^2 * 0.55 * (1, 0.2, 0.02). */
  contactEmber: [0.3018, 0.0604, 0.006] as const,
} as const

/**
 * Pure CPU reference matching the cooled-crust shoreline transition in `createLavaMaterial` (#685).
 * Returns `crust` (0 in deep open lava, 1 right at the terrain contact), `contactLock` (1 at the
 * terrain seam for C^0 radiance continuity with terrain `shoreGlow`, tapering to 0 over the apron),
 * and `fissureMask` (thermal crack envelope peaking inside the solidifying apron and tapering to 0
 * at the seam).
 */
export function lavaShorelineChill(
  cool: number,
  noiseBroad = 0.5,
  noiseFine = 0.5,
  shoreScale = 1,
): { crust: number; contactLock: number; fissureMask: number } {
  const s = Math.max(0.05, shoreScale)
  const coolN = cool / s
  const herm = (x: number, e0: number, e1: number) => {
    const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-6, e1 - e0)))
    return t * t * (3 - 2 * t)
  }
  const warpScale = herm(coolN, 0.1, 1.1)
  const wShore = ((noiseBroad - 0.5) * 1.32 + (noiseFine - 0.5) * 0.58) * (LAVA_SHORE_CHILL.warpAmp / 0.95)
  const dRagged = coolN + wShore * warpScale
  const chillZone = 1 - herm(dRagged, LAVA_SHORE_CHILL.innerDepth, LAVA_SHORE_CHILL.outerDepth)
  const contactLock = 1 - herm(coolN, LAVA_SHORE_CHILL.lockInner, LAVA_SHORE_CHILL.lockOuter)
  const crust = Math.max(chillZone, contactLock)
  const fissureMask = herm(coolN, 0.22, 0.95) * crust * (1 - 0.72 * contactLock)
  return { crust, contactLock, fissureMask }
}

// Pure cooled-crust shoreline apron factory (#685): takes all uniforms as explicit typed
// parameters (zero closed-over render.nodeUniformN bindings!) and instantiates one layout Fn
// per createLavaMaterial() so lavaSea and lavaRiver traverse lavaNoiseF16 in identical order
// and emit raw byte-identical WGSL FS + VS modules (1 shared WebGPU render pipeline, #151).
const makeLavaShoreChillFn = () => Fn(
  ([baseCol, coolN, worldXZ, contactPulse, shelfPulse, qIn, withCracks, seaContact, hotC, amberC, bankCrustC, crustFloorC, shoreEmberC]: [
    Node<'vec3'>, Node<'float'>, Node<'vec2'>, Node<'float'>, Node<'float'>, Node<'vec2'>, Node<'float'>, Node<'float'>,
    Node<'vec3'>, Node<'vec3'>, Node<'vec3'>, Node<'vec3'>, Node<'vec3'>,
  ]) => {
    const out = vec3(baseCol).toVar()
    const sBroad = noise(worldXZ.mul(0.22).add(vec2(4.1, -6.3))).toVar()
    const sFine = noise(worldXZ.mul(0.78).add(vec2(-8.2, 3.7))).toVar()
    const warpScale = hermite(coolN, 0.1, 1 / 1.0)
    const dRagged = coolN.add(sBroad.sub(0.5).mul(1.32).add(sFine.sub(0.5).mul(0.58)).mul(warpScale))
    const chillZone = invHermite(dRagged, LAVA_SHORE_CHILL.innerDepth, 1 / (LAVA_SHORE_CHILL.outerDepth - LAVA_SHORE_CHILL.innerDepth))
    const contactLock = invHermite(coolN, LAVA_SHORE_CHILL.lockInner, 1 / (LAVA_SHORE_CHILL.lockOuter - LAVA_SHORE_CHILL.lockInner)).toVar()
    const shoreCrust = max(chillZone, contactLock).toVar()
    If(shoreCrust.greaterThan(0.001), () => {
      const grain = sFine.mul(0.45).add(0.72)
      const crackEmber = vec3(0, 0, 0).toVar()
      If(withCracks.greaterThan(0.5), () => {
        const fissureMask = hermite(coolN, 0.22, 1 / 0.73).mul(shoreCrust).mul(float(1).sub(contactLock.mul(0.72))).toVar()
        If(fissureMask.greaterThan(0.001), () => {
          const cGap = noise(qIn.mul(2.4).add(vec2(7.1, -5.9))).sub(0.5).abs()
          const cLine = invHermite(cGap, 0, 1 / 0.085).mul(fissureMask).toVar()
          crackEmber.assign(mix(hotC.mul(0.45), amberC.mul(0.85), cLine).mul(cLine))
        })
      })
      // On sea/pool shores (seaContact -> 1), match terrain shoreGlow(h = 0) (#685).
      // On elevated flowing lava rivers (seaContact -> 0), cool smoothly into dark charred volcanic
      // basalt crust matching bankGround (#160c0a) without an undimmed bright-orange seam (#1319).
      const crustBase = max(bankCrustC, crustFloorC.mul(mix(float(0.18), float(0.42), seaContact))).mul(grain).toVar()
      const [ceR, ceG, ceB] = LAVA_SHORE_CHILL.contactEmber
      const riverEmber = shoreEmberC.mul(0.06).mul(contactPulse)
      const contactCol = crustBase.add(mix(riverEmber, vec3(ceR, ceG, ceB).mul(contactPulse), seaContact))
      const shelfGain = mix(float(0.28), float(1.0), seaContact)
      const crustShelf = crustBase.add(shoreEmberC.mul(shelfPulse).mul(shelfGain).mul(sBroad.mul(0.35).add(0.55)))
      const crustPatch = hermite(sBroad.mul(0.65).add(sFine.mul(0.35)), 0.28, 1 / 0.44).mul(float(1).sub(contactLock.mul(0.88)))
      const shoreCol = mix(contactCol, crustShelf, crustPatch).add(crackEmber)
      out.assign(mix(baseCol, shoreCol, shoreCrust))
    })
    return out
  },
).setLayout({
  name: 'lavaShoreChill',
  type: 'vec3',
  inputs: [
    { name: 'baseCol', type: 'vec3' },
    { name: 'coolN', type: 'float' },
    { name: 'worldXZ', type: 'vec2' },
    { name: 'contactPulse', type: 'float' },
    { name: 'shelfPulse', type: 'float' },
    { name: 'qIn', type: 'vec2' },
    { name: 'withCracks', type: 'float' },
    { name: 'seaContact', type: 'float' },
    { name: 'hotC', type: 'vec3' },
    { name: 'amberC', type: 'vec3' },
    { name: 'bankCrustC', type: 'vec3' },
    { name: 'crustFloorC', type: 'vec3' },
    { name: 'shoreEmberC', type: 'vec3' },
  ],
})

/** Maximum simultaneous vehicle-lava contact collars driven in shader uniforms (WebGPU + WebGL 2 safe). */
export const LAVA_CONTACTS = 8
/**
 * A vehicle in lava. `wx`, `wz` and `motion` are its wake (lavaWake.ts): the vector from the
 * vehicle back along the way it came, metres, and 0..1 for how much it is moving. All three
 * are exactly 0 for a vehicle at rest, and a contact given without them is at rest.
 */
export interface LavaContact { x: number; y: number; z: number; radius: number; wx?: number; wz?: number; motion?: number }

const currentContactPool: LavaContact[] = Array.from({ length: LAVA_CONTACTS }, () => ({ x: 0, y: 0, z: 0, radius: 0, wx: 0, wz: 0, motion: 0 }))
const currentContacts: LavaContact[] = []
/** Every lava surface's `setContacts`, so vehicle effects update them all together. */
const sinkers = new Set<(list: readonly LavaContact[]) => void>()

/** Active lava surface contact listeners (for disposal regression tests). */
export function lavaSinkerCount(): number { return sinkers.size }

/** Update the active list of vehicles intersecting lava (up to LAVA_CONTACTS nearest). */
export function setLavaContacts(list: readonly LavaContact[]): void {
  let n = 0
  for (let i = 0; i < list.length && n < LAVA_CONTACTS; i++) {
    const src = list[i]
    if (!src || !Number.isFinite(src.x) || !Number.isFinite(src.y) || !Number.isFinite(src.z) || !Number.isFinite(src.radius) || !(src.radius > 0)) continue
    const dst = currentContactPool[n]
    dst.x = src.x; dst.y = src.y; dst.z = src.z; dst.radius = src.radius
    dst.wx = typeof src.wx === 'number' && Number.isFinite(src.wx) ? src.wx : 0
    dst.wz = typeof src.wz === 'number' && Number.isFinite(src.wz) ? src.wz : 0
    dst.motion = typeof src.motion === 'number' && Number.isFinite(src.motion) ? Math.max(0, Math.min(1, src.motion)) : 0
    currentContacts[n++] = dst
  }
  if (n === 0 && currentContacts.length === 0) return
  currentContacts.length = n
  for (const set of sinkers) set(currentContacts)
}

/** Read current vehicle-lava contact collars for ambient intersection flames. */
export function getLavaContacts(): readonly LavaContact[] {
  return currentContacts
}

/** Compatibility helper setting slot 0 or clearing all contacts when null. */
export function setLavaSunk(at: { x: number; y: number; z: number } | null, radius = 3.2): void {
  setLavaContacts(at ? [{ x: at.x, y: at.y, z: at.z, radius }] : [])
}

/** Swell components a lava surface carries (the liquid-feel lava field has four). */
const SWELL = 4

export interface LavaOptions {
  /** A ribbon whose uv is (across, along) in metres: the pattern flows along it. */
  river?: boolean
  /** Glow where the lava meets land, from the bed height texture (`setBed`). */
  shoreline?: boolean
  /** A surface to the horizon: the crack pattern fades into its average glow far away. */
  far?: boolean
  /** Drawn on the clipmap (clipmap.ts) at the sea level, not on its own mesh. */
  clipmap?: boolean
  /**
   * A river whose ribbon carries the `confluence` attribute (falls.ts confluenceLine): where it
   * lies in a lake or pool it is drawn exactly as that still lava is, and over the run beside it
   * the two patterns cross-fade (issue 289).
   */
  confluence?: boolean
}

/**
 * A lava material's uniform: every one is written once a frame or on a settings change by the
 * material's own update, never per object, so it lives in the render group. One write a pass
 * instead of one for each of the eight or nine clipmap rings sharing the material; the shared
 * buffer is keyed by these very nodes (Bindings.getSharedBindGroup), so two lava materials
 * never share values.
 */
const lavaUniform = ((value: unknown) => (uniform as (v: unknown) => { setGroup(g: typeof renderGroup): unknown })(value).setGroup(renderGroup)) as typeof uniform

/**
 * Lava, alive. Unlit HDR colour, so it glows without lights and whatever the sun does.
 *
 *  - Open melt, creeping. Its temperature varies in broad slow regions folded by two nested
 *    eddies, so the surface reads as thick liquid fire: dull red where it has cooled, the molten
 *    colour in the body, yellow white in the hottest threads and upwellings (issue 211: the
 *    earlier surface was mostly black crust with cracks, sliding too fast).
 *  - Dark skin in sparse, soft-edged rafts (lava.crust says how readily it forms), drawn out
 *    along the flow, with bright seams running through it.
 *  - Bubbles: here and there a dome of brighter melt swells over several seconds, then bursts in
 *    a ring of light.
 *  - The shore, from the same bed height texture the water uses (src/world/water/bed.ts): the
 *    shallows cool and skin over, and a broken thread of fresh melt laps at the contact.
 *  - Three looks (params.ts SURFACE_LOOKS, lava.surfaceLook), each a row of uniforms.
 *  - A slow, heavy swell from the shared wave field (`setWaveSource`).
 *  - A vehicle moving through it parts the skin along the surface's own seams in its wake
 *    (issue 335, lava.crustCracks); at rest the lava round it is exactly the lava anywhere.
 *
 * Pattern coordinates are world metres (`positionWorld.xz`), or for a river its own
 * across-and-along uv so the crust runs downstream. A river with `confluence` is both: its own
 * pattern along its free length, the still lava's world pattern where it lies in a lake or pool,
 * and a cross-fade of the two colours between. Each pattern is only evaluated where it shows, so
 * the free river costs what it did. Mixing the coordinates instead would shear the pattern: the
 * two differ by the river's whole length, and the difference grows with the clock.
 */
export function createLavaMaterial(options: LavaOptions | boolean = {}, legacyShoreline = false, legacyFar = false) {
  const o: LavaOptions = typeof options === 'boolean' ? { river: options, shoreline: legacyShoreline, far: legacyFar } : options
  const river = !!o.river
  // Unify Volcanic lava sea (clipmap + far + shoreline) and inland lava rivers/pools (river + shoreline + confluence)
  // into one identical WGSL shader and WebGPU pipeline via a render-group mode uniform.
  // Clipmap rings and the horizon apron already carry uv, edge=1e4, and confluence=(1,1) attributes.
  const unified = Boolean(o.shoreline && (o.clipmap || (river && o.confluence)))
  const lavaModeU = unified ? lavaUniform(new Vector4(o.clipmap ? 1 : 0, o.far ? 1 : 0, o.shoreline ? 1 : 0, river ? 1 : 0)) : null
  const uIsClipmap = lavaModeU ? lavaModeU.x.greaterThan(0.5) : null
  const uHasFar = lavaModeU ? lavaModeU.y.greaterThan(0.5) : null
  const fireLava = lavaUniform(0)
  const clock = lavaUniform(0), speed = lavaUniform(0), scale = lavaUniform(0), crust = lavaUniform(0), glow = lavaUniform(0)
  // 0..1: turns the glow down when the camera's exposure is turned up at night, so lava stays
  // orange instead of burning out to white, and drops cooled crust emission much further.
  const dim = lavaUniform(1), crustDim = lavaUniform(1), crustGlowU = lavaUniform(0.35), fissureGap = lavaUniform(1.6)
  /** The surface look (params.ts SURFACE_LOOKS), one uniform per number: a change builds nothing. */
  const lookKeys = ['flow', 'swirl', 'stretch', 'warmth', 'contrast', 'veins', 'veinWidth', 'cells', 'skin', 'skinDark', 'skinAtSinks', 'lap', 'margin', 'far'] as const
  const lookUniform = (value: number) => lavaUniform(value)
  const look = Object.fromEntries(lookKeys.map((k) => [k, lookUniform(p.surfaceLook()[k])])) as Record<typeof lookKeys[number], ReturnType<typeof lookUniform>>
  /** The distant sea's pattern (lava.farTexture): 0 flat glow, 1 rifts, 2 convection, 3 veins; its size and strength. */
  const macroStyle = lavaUniform(0), macroScale = lavaUniform(1), macroContrast = lavaUniform(1)
  /** 1 at Medium quality and up: the domain warp and the bubbles. */
  const detail = lavaUniform(1)
  const direction = lavaUniform(new Vector2()), molten = lavaUniform(new Color()), altitude = lavaUniform(0)
  /** The flow direction still lava creeps in, in world metres: what a river settles into. */
  const stillDirection = lavaUniform(new Vector2())
  // Precomputed per-frame uniform reciprocals and HDR colour products (avoid per-pixel divs/muls across lava sea).
  const invStretch = lavaUniform(1), coordScale = lavaUniform(0), flowMag = lavaUniform(0)
  const flowOffset = lavaUniform(new Vector2()), stillFlowOffset = lavaUniform(new Vector2())
  const hotCol = lavaUniform(new Vector3()), whiteCol = lavaUniform(new Vector3()), amberCol = lavaUniform(new Vector3())
  const crustFloorCol = lavaUniform(new Vector3()), crustEmberCol = lavaUniform(new Vector3()), shoreEmberCol = lavaUniform(new Vector3()), farCol = lavaUniform(new Vector3())
  const farBaseCol = lavaUniform(new Vector3()), invFarWeight = lavaUniform(1)
  const farInvSize = lavaUniform(1.6 / 150), farFlow = lavaUniform(new Vector2()), farCover = lavaUniform(0.35)
  const farGold = lavaUniform(new Vector3()), farCrustBase = lavaUniform(new Vector3()), farUnderglow = lavaUniform(new Vector3())
  const bedMap = texture(NO_BED)
  /** (1 / tile size, half a texel, height the texture is relative to). */
  const bedFrame = lavaUniform(new Vector3(1 / 2048, 0, 0))
  const bedAt = (xz: Node<'vec2'>, vertex = false) => {
    const s = bedMap.sample(xz.mul(bedFrame.x).add(bedFrame.y.add(0.5)))
    return (vertex ? s.level(float(0)) : s).r.add(bedFrame.z)
  }
  /** Active vehicles intersecting lava: (x, surfaceY, z, radius); radius 0 when unused. */
  const contactData = Array.from({ length: LAVA_CONTACTS }, () => new Vector4(0, -1e6, 0, 0))
  /** Each contact's wake: (back along its travel x, z in metres, motion 0..1, 1 / max(|w|^2, 1e-4)). */
  const wakeData = Array.from({ length: LAVA_CONTACTS }, () => new Vector4())
  const contactsU = (uniformArray(contactData, 'vec4') as unknown as { setGroup(g: typeof renderGroup): ReturnType<typeof uniformArray<'vec4'>> }).setGroup(renderGroup)
  const wakesU = (uniformArray(wakeData, 'vec4') as unknown as { setGroup(g: typeof renderGroup): ReturnType<typeof uniformArray<'vec4'>> }).setGroup(renderGroup)
  // Which of the two contact looks runs, as uniforms: a vehicle stopping or starting, or the
  // preview toggling, changes a number and builds nothing. `haloOn` is the shipped collar;
  // `crackOn` is 1 only while the preview is on and some vehicle in lava is moving.
  const haloOn = lavaUniform(0), crackOn = lavaUniform(0)
  let anyContact = false, anyMotion = false
  const contactGlow = lavaUniform(1), crackWiden = lavaUniform(0), crackGlow = lavaUniform(0)
  // The bank (issue 401, lava.bankStyle; lavaBanks.ts BANK_LOOKS): (crust depth m, cover, warp,
  // fissure width), (fissure light, 1 while on, 0, 0) and the crust's colour in this light.
  // All uniforms: the shipped edge with the second at 0, and a change of look builds nothing.
  const bankA = lavaUniform(new Vector4()), bankB = lavaUniform(new Vector4()), bankInv = lavaUniform(new Vector4(1, 1, 1, 1)), bankCrustCol = lavaUniform(new Vector3())
  const bankLook: BankLook = bankLookNow()
  // Swell: (kx, kz, phase, amplitude) per component, precomputed wavelengths on CPU, and shoaling.
  const swell = Array.from({ length: SWELL }, () => lavaUniform(new Vector4()))
  const swellLen = lavaUniform(new Vector4(1000, 1000, 1000, 1000))
  const invShoalDepth = lavaUniform(1 / 1.6), shoalFloor = lavaUniform(0.35), invShoalLip = lavaUniform(1 / 0.3)
  let source: WaveSource | null = null
  const shoal = (d: Node<'float'>) => Fn(() => {
    const out = float(0).toVar()
    const dv = d.toVar()
    If(dv.greaterThan(0), () => {
      const lipT = dv.mul(invShoalLip).toVar()
      const depT = dv.mul(invShoalDepth).toVar()
      const lipW = float(1).toVar()
      If(lipT.lessThan(1), () => { lipW.assign(lipT.mul(lipT).mul(float(3).sub(lipT.mul(2)))) })
      const depW = float(1).toVar()
      If(depT.lessThan(1), () => { depW.assign(shoalFloor.add(float(1).sub(shoalFloor).mul(depT.mul(depT).mul(float(3).sub(depT.mul(2)))))) })
      out.assign(lipW.mul(depW))
    })
    return out
  })()
  const swellLanes = [swellLen.x, swellLen.y, swellLen.z, swellLen.w] as const
  const swellAt = (w: Node<'vec2'>, c3In: Node<'float'>, invCell2In: Node<'float'>, depth: Node<'float'>) => Fn(() => {
    const out = float(0).toVar()
    const sh = shoal(depth).toVar()
    // Skip all 4 swell sin() waves on buried/dry clipmap vertices under islands and mountains.
    If(sh.greaterThan(0.001), () => {
      const h = float(0).toVar()
      const c3 = c3In.toVar(), invCell2 = invCell2In.toVar()
      for (let i = 0; i < SWELL; i++) {
        const u = swell[i]
        If(u.w.notEqual(0).and(c3.lessThan(swellLanes[i])), () => {
          h.addAssign(u.w.mul(hermite(swellLanes[i], c3, invCell2)).mul(sin(u.x.mul(w.x).add(u.y.mul(w.y)).add(u.z))))
        })
      }
      out.assign(h.mul(sh))
    })
    return out
  })()

  // DoubleSide so a sub-lava camera (Omega, #477) sees the incandescent molten ceiling overhead;
  // from above, back faces curving past the horizon are discarded via cameraInLavaNode.
  const material = new MeshBasicNodeMaterial({ side: DoubleSide })
  material.name = 'lava-surface'
  material.userData.noAlpineMist = true
  lavaSurfaceMaterials.add(material)
  if (unified) {
    const grid = clipmapNodes()
    const spacingVec = new Vector2(9, 0.5 / 3)
    const spacingParams = uniform(spacingVec).onObjectUpdate(({ object }) => {
      const s = (object?.userData as { spacing?: number } | undefined)?.spacing ?? 3
      return spacingVec.set(s * 3, 0.5 / Math.max(s, 1e-5))
    })
    material.positionNode = Fn(() => {
      const w = vec2(0).toVar()
      const c3 = float(9).toVar()
      const invCell2 = float(0.5 / 3).toVar()
      const baseY = float(0).toVar()
      const basePos = vec3(positionLocal).toVar()
      If(uIsClipmap!, () => {
        w.assign(grid.world)
        c3.assign(grid.fadeCell.mul(3))
        invCell2.assign(float(0.5).div(grid.fadeCell.max(1e-5)))
        baseY.assign(altitude)
        basePos.assign(vec3(grid.local.x, 0, grid.local.y))
      }).Else(() => {
        w.assign(modelWorldMatrix.mul(vec4(positionGeometry, 1)).xz)
        c3.assign(spacingParams.x)
        invCell2.assign(spacingParams.y)
        baseY.assign(positionGeometry.y)
      })
      const lift = swellAt(w, c3, invCell2, baseY.sub(bedAt(w, true)))
      return vec3(basePos.x, basePos.y.add(lift), basePos.z)
    })()
  } else if (o.clipmap) {
    const grid = clipmapNodes()
    const w = grid.world
    material.positionNode = vec3(grid.local.x, swellAt(w, grid.fadeCell.mul(3), float(0.5).div(grid.fadeCell.max(1e-5)), altitude.sub(bedAt(w, true))), grid.local.y)
  } else {
    const spacingVec = new Vector2(9, 0.5 / 3)
    const spacingParams = lavaUniform(spacingVec).onObjectUpdate(({ object }) => {
      const s = (object?.userData as { spacing?: number } | undefined)?.spacing ?? 3
      return spacingVec.set(s * 3, 0.5 / Math.max(s, 1e-5))
    })
    const w = modelWorldMatrix.mul(vec4(positionGeometry, 1)).xz.toVar()
    material.positionNode = positionLocal.add(vec3(0, swellAt(w, spacingParams.x, spacingParams.y, positionGeometry.y.sub(bedAt(w, true))), 0))
  }

  // Shared by every pattern drawn on this surface: the distance, bubbles, the vehicle collars
  // and the depth of lava over the bed. In world metres, so a river and the pool it enters have
  // the same ones.
  const toCam = positionWorld.sub(cameraPosition).toVar()
  const distSq = toCam.dot(toCam).toVar()
  // Defer distSq.sqrt() to the active fade band (250..1400 m) on horizon seas, skipping sqrt on near, far, and all pools/rivers.
  const farFade = (unified || o.far ? Fn(() => {
    const f = float(0).toVar()
    const farDist = unified ? uHasFar!.and(distSq.greaterThan(62500)) : distSq.greaterThan(62500)
    If(farDist, () => {
      If(distSq.lessThan(1960000), () => { f.assign(hermite(distSq.sqrt(), 250, 1 / 1150)) })
        .Else(() => { f.assign(1) })
    })
    return f
  })() : float(0)).toVar()

  // Bubbles (Medium and up), in world metres: one possible bubble per 6 m cell, about a third of cells active.
  const cellSize = 6
  // Use two grids but emit the complete bubble and burst code only once.
  // Keep the grid calculation in the caller so the six metre lattice on
  // existing surfaces keeps its original precision at cell boundaries.
  const bubbleAt = Fn(([g, age]: [Node<'vec2'>, Node<'float'>]) => {
    const out = vec2(0, 0).toVar()
    const id = floor(g).toVar()
    const h2 = hash(id.add(17.1)).toVar()
    If(h2.greaterThan(0.62), () => {
      const f = fract(g).toVar()
      const h1 = hash(id).toVar()
      const period = h1.mul(6).add(4)
      const phase = fract(age.div(period).add(h1.mul(3.7))).toVar()
      const centre = vec2(hash(id.add(3.3)).mul(0.5).add(0.25), hash(id.add(9.1)).mul(0.5).add(0.25))
      const df = f.sub(centre).toVar()
      const radius = float(1.45).toVar()
      If(phase.lessThan(0.85), () => { radius.assign(hermite(phase, 0, 1 / 0.85).mul(1.25).add(0.2)) })
      const swelling = float(1).toVar()
      If(phase.greaterThan(0.86), () => {
        If(phase.lessThan(0.88), () => { swelling.assign(invHermite(phase, 0.86, 50)) }).Else(() => { swelling.assign(0) })
      })
      // During swelling (86% of cycle), ring == 0 and r >= rawDist * 0.83; compare squared
      // cell-space distance first to skip sqrt + both bubble noises on ~70% of cell pixels.
      const maxCellR = radius.mul(1.25 / (0.83 * cellSize)).toVar()
      const dfSq = df.dot(df).toVar()
      If(swelling.lessThan(0.999).or(dfSq.lessThan(maxCellR.mul(maxCellR))), () => {
        const rawDist = dfSq.sqrt().mul(cellSize)
        const r = rawDist.mul(noise(f.mul(5).add(id)).mul(0.35).add(0.83)).toVar()
        const dome = float(0).toVar()
        const rimDark = float(0).toVar()
        If(swelling.greaterThan(0.001), () => {
          const rn = r.div(radius).toVar()
          If(rn.lessThan(1.0), () => {
            If(rn.greaterThan(0.1), () => { dome.assign(invHermite(rn, 0.1, 1 / 0.9).mul(swelling)) })
              .Else(() => { dome.assign(swelling) })
          })
          // Rise [0.7, 1.0] and fall [1.0, 1.25] are disjoint: skip outside (0.7, 1.25).
          If(rn.greaterThan(0.7).and(rn.lessThan(1.25)), () => {
            If(rn.lessThan(1.0), () => { rimDark.assign(hermite(rn, 0.7, 1 / 0.3).mul(swelling)) })
              .Else(() => { rimDark.assign(invHermite(rn, 1, 4).mul(swelling)) })
          })
        })
        const ringTerm = float(0).toVar()
        // Burst ring is strictly zero while swelling == 1 (86% of cycle): skip burstT, ring Hermite, and ring noise.
        If(swelling.lessThan(0.999), () => {
          const burstT = float(0).toVar()
          If(phase.greaterThan(0.88), () => { burstT.assign(hermite(phase, 0.88, 1 / 0.12)) })
          const ringOff = r.sub(radius.add(burstT.mul(2.5))).abs().toVar()
          If(ringOff.lessThan(0.35), () => {
            const ring = invHermite(ringOff, 0, 1 / 0.35).mul(float(1).sub(burstT)).mul(float(1).sub(swelling)).toVar()
            If(ring.greaterThan(0.001), () => {
              ringTerm.assign(ring.mul(0.3).mul(noise(f.mul(9).add(id.mul(1.7)))))
            })
          })
        })
        const active = float(1).toVar()
        If(h2.lessThan(0.66), () => { active.assign(hermite(h2, 0.62, 25)) })
        // Soft and uneven: a swelling of brighter melt and a broken ripple, never a disc or a drawn ring.
        const bubbleNow = active.mul(max(dome.mul(0.6), ringTerm))
        out.assign(vec2(bubbleNow, rimDark.mul(active)))
      })
    })
    return out
  }).setLayout({
    name: 'lavaBubble', type: 'vec2',
    inputs: [{ name: 'grid', type: 'vec2' }, { name: 'age', type: 'float' }],
  })
  const bubbles = Fn(() => {
    const out = vec2(0).toVar()
    If(detail.greaterThan(0.5).and(distSq.lessThan(380 * 380)), () => {
      const original = () => out.assign(bubbleAt(positionWorld.xz.mul(1 / cellSize), clock))
      if (!unified) { original(); return }
      const c = attribute<'vec2'>('confluence', 'vec2')
      const wet = attribute<'float'>('edge', 'float').greaterThan(.4).or(c.x.greaterThan(.5))
      If(fireLava.greaterThan(.5).and(c.x.greaterThanEqual(0).or(c.y.lessThan(0))).and(wet).and(faceDirection.greaterThan(0)), () => {
        out.assign(bubbleAt(fract(positionWorld.xz.mul(bedFrame.x)).mul(256), clock))
      }).Else(() => { original() })
    })
    return out
  })().toVar()
  const bubble = bubbles.x
  const rimDarkNow = bubbles.y

  // Where a vehicle sits in the lava its weight breaks the crust: a ring of open melt round the
  // hull, ragged at its outer edge and shot through with brighter veins that crawl. It was one
  // smooth disc four metres across, white to its edge, which read as a spotlight on the lava
  // (issue 160); the fire itself is the vehicle's own particles (vehicles/effects lavaFire).
  // (Its pulse runs in world metres on a confluence river, so it is the pool's own there.)
  const pulseAt = river && !o.confluence ? uv() : positionWorld.xz
  const hullGlow = Fn(() => {
    const hRim = float(0).toVar(), hCore = float(0).toVar()
    If(haloOn.greaterThan(0.5), () => {
      // Cheap squared-distance pre-check skips sin() + 2x 2D value noises on >99.9% of lava sea pixels
      // that are far from every vehicle contact collar.
      const nearAny = float(0).toVar()
      Loop(LAVA_CONTACTS, ({ i }: { i: Node<'int'> }) => {
        const c = contactsU.element(i).toVar() as Node<'vec4'>
        If(c.w.greaterThan(0), () => {
          const d = positionWorld.xz.sub(c.xz).toVar()
          const reach = max(c.w, float(0.25)).mul(1.8).toVar()
          If(d.dot(d).lessThan(reach.mul(reach)).and(positionWorld.y.sub(c.y).abs().lessThan(3.5)), () => {
            nearAny.assign(1)
            Break()
          })
        })
      })
      If(nearAny.greaterThan(0.5), () => {
        const pulse = sin(clock.mul(3.4).add(pulseAt.x.mul(0.85)).add(pulseAt.y.mul(0.72))).mul(0.14).add(1.0).toVar()
        const broken = noise(positionWorld.xz.mul(1.6).add(clock.mul(0.22))).mul(0.6).add(noise(positionWorld.xz.mul(4.1).sub(clock.mul(0.35))).mul(0.4)).toVar()
        const veins = hermite(broken, 0.42, 1 / 0.28).toVar()
        Loop(LAVA_CONTACTS, ({ i }: { i: Node<'int'> }) => {
          const c = contactsU.element(i).toVar() as Node<'vec4'>
          If(c.w.greaterThan(0), () => {
            const d = positionWorld.xz.sub(c.xz).toVar()
            const safeR = max(c.w, float(0.25)).toVar()
            const reach = safeR.mul(1.8).toVar()
            If(d.dot(d).lessThan(reach.mul(reach)).and(positionWorld.y.sub(c.y).abs().lessThan(3.5)), () => {
              const dXZ = d.length().toVar()
              const inY = invHermite(positionWorld.y.sub(c.y).abs(), 0.5, 1 / 3).toVar()
              const invSafeR = float(1).div(safeR).toVar()
              const dN = dXZ.mul(invSafeR).toVar()
              const raggedN = max(float(0), dN.add(broken.sub(0.5).mul(0.55)))
              const collar = hermite(dN, 0.3, 1 / 0.45).mul(invHermite(raggedN, 0.85, 1 / 0.6)).toVar()
              const pool = invHermite(dN, 0, 1.25).mul(0.4)
              const strength = collar.mul(veins.mul(0.7).add(0.28)).max(pool).mul(inY).mul(pulse).mul(contactGlow).toVar()
              const coreStrength = collar.mul(veins).mul(inY).mul(contactGlow).mul(0.5).toVar()
              If(strength.greaterThan(hRim), () => { hRim.assign(strength) })
              If(coreStrength.greaterThan(hCore), () => { hCore.assign(coreStrength) })
            })
          })
        })
      })
    })
    return vec2(hRim, hCore)
  })().toVar()
  const hullRim = hullGlow.x
  const hullCore = hullGlow.y

  // Issue 335 (the owner chose this over the collar above): a vehicle moving through lava
  // stretches the cooling skin, and it parts along the seams it already has. This is only
  // where: 0..1 in a tapering band from the vehicle back along its wake, scaled by how much
  // it is moving. It draws nothing itself. `shade` uses it to widen and heat the surface's
  // own seams, so what shows is the lava's pattern and never the band's outline. No noise
  // and no trigonometry here: cheaper than the collar, and skipped whole while nothing moves.
  const crackBand = Fn(() => {
    const band = float(0).toVar()
    If(crackOn.greaterThan(0.5), () => {
      Loop(LAVA_CONTACTS, ({ i }: { i: Node<'int'> }) => {
        const c = contactsU.element(i).toVar() as Node<'vec4'>, w = wakesU.element(i).toVar() as Node<'vec4'>
        If(c.w.greaterThan(0).and(w.z.greaterThan(0)), () => {
          const dy = positionWorld.y.sub(c.y).abs().toVar()
          If(dy.lessThan(3.5), () => {
            const d = positionWorld.xz.sub(c.xz).toVar()
            // Nearest point of the wake segment, 0 at the vehicle and 1 at the tail.
            const t = d.dot(w.xy).mul(w.w).clamp(0, 1).toVar()
            const off = d.sub(w.xy.mul(t)).toVar()
            const width = max(c.w, float(0.25)).mul(mix(float(1.5), float(0.6), t)).toVar()
            const o2 = off.dot(off).toVar()
            If(o2.lessThan(width.mul(width)), () => {
              const inY = invHermite(dy, 0.5, 1 / 3)
              const tail = float(1).sub(t)
              const s = float(1).sub(smoothstep(width.mul(0.2), width, o2.sqrt())).mul(tail).mul(w.z).mul(inY).toVar()
              If(s.greaterThan(band), () => { band.assign(s) })
            })
          })
        })
      })
    })
    return band
  })().toVar()

  // Lava over the bed here, for the shore (one read of the bed texture; explicit mip 0 when
  // evaluated inside the near-distance guard so WebGPU uniformity stays intact).
  const shoreDepthNode = o.shoreline
    ? (unified ? select(uIsClipmap!, altitude, positionWorld.y) : (o.clipmap ? altitude : positionWorld.y)).sub(bedAt(positionWorld.xz, unified || !!o.far))
    : null
  const lavaShoreChillFn = shoreDepthNode ? makeLavaShoreChillFn() : null

  // Share the distance gate across the two flow phases and still lava.
  // Keep the other bands scalar and in their original order. Packing
  // them into a vector changes rounding on wet surfaces in Kalraith.
  const flowDetail = Fn(([q, off, rangeSq]: [Node<'vec2'>, Node<'vec2'>, Node<'float'>]) => {
    const c = float(.5).toVar()
    If(rangeSq.lessThan(19600), () => {
      const n = noise(q.mul(6.3).sub(off.mul(1.7)))
      c.assign(mix(float(.5), n, invHermite(rangeSq.sqrt(), 80, 1 / 60)))
    })
    return c
  }).setLayout({
    name: 'lavaFlowDetail', type: 'float',
    inputs: [{ name: 'q', type: 'vec2' }, { name: 'off', type: 'vec2' }, { name: 'rangeSq', type: 'float' }],
  })

  /**
   * The surface's colour for one pattern: `metres` are its coordinates and `dir` the way it
   * creeps in them. For confluence rivers (#212), `excessFlowArg = (excessX, excessZ, flowAmt)`
   * advects the same world-space coordinate field smoothly downstream via a variance-preserving
   * 2-phase flow map whose excess velocity fades to (0, 0) as `flowAmt -> 0` inside pools,
   * eliminating the straight river-to-pool texture seam in a single evaluation pass.
   */
  const shadeFn = Fn(([metres, dir, offset, excessFlowArg, shoreDepthArg, coolArg, shoreScaleArg, farFadeArg, distSqArg, bArg, hullRimArg, hullCoreArg, crackBandArg]: [
    Node<'vec2'>, Node<'vec2'>, Node<'vec2'>, Node<'vec3'>, Node<'float'>, Node<'float'>, Node<'float'>, Node<'float'>, Node<'float'>, Node<'float'>, Node<'float'>, Node<'float'>, Node<'float'>,
  ]) => {
    // Pattern space. The flow frame draws the pattern out along the flow (`stretch`), which is what
    // makes skin rafts and veins read as carried by a thick liquid instead of scattered on it.
    const across = vec2(dir.y.negate(), dir.x).toVar()
    const flowFrame = across.mul(metres.dot(across)).add(dir.mul(metres.dot(dir).mul(invStretch)))
    const coordinates = flowFrame.mul(coordScale).toVar()
    // Two slow eddies, one inside the other, bend the pattern as it creeps: the folded, ropy look of
    // thick lava. Medium and up only, and skipped past the far fade where the sea settles to average glow.
    const warp = vec2(0, 0).toVar()
    If(detail.greaterThan(0.5).and(farFadeArg.lessThan(0.99)), () => {
      const slow = vec2(noise(coordinates.mul(0.3).add(clock.mul(0.011))), noise(coordinates.mul(0.3).add(vec2(5.2, 1.3)).sub(clock.mul(0.011)))).sub(0.5).toVar()
      const inner = coordinates.add(slow.mul(look.swirl)).toVar()
      warp.assign(slow.mul(look.swirl).add(vec2(noise(inner.mul(0.85).sub(clock.mul(0.017))), noise(inner.mul(0.85).add(vec2(3.1, 8.4)).add(clock.mul(0.014)))).sub(0.5).mul(look.swirl.mul(0.45))))
    })
    const q = coordinates.add(warp).sub(offset).toVar()
    const flowAmt = excessFlowArg.z.toVar()
    const a = float(0).toVar(), b = float(0).toVar(), c = float(0.5).toVar(), broad = float(0.5).toVar(), ropes = float(0.5).toVar()
    const qFlow0 = vec2(q).toVar(), qFlow1 = vec2(q).toVar()
    const flowPhaseW = float(0).toVar(), flowVarGain = float(1).toVar()
    const rangeSq = unified ? select(uHasFar!, distSqArg, float(0)) : (o.far ? distSqArg : float(0))
    const sampleDetailC = (qIn: Node<'vec2'>, offIn: Node<'vec2'>) => flowDetail(qIn, offIn, rangeSq)
    If(flowAmt.greaterThan(0.001), () => {
      // 2-phase cyclic world-space flow-map advection (#212): both phases converge identically
      // to `q` as `flowAmt -> 0`, and variance-preserving blending keeps river veins crisp.
      const invPeriod = float(1 / LAVA_RIVER_FLOW.cyclePeriod)
      const p0 = fract(flowMag.mul(invPeriod)).toVar()
      const p1 = fract(flowMag.mul(invPeriod).add(0.5)).toVar()
      const w = hermite(abs(p0.mul(2).sub(1)), 0, 1).toVar()
      flowPhaseW.assign(w)
      const invW = float(1).sub(w)
      const varSum = invW.mul(invW).add(w.mul(w))
      const varGain = inverseSqrt(mix(float(1), varSum, hermite(flowAmt, 0, 1 / 0.45))).toVar()
      flowVarGain.assign(varGain)
      const ex = excessFlowArg.xy
      const off0 = offset.add(ex.mul(p0.sub(0.5).mul(LAVA_RIVER_FLOW.cyclePeriod))).toVar()
      const off1 = offset.add(ex.mul(p1.sub(0.5).mul(LAVA_RIVER_FLOW.cyclePeriod))).toVar()
      const q0 = coordinates.add(warp).sub(off0).toVar()
      const q1 = coordinates.add(warp).sub(off1).toVar()
      qFlow0.assign(q0)
      qFlow1.assign(q1)
      const mixVP = (v0: Node<'float'>, v1: Node<'float'>) => mix(v0, v1, w).sub(0.5).mul(varGain).add(0.5).clamp(0, 1)
      const a0 = noise(q0).toVar(), a1 = noise(q1).toVar()
      const b0 = noise(q0.mul(2.17).add(off0.mul(0.43))).toVar(), b1 = noise(q1.mul(2.17).add(off1.mul(0.43))).toVar()
      const c0 = sampleDetailC(q0, off0).toVar(), c1 = sampleDetailC(q1, off1).toVar()
      const br0 = noise(q0.mul(0.42).add(vec2(7.3, -4.1))).toVar(), br1 = noise(q1.mul(0.42).add(vec2(7.3, -4.1))).toVar()
      const r0 = noise(vec2(q0.dot(across).mul(1.3), q0.dot(dir).mul(5.5)).add(vec2(b0, a0).mul(2.2))).toVar()
      const r1 = noise(vec2(q1.dot(across).mul(1.3), q1.dot(dir).mul(5.5)).add(vec2(b1, a1).mul(2.2))).toVar()
      a.assign(mixVP(a0, a1))
      b.assign(mixVP(b0, b1))
      c.assign(mixVP(c0, c1))
      broad.assign(mixVP(br0, br1))
      ropes.assign(mixVP(r0, r1))
    }).Else(() => {
      a.assign(noise(q))
      b.assign(noise(q.mul(2.17).add(offset.mul(0.43))))
      c.assign(sampleDetailC(q, offset))
      broad.assign(noise(q.mul(0.42).add(vec2(7.3, -4.1))))
      ropes.assign(noise(vec2(q.dot(across).mul(1.3), q.dot(dir).mul(5.5)).add(vec2(b, a).mul(2.2))))
    })
    const field = a.mul(0.6).add(b.mul(0.26)).add(c.mul(0.14)).toVar()
    // Temperature of the open melt: broad slow regions, hot where fresh lava wells up, with the
    // finer field riding on them so no patch is one flat colour.
    const upwelling = hermite(broad, .3, 1 / .48)
    // Bright threads along the seams where sheets of the flow meet; they come and go with `broad`.
    // Guard the seam noise behind gap < veinWidth so ~80% of open-melt lava pixels skip 4 sin hashes.
    const gap = field.sub(0.5).abs()
    // In a moving vehicle's wake the seams part (issue 335): the same seams, wider. The band is
    // broken by the pattern's own broad layer, so it has no edge of its own to read as a shape.
    // With no wake `parting` is 0 and the width is the look's, exactly as shipped.
    const parting = crackBandArg.mul(a.mul(0.9).add(0.3)).toVar()
    const veinWidth = look.veinWidth.mul(parting.mul(crackWiden).add(1)).toVar()
    const seams = float(0).toVar()
    const g = gap.toVar()
    If(g.lessThan(veinWidth), () => {
      const seamNoise = float(0.5).toVar()
      If(flowAmt.greaterThan(0.001), () => {
        const sn0 = noise(qFlow0.mul(0.9).add(vec2(-2.7, 6.1)))
        const sn1 = noise(qFlow1.mul(0.9).add(vec2(-2.7, 6.1)))
        seamNoise.assign(mix(sn0, sn1, flowPhaseW).sub(0.5).mul(flowVarGain).add(0.5).clamp(0, 1))
      }).Else(() => {
        seamNoise.assign(noise(q.mul(0.9).add(vec2(-2.7, 6.1))))
      })
      seams.assign(float(1).sub(smoothstep(float(0), veinWidth, g)).mul(mix(float(0.3), float(1), hermite(seamNoise, 0.25, 1 / 0.45))))
    })
    // Dark skin, in sparse rafts with soft edges: over cool melt, or gathered where cells sink.
    const baseSink = float(1).sub(broad).mul(0.7).add(b.mul(0.3)).toVar()
    const raft = float(baseSink).toVar()
    If(look.skinAtSinks.lessThan(0.999), () => {
      const freeNoise = float(0.5).toVar()
      If(flowAmt.greaterThan(0.001), () => {
        const fn0 = noise(qFlow0.mul(0.75).add(vec2(11.9, 3.3)))
        const fn1 = noise(qFlow1.mul(0.75).add(vec2(11.9, 3.3)))
        freeNoise.assign(mix(fn0, fn1, flowPhaseW).sub(0.5).mul(flowVarGain).add(0.5).clamp(0, 1))
      }).Else(() => {
        freeNoise.assign(noise(q.mul(0.75).add(vec2(11.9, 3.3))))
      })
      const freeRaft = freeNoise.mul(0.62).add(b.mul(0.38))
      raft.assign(mix(freeRaft, baseSink, look.skinAtSinks))
    })
    const skinLevel = crust.mul(look.skin)

    // The shore. Lava cools where it runs thin over the bank: the shallows darken and skin over,
    // their seams still glowing, and right at the contact a thread of fresh melt laps in and out.
    // The thread is broken along the shore by noise, so no pool wears an even bright ring.
    let rim: Node<'float'> = float(0), margin: Node<'float'> = float(0)
    // (share of the bank's crust here, light of its fissures): both 0 with lava.bankStyle off.
    const bankEdge = vec2(0, 0).toVar()
    if (shoreDepthNode) {
      // Guard shoreline noises behind exact depth bounds: creep >= -0.12 means rim == 0 for d >= 0.46,
      // skipping sin() + 3 noises on ~80% of the shallow shore band, and deep lava sea skips all 4.
      const shore = vec2(0, 0).toVar()
      const d = shoreDepthArg.toVar()
      const cool = coolArg.toVar()
      const bankReach = bankA.x.mul(2.6).toVar()
      const bankActive = bankB.y.greaterThan(0.5).and(cool.lessThan(bankReach)).toVar()
      If(d.lessThan(3.7).and(d.greaterThan(-0.4)), () => {
        // When lava.bankStyle handles this bank, shore.x is zeroed below: skip sin() + 3 noises.
        If(d.lessThan(0.47).and(look.lap.greaterThan(0.001)).and(bankActive.not()), () => {
          const creep = sin(clock.mul(0.32).add(noise(metres.mul(0.08)).mul(6.28))).mul(0.12).add(noise(metres.mul(0.4).add(clock.mul(0.06))).mul(0.22))
          const broken = hermite(noise(metres.mul(0.27).add(vec2(clock.mul(0.04), clock.mul(-0.03)))), 0.3, 1 / 0.42)
          shore.x.assign(invHermite(d.add(creep), 0, 1 / 0.34).mul(hermite(d, -0.4, 2.5)).mul(broken.mul(0.8).add(0.2)).mul(look.lap))
        })
        If(d.greaterThan(-0.2).and(look.margin.greaterThan(0.001)), () => {
          const ragged = noise(metres.mul(0.55)).sub(0.5).mul(0.9)
          shore.y.assign(invHermite(d.add(ragged), 0.5, 1 / 2.7).mul(hermite(d, -0.2, 1 / 0.45)).mul(look.margin))
        })
      })
      If(bankActive.and(d.greaterThan(-0.4)), () => {
        const w1 = noise(metres.mul(0.38).add(vec2(3.7, 9.1))), w2 = noise(metres.mul(1.35).add(vec2(-5.3, 2.2)))
        const warped = cool.add(w1.sub(0.5).mul(1.1).add(w2.sub(0.5).mul(0.45)).mul(bankA.z).mul(bankA.x)).toVar()
        const share = invHermite(warped, bankA.x.mul(0.5), bankInv.x).mul(bankA.y).toVar()
        // Fissures: thin level lines of a field carried by the flow, in the stretches where the
        // crust is still parting, and dying toward the cold bank. Skip both noises outside the crust.
        const fissure = float(0).toVar()
        If(share.greaterThan(0.001).and(warped.greaterThan(0.001)), () => {
          const bankParting = hermite(noise(q.mul(0.55).add(vec2(-9.3, 4.4))), 0.42, 1 / 0.28).toVar()
          If(bankParting.greaterThan(0.001), () => {
            const line = invHermite(noise(q.mul(2.6).add(vec2(13.1, -7.7))).sub(0.5).abs(), 0, bankInv.y)
            fissure.assign(line.mul(bankParting).mul(hermite(warped, 0, bankInv.z)).mul(share))
          })
        })
        bankEdge.assign(vec2(share, fissure))
        shore.x.assign(0)
        shore.y.assign(max(shore.y, invHermite(warped, bankA.x, bankInv.w)))
      })
      rim = shore.x
      margin = shore.y
    }
    // Heat of the open melt, 0 (dull red) to 1 (yellow white), and how much skin lies over it.
    const melt = look.warmth.add(broad.sub(0.5).mul(look.contrast)).add(field.sub(0.5).mul(look.contrast).mul(0.7))
      .add(upwelling.sub(0.5).mul(look.cells)).add(seams.mul(look.veins)).add(ropes.sub(0.5).mul(0.13)).sub(margin.mul(0.3))
      .add(seams.mul(parting).mul(crackGlow))
    const skinEdge = float(0.74).sub(skinLevel.mul(0.3)).sub(margin.mul(0.07)).toVar()
    const skin = float(0).toVar()
    If(raft.greaterThan(skinEdge), () => {
      const sh = float(1).toVar()
      If(raft.lessThan(skinEdge.add(0.09)), () => { sh.assign(hermite(raft, skinEdge, 1 / 0.09)) })
      skin.assign(sh.mul(look.skinDark).mul(float(1).sub(seams.mul(0.75))))
    })
    const maxRim = max(rim, hullRimArg).toVar()
    const crustMix = skin.mul(float(1).sub(maxRim))

    // The melt's colour by temperature: disjoint ramps [0,0.34], [0.34,0.62], [0.62,0.86], [0.88,1.0]
    // evaluated in hardware f16 on shader-f16 WebGPU devices, or unified CIE 1931 Planck blackbody (#1577).
    const bbCurve = fireBlackbodyCurveNode()
    const lit = (Fn((_: unknown[], builder: unknown) => {
      if (useShaderF16(builder)) {
        enableF16(builder)
        return lavaMeltRampF16({
          meltIn: melt, bubbleIn: bArg, maxRimIn: maxRim, hullCoreIn: hullCoreArg,
          hotColIn: hotCol, amberColIn: amberCol, whiteColIn: whiteCol,
          bbCurveIn: bbCurve,
        })
      }
      const heat = max(max(melt, bArg.mul(0.95)), maxRim).clamp(0, 1).toVar()
      const cLit = vec3(amberCol).toVar()
      If(bbCurve.w.greaterThan(0.5), () => {
        const hEff = max(heat, hullCoreArg.clamp(0, 1).mul(0.96)).clamp(0, 1).toVar()
        const kelvin = bbCurve.x.add(hEff.mul(bbCurve.y))
        const chroma = blackbodySootChromaticityNode(kelvin)
        const baseGain = max(hotCol.x, max(hotCol.y, hotCol.z))
        const variantGain = bbCurve.z.mul(1 / 3.45)
        const rad = baseGain.mul(variantGain).mul(float(0.10).add(hEff.mul(hEff).mul(1.15)))
        cLit.assign(chroma.mul(rad))
      }).Else(() => {
        const hStep = (lo: number, invSpan: number) => {
          const t = (lo === 0 ? heat.mul(invSpan) : heat.sub(lo).mul(invSpan)).clamp(0, 1).toVar()
          return t.mul(t).mul(float(3).sub(t.mul(2)))
        }
        If(heat.lessThan(0.34), () => {
          cLit.assign(hotCol.mul(hStep(0, 1 / 0.34).mul(0.4).add(0.1)))
        }).ElseIf(heat.lessThan(0.62), () => {
          cLit.assign(hotCol.mul(hStep(0.34, 1 / 0.28).mul(0.5).add(0.5)))
        }).ElseIf(heat.lessThan(0.86), () => {
          cLit.assign(mix(hotCol, amberCol, hStep(0.62, 1 / 0.24)))
        })
        If(heat.greaterThan(0.88).or(hullCoreArg.greaterThan(0.001)), () => {
          const wMix = float(0).toVar()
          If(heat.greaterThan(0.88), () => { wMix.assign(hStep(0.88, 1 / 0.12).mul(0.8)) })
          cLit.assign(mix(cLit, whiteCol, max(wMix, hullCoreArg.mul(0.9))))
        })
      })
      return cLit
    })() as unknown as Node<'vec3'>).toVar()
    // Skip crust ember noise + pow(5) on open glowing melt pixels where crustMix is 0.
    const out = vec3(lit).toVar()
    const cm = crustMix.toVar()
    If(cm.greaterThan(0.001), () => {
      const en = noise(q.mul(3.1)).toVar()
      const en2 = en.mul(en).toVar()
      const crustColour = crustFloorCol.add(crustEmberCol.mul(en2.mul(en2).mul(en)))
      out.assign(mix(lit, crustColour, cm))
    })
    // The bank's crust over whatever the surface was: its colour is the ground's sintered contact.
    If(bankEdge.x.greaterThan(0.001), () => {
      const grain = noise(q.mul(4.3).add(vec2(1.9, 6.7))).mul(0.5).add(0.75)
      const ember = mix(hotCol.mul(0.55), amberCol, bankEdge.y).mul(bankEdge.y).mul(bankB.x)
      out.assign(mix(out, bankCrustCol.mul(grain).add(ember), bankEdge.x))
    })
    // Organic cooled-crust shoreline blend (#685): right at the terrain intersection (contactLock -> 1),
    // match terrain/material.ts shoreGlow(h = 0) radiance to eliminate the razor-sharp polygon sawtooth
    // both day and night; then bridge across an organic noise-warped cooled basalt crust apron with
    // glowing thermal fissures into the open molten lava while keeping sub-lava undersides untouched.
    if (lavaShoreChillFn) {
      const sScale = max(shoreScaleArg, float(0.05)).toVar()
      const coolN = coolArg.div(sScale).toVar()
      If(faceDirection.greaterThan(0).and(coolN.lessThan(5.4)), () => {
        const pulse = sin(clock.mul(0.9).add(positionWorld.x.mul(0.13)).add(positionWorld.z.mul(0.11))).mul(0.12).add(0.95).toVar()
        const seaContact = float(1).sub(flowAmt).clamp(0, 1)
        out.assign(lavaShoreChillFn(out, coolN, positionWorld.xz, pulse, pulse, q, float(1), seaContact, hotCol, amberCol, bankCrustCol, crustFloorCol, shoreEmberCol) as unknown as Node<'vec3'>)
      })
    }
    return out
  })
  const shade = (metres: Node<'vec2'>, dir: Node<'vec2'>, offset: Node<'vec2'>, excessFlowVal: Node<'vec3'>, depthVal: Node<'float'>, coolVal: Node<'float'>, shoreScaleVal: Node<'float'>, bVal: Node<'float'>, rimVal: Node<'float'>, coreVal: Node<'float'>, bandVal: Node<'float'>): Node<'vec3'> =>
    shadeFn(metres, dir, offset, excessFlowVal, depthVal, coolVal, shoreScaleVal, farFade, distSq, bVal, rimVal, coreVal, bandVal) as unknown as Node<'vec3'>

  const evalNear = (depthIn: Node<'float'>, riverTangent: Node<'vec2'> | null): Node<'vec3'> => {
    if (unified || (river && o.confluence)) {
      // (blend, fade) from falls.ts confluenceLine; unified world-space flow-map (#212) fades
      // downstream advection smoothly to zero inside pools so flowing and still lava share one
      // continuous world-space UV field without any straight transition seam.
      const confluence = attribute<'vec2'>('confluence', 'vec2')
      // Only a fitted feeder has both coordinates negative. Accelerate
      // its river pattern as the banks close in, without changing pools.
      const falling = confluence.x.negate().toVar()
      const feeder = min(falling, confluence.y.negate()).clamp(0, 1).toVar()
      const rawSettle = confluence.x.clamp(0, 1).toVar()
      const settle = float(rawSettle).toVar()
      If(rawSettle.greaterThan(0.001).and(rawSettle.lessThan(0.999)), () => {
        const mouthWave = noise(positionWorld.xz.mul(0.14).add(vec2(-3.1, 5.7))).sub(0.5)
        settle.assign(rawSettle.add(mouthWave.mul(rawSettle).mul(float(1).sub(rawSettle)).mul(LAVA_RIVER_FLOW.organicBreakup)).clamp(0, 1))
      })
      const flowAmt = float(1).sub(settle).toVar()
      const edgeAttr = attribute<'float'>('edge', 'float')
      const cool = min(depthIn, edgeAttr.mul(0.19).add(settle.mul(6))).toVar()
      const sScale = mix(float(LAVA_SHORE_CHILL.riverScale), float(1), settle).toVar()
      const flowDir = vec2(stillDirection).toVar()
      const excess = vec3(0, 0, 0).toVar()
      If(flowAmt.greaterThan(0.001), () => {
        const rDir = riverTangent ?? stillDirection
        const blendedDir = mix(stillDirection, rDir, flowAmt).toVar()
        const bLenSq = blendedDir.dot(blendedDir).toVar()
        If(bLenSq.greaterThan(1e-6), () => { flowDir.assign(blendedDir.mul(inverseSqrt(bLenSq))) })
        const speedUp = feeder.mul(.65).add(1).mul(LAVA_RIVER_FLOW.speedBoost)
        const ex = rDir.mul(speedUp).sub(stillDirection).mul(flowAmt)
        excess.assign(vec3(ex.x, ex.y, flowAmt))
      })
      // The upper channel and the fitted rows share a continuous distance UV.
      // Keep the contact strip fixed to the shore and expose the original wake under wheels.
      // Materialise once in the common scope. Otherwise the node builder
      // inlines all the vehicle loops in both sides of the skin blend.
      const wake = vec3(0).toVar()
      wake.assign(vec3(hullGlow, crackBand))
      const riverColour = vec3(0).toVar()
      const cover = float(0).toVar()
      // A negative second coordinate measures metres before the lip.
      // Only the flying sheet uses the curtain alone. Its last row
      // releases the pool pattern under the splash.
      If(fireLava.greaterThan(.5).and(faceDirection.greaterThan(0)).and(falling.lessThan(.999).or(confluence.y.lessThan(0))), () => {
        // A metre of depth can cover tens of metres of the shallow sea
        // shelf. Keep the contact line fixed but bring the rafts inshore,
        // using the same scale on both meshes at a river mouth.
        // The draped feeder can skim the bed even at midstream. Its
        // measured edge narrows with the lip and stays zero under rock.
        const bank = max(cool.div(LAVA_SHORE_CHILL.riverScale), feeder.mul(edgeAttr)).toVar()
        const contact = max(max(wake.x, wake.y), wake.z)
        cover.assign(float(1).sub(smoothstep(0, .66, contact)))
        If(cover.greaterThan(0), () => {
          riverColour.assign(raftSurface(positionWorld.xz, uv(), bedFrame.x, stillDirection, speed.mul(clock), settle,
            bank, distSq, bubble, bankCrustCol, crustFloorCol, hotCol, amberCol, whiteCol).mul(max(1, confluence.y)))
        })
      })
      If(cover.lessThan(.999), () => {
        const skin = shade(positionWorld.xz, flowDir, stillFlowOffset, excess, depthIn, cool, sScale, bubble, wake.x, wake.y, wake.z)
        riverColour.assign(mix(skin, riverColour, cover))
      })
      // Stretch the core over the final reach of the feeder. Match the strand
      // phase at the lip, then use flight time down the falling arc.
      const lipRun = 12
      If(falling.greaterThan(.001).and(confluence.y.greaterThan(-lipRun)), () => {
        const stretch = hermite(confluence.y, -lipRun, 1 / lipRun).toVar()
        const t = max(confluence.y, confluence.y.mul(1 / 6)).toVar()
        const x = uv().x.toVar()
        const travel = t.sub(clock.mul(.76)).toVar()
        const bend = noise(vec2(x.mul(.85), travel.mul(3.2))).sub(.5).toVar()
        const eddy = noise(vec2(x.mul(3.8), travel.mul(12))).sub(.5).toVar()
        const strand = x.add(bend.mul(.38)).add(eddy.mul(.115)).toVar()
        const folds = noise(vec2(strand.mul(1.62), travel.mul(2.3))).toVar()
        const fibre = noise(vec2(strand.mul(6.7), travel.mul(5.1))).toVar()
        // Fade out the thinnest detail before it can sparkle at range.
        const detail = invHermite(distSq, 225, 1 / 1800).toVar()
        const streak = mix(float(.5), noise(vec2(strand.mul(10.2), travel.mul(14))), detail).toVar()
        const heat = hermite(folds.mul(.45).add(fibre.mul(.37)).add(streak.mul(.18)), .25, 2.18).toVar()
        const tear = invHermite(t.add(bend.mul(.18)).abs(), .014, 6).toVar()
        const splash = hermite(t.add(eddy.mul(.13)), .89, 10).toVar()
        const hot = max(tear.mul(.72), splash).mul(streak.mul(.7).add(.56)).toVar()
        const vein = hermite(fibre.add(eddy.mul(.31)), .6, 3.8).mul(detail).toVar()
        const melt = mix(hotCol.mul(.15), amberCol.mul(.72), heat.mul(heat)).toVar()
        const flame = mix(melt, whiteCol, vein.mul(.27).add(hot.mul(.49)).clamp(0, 1))
        // Cool the outer threads and vary the point where spray meets
        // the slower lava. The step must not leave a straight white bar.
        const edge = hermite(edgeAttr.add(bend.mul(.82)), .14, .61)
        const gain = edge.mul(.81).add(.09).mul(streak.mul(.7).add(.54))
        const share = hermite(falling.add(eddy.mul(.45)), .06, 1.18).mul(stretch)
        const curtain = flame.mul(gain).toVar()
        // Add fine streams in flight using stable corner hashes on mobile GPUs.
        If(t.greaterThan(0).and(fireLava.greaterThan(.5)), () => {
          const streaks = fallGrain(vec2(x.mul(8.8), travel.mul(5.3))).toVar()
          const threads = fallGrain(vec2(x.mul(19).add(streaks), travel.mul(7.5))).toVar()
          const grain = streaks.mul(.68).add(threads.mul(.32))
          const inFlight = smoothstep(0, .09, t).mul(detail).mul(float(1).sub(splash))
          curtain.mulAssign(grain.sub(.5).mul(.85).mul(inFlight).add(1))
        })
        riverColour.assign(mix(riverColour, curtain, share))
      })
      return riverColour
    }
    const coolVal = shoreDepthNode
      ? (river ? min(depthIn, attribute<'float'>('edge', 'float').mul(0.19)) : depthIn)
      : float(0)
    const sScaleVal = float(river ? LAVA_SHORE_CHILL.riverScale : 1)
    return shade(river ? uv() : positionWorld.xz, direction, flowOffset, vec3(0, 0, 0), depthIn, coolVal, sScaleVal, bubble, hullRim, hullCore, crackBand)
  }

  // Far away the pattern is smaller than a pixel: the sea settles to its average glow.
  // Skip the entire near pattern (8+ noises, bed fetch, bubbles) past the far fade distance.
  const farColour = farCol
  /**
   * The distant sea's own pattern (issue 311, lava.farTexture). The flat average read as an orange
   * disc from a summit or the air, so past the near band the sea wears a pattern hundreds of
   * metres across: two reads of the value noise on coordinates bent by sines, no bed read, no
   * fine detail. Everything in it is wider than a pixel by construction: `foot` is a pixel's
   * footprint on the sea in pattern cells (it grows with distance squared over the camera's
   * height, so it is large toward the horizon from the ground), thin lines widen with it, and the
   * whole pattern settles to its own average where a cell nears a pixel. It drifts with the flow.
   * One branch per look on a uniform, so changing the look builds nothing.
   */
  const farMacro = (): Node<'vec3'> => {
    const invSize = farInvSize
    const height = max(cameraPosition.y.sub(positionWorld.y).abs(), float(2))
    const foot = distSq.div(height).mul(0.0015).mul(invSize).toVar()
    const keep = float(0).toVar()
    If(foot.lessThan(0.7), () => {
      If(foot.lessThanEqual(0.16), () => { keep.assign(macroContrast.clamp(0, 1.5)) })
        .Else(() => { keep.assign(invHermite(foot, 0.16, 1 / 0.54).mul(macroContrast).clamp(0, 1.5)) })
    })
    const baseFar = farBaseCol
    const out = vec3(baseFar).toVar()
    // Distant horizon pixels (foot >= 0.7) fade completely to baseFar: skip 4x sin(), 2x noise(), and style math.
    If(keep.greaterThan(0.001), () => {
      const w = positionWorld.xz.sub(farFlow).mul(invSize).toVar()
      const t = clock.mul(0.012).toVar()
      const bend = vec2(sin(w.y.mul(1.15).add(t).add(sin(w.x.mul(0.63)).mul(1.7))), sin(w.x.mul(0.94).sub(t).add(sin(w.y.mul(0.71)).mul(1.5)))).toVar()
      const m = w.add(bend.mul(0.34)).toVar()
      const n1 = noise(m).toVar()
      // The second read is turned against the first, so the lattice of neither shows as a grid.
      const n2 = noise(vec2(m.x.mul(0.8).sub(m.y.mul(0.6)), m.x.mul(0.6).add(m.y.mul(0.8))).mul(2.3).add(vec2(17.3, 5.1))).toVar()
      const gold = farGold
      // Cooled crust as the near pattern draws it: nearly black, with the melt under it a dull red.
      const cover = farCover
      const crustBase = farCrustBase
      const underglow = farUnderglow
      out.assign(Fn((_: unknown[], builder: unknown) => {
        if (useShaderF16(builder)) {
          enableF16(builder)
          return lavaFarMacroColorF16({
            styleIn: macroStyle, n1In: n1, n2In: n2, bendIn: bend, footIn: foot,
            coverIn: cover, crustDimIn: crustDim, keepIn: keep,
            baseFarIn: baseFar, hotColIn: hotCol, goldIn: gold, crustBaseIn: crustBase, underglowIn: underglow,
          })
        }
        const cOut = vec3(baseFar).toVar()
        If(macroStyle.lessThan(1.5), () => {
          const gap1 = n1.sub(0.5).abs().toVar(), gap2 = n2.sub(0.5).abs().toVar()
          const half1 = float(0.012).add(n2.mul(0.05)).add(foot.mul(0.5)).toVar()
          const half2 = float(0.01).add(n1.mul(0.03)).add(foot.mul(0.6)).toVar()
          const major = float(0).toVar()
          If(gap1.lessThan(half1), () => {
            major.assign(float(1).sub(smoothstep(half1.mul(0.25), half1, gap1)))
          })
          const minor = float(0).toVar()
          If(gap2.lessThan(half2).and(n1.greaterThan(0.5)), () => {
            minor.assign(float(1).sub(smoothstep(half2.mul(0.2), half2, gap2)).mul(hermite(n1, 0.5, 1 / 0.12)).mul(hermite(bend.y, -0.35, 1 / 0.6)).mul(0.75))
          })
          const rift = max(major, minor).toVar()
          const halo = float(0).toVar()
          If(gap1.lessThan(0.16), () => { halo.assign(invHermite(gap1, 0, 1 / 0.16)) })
          const halo2 = halo.mul(halo).toVar()
          const t1 = float(0).toVar()
          If(n1.greaterThan(0.47), () => {
            If(n1.lessThan(0.53), () => { t1.assign(hermite(n1, 0.47, 1 / 0.06)) }).Else(() => { t1.assign(1) })
          })
          const t2 = float(0).toVar()
          If(n2.greaterThan(0.47), () => {
            If(n2.lessThan(0.53), () => { t2.assign(hermite(n2, 0.47, 1 / 0.06)) }).Else(() => { t2.assign(1) })
          })
          const tone = t1.mul(0.6).add(t2.mul(0.4)).toVar()
          const plate = mix(hotCol.mul(0.26), crustBase.mul(tone.mul(1.8).add(0.5)), cover)
            .add(underglow.mul(halo2.mul(0.5).add(tone.mul(0.12))))
            .add(hotCol.mul(halo2.mul(0.2).add(tone.mul(0.05)))).toVar()
          If(rift.greaterThan(0.001), () => {
            plate.assign(mix(plate, mix(hotCol, gold, rift.mul(rift)), rift))
          })
          cOut.assign(mix(baseFar, plate, keep))
        }).ElseIf(macroStyle.lessThan(2.5), () => {
          const bands = sin(n1.mul(2.1).add(n2.mul(0.9)).mul(6.283)).mul(0.5).add(0.5)
          const upwell = float(0).toVar()
          If(n2.greaterThan(0.52), () => { upwell.assign(hermite(n2, 0.52, 1 / 0.34)) })
          const eddy = float(0).toVar()
          If(n1.lessThan(0.6), () => { eddy.assign(invHermite(n1, 0.22, 1 / 0.38)) })
          const heat = float(0.42).add(bands.sub(0.5).mul(0.5)).add(upwell.mul(0.5)).sub(eddy.mul(0.42).mul(cover.add(0.4))).clamp(0, 1).toVar()
          const ramp = vec3(0).toVar()
          If(heat.lessThan(0.35), () => {
            const cool = mix(hotCol.mul(0.16), crustBase.add(underglow.mul(0.2)), cover.mul(0.7))
            ramp.assign(mix(cool, hotCol.mul(0.42), hermite(heat, 0, 1 / 0.35)))
          }).ElseIf(heat.lessThan(0.68), () => {
            ramp.assign(mix(hotCol.mul(0.42), hotCol.mul(0.95), hermite(heat, 0.35, 1 / 0.33)))
          }).ElseIf(heat.greaterThan(0.72), () => {
            ramp.assign(mix(hotCol.mul(0.95), gold, hermite(heat, 0.72, 1 / 0.28).mul(0.85)))
          }).Else(() => {
            ramp.assign(hotCol.mul(0.95))
          })
          cOut.assign(mix(baseFar, ramp, keep))
        }).Else(() => {
          const trunkGap = n1.sub(0.5).abs().toVar()
          const half = float(0.011).add(foot.mul(0.45)).toVar()
          const near1 = float(0).toVar()
          If(trunkGap.lessThan(0.3), () => {
            If(trunkGap.greaterThan(0.04), () => { near1.assign(invHermite(trunkGap, 0.04, 1 / 0.26)) })
              .Else(() => { near1.assign(1) })
          })
          const near1Sq = near1.mul(near1).toVar()
          const vein = float(0).toVar()
          If(near1.greaterThan(0.001).or(trunkGap.lessThan(half)), () => {
            const invHalf = float(1).div(half).toVar()
            const tNorm = trunkGap.mul(invHalf).toVar()
            const trunk = float(0).toVar()
            If(tNorm.lessThan(1.0), () => {
              If(tNorm.greaterThan(0.2), () => { trunk.assign(invHermite(tNorm, 0.2, 1.25)) }).Else(() => { trunk.assign(1) })
            })
            const branch = float(0).toVar()
            const twig = float(0).toVar()
            If(near1.greaterThan(0.001), () => {
              const bNorm = n2.sub(0.5).abs().mul(invHalf).toVar()
              If(bNorm.lessThan(0.8), () => {
                const bh = float(1).toVar()
                If(bNorm.greaterThan(0.15), () => { bh.assign(invHermite(bNorm, 0.15, 1 / 0.65)) })
                branch.assign(bh.mul(near1))
              })
              const wNorm = n1.sub(n2).abs().mul(invHalf).toVar()
              If(wNorm.lessThan(0.7), () => {
                const wh = float(1).toVar()
                If(wNorm.greaterThan(0.15), () => { wh.assign(invHermite(wNorm, 0.15, 1 / 0.55)) })
                twig.assign(wh.mul(near1Sq))
              })
            })
            vein.assign(max(trunk, max(branch.mul(0.8), twig.mul(0.55))))
          })
          const pIn = n2.mul(0.6).add(n1.mul(0.4)).add(bend.x.mul(0.07)).toVar()
          const pocket = float(0).toVar()
          If(pIn.greaterThan(0.56), () => {
            If(pIn.lessThan(0.9), () => { pocket.assign(hermite(pIn, 0.56, 1 / 0.34)) }).Else(() => { pocket.assign(1) })
          })
          const ashH = float(0).toVar()
          If(n2.greaterThan(0.3), () => {
            If(n2.lessThan(0.75), () => { ashH.assign(hermite(n2, 0.3, 1 / 0.45)) }).Else(() => { ashH.assign(1) })
          })
          const ash = vec3(0.06, 0.054, 0.056).mul(crustDim).mul(ashH).mul(cover)
          const glass = crustBase.mul(1.3).add(ash).add(underglow.mul(0.06)).add(hotCol.mul(mix(float(0.1), float(0.02), cover)))
            .add(hotCol.mul(pocket.mul(pocket)).mul(0.32)).add(hotCol.mul(near1Sq).mul(0.07)).toVar()
          If(vein.greaterThan(0.001), () => {
            glass.assign(mix(glass, mix(hotCol, gold, vein.mul(vein)).mul(1.15), vein))
          })
          cOut.assign(mix(baseFar, glass, keep))
        })
        return cOut
      })())
    })
    return out
  }
  // Derive exact world-space downstream tangent ∂(positionWorld.xz)/∂(uv.y) in uniform control flow
  // (before any non-uniform farFade / settle branches so WGSL dpdx/dpdy uniformity holds cleanly).
  const computeRiverTangentUniform = (): Node<'vec2'> | null => {
    if (!(unified || (river && o.confluence))) return null
    const pXZ = positionWorld.xz
    const uvC = uv()
    const dpdx = dFdx(pXZ), dpdy = dFdy(pXZ)
    const dudx = dFdx(uvC.x), dudy = dFdy(uvC.x)
    const dvdx = dFdx(uvC.y), dvdy = dFdy(uvC.y)
    const det = dudx.mul(dvdy).sub(dudy.mul(dvdx))
    const raw = dpdy.mul(dudx).sub(dpdx.mul(dudy)).mul(select(det.greaterThanEqual(0), float(1), float(-1))).toVar()
    const lenSq = raw.dot(raw).toVar()
    const dir = vec2(stillDirection).toVar()
    If(lenSq.greaterThan(1e-10), () => { dir.assign(raw.mul(inverseSqrt(lenSq))) })
    return dir
  }
  // Unlit HDR colour is emissive without adding any real lights or requiring sunlight.
  material.colorNode = (unified || o.far)
    ? Fn(() => {
      const riverTangent = computeRiverTangentUniform()
      const depthHere = (shoreDepthNode ?? float(0)).toVar()
      const far = farColour.toVar()
      // The large rafts stay legible past the fine sea pattern. Only
      // the very last octave fades to the horizon colour.
      const rafts = fireLava.greaterThan(.5)
      const ff = select(rafts, smoothstep(.24, 1, farFade), farFade).toVar()
      // How bright the distant pattern is here against the flat glow. The near pattern takes it on
      // early in the blend, so plates and rifts arrive as light and shade on the fine detail and
      // the detail then thins away inside them: no band where two unrelated patterns overlap.
      const shadeMul = float(1).toVar()
      // Only where the far colour shows at all, so the near band pays nothing for it.
      const showFarMacro = unified
        ? uHasFar!.and(rafts.not()).and(macroStyle.greaterThan(0.5)).and(ff.greaterThan(0.001))
        : macroStyle.greaterThan(0.5).and(ff.greaterThan(0.001))
      If(showFarMacro, () => {
        far.assign(farMacro())
        If(ff.lessThan(0.999), () => {
          const weight = vec3(0.5, 0.4, 0.1)
          const farShade = far.dot(weight).mul(invFarWeight).clamp(0.12, 2.5)
          If(ff.lessThan(0.3), () => {
            shadeMul.assign(mix(float(1), farShade, hermite(ff, 0.001, 1 / 0.299)))
          }).Else(() => {
            shadeMul.assign(farShade)
          })
        })
      })
      // Keep distant lava shorelines (>250 m) organically blended too so islands and far banks
      // never show a bright-orange polygon seam from hills or flight altitude (#685).
      if (lavaShoreChillFn) {
        If(ff.greaterThan(0.001).and(faceDirection.greaterThan(0)).and(depthHere.lessThan(5.4)), () => {
          far.assign(lavaShoreChillFn(far, depthHere, positionWorld.xz, float(0.95), float(1), vec2(0, 0), float(0), float(1), hotCol, amberCol, bankCrustCol, crustFloorCol, shoreEmberCol) as unknown as Node<'vec3'>)
        })
      }
      const out = vec3(far).toVar()
      If(ff.lessThan(0.999), () => {
        // Both the skin and the rafts sample this same bubble.
        const rim = float(0).toVar()
        rim.assign(rimDarkNow.mul(.1))
        const nearCol = evalNear(depthHere, riverTangent)
        out.assign(mix(nearCol.mul(shadeMul), far, ff).mul(float(1).sub(rim)))
      })
      return out
    })()
    : Fn(() => {
      const riverTangent = computeRiverTangentUniform()
      const depthHere = (shoreDepthNode ?? float(0)).toVar()
      return evalNear(depthHere, riverTangent).mul(float(1).sub(rimDarkNow.mul(0.1)))
    })()
  // Lava is 100% opaque so plunging vehicles disappear beneath the surface rather than showing through.
  material.transparent = false
  material.depthWrite = true
  // Discard back faces when viewed from above the lava (far horizon curve), and keep sealed
  // cabins (Omega, #477) dry by applying the shared cockpit cutout.
  type OutputSetup = (this: unknown, builder: unknown, output: Node) => Node
  const matOut = material as unknown as { setupOutput: OutputSetup }
  const prevOutput = matOut.setupOutput ?? Object.getPrototypeOf(material).setupOutput
  matOut.setupOutput = function lavaOutput(builder, output) {
    const out = prevOutput.call(this, builder, output)
    return Fn(() => {
      If(faceDirection.lessThan(0).and(cameraInLavaNode.lessThan(0.5)), () => { Discard() })
      return cutCockpit(out, positionWorld)
    })()
  }

  let lastFDir = NaN, lastFCos = 1, lastFSin = 0
  let wasEmptyField = false
  const lastSwellKx = new Float64Array(SWELL).fill(NaN)
  const lastSwellKz = new Float64Array(SWELL).fill(NaN)
  let lastWear: ReturnType<typeof p.surfaceLook> | null = null
  const lightNow = emptyLavaLight(), valuesNow = { red: 0, green: 0, blue: 0, glow: 0, crust: 0, crustGlow: 0 }, bankNow = { colour: BANK_CRUST_RGB, light: bankLightNow(), sheen: 1 }
  const update = (dt: number, level = 0, exposureDim = 1, crustExposureDim = exposureDim, fire = false, seaAge?: number) => {
    fireLava.value = fire ? 1 : 0
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    const safeLevel = Number.isFinite(level) ? level : 0
    const safeDim = Number.isFinite(exposureDim) ? Math.max(0, exposureDim) : 1
    const safeCrustDim = Number.isFinite(crustExposureDim) ? Math.max(0, crustExposureDim) : safeDim
    dim.value = safeDim
    crustDim.value = safeCrustDim
    crustGlowU.value = p.crustGlow.value
    fissureGap.value = p.fissureSpacing.value
    contactGlow.value = p.contactGlow.value
    bankLookNow(bankLook)
    bankA.value.set(bankLook.crustDepth, bankLook.crustCover, bankLook.crustWarp, bankLook.fissureWidth)
    bankB.value.set(bankLook.fissureGlow, bankLook.crustDepth > 0 && bankLook.crustCover > 0 ? 1 : 0, 0, 0)
    const invBankDepth = 1 / Math.max(1e-4, bankLook.crustDepth)
    bankInv.value.set(invBankDepth * 2, 1 / Math.max(1e-4, bankLook.fissureWidth), invBankDepth * (1 / 0.7), invBankDepth * (1 / 1.6))
    // The crust is unlit like the rest of the lava, so it is given the light the ground beside it has.
    bankNow.light = bankLightNow(); bankNow.sheen = 1 + bankLook.crustSheen * 6
    crackWiden.value = p.crackWiden.value
    crackGlow.value = p.crackGlow.value
    // Preview on (lava.crustCracks): no collar at all, and the wake only while something moves.
    const cracks = lavaCrustCracks.value >= 0.5
    haloOn.value = anyContact && !cracks ? 1 : 0
    crackOn.value = anyMotion && cracks ? 1 : 0
    // A world setting can arrive from any build: whatever it holds, one of the four looks.
    macroStyle.value = Number.isFinite(lavaFarTexture.value) ? Math.max(0, Math.min(3, Math.round(lavaFarTexture.value))) : 0
    macroScale.value = Number.isFinite(p.farScale.value) ? Math.max(0.1, p.farScale.value) : 1
    macroContrast.value = Number.isFinite(p.farContrast.value) ? Math.max(0, p.farContrast.value) : 1
    detail.value = Math.round(qualityLevel.value) >= 2 ? 1 : 0
    const wear = p.surfaceLook()
    if (wear !== lastWear) {
      lastWear = wear
      for (const k of lookKeys) look[k].value = wear[k]
    }
    clock.value = seaAge ?? (clock.value + safeDt)
    speed.value = p.flowSpeed.value; scale.value = p.noiseScale.value
    crust.value = p.crustAmount.value; glow.value = p.glowIntensity.value; altitude.value = safeLevel
    invStretch.value = 1 / Math.max(1, wear.stretch)
    coordScale.value = scale.value / Math.max(0.25, fissureGap.value)
    flowMag.value = clock.value * speed.value * wear.flow
    const fDir = p.flowDirection.value
    if (fDir !== lastFDir) {
      lastFDir = fDir
      lastFCos = Math.cos(fDir)
      lastFSin = Math.sin(fDir)
    }
    const dx = river ? 0 : lastFCos, dz = river ? 1 : lastFSin
    direction.value.set(dx, dz)
    stillDirection.value.set(lastFCos, lastFSin)
    flowOffset.value.set(dx * flowMag.value, dz * flowMag.value)
    stillFlowOffset.value.set(lastFCos * flowMag.value, lastFSin * flowMag.value)
    const gR = p.glowRed.value, gG = p.glowGreen.value, gB = p.glowBlue.value
    molten.value.setRGB(gR, gG, gB)
    const gd = glow.value * dim.value
    valuesNow.red = gR; valuesNow.green = gG; valuesNow.blue = gB
    valuesNow.glow = glow.value; valuesNow.crust = crust.value; valuesNow.crustGlow = crustGlowU.value
    lavaLight(valuesNow, dim.value, crustDim.value, bankNow, wear, lightNow)
    hotCol.value.fromArray(lightNow.hot); whiteCol.value.fromArray(lightNow.white); amberCol.value.fromArray(lightNow.amber)
    bankCrustCol.value.fromArray(lightNow.bankCrust); crustFloorCol.value.fromArray(lightNow.crustFloor); farCol.value.fromArray(lightNow.far)
    const cg = crustGlowU.value, cd = crustDim.value, cBaseGain = cd * (0.35 + 0.65 * cg), cMoltenGain = glow.value * cd
    const cEmberGain = cMoltenGain * 0.09 * cg
    crustEmberCol.value.set(gR * cEmberGain, gG * cEmberGain, gB * cEmberGain)
    const shoreEmberGain = 0.22 * glow.value * cd
    shoreEmberCol.value.set(gR * shoreEmberGain, gG * 0.72 * shoreEmberGain, gB * 0.5 * shoreEmberGain)
    const [fx, fy, fz] = lightNow.far
    const baseGain = macroStyle.value < 1.5 ? 0.8 : macroStyle.value < 2.5 ? 1 : 0.5
    farBaseCol.value.set(fx * baseGain, fy * baseGain, fz * baseGain)
    invFarWeight.value = 1 / Math.max(fx * 0.5 + fy * 0.4 + fz * 0.1, 1e-4)
    farInvSize.value = (1.6 / 150) / (macroScale.value * Math.max(0.5, fissureGap.value))
    const farTravel = flowMag.value * 3
    farFlow.value.set(dx * farTravel, dz * farTravel)
    farGold.value.set(gd, 0.42 * gd, 0.07 * gd)
    farCover.value = Math.max(0, Math.min(1, crust.value * 0.8 + 0.35))
    farCrustBase.value.set(0.032 * cBaseGain, 0.02 * cBaseGain, 0.022 * cBaseGain)
    const underGain = cMoltenGain * cg
    farUnderglow.value.set(gR * underGain, gG * underGain, gB * underGain)
    const field = source?.() ?? null
    if (!field) {
      if (!wasEmptyField) {
        wasEmptyField = true
        const lens = swellLen.value
        for (let i = 0; i < SWELL; i++) {
          swell[i].value.set(0, 0, 0, 0)
          lastSwellKx[i] = 0; lastSwellKz[i] = 0
        }
        const wl = (Math.PI * 2) / 1e-4
        lens.set(wl, wl, wl, wl)
        invShoalDepth.value = 1
        shoalFloor.value = 0
        invShoalLip.value = 1000
      }
      return
    }
    wasEmptyField = false
    const lens = swellLen.value
    for (let i = 0; i < SWELL; i++) {
      const s = field.components[i]
      const kx = s ? s.kx : 0, kz = s ? s.kz : 0
      swell[i].value.set(kx, kz, s ? s.phase : 0, s && s.active !== false ? s.amplitude : 0)
      if (kx !== lastSwellKx[i] || kz !== lastSwellKz[i]) {
        lastSwellKx[i] = kx
        lastSwellKz[i] = kz
        const wl = (Math.PI * 2) / Math.max(1e-4, Math.sqrt(kx * kx + kz * kz))
        if (i === 0) lens.x = wl
        else if (i === 1) lens.y = wl
        else if (i === 2) lens.z = wl
        else lens.w = wl
      }
    }
    invShoalDepth.value = 1 / Math.max(1e-3, field.shoalDepth)
    shoalFloor.value = field.shoalFloor ?? 0
    invShoalLip.value = 1 / Math.max(1e-3, field.shoalLip ?? 1e-3)
  }
  const setBed = (bed: { texture: Texture; size: number; reference: number } | null) => {
    bedMap.value = bed?.texture ?? NO_BED
    const size = bed && Number.isFinite(bed.size) && bed.size > 0 ? bed.size : 2048
    const width = (bed?.texture?.image as { width?: number } | undefined)?.width ?? 0
    const halfTexel = bed && Number.isFinite(width) && width > 0 ? 0.5 / width : 0
    const ref = bed && Number.isFinite(bed.reference) ? bed.reference : 0
    bedFrame.value.set(1 / size, halfTexel, ref)
  }
  /** The shared field's swell for this surface's body. */
  const setWaveSource = (next: WaveSource | null) => { source = next }
  /** Update the 8 active vehicle contact collars on this lava surface. */
  const setContacts = (list: readonly LavaContact[]) => {
    anyContact = false; anyMotion = false
    let slot = 0
    for (let i = 0; i < list.length && slot < LAVA_CONTACTS; i++) {
      const c = list[i]
      if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.z) || !Number.isFinite(c.radius) || !(c.radius > 0)) continue
      contactData[slot].set(c.x, c.y, c.z, c.radius); anyContact = true
      const motion = typeof c.motion === 'number' && Number.isFinite(c.motion) ? Math.max(0, Math.min(1, c.motion)) : 0
      if (motion > 0) {
        const wx = typeof c.wx === 'number' && Number.isFinite(c.wx) ? c.wx : 0
        const wz = typeof c.wz === 'number' && Number.isFinite(c.wz) ? c.wz : 0
        wakeData[slot].set(wx, wz, motion, 1 / Math.max(wx * wx + wz * wz, 1e-4))
        anyMotion = true
      } else wakeData[slot].set(0, 0, 0, 0)
      slot++
    }
    for (let i = slot; i < LAVA_CONTACTS; i++) { contactData[i].w = 0; wakeData[i].set(0, 0, 0, 0) }
    const cracks = lavaCrustCracks.value >= 0.5
    haloOn.value = anyContact && !cracks ? 1 : 0
    crackOn.value = anyMotion && cracks ? 1 : 0
  }
  const setSunk = (at: { x: number; y: number; z: number } | null, radius = 3.2) => {
    setContacts(at ? [{ x: at.x, y: at.y, z: at.z, radius }] : [])
  }
  sinkers.add(setContacts)
  setContacts(currentContacts)
  const origDispose = material.dispose.bind(material)
  let disposed = false
  material.dispose = () => {
    if (disposed) return
    disposed = true
    sinkers.delete(setContacts)
    bedMap.value = NO_BED
    source = null
    origDispose()
  }
  update(0)
  // Drawn first among opaque/liquid things before flames and smoke.
  const renderOrder = -10
  /** The numbers that decide what a contact draws, for tests: the shader reads nothing else. */
  const contactState = () => ({ halo: haloOn.value, cracks: crackOn.value, wakes: wakeData.map((w) => ({ wx: w.x, wz: w.y, motion: w.z })) })
  return { material, update, setBed, setWaveSource, setSunk, setContacts, contactState, renderOrder, get age() { return clock.value } }
}

/**
 * Fire as soft volume (issue 210, docs/ART-STYLE.md section 7). The earlier flame was one
 * teardrop per quad, nearly solid: a sticker with a border. A wisp here is one thin layer of
 * glowing gas: strands of noise drawn out along the rise, inside an envelope that falls away to
 * nothing on every side well inside its quad, and eaten away from the tip down. It carries
 * little light and hides almost nothing, so a fire is many layers adding up, bright where they
 * overlap and dissolving into the air at its edges. Nothing in it is a threshold: every edge is
 * a wide smoothstep or a gaussian.
 *
 * The numbers that set its character are the fire look (params.ts FIRE_LOOKS, lava.fireLook),
 * read as shared uniforms, so vents and the fires over open lava change together and at once.
 */
// TSL nodes of mixed type, as in vehicles/effects/sprites.ts whose noise and ramp these share.
type N = any // eslint-disable-line @typescript-eslint/no-explicit-any
type F = Node<'float'>
export interface FireLookNodes { width: F; height: F; aspect: F; flow: F; grain: F; filament: F; reach: F; light: F; cover: F; warmth: F; haze: F; emberSize: F; emberLight: F; smoke: F }
let fireLookShared: FireLookNodes | null = null
let fireInvReachShared: F | null = null
export function fireLookNodes(): FireLookNodes {
  if (fireLookShared) return fireLookShared
  const keys = ['width', 'height', 'flow', 'grain', 'filament', 'reach', 'light', 'cover', 'warmth', 'haze', 'emberSize', 'emberLight', 'smoke'] as const
  const group = (u: unknown, read: () => number) => (u as { setGroup(g: unknown): { onRenderUpdate(f: () => number): F } }).setGroup(renderGroup).onRenderUpdate(read)
  const readAspect = () => { const fl = p.fireLook(); return Math.max(fl.height / Math.max(1e-4, fl.width), 0.6) }
  const entries: [string, F][] = keys.map((k) => [k, group(uniform(p.fireLook()[k]), () => p.fireLook()[k])])
  entries.push(['aspect', group(uniform(readAspect()), readAspect)])
  return fireLookShared = Object.fromEntries(entries) as unknown as FireLookNodes
}
function fireInvReachNode(): F {
  if (fireInvReachShared) return fireInvReachShared
  const read = () => 1 / Math.max(1e-4, 1 - p.fireLook().reach)
  return fireInvReachShared = (uniform(read()) as unknown as { setGroup(g: unknown): { onRenderUpdate(f: () => number): F } }).setGroup(renderGroup).onRenderUpdate(read)
}

/** What a wisp hands back: how much gas is at this pixel and how hot it is, both 0 to 1, and its root glow. */
export interface WispShape { density: N; heat: N; haze: N }

/**
 * One wisp on an upright quad. `q.x` runs -1 to 1 across it and `q.y` 0 at the root to 1 at the
 * top. `flow` is seconds times the wisp's own speed. `spread` (0 or 1) is a fire line: a low
 * uneven curtain along a crack instead of one column. `loose` (0 or 1) is a wisp that has left
 * the fire and is rising: soft at its lower end too.
 */
export function flameWisp(q: N, seed: N, flow: N, turbulence: N, spread: N = float(0), loose: N = float(0)): WispShape {
  const L: Record<keyof FireLookNodes, N> = fireLookNodes()
  // Guard both the outer horizontal margin (|q.x| >= 0.98 => edgeFade == 0 => density, heat, haze == 0)
  // and the tapered flame envelope (env <= 0.001 skips 2x fireNoise + 2x pow() on ~40% of empty upper corners).
  const res = Fn(() => {
    const out = vec3(0, 0, 0).toVar()
    const qv = q.toVar()
    const absX = qv.x.abs().toVar()
    If(absX.lessThan(0.98), () => {
      const y = qv.y.clamp(0, 1).toVar()
      const t = flow.mul(L.flow).toVar()
      const edgeFade = float(1).toVar()
      If(absX.greaterThan(0.6), () => { edgeFade.assign(invHermite(absX, 0.6, 1 / 0.38)) })
      // Foot top is at most 0.42: skip smoothstep division on the upper 58% of every flame wisp quad.
      // Standing flames feather smoothly from 0 at y=0 over 24% of height so no hard foot line forms (#684).
      const foot = float(1).toVar()
      If(y.lessThan(0.42), () => { foot.assign(smoothstep(0, mix(float(0.24), float(0.42), loose), y)) })
      const topBase = float(1).toVar()
      If(y.greaterThan(L.reach), () => { topBase.assign(invHermite(y, L.reach, fireInvReachNode())) })
      // Skip fold noises, y^0.8, and Gaussian column where the vertical envelope is already zero.
      If(foot.mul(topBase).greaterThan(0.001), () => {
        const w1 = float(0).toVar()
        const x = float(0).toVar()
        const computeFold = () => {
          // The whole column sways and folds, more the higher it is: slow, large, never a shear.
          w1.assign(fireNoise(vec2(qv.x.mul(1.1).add(seed.x.mul(37)), y.mul(1.5).sub(t.mul(0.6)))))
          const w2 = fireNoise(vec2(qv.x.mul(2.4).add(seed.y.mul(19)), y.mul(3.1).sub(t.mul(1.2))))
          const foldGain = float(0.7).toVar()
          If(loose.lessThan(0.999), () => { foldGain.assign(mix(y.pow(0.8), float(0.7), loose)) })
          x.assign(qv.x.add(w1.sub(0.5).mul(0.95).add(w2.sub(0.5).mul(0.4)).mul(foldGain).mul(turbulence)))
        }
        // Envelope: a gaussian across, narrowing gently upward (a curtain for a fire line, broken into
        // uneven clumps), a soft foot, and a long fade to the top that starts at `reach`.
        const sideCore = float(0).toVar()
        If(spread.greaterThan(0.5), () => {
          sideCore.assign(hermite(fireNoise(vec2(qv.x.mul(2.3).add(seed.x.mul(5)), t.mul(0.15).add(seed.y.mul(9)))), 0.22, 1 / 0.48).mul(invHermite(absX, 0.5, 1 / 0.45)))
        }).Else(() => {
          computeFold()
          const column = x.div(mix(float(0.5), float(0.22), y)).toVar()
          sideCore.assign(exp(column.mul(column).mul(-1.6)))
        })
        const sideFoot = sideCore.mul(edgeFade).mul(foot).toVar()
        // Since topBase <= 1, topBase^1.4 <= topBase; pre-check skips pow(1.4) on faint edges and lower quad (topBase == 1).
        If(sideFoot.mul(topBase).greaterThan(0.001), () => {
          const top = float(1).toVar()
          If(topBase.lessThan(0.999), () => { top.assign(topBase.pow(1.4)) })
          const env = sideFoot.mul(top).toVar()
          If(env.greaterThan(0.001), () => {
            // Defer w1/w2 fold noises and y^0.8 on fire lines (spread > 0.5) until after clump + top envelope culling.
            If(spread.greaterThan(0.5), () => { computeFold() })
            // Strands: noise three times longer than wide, climbing, bent by the same fold.
            const fine = x.mul(mix(float(1), float(2.6), float(spread))).mul(float(L.grain)).toVar()
            const yGrain = y.mul(float(L.grain)).toVar()
            const s1 = fireNoise(vec2(fine.mul(2.1).add(float(seed.x).mul(11)), yGrain.mul(0.8).sub(t.mul(1.5)).add(w1.mul(1.2))))
            const s2 = fireNoise(vec2(fine.mul(4.9).add(float(seed.y).mul(7)), yGrain.mul(1.9).sub(t.mul(2.6))))
            const strands = s1.mul(0.65).add(s2.mul(0.35)).toVar()
            // Thinning: the strands must be denser the higher they are to show at all, over a wide soft band.
            const thinLo = y.mul(0.6).sub(0.15).toVar()
            If(strands.greaterThan(thinLo), () => {
              const thin = float(1).toVar()
              If(strands.lessThan(thinLo.add(0.55)), () => { thin.assign(hermite(strands, thinLo, 1 / 0.55)) })
              const d = env.mul(thin).mul(mix(float(0.4), float(1.5), strands.pow(L.filament))).clamp(0, 1).toVar()
              // Only the dense heart of a layer is hot, so a stack of layers keeps its structure instead of
              // burning out to one white patch at the root.
              const h = d.pow(1.1).mul(mix(float(1), float(0.42), y)).mul(L.warmth).clamp(0, 1)
              out.x.assign(d)
              out.y.assign(h)
            })
          })
        })
      })
      // A wide, faint glow round the root: the hot air the fire stands in. It wavers slowly.
      // Ramp cleanly from 0 at y = 0 (no 0.3 hard bottom edge floor, #684) so flames blend seamlessly even without depth reads.
      If(loose.lessThan(0.999).and(y.lessThan(0.95)).and(L.haze.greaterThan(0.001)), () => {
        const yRoot = float(1).toVar()
        If(y.lessThan(0.18), () => { yRoot.assign(hermite(y, 0, 1 / 0.18)) })
        const baseHaze = exp(qv.x.mul(qv.x).mul(-2.6)).mul(edgeFade).mul(float(1).sub(y).pow(2.2)).mul(yRoot).mul(L.haze).mul(float(1).sub(loose)).toVar()
        If(baseHaze.greaterThan(0.001), () => {
          const waver = fireNoise(vec2(qv.x.mul(1.7).add(seed.y.mul(13)), y.mul(2.2).sub(t.mul(0.9)))).mul(0.6).add(0.55)
          out.z.assign(baseHaze.mul(waver))
        })
      })
    })
    return out
  })().toVar()
  return { density: res.x, heat: res.y, haze: res.z }
}

/**
 * A wisp as premultiplied light and a little cover, for a material blended with sprites.ts
 * `applyFireBlend`. `body` (lava.flameBody) scales the cover, which the look caps low: a wisp
 * dims what is behind it just enough to hold its colour against a bright sky, and never draws
 * as a shape.
 */
export function wispOutput(shape: WispShape, strength: N, body: N): { rgb: N; alpha: N } {
  const L: Record<keyof FireLookNodes, N> = fireLookNodes()
  // Empty wisp corners/margins have density == 0; skip the 5-stop HDR fireRamp there while preserving root haze.
  const out = Fn(() => {
    const res = vec4(0, 0, 0, 0).toVar()
    const str = strength.toVar()
    If(str.greaterThan(0.001), () => {
      const d = shape.density.toVar()
      const light = vec3(1.0 * 0.07, 0.24 * 0.07, 0.035 * 0.07).mul(shape.haze).toVar()
      If(d.greaterThan(0.001), () => {
        light.addAssign(fireRamp(shape.heat).mul(d).mul(L.light))
        res.w.assign(d.mul(L.cover).mul(body).mul(str.min(1)).clamp(0, 0.3))
      })
      res.xyz.assign(light.mul(str))
    })
    return res
  })().toVar()
  return { rgb: out.xyz, alpha: out.w }
}
