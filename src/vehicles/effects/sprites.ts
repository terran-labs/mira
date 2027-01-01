/**
 * Shader-generated looks for the shared effect batches. These replace the four effect images
 * (dust.png, plasma-green.png, plasma-red.png and thruster-glow.png as a particle) and the
 * tyre mark (skidmark.png), so the effects load no image at all. See AGENTS.md: generate it,
 * do not ship it.
 *
 * Every look is a few noise calls on the sprite's own coordinates. Each particle gets its own
 * pattern from its birth time and slot, so a cloud of them no longer repeats one stamp, and the
 * pattern drifts slowly as the particle ages, so a puff billows instead of sliding.
 *
 * Colours are written in linear space, measured from the original images after the sRGB decode
 * the old loader applied, so the tints that callers pass keep their meaning.
 */
import {Fn,If,cameraPosition,cos,float,floor,fract,fwidth,inverseSqrt,max,mix,positionGeometry,positionView,positionWorld,renderGroup,sin,smoothstep,uniform,vec2,vec3,vec4} from 'three/tsl'
import { fastFractal3 } from './fastFractal'
import {CustomBlending,OneFactor,OneMinusSrcAlphaFactor} from 'three/webgpu'
import type * as T from 'three/webgpu'
import {vehicleNightAmount} from '../skins/nightReadability'
import {midPassCopyNode} from '../../core/midPassCopy'
// Half-precision simplex where the GPU has shader-f16, MaterialX noise elsewhere (core/shaderF16.ts).
import {fastNoise3} from '../../core/shaderF16'
import {blackbodySootHdrNode,fireBlackbodyActiveNode} from '../../fx/blackbody'

// TSL nodes are dynamically typed; showroom.ts uses the same alias.
type N = any // eslint-disable-line @typescript-eslint/no-explicit-any

const hermite = (x: N, lo: number, invSpan: number): T.Node<'float'> => {
  const shifted = lo === 0 ? x : x.sub(lo)
  const u = (invSpan === 1 ? shifted : shifted.mul(invSpan)).clamp(0, 1).toVar()
  return u.mul(u).mul(float(3).sub(u.mul(2)))
}
const invHermite = (x: N, lo: number, invSpan: number): T.Node<'float'> => float(1).sub(hermite(x, lo, invSpan))

/** What a particle sprite looks like at sprite position `p` (-1 to 1 across the quad). */
export interface SpriteLook { rgb: N; alpha: N }
/**
 * Builds a sprite look. `seed` is a per particle vec2 in 0 to 1, `age` its age in seconds and
 * `octaves` the noise detail, 1 at the safe graphics level and 2 or 3 above it. `life` is the
 * share of its life the particle has spent, 0 to 1 (fire cools along it; older looks ignore it).
 */
export type Sprite = (p: N, seed: N, age: N, octaves: number, life?: N, pLen?: N) => SpriteLook
/**
 * Pattern over a ribbon quad, multiplied into its alpha: `u` 0 to 1 across the mark, `v` 0 to 1
 * along the quad, `tread` the per-quad surface response (0 a scuff, 1 a deep print).
 */
/** `tint` (treads.ts TreadStyle.tint, 0 or unset as shipped) keeps the print unbroken: see `markBreakup`. */
export type MarkAlpha = (u: N, v: N, tread: N, viewDist?: N, tint?: N) => N

/** Depth of the tread ribs and of the lug blocks at a tread of 1, and the world-anchored patchiness of a scuff (tread 0) and a print (tread 1). */
export const RIB_DEPTH = .16, LUG_DEPTH = .25, PATCH_SCUFF = .4, PATCH_PRINT = .12
/** Share of the patchiness a mark that tints keeps (issue 511): a pressed rut reads as one continuous print, not specks. */
export const TINT_PATCH_KEEP = .2

/**
 * How much a mark's pattern can vary, close up, for a tread depth and a tint (0 to 1): the rib
 * and lug modulation depths, and the amplitude of the world-anchored patchiness. The pattern at a
 * point is (1 - rib + rib x ribWave) x (1 - lug + lug x chevron) x patch, where patch is
 * noise (about -1 to 1) times `patch` plus 1 - patch / 2, so about [1 - 1.5 patch, 1 + 0.5 patch]
 * (capped at 1.1). The shader below uses the same numbers.
 */
export function markBreakup(tread: number, tint = 0): { rib: number; lug: number; patch: number } {
  const t = Math.min(1, Math.max(0, tread)), k = Math.min(1, Math.max(0, tint))
  return { rib: t * RIB_DEPTH, lug: t * LUG_DEPTH, patch: (PATCH_SCUFF + (PATCH_PRINT - PATCH_SCUFF) * t) * (1 - (1 - TINT_PATCH_KEEP) * k) }
}

/**
 * Billowy, slowly rotating volumetric dust cloud (#684).
 *
 * Uses two-scale procedural FBM (`fastFractal3` for f16/f32 parity) with gentle per-particle spin,
 * age-driven wispy outer erosion, and a geometric lower-edge feather fallback when mid-pass depth
 * copies are unavailable (WebKit/iOS/touch). Directional sun/hemisphere lighting and depth-aware
 * soft intersections are applied in `ParticleBatch.ts`.
 */
