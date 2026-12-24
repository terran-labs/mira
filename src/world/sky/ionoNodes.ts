/**
 * The ionosphere aurora (ionosphere.ts) as shader nodes: `ionoMarch` step for step, inside
 * the sky's own shader. No material, no texture and no draw of its own; the sky is on screen
 * from the first frame, so nothing is built when an aurora comes out or the setting changes.
 *
 * Both families of sheets ride in one vec2 through the whole march.
 */
import { Vector4, type Node } from 'three/webgpu'
import { Break, Fn, If, Loop, abs, atan, clamp, cos, dot, exp, float, floor, inverseSqrt, max, min, mix, select, sign, sin, smoothstep, sqrt, step, uniform, vec2, vec3, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { atmoU } from './atmoNodes'
import {
  IONO_CURVED_REACH, IONO_FLAT_STEP, IONO_HEM, IONO_HIGH_FROM, IONO_HIGH_GAIN, IONO_HIGH_TO, IONO_LAYER_LIMIT, IONO_PIECES, IONO_POLE_REACH, IONO_RAY_FADE_FROM, IONO_RAY_FADE_TO,
  IONO_RAY_FREQUENCY, IONO_SHOULDER, IONO_STRAIGHT_REACH, IONO_SWELL, IONO_TOP_FADE, IONO_WARP, IONO_WARP_WAVELENGTH, IONO_WAVES, type IonoState,
} from './ionosphere'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any
const TAU = Math.PI * 2

const hermite = (x: N, lo: number, invSpan: number): Node<'float'> =>
  smoothstep(lo, lo + 1 / invSpan, x)
const invHermite = (x: N, hi: number, invSpan: number): Node<'float'> =>
  float(1.0).sub(smoothstep(hi - 1 / invSpan, hi, x))
const hermite2 = (x: N, lo: number, invSpan: number): Node<'vec2'> =>
  smoothstep(vec2(lo), vec2(lo + 1 / invSpan), x)
const invHermite2 = (x: N, hi: number, invSpan: number): Node<'vec2'> =>
  vec2(1.0).sub(smoothstep(vec2(hi - 1 / invSpan), vec2(hi), x))

/**
 * What the sky shader reads, written each frame by Environment from an IonoState.
 *  - shell: (lower height, upper height, layers, light now). layers 0: the dome's auroras are drawn instead.
 *  - sheet: (pulse width of the first family, of the second, the second's strength, even glow).
 *  - look: (1 / fade, ray depth, pole side, warp).
 *  - fold: fold values per metre of ground, (x, z) for each family.
 *  - place: (pattern position under the camera x, z; the pole's heading x, z).
 */
export function createIonoUniforms() {
  return {
    shell: uniform(new Vector4(450, 830, 0, 0)), sheet: uniform(new Vector4(0.055, 0.045, 0.65, 0.03)), look: uniform(new Vector4(2.4, 0.5, 0, 1)),
    fold: uniform(new Vector4(0, 1 / 520, 1 / 676, 0)), place: uniform(new Vector4(0, 0, 0, -1)), clock: uniform(0),
    // Frame-constant reciprocals, origins, and wave base phases precomputed on CPU in writeIonoUniforms.
    derived: uniform(new Vector4(1 / 380, 1, 0, 0)),
    sheetDerived: uniform(new Vector4(1 / 0.055, 1 / 0.045, 0, 0)),
    origins: uniform(new Vector4(0, 0, 0, 0)),
    waveInit0: uniform(new Vector4(0, 0, 0, 0)),
    waveInit1: uniform(new Vector4(0, 0, 0.055 * 0.055 * 0.1 + 1 / 6, 0.045 * 0.045 * 0.1 + 1 / 6)),
  }
}
export type IonoUniforms = ReturnType<typeof createIonoUniforms>

const WAVE_SCALES = IONO_WAVES.map((_, index) => TAU / IONO_WARP_WAVELENGTH[index])

// Pure typed WGSL functions shared across every aurora boundary/family call so ionoAuroraNode
// emits each helper once instead of expanding reach/part 12x/8x inline into AlienSkyMesh main().
const ionoWaveAtFn: N = Fn(([rho, in0, inR, ph0, phR, bDir, bend, warp]: [N, N, N, N, N, N, N, N]) => {
  const inner = in0.add(inR.mul(rho)).toVar() as N
  const phase = ph0.add(phR.mul(rho)).add(sin(inner).mul(bend)).toVar() as N
  const slopeVal = float(0.0).toVar() as N
  If(warp.greaterThan(1e-4), () => {
    slopeVal.assign(cos(phase).mul(cos(inner).mul(bDir).add(phR)))
  })
  return vec2(sin(phase), slopeVal)
}).setLayout({
  name: 'ionoWaveAt',
  type: 'vec2',
  inputs: [
    { name: 'pRho', type: 'float' }, { name: 'pIn0', type: 'float' }, { name: 'pInR', type: 'float' },
    { name: 'pPh0', type: 'float' }, { name: 'pPhR', type: 'float' }, { name: 'pBDir', type: 'float' },
    { name: 'pBend', type: 'float' }, { name: 'pWarp', type: 'float' },
  ],
})

const ionoLevelFn: N = Fn(([kf, levelScale]: [N, N]) => {
  const v = clamp(kf.sub(1.0).mul(levelScale), 0.0, 1.0).toVar() as N
  return select(kf.lessThan(0.5), 0.0, v.mul(sqrt(v)).mul(1 - IONO_HEM).add(IONO_HEM))
}).setLayout({
  name: 'ionoLevel',
  type: 'float',
  inputs: [{ name: 'pKf', type: 'float' }, { name: 'pScale', type: 'float' }],
})

const ionoCurvedMomentsFn: N = Fn(([u0, slope, curve, width, invWidth]: [N, N, N, N, N]) => {
  const sum = vec3(0.0).toVar() as N
  const slope2 = slope.mul(slope).toVar() as N
  const curve4 = curve.mul(4.0).toVar() as N
  const invCurve2 = float(0.0).toVar() as N
  const turn = float(1.0).toVar() as N
  If(abs(curve).greaterThan(1e-9), () => {
    invCurve2.assign(float(1.0).div(curve.mul(2.0)))
    turn.assign(clamp(slope.negate().mul(invCurve2), 0.0, 1.0))
  })
  // Loop the two monotonic halves [0, turn] and [turn, 1] and the two/three sub-steps inside so
  // ionoCurvedMoments stays a single-level WGSL function (deterministic emit order, 1x codegen).
  Loop({ start: 0, end: 2, type: 'int', condition: '<', name: 'halfIdx' } as never, ({ halfIdx }: N) => {
    const pFrom = select(halfIdx.equal(0), float(0.0), turn).toVar() as N
    const pTo = select(halfIdx.equal(0), turn, float(1.0)).toVar() as N
    If(pTo.greaterThan(pFrom), () => {
      const uFrom = u0.add(slope.add(curve.mul(pFrom)).mul(pFrom)).toVar() as N
      const uTo = u0.add(slope.add(curve.mul(pTo)).mul(pTo)).toVar() as N
      const loU = min(uFrom, uTo), hiU = max(uFrom, uTo)
      If(hiU.greaterThan(width.negate()).and(loU.lessThan(width)), () => {
        const way = select(uTo.greaterThanEqual(uFrom), 1.0, -1.0).toVar() as N
        const rFirst = float(pFrom).toVar() as N
        const rMid = float(pFrom).toVar() as N
        const rLast = float(pFrom).toVar() as N
        Loop({ start: 0, end: 3, type: 'int', condition: '<', name: 'rIdx' } as never, ({ rIdx }: N) => {
          const lv = select(rIdx.equal(0), way.mul(width).negate(), select(rIdx.equal(1), float(0.0), way.mul(width))).toVar() as N
          const rOut = float(pFrom).toVar() as N
          If(way.mul(lv.sub(uFrom)).greaterThan(0.0), () => {
            If(way.mul(lv.sub(uTo)).greaterThanEqual(0.0), () => {
              rOut.assign(pTo)
            }).Else(() => {
              const root = sqrt(max(0.0, slope2.sub(curve4.mul(u0.sub(lv))))).toVar() as N
              If(slope.mul(way).greaterThanEqual(0.0), () => {
                const under = slope.add(way.mul(root)).toVar() as N
                rOut.assign(clamp(lv.sub(u0).mul(2.0).div(select(abs(under).lessThan(1e-9), 1e-9, under)), pFrom, pTo))
              }).Else(() => {
                rOut.assign(clamp(way.mul(root).sub(slope).mul(invCurve2), pFrom, pTo))
              })
            })
          })
          If(rIdx.equal(0), () => { rFirst.assign(rOut) })
            .ElseIf(rIdx.equal(1), () => { rMid.assign(rOut) })
            .Else(() => { rLast.assign(rOut) })
        })
        Loop({ start: 0, end: 2, type: 'int', condition: '<', name: 'partIdx' } as never, ({ partIdx }: N) => {
          const a = select(partIdx.equal(0), rFirst, rMid).toVar() as N
          const b = select(partIdx.equal(0), rMid, rLast).toVar() as N
          const pSide = select(partIdx.equal(0), way.negate(), way).toVar() as N
          const h = b.sub(a).toVar() as N
          If(h.greaterThan(0.0), () => {
            const scale = pSide.mul(invWidth).toVar() as N
            const h2 = h.mul(h).toVar() as N
            const atA = u0.add(slope.add(curve.mul(a)).mul(a))
            const a0 = max(0.0, float(1.0).sub(scale.mul(atA))).toVar() as N
            const a1 = scale.mul(slope.add(curve.mul(a).mul(2.0))).mul(h).negate().toVar() as N
            const a2 = scale.mul(curve).mul(h2).negate().toVar() as N
            const k0 = a0.mul(a0).toVar() as N, k1 = a0.mul(a1).mul(2.0).toVar() as N, k2 = a1.mul(a1).add(a0.mul(a2).mul(2.0)).toVar() as N
            const k3 = a1.mul(a2).mul(2.0).toVar() as N, k4 = a2.mul(a2).toVar() as N
            const i0 = k0.add(k1.mul(0.5)).add(k2.mul(1 / 3)).add(k3.mul(0.25)).add(k4.mul(0.2)).toVar() as N
            const i1 = k0.mul(0.5).add(k1.mul(1 / 3)).add(k2.mul(0.25)).add(k3.mul(0.2)).add(k4.mul(1 / 6)).toVar() as N
            const i2 = k0.mul(1 / 3).add(k1.mul(0.25)).add(k2.mul(0.2)).add(k3.mul(1 / 6)).add(k4.mul(1 / 7))
            sum.addAssign(vec3(i0, a.mul(i0).add(h.mul(i1)), a.mul(a).mul(i0).add(a.mul(h).mul(i1).mul(2.0)).add(h2.mul(i2))).mul(h))
          })
        })
      })
    })
  })
  return sum
}).setLayout({
  name: 'ionoCurvedMoments',
  type: 'vec3',
  inputs: [
    { name: 'pU0', type: 'float' }, { name: 'pSlope', type: 'float' }, { name: 'pCurve', type: 'float' },
    { name: 'pWidth', type: 'float' }, { name: 'pInvW', type: 'float' },
  ],
})

const ionoWeightF16 = wgslFn(`
fn ionoWeightF16(xIn: f32, fadeIn: f32, poleSideIn: f32, towardIn: f32, rhoIn: f32, waveAXIn: f32, waveBXIn: f32) -> vec2<f32> {
  if (xIn <= 1e-6 || xIn >= ${1 - 1e-6}) { return vec2<f32>(0.0); }
  let x = f16(xIn);
  var edgeW: f16 = 1.0h;
  if (x < ${IONO_HEM.toFixed(5)}h) {
    edgeW = smoothstep(0.0h, ${IONO_HEM.toFixed(5)}h, x);
  } else if (x > ${IONO_TOP_FADE.toFixed(5)}h) {
    edgeW = 1.0h - smoothstep(${IONO_TOP_FADE.toFixed(5)}h, 1.0h, x);
  }
  let profile = edgeW * exp(-x * f16(fadeIn));
  if (profile <= 1e-5h) { return vec2<f32>(0.0); }
  var sideFactor: f16 = 1.0h;
  if (poleSideIn > 0.001) {
    let polarProj = f16(towardIn * rhoIn / (rhoIn + ${IONO_POLE_REACH.toFixed(2)}));
    let side = smoothstep(-0.55h, 0.75h, polarProj) * 0.88h + 0.12h;
    sideFactor = mix(1.0h, side, f16(poleSideIn));
  }
  let swell = 1.0h - (f16(waveBXIn) * 0.3h - f16(waveAXIn) * 0.2h + 0.5h) * ${IONO_SWELL.toFixed(5)}h;
  let lit = profile * sideFactor * swell;
  var upper: f16 = 0.0h;
  if (x > ${IONO_HIGH_FROM.toFixed(5)}h) {
    if (x < ${IONO_HIGH_TO.toFixed(5)}h) {
      upper = smoothstep(${IONO_HIGH_FROM.toFixed(5)}h, ${IONO_HIGH_TO.toFixed(5)}h, x);
    } else {
      upper = 1.0h;
    }
  }
  return vec2<f32>(f32(lit * (1.0h - upper)), f32(lit * upper * ${IONO_HIGH_GAIN.toFixed(5)}h));
}
`)

/** Copy a state to the uniforms. `on` false leaves the shell undrawn (layers 0). */
export function writeIonoUniforms(u: IonoUniforms, s: IonoState, on: boolean): void {
  const layers = on ? s.layers : 0
  u.shell.value.set(s.base, s.top, layers, on ? s.gain : 0)
  u.sheet.value.set(s.width, s.width2, s.second, s.diffuse)
  u.look.value.set(s.fadeInverse, s.rays, s.pole, s.warp)
  u.fold.value.set(s.fold1[0], s.fold1[1], s.fold2[0], s.fold2[1])
  u.place.value.set(s.origin[0], s.origin[1], s.poleHeading[0], s.poleHeading[1])
  u.clock.value = s.clock
  const thick = s.top - s.base
  u.derived.value.set(thick !== 0 ? 1 / thick : 0, 1 / Math.max(layers - 1, 1), s.clock * 0.45, s.clock * 0.3)
  u.sheetDerived.value.set(1 / s.width, 1 / s.width2, s.width >= 0.25 ? 1 : 0, s.width2 >= 0.25 ? 1 : 0)
  const ox = s.origin[0], oy = s.origin[1]
  u.origins.value.set(
    s.fold1[0] * ox + s.fold1[1] * oy,
    s.fold2[0] * ox + s.fold2[1] * oy - s.clock * 0.0095,
    (s.fold1[0] * oy - s.fold1[1] * ox) * IONO_RAY_FREQUENCY,
    (s.fold2[0] * oy - s.fold2[1] * ox) * IONO_RAY_FREQUENCY,
  )
  const d0 = IONO_WAVES[0], s0 = WAVE_SCALES[0], p0x = ox * s0, p0y = oy * s0
  const d1 = IONO_WAVES[1], s1 = WAVE_SCALES[1], p1x = ox * s1, p1y = oy * s1
  const d2 = IONO_WAVES[2], s2 = WAVE_SCALES[2], p2x = ox * s2, p2y = oy * s2
  u.waveInit0.value.set(
    p0x * d0.bendK[0] + p0y * d0.bendK[1] + s.clock * d0.bendDrift,
    p0x * d0.k[0] + p0y * d0.k[1] + s.clock * d0.drift,
    p1x * d1.bendK[0] + p1y * d1.bendK[1] + s.clock * d1.bendDrift,
    p1x * d1.k[0] + p1y * d1.k[1] + s.clock * d1.drift,
  )
  u.waveInit1.value.set(
    p2x * d2.bendK[0] + p2y * d2.bendK[1] + s.clock * d2.bendDrift,
    p2x * d2.k[0] + p2y * d2.k[1] + s.clock * d2.drift,
    s.width * s.width * 0.1 + 1 / 6,
    s.width2 * s.width2 * 0.1 + 1 / 6,
  )
}

/**
 * The aurora's light along a sky ray toward the unit `direction`, already scaled by its gate:
 * assigns `front` (light on the camera's side of the shell's hollow, seen from in or over the
 * shell: nothing below the shell is in front of it) and `back` (light beyond the hollow, or all
 * of it from under the shell: clouds and the planet's edge are in front of it). Both are vec3 vars the caller
 * declared at 0. `low` and `high` are the world's two aurora colours. Call inside a shader function, with the planetary atmosphere on.
 */
export function ionoAuroraNode(direction: N, u: IonoUniforms, low: N, high: N, front: N, back: N): void {
  const gain = u.shell.w as N
  If(gain.greaterThan(1e-4), () => {
    const R = atmoU.shape.x as N, h0 = atmoU.shape.z as N
    const base = u.shell.x as N, top = u.shell.y as N, layers = u.shell.z as N
    const rc = atmoU.derived.y as N, rIn = R.add(base).toVar() as N, rOut = R.add(top).toVar() as N
    const mu = direction.y as N
    const horizSq = dot(direction.xz, direction.xz).toVar() as N
    const invHoriz = inverseSqrt(max(horizSq, 1e-10)).toVar() as N
    const horizontal = horizSq.mul(invHoriz).toVar() as N
    const impact = rc.mul(horizontal).toVar() as N
    const down = mu.lessThan(0.0).toVar() as N
    const ground = down.and(impact.lessThan(R)).toVar() as N
    const under = h0.lessThan(base).toVar() as N
    // Nothing to gather where the ray misses the shell, leaves it behind, or meets the ground under it.
    const reaches = rOut.greaterThan(impact).and(h0.lessThan(top).or(down)).and(under.and(ground).not())
    If(reaches, () => {
    const b = rc.mul(mu).toVar() as N
    const thick = top.sub(base).toVar() as N
    const invThick = u.derived.x as N
    const hDir = direction.xz.mul(invHoriz).toVar() as N
    const fold = u.fold as N, place = u.place as N
    const widths = vec2(u.sheet.x, u.sheet.y).toVar() as N
    const invWidths = vec2(u.sheetDerived.x, u.sheetDerived.y).toVar() as N
    const third = widths.mul(1 / 3).toVar() as N
    const fade = u.look.x as N, rays = u.look.y as N, poleSide = u.look.z as N, warp = u.look.w as N
    const toward = dot(hDir, place.zw).toVar() as N
    // A family's light in a piece: (the first, the second at its strength).
    const families = vec2(1.0, u.sheet.z).toVar() as N
    const glow = float(u.sheet.w).toVar() as N
    const levelScale = u.derived.y as N
    // The mean of the second antiderivative over a period, which it is drawn without (ionosphere.sheetPulseIntegral2).
    const g2Mean = vec2(u.waveInit1.z, u.waveInit1.w).toVar() as N
    const w2 = widths.mul(widths).toVar() as N
    // A sheet whose pulse fills its spacing (the glow) is always taken straight: its neighbours touch it.
    const wide = vec2(u.sheetDerived.z, u.sheetDerived.w).toVar() as N
    // Loop-invariant projections along the ray w(rho) = place.xy + hDir * rho.
    const foldOrigin = vec2(u.origins.x, u.origins.y).toVar() as N
    const foldRate = vec2(dot(fold.xy, hDir), dot(fold.zw, hDir)).toVar() as N
    const alongOrigin = vec2(u.origins.z, u.origins.w).toVar() as N
    const alongRate = vec2(fold.x.mul(hDir.y).sub(fold.y.mul(hDir.x)), fold.z.mul(hDir.y).sub(fold.w.mul(hDir.x))).mul(IONO_RAY_FREQUENCY).toVar() as N
    const clockRay1 = u.derived.z as N
    const clockRay2 = u.derived.w as N
    const waveIn0 = [u.waveInit0.x, u.waveInit0.z, u.waveInit1.x] as const
    const wavePh0 = [u.waveInit0.y, u.waveInit0.w, u.waveInit1.y] as const
    const waveRays = IONO_WAVES.map((def, index) => {
      const scale = WAVE_SCALES[index]
      const pRx = hDir.x.mul(scale), pRy = hDir.y.mul(scale)
      const phR = pRx.mul(def.k[0]).add(pRy.mul(def.k[1])).toVar() as N
      const inR = pRx.mul(def.bendK[0]).add(pRy.mul(def.bendK[1])).toVar() as N
      return {
        in0: waveIn0[index] as N,
        inR,
        ph0: wavePh0[index] as N,
        phR,
        bDir: inR.mul(def.bend).toVar() as N,
        bend: def.bend,
      }
    })

    /** ionosphere.ionoWaves projected onto hDir: (value, directional slope along ray) at arc distance rho. */
    const waveAt = (rho: N, index: number): N => {
      const wr = waveRays[index]
      return ionoWaveAtFn(rho, wr.in0, wr.inR, wr.ph0, wr.phR, wr.bDir, float(wr.bend), warp).toVar() as N
    }
    /** ionosphere.ionoLevel. */
    const level = (k: N): N => ionoLevelFn(k, levelScale)

    /**
     * ionosphere.curvedMoments for one family: the pulse's three means along the fold curve
     * u0 + slope s + curve s squared, as (mean, with s, with s squared).
     */
    const curvedMoments = (u0: N, slope: N, curve: N, width: N, invWidth: N): N =>
      ionoCurvedMomentsFn(u0, slope, curve, width, invWidth)

    /**
     * ionoMarch's `stretch`: the light of the piece between two points, as (lower colour, upper
     * colour). `s0` and `s1` are the smooth curve's slopes at its ends, in fold change a piece.
     */
    const stretch = (f0: N, f1: N, s0: N, s1: N, a0: N, a1: N, w0: N, w1: N, t0: N, t1: N): N => {
      const d = f1.sub(f0).toVar() as N
      const dAbs = abs(d).toVar() as N
      const fm = f1.add(f0).mul(0.5).toVar() as N
      const nearest = floor(fm.add(0.5)).toVar() as N
      const bend = s1.sub(s0).mul(0.5).toVar() as N
      // How far the piece ranges over the fold: its slope's and its curve's sizes together.
      const range = abs(d.sub(bend)).add(abs(bend))
      const straight = max(hermite2(range, IONO_CURVED_REACH, 1 / (IONO_STRAIGHT_REACH - IONO_CURVED_REACH)), wide).toVar() as N
      const m0 = vec2(0.0).toVar() as N, m1 = vec2(0.0).toVar() as N, m2 = vec2(0.0).toVar() as N
      // As a curve, for a piece that meets one sheet only (ionosphere.curvedMoments).
      // Guard each family independently so a straight first/second family (or disabled second family) skips curvedMoments.
      If(min(straight.x, straight.y).lessThan(1.0), () => {
        const start = f0.sub(nearest).toVar() as N, lean = d.sub(bend).toVar() as N
        const first = vec3(0.0).toVar() as N, second = vec3(0.0).toVar() as N
        If(straight.x.lessThan(1.0), () => { first.assign(curvedMoments(start.x, lean.x, bend.x, widths.x, invWidths.x)) })
        If(straight.y.lessThan(1.0).and(families.y.greaterThan(0.001)), () => { second.assign(curvedMoments(start.y, lean.y, bend.y, widths.y, invWidths.y)) })
        m0.assign(vec2(first.x, second.x)); m1.assign(vec2(first.y, second.y)); m2.assign(vec2(first.z, second.z))
      })
      const flat = vec2(0.0).toVar() as N
      const inv = vec2(1.0).toVar() as N
      const needStraight = max(straight.x, straight.y).greaterThan(0.0).toVar() as N
      const needRays = rays.greaterThan(0.001).toVar() as N
      // Straight, for a piece long enough to cross several (ionosphere.sheetMoments).
      If(needStraight, () => {
        flat.assign(vec2(1.0).sub(step(vec2(IONO_FLAT_STEP), dAbs)))
        inv.assign(vec2(1.0).div(mix(d, vec2(1.0), flat)))
        /** The pulse's three antiderivatives at fold values `f` (ionosphere.sheetPulseIntegral, 2 and 3). */
        const antiderivatives = (f: N): { g: N; g2: N; g3: N } => {
          const uw = f.sub(floor(f.add(0.5))).toVar() as N
          const ua = abs(uw).toVar() as N
          const c = max(vec2(0.0), vec2(1.0).sub(ua.mul(invWidths))).toVar() as N
          const c2 = c.mul(c).toVar() as N
          const c4 = c2.mul(c2).toVar() as N
          const sgn = sign(uw).toVar() as N
          const ua2 = ua.mul(ua).toVar() as N
          return {
            g: sgn.mul(third).mul(vec2(1.0).sub(c2.mul(c))).sub(third.mul(2.0).mul(uw)).toVar() as N,
            g2: third.mul(ua.sub(ua2).add(widths.mul(0.25).mul(c4)).sub(g2Mean)).toVar() as N,
            g3: sgn.mul(third).mul(ua2.mul(0.5).sub(ua2.mul(ua).mul(1 / 3)).sub(ua.mul(g2Mean)).add(w2.mul(0.05).mul(vec2(1.0).sub(c4.mul(c))))).toVar() as N,
          }
        }
        const g0 = antiderivatives(f0), g1 = antiderivatives(f1)
        // Too short a piece for the differences below: the pulse at its middle, and its slope there.
        const um = fm.sub(nearest).toVar() as N
        const absUm: N = abs(um)
        const cm = max(vec2(0.0), vec2(1.0).sub(absUm.mul(invWidths))).toVar() as N
        const centre = cm.mul(cm).toVar() as N
        const tilt = sign(um).mul(cm).mul(d).mul(invWidths.mul(-1 / 6)).toVar() as N
        const inv2 = inv.mul(inv).toVar() as N
        const g1d = g1.g.mul(inv).toVar() as N, h1d = g1.g2.mul(inv2).toVar() as N
        const line0 = mix(third.mul(2.0).add(g1d).sub(g0.g.mul(inv)), centre, flat) as N
        const line1 = mix(third.add(g1d).sub(h1d).add(g0.g2.mul(inv2)), centre.mul(0.5).add(tilt), flat) as N
        const line2 = mix(third.mul(2 / 3).add(g1d).sub(h1d.mul(2.0)).add(g1.g3.sub(g0.g3).mul(inv2).mul(inv).mul(2.0)), centre.mul(1 / 3).add(tilt), flat) as N
        m0.assign(mix(m0, line0, straight)); m1.assign(mix(m1, line1, straight)); m2.assign(mix(m2, line2, straight))
      })
      const out = vec2(0.0).toVar() as N
      const hasSheets = m0.x.add(m0.y).greaterThan(1e-7).toVar() as N
      // Skip stepCurve div, ray sines, and blur divs when the piece misses every aurora sheet (and glow == 0).
      If(hasSheets.or(glow.greaterThan(1e-7)), () => {
        // How the light by height runs through the piece (ionosphere.stepCurve).
        const from0 = t0.add(b).toVar() as N, total = from0.add(t1.add(b)).toVar() as N
        const curve = select(abs(total).lessThan(1e-6), 1.0, from0.mul(2.0).div(total)).toVar() as N
        const even = curve.mul(1 / 6).add(1 / 3).toVar() as N
        const start = glow.mul(float(1.0).sub(even)).toVar() as N
        const end = glow.mul(even).toVar() as N
        // rayed only multiplies sheet moments m0/curved; skip 4 sin() + 2 blur divs + vec2 inv on empty pieces.
        If(hasSheets, () => {
          const curved = m1.mul(curve).add(m2.mul(float(1.0).sub(curve))).toVar() as N
          const rayed = vec2(float(1.0).sub(rays.mul(0.5))).toVar() as N
          If(needRays, () => {
            const keep = invHermite2(dAbs, IONO_RAY_FADE_TO, 1 / (IONO_RAY_FADE_TO - IONO_RAY_FADE_FROM)).toVar() as N
            If(max(keep.x, keep.y).greaterThan(0.001), () => {
              If(needStraight.not(), () => {
                flat.assign(vec2(1.0).sub(step(vec2(IONO_FLAT_STEP), dAbs)))
                inv.assign(vec2(1.0).div(mix(d, vec2(1.0), flat)))
              })
              const cross = nearest.sub(f0).mul(inv).toVar() as N
              const reachRay = widths.mul(abs(inv)).toVar() as N
              const lo = mix(clamp(cross.sub(reachRay), vec2(0.0), vec2(1.0)), vec2(0.0), flat).toVar() as N
              const hi = mix(clamp(cross.add(reachRay), vec2(0.0), vec2(1.0)), vec2(1.0), flat).toVar() as N
              const runRay = a1.sub(a0).toVar() as N
              const at = a0.add(runRay.mul(lo.add(hi)).mul(0.5)).toVar() as N
              const half = abs(runRay).mul(hi.sub(lo)).mul(0.5).toVar() as N
              const blur = (h: N): N => { const h2 = h.mul(h).toVar() as N; return vec2(1.0).div(h2.mul(1 / 6).add(h2.mul(h2).mul(0.025)).add(1.0)) }
              const turning = sin(at.add(clockRay1)).mul(blur(half)).mul(0.3).add(sin(at.mul(0.37).sub(clockRay2)).mul(blur(half.mul(0.37))).mul(0.2))
              rayed.assign(vec2(1.0).sub(turning.mul(keep).add(0.5).mul(rays)))
            })
          })
          const family = families.mul(rayed).toVar() as N
          start.addAssign(dot(m0.sub(curved), family))
          end.addAssign(dot(curved, family))
        })
        out.assign(w0.mul(start).add(w1.mul(end)).mul(t1.sub(t0).mul(invThick)))
      })
      return out
    }

    // The last boundary's values, carried to the next step.
    const fPrev = vec2(0.0).toVar() as N, mPrev = vec2(0.0).toVar() as N, aPrev = vec2(0.0).toVar() as N, wPrev = vec2(0.0).toVar() as N
    const tPrev = float(0.0).toVar() as N
    // Whether a step joins the last boundary to the next, and whether its light is behind what lies under the shell.
    const open = float(0.0).toVar() as N, behind = float(0.0).toVar() as N
    If(under, () => { behind.assign(1.0) })
    const sumNear = vec2(0.0).toVar() as N, sumFar = vec2(0.0).toVar() as N

    // ionosphere.ionoBoundaries in one loop: the camera, the levels going down, the lowest point, the levels coming up.
    // Skip dead downward iterations on upward rays and dead upward iterations on planet-hitting downward rays.
    const upStart = layers.add(3.0).toVar() as N
    const count = select(ground, upStart, layers.mul(2.0).add(4.0)).toVar() as N
    const inShell = h0.greaterThan(base).and(h0.lessThan(top)).toVar() as N
    const index = select(down.or(inShell), float(0.0), upStart).toVar() as N
    Loop(IONO_LAYER_LIMIT * 2 + 4, () => {
      If(index.greaterThanEqual(count), () => { Break() })
      const valid = float(0.0).toVar() as N, t = float(0.0).toVar() as N, x = float(0.0).toVar() as N, ends = float(0.0).toVar() as N
      If(index.lessThan(0.5), () => {
        If(inShell, () => { valid.assign(1.0); x.assign(h0.sub(base).mul(invThick)) })
      }).ElseIf(index.lessThan(layers.add(1.5)), () => {
        If(down, () => {
          const k = layers.add(1.0).sub(index)
          const xk = level(k).toVar() as N
          const r = rIn.add(xk.mul(thick)).toVar() as N
          If(r.greaterThan(impact).and(r.lessThan(rc)), () => {
            valid.assign(1.0)
            // Products, not differences of squares: exact where a ray grazes a large sphere.
            t.assign(b.negate().sub(sqrt(r.sub(impact).mul(r.add(impact)))))
            x.assign(xk)
            If(k.lessThan(0.5), () => { ends.assign(1.0) })
          })
        })
      }).ElseIf(index.lessThan(layers.add(2.5)), () => {
        If(down.and(impact.greaterThan(rIn)).and(impact.lessThan(rOut)), () => { valid.assign(1.0); t.assign(b.negate()); x.assign(impact.sub(rIn).mul(invThick)) })
      }).Else(() => {
        If(ground.not(), () => {
          const xk = level(index.sub(layers).sub(3.0)).toVar() as N
          const r = rIn.add(xk.mul(thick)).toVar() as N
          If(r.greaterThan(impact), () => {
            const up = sqrt(r.sub(impact).mul(r.add(impact))).sub(b).toVar() as N
            If(up.greaterThan(0.0), () => { valid.assign(1.0); t.assign(up); x.assign(xk) })
          })
        })
      })

      If(valid.greaterThan(0.5), () => {
        // This boundary: its place over the ground, the folds and their slopes there, the light at its height.
        const rho = R.mul(atan(horizontal.mul(t), rc.add(mu.mul(t)))).toVar() as N
        const waveA = waveAt(rho, 0), waveB = waveAt(rho, 1)
        const waveC = vec2(0.0).toVar() as N
        If(warp.greaterThan(1e-4), () => { waveC.assign(waveAt(rho, 2)) })
        const f = foldOrigin.add(foldRate.mul(rho))
          .add(vec2(waveA.x.mul(IONO_WARP[0]).add(waveC.x.mul(IONO_WARP[1])), waveB.x.mul(IONO_WARP[0]).sub(waveC.x.mul(IONO_WARP[1]))).mul(warp)).toVar() as N
        // The folds' slopes along the ray: over the ground, along the ray's track, at the pace it covers ground here.
        const r = rIn.add(x.mul(thick)).toVar() as N
        const pace = R.mul(impact).div(r.mul(r)).toVar() as N
        const slope = foldRate
          .add(vec2(waveA.y.mul(IONO_WARP[0]).add(waveC.y.mul(IONO_WARP[1])), waveB.y.mul(IONO_WARP[0]).sub(waveC.y.mul(IONO_WARP[1]))).mul(warp))
          .mul(pace).toVar() as N
        // Along each sheet: the other axis of the same ground, so the rays stand still on it (only read when rays > 0).
        const along = vec2(0.0).toVar() as N
        If(rays.greaterThan(0.001), () => {
          along.assign(alongOrigin.add(alongRate.mul(rho)).add(vec2(waveB.x.mul(3.0), waveA.x.mul(3.0))))
        })
        // Skip profile exp, pole-side division/Hermite, swell, and upper Hermite on zero-weight shell boundaries (x=0, x=1).
        const weight = (Fn((_: unknown[], builder: N) => {
          if (useShaderF16(builder)) {
            enableF16(builder)
            return ionoWeightF16({
              xIn: x, fadeIn: fade, poleSideIn: poleSide, towardIn: toward, rhoIn: rho,
              waveAXIn: waveA.x, waveBXIn: waveB.x,
            })
          }
          const wOut = vec2(0.0).toVar() as N
          If(x.greaterThan(1e-6).and(x.lessThan(1.0 - 1e-6)), () => {
            // IONO_HEM (0.04) and IONO_TOP_FADE (0.7) are disjoint: skip both edge Hermites across the middle 66% of the shell.
            const edgeW = float(1.0).toVar() as N
            If(x.lessThan(IONO_HEM), () => { edgeW.assign(hermite(x, 0, 1 / IONO_HEM)) })
              .ElseIf(x.greaterThan(IONO_TOP_FADE), () => { edgeW.assign(invHermite(x, 1, 1 / (1 - IONO_TOP_FADE))) })
            const profile = edgeW.mul(exp(x.mul(fade).negate())).toVar() as N
            If(profile.greaterThan(1e-6), () => {
              // Uniform-guard pole-side bias so non-polar planets skip the per-layer division and Hermite ramp.
              const sideFactor = float(1.0).toVar() as N
              If(poleSide.greaterThan(0.001), () => {
                const side = hermite(toward.mul(rho).div(rho.add(IONO_POLE_REACH)), -0.55, 1 / 1.3).mul(0.88).add(0.12)
                sideFactor.assign(mix(1.0, side, poleSide))
              })
              // The light swells and sinks along a sheet, slowly.
              const swell = float(1.0).sub(waveB.x.mul(0.3).sub(waveA.x.mul(0.2)).add(0.5).mul(IONO_SWELL))
              const lit = profile.mul(sideFactor).mul(swell).toVar() as N
              const upper = float(0.0).toVar() as N
              If(x.greaterThan(IONO_HIGH_FROM), () => {
                If(x.lessThan(IONO_HIGH_TO), () => { upper.assign(hermite(x, IONO_HIGH_FROM, 1 / (IONO_HIGH_TO - IONO_HIGH_FROM))) })
                  .Else(() => { upper.assign(1.0) })
              })
              wOut.assign(vec2(lit.mul(float(1.0).sub(upper)), lit.mul(upper).mul(IONO_HIGH_GAIN)))
            })
          })
          return wOut
        })()).toVar() as N

        If(open.greaterThan(0.5).and(wPrev.x.add(wPrev.y).add(weight.x).add(weight.y).greaterThan(1e-7)), () => {
          // In pieces along the smooth curve through the step's ends and their slopes; the light on its own curve.
          const dt = t.sub(tPrev).toVar() as N
          const along0 = tPrev.add(b).toVar() as N, sum = along0.add(t.add(b)).toVar() as N
          const q = select(abs(sum).lessThan(1e-6), 1.0, along0.mul(2.0).div(sum)).toVar() as N
          // In IONO_PIECES pieces, and the curve's slopes in fold change a piece.
          const invPieces = 1 / IONO_PIECES
          const perPiece = dt.mul(invPieces).toVar() as N
          const slope0 = mPrev.mul(perPiece).toVar() as N, slope1 = slope.mul(perPiece).toVar() as N
          const mPrevDt = mPrev.mul(dt).toVar() as N, slopeDt = slope.mul(dt).toVar() as N
          const fDiffSlope = fPrev.sub(f).mul(6.0 * invPieces).toVar() as N, wDiff = weight.sub(wPrev).toVar() as N
          // The piece's start: the last boundary, then each piece's end in turn.
          const fFrom = vec2(fPrev).toVar() as N, sFrom = vec2(slope0).toVar() as N, aFrom = vec2(aPrev).toVar() as N, wFrom = vec2(wPrev).toVar() as N
          const tFrom = float(tPrev).toVar() as N
          const light = vec2(0.0).toVar() as N
          Loop({ start: 1, end: IONO_PIECES + 1, name: 'piece' } as never, ({ piece }: N) => {
            const number = float(piece).toVar() as N
            const v = number.mul(invPieces).toVar() as N
            const v2 = v.mul(v).toVar() as N, v3 = v2.mul(v).toVar() as N
            const v2x3 = v2.mul(3.0).toVar() as N
            // The cubic through both ends with both slopes (Hermite), and its slope here.
            const h01 = v2x3.sub(v3.mul(2.0)).toVar() as N
            const v3SubV2 = v3.sub(v2).toVar() as N
            const fTo = fPrev.mul(float(1.0).sub(h01)).add(mPrevDt.mul(v3SubV2.sub(v2).add(v))).add(f.mul(h01)).add(slopeDt.mul(v3SubV2)).toVar() as N
            const sTo = fDiffSlope.mul(v2.sub(v)).add(slope0.mul(v2x3.sub(v.mul(4.0)).add(1.0))).add(slope1.mul(v2x3.sub(v.mul(2.0)))).toVar() as N
            const aTo = vec2(0.0).toVar() as N
            If(rays.greaterThan(0.001), () => { aTo.assign(mix(aPrev, along, v)) })
            const wTo = wPrev.add(wDiff.mul(q.mul(v).add(float(1.0).sub(q).mul(v2)))).toVar() as N
            const tTo = tPrev.add(dt.mul(v)).toVar() as N
            light.addAssign(stretch(fFrom, fTo, sFrom, sTo, aFrom, aTo, wFrom, wTo, tFrom, tTo))
            fFrom.assign(fTo); sFrom.assign(sTo); aFrom.assign(aTo); wFrom.assign(wTo); tFrom.assign(tTo)
          })
          If(behind.greaterThan(0.5), () => { sumFar.addAssign(light) }).Else(() => { sumNear.addAssign(light) })
        })
        fPrev.assign(f); mPrev.assign(slope); aPrev.assign(along); wPrev.assign(weight); tPrev.assign(t)
        open.assign(1.0)
        // The ray has left through the shell's lower edge: what it gathers next is beyond the hollow.
        If(ends.greaterThan(0.5), () => { open.assign(0.0); behind.assign(1.0) })
      })
      If(down.not().and(index.lessThan(0.5)), () => {
        index.assign(upStart)
      }).Else(() => {
        index.addAssign(1.0)
      })
    })
    // ionosphere.ionoTone: the whole of a faint ray's light, never more than the shoulder of a bright one's.
    const amount = sumNear.x.add(sumNear.y).add(sumFar.x).add(sumFar.y).mul(gain).toVar() as N
    If(amount.greaterThan(0.0), () => {
      const drawn = gain.div(amount.mul(1 / IONO_SHOULDER).add(1.0)).toVar() as N
      front.assign(vec3(low).mul(sumNear.x).add(vec3(high).mul(sumNear.y)).mul(drawn))
      back.assign(vec3(low).mul(sumFar.x).add(vec3(high).mul(sumFar.y)).mul(drawn))
    })
    })
  })
}