export const dustSprite: Sprite = (p, seed, age, octaves, life, pLen) => {
  const s2 = vec2(seed.x, seed.y).toVar()
  const lifeU = (life ?? float(0.32)).clamp(0, 1).toVar()
  const spinDir = s2.x.greaterThan(0.5).select(float(1), float(-1))
  const ang = s2.y.mul(6.2831853).add(age.mul(0.22).mul(spinDir)).toVar()
  const cs = cos(ang).toVar(), sn = sin(ang).toVar()
  const rp = vec2(p.x.mul(cs).sub(p.y.mul(sn)), p.x.mul(sn).add(p.y.mul(cs))).toVar()
  const c2 = rp.mul(1.55).add(s2.mul(37.3)).toVar()
  const coarse = fastFractal3(vec3(c2.x, c2.y, age.mul(0.26)), octaves, 2, 0.5).toVar()
  const f2 = rp.mul(3.2).add(s2.mul(71.7)).add(vec2(0, age.mul(-0.34))).toVar()
  const fine = octaves > 1
    ? fastFractal3(vec3(f2.x, f2.y, age.mul(0.46)), 1, 2, 0.5).toVar()
    : coarse
  const n = coarse.mul(0.68).add(fine.mul(0.32)).toVar()
  const n01 = n.mul(0.5).add(0.5).clamp(0, 1).toVar()
  const r = (pLen ?? p.length()).add(n.mul(0.44)).add(lifeU.mul(0.08)).toVar()
  const body = Fn(() => {
    const b = float(0).toVar()
    If(r.lessThan(0.95), () => {
      If(r.greaterThan(0.06), () => { b.assign(invHermite(r, 0.06, 1 / 0.89)) }).Else(() => { b.assign(1) })
    })
    return b
  })().toVar()
  const erodeLo = lifeU.mul(0.30).sub(0.14)
  const wisp = smoothstep(erodeLo, erodeLo.add(0.68), n01.mul(body.mul(0.45).add(0.55))).toVar()
  const bottomSoft = Fn(() => {
    const bf = float(1).toVar()
    If(midPassCopyNode.lessThan(0.5).and(p.y.lessThan(-0.15)), () => {
      bf.assign(hermite(p.y, -0.98, 1 / 0.83))
    })
    return bf
  })()
  const puffAlpha = body.mul(mix(float(0.32), float(1.0), wisp)).mul(n01.mul(0.52).add(0.56)).mul(bottomSoft).mul(0.58)
  const shade = n.mul(0.18).add(0.88).clamp(0.70, 1.04)
  return { rgb: vec3(shade), alpha: puffAlpha }
}

/**
 * Plasma burst after plasma-green.png and plasma-red.png: a lumpy ball, saturated at the rim and
 * white hot in the core. The two images were one picture with red and green swapped, so one
 * ramp serves both. `red` picks which channel carries the colour.
 */
/** Optional pooling descriptor on parameterized Sprite factories so batches share one material via per-object uniforms. */
export interface PooledSpriteMeta {
  readonly key: string
  readonly makeBase: (paramNode: N) => Sprite
  readonly param: number
}

/**
 * Shared pooled additive sprite shader covering exhaust glow (0), materialize cloud (1),
 * green/red plasma bursts (2/3), and gear/firework flashes (4). Because every ParticleBatch
 * draw call has a dynamically uniform `kindNode`, all 5 additive batches compile into one
 * WebGPU pipeline with zero warp divergence and identical per-pixel output (#151).
 */
function buildAdditiveFxSprite(kindNode: N): Sprite {
  return (p, seed, age, octaves, _life, pLen) => {
    const dist = (pLen ?? p.length()).toVar()
    const out = Fn(() => {
      const res = vec4(0, 0, 0, 0).toVar()
      If(kindNode.greaterThan(3.5), () => {
        // 4: gear/firework flash (zero fractal noise calls).
        const core = float(0).toVar()
        If(dist.lessThan(0.16), () => {
          const ct = dist.mul(1 / 0.16).toVar()
          core.assign(float(1).sub(ct.mul(ct).mul(float(3).sub(ct.mul(2)))))
        })
        const invR = float(1).sub(dist).toVar()
        const halo = invR.mul(invR).mul(invR)
        const bright = core.mul(2.5).add(1)
        res.assign(vec4(bright, bright, bright, core.add(halo.mul(0.6)).clamp(0, 1)))
      }).ElseIf(kindNode.lessThan(1.5), () => {
        // 0: exhaust glow, 1: materialize cloud (both share diminish = 0.5 fractal call).
        const isCloud = kindNode.greaterThan(0.5)
        const freq = isCloud.select(float(1.6), float(1.8))
        const shift = isCloud.select(float(17), float(29))
        const rate = isCloud.select(float(1.4), float(2.2))
        const n = fastFractal3(vec3(p.mul(freq).add(seed.mul(shift)), age.mul(rate)), octaves, 2, .5).toVar()
        If(isCloud, () => {
          const r = dist.add(n.mul(.25)).clamp(0, 1).toVar()
          const bodyBase = float(1).sub(r).toVar(), body = bodyBase.mul(bodyBase)
          const rgb = vec3(.55, .75, 1).toVar()
          If(r.lessThan(0.5), () => {
            const ct = float(0.5).sub(r).mul(2).toVar()
            rgb.assign(mix(vec3(.55, .75, 1), vec3(1, 1, 1), ct.mul(ct).mul(float(3).sub(ct.mul(2)))))
          })
          res.assign(vec4(rgb, body.mul(n.mul(.5).add(.8).clamp(.3, 1.3)).mul(.45)))
        }).Else(() => {
          const r = dist.add(n.mul(.22)).clamp(0, 1).toVar()
          const bodyBase = float(1).sub(r).toVar(), body = bodyBase.mul(bodyBase.sqrt())
          const core = float(0).toVar()
          If(r.lessThan(0.35), () => { core.assign(invHermite(r, 0, 1 / 0.35)) })
          const rgb = mix(vec3(.42, .09, .85), vec3(1, .85, 1), core.mul(.6))
          res.assign(vec4(rgb, body.mul(n.mul(.6).add(.9).clamp(.4, 1.3)).mul(.16)))
        })
      }).Else(() => {
        // 2: green plasma, 3: red plasma.
        const n = fastFractal3(vec3(p.mul(2.6).add(seed.mul(53)), age.mul(1.6)), octaves, 2, .55).toVar()
        const pIn = dist.add(n.mul(.32)).toVar()
        const rgb = vec3(0, 0, 0).toVar()
        If(pIn.lessThan(0.92), () => {
          const hBase = float(1).toVar()
          If(pIn.greaterThan(0.05), () => { hBase.assign(invHermite(pIn, 0.05, 1 / 0.87)) })
          const heat = hBase.mul(n.mul(.35).add(1)).toVar()
          const main = heat.mul(1.7).clamp(0, 1), white = heat.mul(heat).mul(heat).mul(1.15).clamp(0, 1).toVar()
          rgb.assign(kindNode.greaterThan(2.5).select(vec3(main, white, white.mul(.92)), vec3(white.mul(.95), main, white)))
        })
        res.assign(vec4(rgb, float(1)))
      })
      return res
    })().toVar()
    return { rgb: out.xyz, alpha: out.w }
  }
}

export function additiveFxPoolMeta(param: number): PooledSpriteMeta {
  return { key: 'additive-fx', makeBase: buildAdditiveFxSprite, param }
}

function buildPlasmaSprite(redness: N): Sprite {
  const tint = (main: N, white: N): N => redness.greaterThan(.5).select(vec3(main, white, white.mul(.92)), vec3(white.mul(.95), main, white))
  return (p, seed, age, octaves, _life, pLen) => {
    if (pLen) {
      const rgb = Fn(() => {
        const out = vec3(0, 0, 0).toVar()
        const n = fastFractal3(vec3(p.mul(2.6).add(seed.mul(53)), age.mul(1.6)), octaves, 2, .55).toVar()
        const pIn = pLen.add(n.mul(.32)).toVar()
        If(pIn.lessThan(0.92), () => {
          const hBase = float(1).toVar()
          If(pIn.greaterThan(0.05), () => { hBase.assign(invHermite(pIn, 0.05, 1 / 0.87)) })
          const heat = hBase.mul(n.mul(.35).add(1)).toVar()
          const main = heat.mul(1.7).clamp(0, 1), white = heat.mul(heat).mul(heat).mul(1.15).clamp(0, 1).toVar()
          out.assign(tint(main, white))
        })
        return out
      })()
      return { rgb, alpha: float(1) }
    }
    const rgb = Fn(() => {
      const out = vec3(0, 0, 0).toVar()
      const r2 = p.dot(p).toVar()
      // Outside |p| >= 1.24, |p| + n*0.32 >= 0.92 (since n >= -1) -> heat == 0; skip 3D FBM and sqrt.
      If(r2.lessThan(1.54), () => {
        const n = fastFractal3(vec3(p.mul(2.6).add(seed.mul(53)), age.mul(1.6)), octaves, 2, .55).toVar()
        const pIn = r2.sqrt().add(n.mul(.32)).toVar()
        If(pIn.lessThan(0.92), () => {
          const hBase = float(1).toVar()
          If(pIn.greaterThan(0.05), () => { hBase.assign(invHermite(pIn, 0.05, 1 / 0.87)) })
          const heat = hBase.mul(n.mul(.35).add(1)).toVar()
          const main = heat.mul(1.7).clamp(0, 1), white = heat.mul(heat).mul(heat).mul(1.15).clamp(0, 1).toVar()
          out.assign(tint(main, white))
        })
      })
      return out
    })()
    return { rgb, alpha: float(1) }
  }
}

export function plasmaSprite(red: boolean): Sprite {
  // Pools with glow, materialize cloud, and impact/firework flash via per-object kind uniform (#151).
  const sprite = buildPlasmaSprite(uniform(red ? 1 : 0)) as Sprite & { pooledSprite?: PooledSpriteMeta }
  sprite.pooledSprite = additiveFxPoolMeta(red ? 3 : 2)
  return sprite
}

/**
 * Thruster and exhaust glow, after the HoverGlow image (thruster-glow.png): a faint violet haze,
 * alpha never above about .1, now with a soft round body and a small hot core. Mean coverage
 * matches the old image's .028, so additive exhaust is no brighter overall than it was.
 */
export const glowSprite: Sprite & { pooledSprite?: PooledSpriteMeta } = (p, seed, age, octaves, _life, pLen) => {
  if (pLen) {
    const out = Fn(() => {
      const n = fastFractal3(vec3(p.mul(1.8).add(seed.mul(29)), age.mul(2.2)), octaves, 2, .5).toVar()
      const r = pLen.add(n.mul(.22)).clamp(0, 1).toVar()
      const bodyBase = float(1).sub(r).toVar(), body = bodyBase.mul(bodyBase.sqrt())
      const core = float(0).toVar()
      If(r.lessThan(0.35), () => { core.assign(invHermite(r, 0, 1 / 0.35)) })
      const rgb = mix(vec3(.42, .09, .85), vec3(1, .85, 1), core.mul(.6))
      return vec4(rgb, body.mul(n.mul(.6).add(.9).clamp(.4, 1.3)).mul(.16))
    })().toVar()
    return { rgb: out.xyz, alpha: out.w }
  }
  const out = Fn(() => {
    const res = vec4(0, 0, 0, 0).toVar()
    const r2 = p.dot(p).toVar()
    // Outside |p| >= 1.22, r = |p| + n*0.22 >= 1.0 (since n >= -1) -> alpha == 0; skip FBM and sqrt.
    If(r2.lessThan(1.49), () => {
      const n = fastFractal3(vec3(p.mul(1.8).add(seed.mul(29)), age.mul(2.2)), octaves, 2, .5).toVar()
      const r = r2.sqrt().add(n.mul(.22)).clamp(0, 1).toVar()
      const bodyBase = float(1).sub(r).toVar(), body = bodyBase.mul(bodyBase.sqrt())
      const core = float(0).toVar()
      If(r.lessThan(0.35), () => { core.assign(invHermite(r, 0, 1 / 0.35)) })
      const rgb = mix(vec3(.42, .09, .85), vec3(1, .85, 1), core.mul(.6))
      res.assign(vec4(rgb, body.mul(n.mul(.6).add(.9).clamp(.4, 1.3)).mul(.16)))
    })
    return res
  })().toVar()
  return { rgb: out.xyz, alpha: out.w }
}
glowSprite.pooledSprite = additiveFxPoolMeta(0)

/**
 * Tyre mark pattern across a ribbon quad. `u` runs across the mark, `v` along it (0 to 1 over
 * each quad) and `tread` says what the ground does with a tyre (see treads.ts): 1 a print in
 * soft ground, with faint ribs and chevron lug blocks; 0 a smooth scuff. One shader draws
 * every surface, so the marks stay a single draw call.
 *
 * The owner (16 November 2026): marks were far too strong. The pattern is now a light
 * modulation of an already faint mark, and it fades out with distance as well as once it gets
 * finer than a few pixels, so far marks are a soft smear with no shimmer or moire. The soft
 * edges and ends are `markEnvelope`, applied by the ribbon.
 */
export const tyreMarkAlpha: MarkAlpha = (u, v, tread, distNode, tintNode) => {
  // The pattern gives way to a plain smear from 8 to 30 m away; reuse caller's view-distance varying when provided.
  const viewDist = distNode ?? positionView.length().toVarying('vMarkDist')
  const near = Fn(() => {
    const n = float(0).toVar()
    If(viewDist.lessThan(30), () => {
      If(viewDist.greaterThan(8), () => { n.assign(invHermite(viewDist, 8, 1 / 22)) }).Else(() => { n.assign(1) })
    })
    return n
  })()
  const depth = tread.mul(near)
  const ribs = 6, lugs = 3
  const fwU = fwidth(u).mul(ribs).toVar()
  const fwV = fwidth(v).mul(lugs).toVar()
  const pattern = Fn(() => {
    const out = float(1).toVar()
    const d = depth.toVar()
    If(d.greaterThan(0.001), () => {
      const rib = float(1).toVar()
      If(fwU.lessThan(0.35), () => {
        const ribFade = float(1).toVar()
        If(fwU.greaterThan(0.12), () => { ribFade.assign(invHermite(fwU, 0.12, 1 / 0.23)) })
        const ribDepth = d.mul(RIB_DEPTH).mul(ribFade).toVar()
        If(ribDepth.greaterThan(0.001), () => {
          const wave = fract(u.mul(ribs)).sub(.5).abs().mul(2).toVar()
          const wh = float(0).toVar()
          If(wave.greaterThan(0.15), () => {
            If(wave.lessThan(0.6), () => { wh.assign(hermite(wave, 0.15, 1 / 0.45)) }).Else(() => { wh.assign(1) })
          })
          rib.assign(float(1).sub(ribDepth).add(wh.mul(ribDepth)))
        })
      })
      // Lug blocks: three chevrons to a quad, pointing along the mark. A whole number, so the
      // pattern runs on from one quad into the next.
      const lug = float(1).toVar()
      If(fwV.lessThan(0.35), () => {
        const lugFade = float(1).toVar()
        If(fwV.greaterThan(0.12), () => { lugFade.assign(invHermite(fwV, 0.12, 1 / 0.23)) })
        const lugDepth = d.mul(LUG_DEPTH).mul(lugFade).toVar()
        If(lugDepth.greaterThan(0.001), () => {
          const chevron = fract(v.mul(lugs).add(u.sub(.5).abs().mul(1.4))).toVar()
          // Rise [0, 0.14] and fall [0.62, 0.78] never overlap; skip both Hermites on flat lug top [0.14, 0.62] and gap >= 0.78.
          const chevronMask = float(0).toVar()
          If(chevron.lessThan(0.78), () => {
            chevronMask.assign(1)
            If(chevron.lessThan(0.14), () => { chevronMask.assign(hermite(chevron, 0, 1 / 0.14)) })
              .ElseIf(chevron.greaterThan(0.62), () => { chevronMask.assign(invHermite(chevron, 0.62, 1 / 0.16)) })
          })
          lug.assign(float(1).sub(lugDepth).add(chevronMask.mul(lugDepth)))
        })
      })
      out.assign(rib.mul(lug))
    })
    return out
  })()
  // World-anchored patchiness: slight on a print, more on a scuff, which comes and goes.
  // Skip 3D Simplex noise and mix past 70 m where RibbonBatch replaces pattern with a constant smear.
  const patch = Fn(() => {
    const p = float(1).toVar()
    If(viewDist.lessThan(70), () => {
      const amount = mix(float(PATCH_SCUFF), float(PATCH_PRINT), tread).toVar()
      if (tintNode) amount.mulAssign(float(1).sub(tintNode.mul(1 - TINT_PATCH_KEEP)))
      p.assign(fastNoise3(vec3(positionWorld.xz.mul(1.4), 0)).mul(amount).add(float(1).sub(amount.mul(.5))).clamp(0, 1.1))
    })
    return p
  })()
  return pattern.mul(patch)
}

/** The arithmetic `markEnvelope` and `markOpacity` need, for numbers (tests) or shader nodes. */
export interface EnvelopeOps<X> {
  smoothstep(a: number | X, b: number | X, x: X): X
  /** A number or value times a number. */
  scale(a: number | X, k: number): X
  max(a: X, b: X): X
  mul(a: X, b: X): X
  oneMinus(x: X): X
  min(a: X, b: number): X
}
export const numberOps: EnvelopeOps<number> = {
  smoothstep: (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) },
  scale: (a, k) => a * k, max: (a, b) => Math.max(a, b),
  mul: (a, b) => a * b, oneMinus: (x) => 1 - x, min: (a, b) => Math.min(a, b),
}
export const nodeOps: EnvelopeOps<N> = {
  smoothstep: (a, b, x) => smoothstep(a, b, x), scale: (a, k) => float(a).mul(k), max: (a, b) => a.max(b), mul: (a, b) => a.mul(b), oneMinus: (x) => float(1).sub(x), min: (a, b) => a.min(b),
}

/** The most any one mark can cover the ground, whatever the strength setting. */
export const MAX_MARK_ALPHA = .85

/**
 * The soft outline of a tyre mark, 0 to 1. `u` 0 to 1 across the mark; `start` and `end` are
 * metres from where the mark began and to where it ended. Zero at both edges and both ends:
 * `soft` is the share of each side that fades, `fade` the metres each end takes. `age` 0 to 1
 * over the mark's life fades it away gradually, oldest first, to nothing at 1. `arrive` 0 to 1
 * is how far this point has eased in since the tyre laid it (seconds since laid over the
 * fade-in time): zero right at the tyre, so the head of a track grows in instead of appearing.
 */
export function markEnvelope<X>(o: EnvelopeOps<X>, u: X, start: X, end: X, age: X, soft: number | X, fade: number, arrive: X): X {
  return o.mul(markAcross(o, u, soft), markAlong(o, start, end, age, fade, arrive))
}
/** `markEnvelope` across the mark only: 0 at each edge, 1 in the middle. */
export function markAcross<X>(o: EnvelopeOps<X>, u: X, soft: number | X): X {
  return o.mul(o.smoothstep(0, soft, u), o.smoothstep(0, soft, o.oneMinus(u)))
}
/** `markEnvelope` along the mark and over its life only: its ends, its fade with age and its ease in. */
export function markAlong<X>(o: EnvelopeOps<X>, start: X, end: X, age: X, fade: number, arrive: X): X {
  const along = o.mul(o.smoothstep(0, fade, start), o.smoothstep(0, fade, end))
  return o.mul(o.mul(along, o.oneMinus(o.smoothstep(.3, 1, age))), o.smoothstep(0, 1, arrive))
}

/** Where across the soft edge (0 the outer edge, 1 where the flat middle begins) the displaced rim peaks. */
export const SHOULDER_PEAK = .25
/**
 * The rim of ground a tyre displaces to each side of a print (issue 331), 0 to 1 across the
 * mark: nothing at the outer edge, a peak a quarter of the way into the soft edge, nothing by
 * three quarters. The trough is `markAcross`; at the rim's peak the trough has barely begun, so
 * a rim paler than the ground shows outside a darker middle, the way a pressed groove reads.
 */
export function markShoulder<X>(o: EnvelopeOps<X>, u: X, soft: number | X): X {
  const side = (x: X) => o.mul(o.smoothstep(0, o.scale(soft, SHOULDER_PEAK), x), o.oneMinus(o.smoothstep(o.scale(soft, SHOULDER_PEAK), o.scale(soft, .75), x)))
  return o.max(side(u), side(o.oneMinus(u)))
}
/** The most a print's tread depth counts toward its rim: mud displaces no more than soil. */
export const SHOULDER_TREAD = .6

/** A mark's alpha before its envelope: its own alpha times the strength setting, bounded. */
export function markOpacity<X>(o: EnvelopeOps<X>, alpha: X, strength: X): X {
  return o.min(o.mul(alpha, strength), MAX_MARK_ALPHA)
}

/** Per particle seed from its birth time and buffer slot, two values in 0 to 1. */
export function particleSeed(birth: N, slot: N): N {
  return fract(vec2(birth.mul(.7548).add(slot.mul(.1347)), birth.mul(.5698).add(slot.mul(.2718))))
}

let lastUnlitScene: T.Scene | null = null
let lastUnlitFrame = -1
let lastUnlitValue = 1
const sharedUnlitShade: N = uniform(1).setGroup(renderGroup).onRenderUpdate(frame => {
  const scene = frame.scene as T.Scene
  const fid = frame.frameId ?? -1
  if (scene === lastUnlitScene && fid >= 0 && fid === lastUnlitFrame) return lastUnlitValue
  lastUnlitScene = scene
  lastUnlitFrame = fid
  lastUnlitValue = 1 - .8 * vehicleNightAmount(scene)
  return lastUnlitValue
})

/**
 * Brightness for unlit, normally blended effects (dust). The scene's lights do not reach a
 * sprite, so without this a tinted puff glows at night. It follows the same night ramp as the
 * vehicle night fill and keeps a fifth of its daytime brightness in full dark, which reads as
 * dust caught by headlights and moonlight. One render-group uniform, no per-frame allocation.
 */
export function unlitShadeNode(): N {
  return sharedUnlitShade
}

/*
 * Fire. One temperature ramp and one flame shape serve every flame in the game: the tongues
 * over open lava (fx/LavaAmbient.ts), the vents (fx/Emitters.ts) and the gas and flecks a vehicle
 * raises where it touches lava (effects/index.ts, fx/contactWisp.ts), so they read as one material. Issue 160: the owner
 * called the earlier flames, plain cones and discs in one flat orange, unacceptably poor.
 *
 * A flame is drawn as light plus a little cover (see `fireBlend`): the light is added, and the
 * cover hides a share of what is behind, which is what gives a flame a body against a bright
 * daytime sky where added light alone washes out.
 */

/**
 * The value noise's graph, 0 to 1, with the four corner hashes in one vec4 sin.
 *
 * Each corner's hash comes from that corner's own integer coordinates, through one expression
 * for all four lanes. A corner is shared by four cells, and every one of them must reach the
 * same float: the hash multiplies its argument's rounding error by 43758, so a last-bit
 * difference is a different random number. Issue 362: deriving the far corners as the near
 * corner's dot product plus 127.1, 311.7 and 438.8 rounded differently from each cell, the
 * cells stopped agreeing at their shared corners, and lava and fire broke into hard-edged
 * squares, on a phone and on a desktop. tests/fx/value-noise-continuity.test.ts evaluates this graph in
 * float32 and holds the cells to agreement.
 */
export const valueNoiseGraph = (v: N): N => {
  const i: N = floor(v).toVar(), f: N = fract(v).toVar(), u: N = f.mul(f).mul(float(3).sub(f.mul(2))).toVar()
  const cornerX: N = i.xxxx.add(vec4(0, 1, 0, 1)), cornerY: N = i.yyyy.add(vec4(0, 0, 1, 1))
  const h: N = fract(sin(cornerX.mul(127.1).add(cornerY.mul(311.7))).mul(43758.5453)).toVar()
  return mix(mix(h.x, h.y, u.x), mix(h.z, h.w, u.x), u.y)
}

/** Value noise, 0 to 1, as one shared shader function: cheap enough for heavy overdraw. */
export const fireNoise = Fn(([v]: [N]) => valueNoiseGraph(v)) as (v: N) => N

/**
 * The colour of fire at a temperature, 0 (soot red, about to go out) to 1 (white hot), in
 * linear HDR: deep crimson, red, orange, yellow, then a yellow white root. Brightness climbs
 * with temperature much faster than hue does, as incandescence does.
 */
export function fireRamp(heat: N): N {
  const bbOn = fireBlackbodyActiveNode()
  return Fn(() => {
    const h = heat.clamp(0, 1).toVar()
    const out = vec3(0, 0, 0).toVar()
    If(bbOn.greaterThan(0.5), () => {
      out.assign(blackbodySootHdrNode(h))
    }).Else(() => {
    const crimson = vec3(.5, .03, .004), red = vec3(1.35, .16, .01), orange = vec3(2.3, .72, .05), yellow = vec3(3, 1.75, .34), white = vec3(3.4, 2.75, 1.5)
    If(h.lessThanEqual(0.08), () => {
      out.assign(crimson.mul(hermite(h, 0, 10)))
    }).ElseIf(h.lessThanEqual(0.28), () => {
      const c0 = vec3(crimson).toVar()
      If(h.lessThan(0.1), () => { c0.assign(crimson.mul(hermite(h, 0, 10))) })
      out.assign(mix(c0, red, hermite(h, 0.08, 1 / 0.22)))
    }).ElseIf(h.lessThanEqual(0.5), () => {
      const base = vec3(red).toVar()
      If(h.lessThan(0.3), () => { base.assign(mix(crimson, red, hermite(h, 0.08, 1 / 0.22))) })
      out.assign(mix(base, orange, hermite(h, 0.28, 1 / 0.24)))
    }).ElseIf(h.lessThan(0.78), () => {
      const base = vec3(orange).toVar()
      If(h.lessThan(0.52), () => { base.assign(mix(red, orange, hermite(h, 0.28, 1 / 0.24))) })
      out.assign(mix(base, yellow, hermite(h, 0.5, 1 / 0.28)))
    }).ElseIf(h.lessThanEqual(0.8), () => {
      out.assign(yellow)
    }).Else(() => {
      out.assign(mix(yellow, white, hermite(h, 0.8, 5)))
    })
    })
    return out
  })()
}

/** What a flame shape hands back: its temperature and how much of the pixel it covers, both 0 to 1. */
export interface FlameShape { heat: N; cover: N }

/**
 * A flame on an upright quad. `p.x` runs -1 to 1 across it and `p.y` 0 at the root to 1 at the
 * tip. `flow` is seconds times the flame's own speed: the turbulence scrolls up through the
 * flame with it, so the body curls and the tip tears into separate licks. `turbulence` (about 1)
 * scales the curl, `octaves` adds the fine tearing above the safe level.
 *
 * `spread` picks the shape, per flame: 0 is one tongue, swelling just above its root, pinching
 * in and running out to a point, bent into a slow S and breathing in width; 1 is a fire line, a
 * low ragged wall of many tongues of uneven height, the fire that runs along a crack. `loose`
 * (0 or 1) is a lick that has torn off and is rising: its lower end is rounded off instead of
 * planted. All are eaten away by noise from the tip down.
 *
 * Temperature falls with height and steeply toward the edges, so through `fireRamp` only the
 * heart of the root is yellow white, the body is orange and the tip and fringe crimson.
 */
export function flameTongue(p: N, seed: N, flow: N, turbulence: N, octaves: number, spread: N = float(0), loose: N = float(0)): FlameShape {
  const hc = Fn(() => {
    const out = vec2(0, 0).toVar()
    const y = p.y.clamp(0, 1).toVar()
    // Top and bottom quad borders have foot == 0 or topFade == 0: skip all 3 noise octaves and pow().
    If(y.greaterThan(0.001).and(y.lessThan(0.999)), () => {
      // A fire line samples the noise three times as fast across, which is what makes it many tongues.
      const sp = spread.toVar()
      const oneMinusY = float(1).sub(y).toVar()
      const absX = p.x.abs().toVar()
      const wide = p.x.mul(mix(float(1), float(3.1), sp)).toVar()
      const big = fireNoise(vec2(wide.mul(1.25).add(seed.x.mul(37)), y.mul(1.8).sub(flow))).toVar()
      const mid = fireNoise(vec2(wide.mul(3.1).add(seed.y.mul(19)), y.mul(3.5).sub(flow.mul(1.7)))).toVar()
      // Guard single-tongue (sin/pow+div) and wall-line branches separately so tongues skip wall math and fire lines skip tongue curl/pow/div.
      const bodyShape = float(0).toVar()
      If(sp.lessThan(0.999), () => {
        // Sideways: a slow S that travels up the flame plus the turbulence, nothing at the root (so the
        // flame stays planted) and most at the tip.
        const sway = sin(y.mul(4.4).sub(flow.mul(.9)).add(seed.x.mul(40))).mul(.24)
        const curl = big.sub(.5).mul(1.7).add(mid.sub(.5).mul(.55)).add(sway).mul(y.pow(1.1)).mul(turbulence)
        const x = p.x.add(curl)
        // Half width up the flame: a belly a fifth of the way up, then a long concave run to the tip.
        const belly = float(1).toVar()
        If(y.lessThan(0.22), () => { belly.assign(hermite(y, -0.12, 1 / 0.34)) })
        const half = belly.mul(.72).mul(oneMinusY.pow(1.25)).add(.035).mul(big.mul(.5).add(.75))
        const tongue = float(1).sub(x.abs().div(half)).mul(1.45)
        bodyShape.addAssign(tongue.mul(float(1).sub(sp)))
      })
      If(sp.greaterThan(0.001), () => {
        const wallEdge = float(1).toVar()
        If(absX.greaterThan(0.6), () => { wallEdge.assign(invHermite(absX, 0.6, 2.5)) })
        const wall = wallEdge.mul(big.mul(1.7).sub(.12)).add(oneMinusY.mul(.4)).sub(y.mul(.75)).mul(1.3)
        bodyShape.addAssign(wall.mul(sp))
      })
      const root = float(0).toVar()
      const planted = float(1).sub(loose).toVar()
      If(planted.greaterThan(0.001).and(y.lessThan(0.3)), () => {
        root.assign(invHermite(y, 0, 1 / 0.3).mul(float(1).sub(absX)).max(0).mul(.35).mul(planted))
      })
      // The lower end: a soft foot for a planted flame (softer and uneven along a wide fire line, whose
      // base would otherwise draw as a ruled line), a rounded tail for a loose lick. Max foot height is 0.44.
      const env = float(1).toVar()
      If(y.lessThan(0.44), () => {
        env.assign(smoothstep(0, mix(mix(float(.13), big.mul(.3).add(.14), sp), float(.42), loose), y))
      }).ElseIf(y.greaterThan(0.8), () => {
        env.assign(invHermite(y, 0.8, 5))
      })
      const tearScale = y.mul(1.4).add(.1).toVar()
      const preFine = bodyShape.add(root).sub(mid.mul(.8).mul(tearScale)).toVar()
      // Since fine >= 0 and tearScale > 0, subtracting fine can only lower raw; skip 3rd fireNoise on >50% dark margins.
      If(preFine.mul(env).greaterThan(0.01), () => {
        const fine = octaves > 1 ? fireNoise(vec2(wide.mul(6.7).add(seed.x.mul(11)), y.mul(6.2).sub(flow.mul(2.6)))) : mid
        const r = preFine.sub(fine.mul(.55).mul(tearScale)).mul(env).toVar()
        If(r.greaterThan(0.01), () => {
          const heat = r.min(1).toVar()
          const cov = float(1).toVar()
          If(heat.lessThan(0.2), () => { cov.assign(hermite(heat, 0.01, 1 / 0.19)) })
          out.assign(vec2(heat.pow(1.45).mul(mix(float(1.12), float(.5), y)).clamp(0, 1), cov))
        })
      })
    })
    return out
  })().toVar()
  return { heat: hc.x, cover: hc.y }
}

/**
 * Fire as premultiplied light and cover, for a material blended with `applyFireBlend`. `body`
 * (0 to 1, lava.flameBody) is how much of the background the flame hides: none at 0, which is
 * plain added light. Against a bright sky added light alone turns every flame white, so by
 * default a flame is nearly solid: its own colour, not the sky's plus it. The cool fringe stays
 * see-through, lit but hiding nothing: solid, it drew a dark outline round every flame by day.
 */
export function fireOutput(shape: FlameShape, strength: N, body: N): SpriteLook {
  const out = Fn(() => {
    const res = vec4(0, 0, 0, 0).toVar()
    const cov = shape.cover.toVar()
    const str = strength.toVar()
    // Transparent flame margins have cover == 0; skip the 5-stop HDR fireRamp and solid smoothsteps there.
    If(cov.greaterThan(0.001).and(str.greaterThan(0.001)), () => {
      const h = shape.heat.toVar()
      const light = fireRamp(h).mul(cov).mul(str)
      // hermite(h, 0.01, 1/0.29) reaches 1 at h=0.3 where hermite(h, 0.3, 2) begins: evaluate only the active half.
      const solid = float(1).toVar()
      If(h.lessThan(0.3), () => {
        solid.assign(hermite(h, 0.01, 1 / 0.29))
      }).ElseIf(h.lessThan(0.8), () => {
        solid.assign(mix(float(1), float(.82), hermite(h, 0.3, 2)))
      }).Else(() => {
        solid.assign(.82)
      })
      res.assign(vec4(light, cov.mul(solid).mul(body).mul(str.min(1)).clamp(0, .96)))
    })
    return res
  })().toVar()
  return { rgb: out.xyz, alpha: out.w }
}

/** Blend a material as light plus cover: its colour is added whole, its alpha hides what is behind. */
export function applyFireBlend(material: T.Material): void {
  material.transparent = true
  material.depthWrite = false
  material.blending = CustomBlending
  material.blendSrc = OneFactor; material.blendDst = OneMinusSrcAlphaFactor
  material.blendSrcAlpha = OneFactor; material.blendDstAlpha = OneMinusSrcAlphaFactor
}

/**
 * World position of a vertex of an upright quad that turns about the vertical to face the camera
 * and never tilts, so a flame stays rooted on the surface from any camera height. The quad's
 * geometry spans x -0.5 to 0.5 and y 0 to 1. `lean` (metres, xz) is how far the tip is pushed
 * over, for wind; it grows with the square of the height, so the flame bends instead of shearing.
 */
export function uprightQuad(base: N, width: N, height: N, lean: N): N {
  const toCamera = cameraPosition.xz.sub(base.xz).toVar()
  const facing = toCamera.mul(inverseSqrt(max(toCamera.dot(toCamera), 0.0025))).toVar()
  const across = vec2(facing.y, facing.x.negate())
  const up = positionGeometry.y
  const xz = base.xz.add(across.mul(positionGeometry.x.mul(width))).add(lean.mul(up.mul(up))).toVar()
  return vec3(xz.x, base.y.add(up.mul(height)), xz.y)
}

/**
 * A spark or ember: a pinpoint with a faint halo, drawn stretched along its flight by the batch
 * (ParticleBatch `streak`). It cools from yellow white to dull red over its life and flickers.
 */
export const sparkSprite: Sprite = (p, seed, age, _octaves, life = float(0), pLen) => {
  if (pLen) {
    const core = Fn(() => {
      const out = float(0).toVar()
      const ax = p.x.abs().toVar()
      If(ax.lessThan(0.5), () => {
        const axW = float(1).toVar()
        If(ax.greaterThan(0.08), () => { axW.assign(invHermite(ax, 0.08, 1 / 0.42)) })
        const ay = p.y.abs().toVar()
        const ayW = float(1).toVar()
        If(ay.greaterThan(0.25), () => { ayW.assign(invHermite(ay, 0.25, 1 / 0.75)) })
        out.assign(axW.mul(ayW))
      })
      return out
    })()
    const haloBase = invHermite(pLen, 0, 1).toVar(), halo = haloBase.mul(haloBase).mul(.22)
    const flicker = sin(age.mul(27).add(seed.x.mul(60))).mul(.22).add(.78)
    return { rgb: fireRamp(mix(float(1), float(.2), life)).mul(core.add(halo)).mul(flicker), alpha: float(0) }
  }
  // Skip sqrt, flicker sin(), and 5-stop fireRamp where both core (|x|<0.5) and halo (d2<1) are zero.
  const rgb = Fn(() => {
    const out = vec3(0, 0, 0).toVar()
    const d2 = p.dot(p).toVar()
    const ax = p.x.abs().toVar()
    If(d2.lessThan(1).or(ax.lessThan(0.5)), () => {
      const core = float(0).toVar()
      If(ax.lessThan(0.5), () => {
        core.assign(invHermite(ax, 0.08, 1 / 0.42).mul(invHermite(p.y.abs(), 0.25, 1 / 0.75)))
      })
      const halo = float(0).toVar()
      If(d2.lessThan(1), () => {
        const haloBase = invHermite(d2.sqrt(), 0, 1).toVar()
        halo.assign(haloBase.mul(haloBase).mul(.22))
      })
      const weight = core.add(halo).toVar()
      If(weight.greaterThan(0.0001), () => {
        const flicker = sin(age.mul(27).add(seed.x.mul(60))).mul(.22).add(.78)
        out.assign(fireRamp(mix(float(1), float(.2), life)).mul(weight).mul(flicker))
      })
    })
    return out
  })()
  return { rgb, alpha: float(0) }
}

let fireBodyNode: N = null
/** lava.flameBody as one shared uniform; the owner of the setting writes `fireBodyValue.value`. */
export const fireBodyValue = { value: .85 }
export function fireBody(): N {
  fireBodyNode ??= uniform(.85).setGroup(renderGroup).onRenderUpdate(() => fireBodyValue.value)
  return fireBodyNode
}
