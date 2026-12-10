/**
 * The sunburst: stylised radial streaks round a low sun, the in-world sibling of the lobby
 * galaxy's sun shafts (src/ui/galaxy/Galaxy.ts, `shafts`). The galaxy's shader is GLSL, so this
 * is a port, not a share: the same value noise and hash, the same three octaves (frequencies
 * 2.4, 6.5 and 17 round the circle, powers 2, 3 and 4, weights 0.9, 0.8 and 0.6) and the same
 * shape of drift, so the lobby's sun and a planet's sunrise are one star. The drift here is
 * ten times slower than the lobby's: a sunrise is watched for minutes, and a streak should take
 * tens of seconds to change.
 *
 * The pattern is a function of a direction round the sun (a unit 2D vector in the plane
 * square to the sun, fixed in the world) and of time, which drifts it: a noticeable change
 * takes tens of seconds. The lobby draws its streaks over black space, so its gaps are
 * empty; here they sit over a bright sky, so the pattern is cubed (SUNBURST_GAMMA) to give
 * gaps as deep, its brightest streaks are held under a soft ceiling (SUNBURST_CEILING, about
 * 3.8 times the mean at most) so no moment of the drift throws a logo, then it is divided by
 * its mean, so over a full turn and over time it averages 1 and
 * open sky keeps its brightness on average.
 *
 * `sunburstPatternCpu` is the same maths in plain numbers, for the mean and for tests.
 */
import { Vector3 } from 'three/webgpu'
import { Fn, If, acos, clamp, dot, exp, float, floor, fract, inverseSqrt, max, mix, uniform, vec2, vec3, vec4, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'

type N = any // TSL node

/** Octaves as the galaxy draws them: frequency round the circle, offset, drift rate, power, weight. */
const OCTAVES = [
  { freq: 2.4, offset: 0, rate: 0.009, power: 2, weight: 0.9 },
  { freq: 6.5, offset: 3, rate: 0.015, power: 3, weight: 0.8 },
  { freq: 17, offset: 9, rate: 0.024, power: 4, weight: 0.6 },
] as const

// ---- CPU ------------------------------------------------------------------------------
const fr = (x: number) => x - Math.floor(x)
function hashCpu(x: number, y: number, z: number): number {
  x = fr(x * 0.3183099 + 0.1) * 17; y = fr(y * 0.3183099 + 0.1) * 17; z = fr(z * 0.3183099 + 0.1) * 17
  return fr(x * y * z * (x + y + z))
}
function noiseCpu(x: number, y: number, z: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z)
  let fx = x - ix, fy = y - iy, fz = z - iz
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz)
  const l = (a: number, b: number, t: number) => a + (b - a) * t
  const h = (dx: number, dy: number, dz: number) => hashCpu(ix + dx, iy + dy, iz + dz)
  return l(l(l(h(0, 0, 0), h(1, 0, 0), fx), l(h(0, 1, 0), h(1, 1, 0), fx), fy),
    l(l(h(0, 0, 1), h(1, 0, 1), fx), l(h(0, 1, 1), h(1, 1, 1), fx), fy), fz)
}
/** The raw pattern (not divided by its mean) at a direction round the sun, time and seed phase. */
export function rawSunburstCpu(x: number, y: number, time: number, phase: number, octaves: number): number {
  let sum = 0
  for (let o = 0; o < octaves; o++) {
    const k = OCTAVES[o]
    const n = noiseCpu(x * k.freq + k.offset + phase, y * k.freq + k.offset, time * k.rate + phase * 1.7)
    const n2 = n * n
    sum += (k.power === 2 ? n2 : k.power === 3 ? n2 * n : n2 * n2) * k.weight
  }
  return sum
}
/** The pattern is raised to this power: deep gaps between the streaks. */
export const SUNBURST_GAMMA = 3
/** Soft ceiling on the cubed pattern: x / (1 + x / ceiling). */
export const SUNBURST_CEILING = 0.4
const shapeCpu = (raw: number) => { const x = raw * raw * raw; return x / (1 + x / SUNBURST_CEILING) }
/**
 * Means for the full burst (three octaves) and the simpler one (two: no fine streaks),
 * precomputed from `shapeCpu(rawSunburstCpu(...))` over 109 time steps x 256 angles to avoid
 * 1.1M synchronous hash evaluations on cold startup.
 */
export const SUNBURST_MEAN = { 3: 0.09091019664166555, 2: 0.06811157121151284 } as const
export function sunburstPatternCpu(x: number, y: number, time: number, phase: number, octaves: 2 | 3): number {
  return shapeCpu(rawSunburstCpu(x, y, time, phase, octaves)) / SUNBURST_MEAN[octaves]
}
/**
 * The silk pattern (issue 360, beta preview post.shaftRework): the lobby's own sum, not cubed,
 * divided by its mean. The lobby's streaks are silky because nothing sharpens them; cubing the
 * sum for deeper gaps is what made the planet's rays read as spokes. Means over the same
 * sampling as SUNBURST_MEAN (tests/fx/aaa-godrays.test.ts holds them to the pattern).
 */
export const SILK_MEAN = { 3: 0.468, 2: 0.399 } as const
export function silkPatternCpu(x: number, y: number, time: number, phase: number, octaves: 2 | 3): number {
  return rawSunburstCpu(x, y, time, phase, octaves) / SILK_MEAN[octaves]
}

// ---- GPU ------------------------------------------------------------------------------
const sunburstNoiseF16 = wgslFn(`
fn sunburstNoiseF16(x: vec3<f32>) -> f32 {
  let i = floor(x);
  let f0 = vec3<f16>(fract(x));
  let f = f0 * f0 * (vec3<f16>(3.0h) - f0 * 2.0h);
  let iScaled = i * 0.3183099 + 0.1;
  let q0 = fract(iScaled) * 17.0;
  let q1 = fract(iScaled + 0.3183099) * 17.0;
  let qx = vec4<f32>(q0.x, q1.x, q0.x, q1.x);
  let qy = vec4<f32>(q0.y, q0.y, q1.y, q1.y);
  let pXY = qx * qy;
  let sXY = qx + qy;
  let z0 = q0.z;
  let z1 = q1.z;
  let h0 = vec4<f16>(fract(pXY * z0 * (sXY + z0)));
  let h1 = vec4<f16>(fract(pXY * z1 * (sXY + z1)));
  let hZ = mix(h0, h1, f.z);
  let hY = mix(hZ.xy, hZ.zw, f.y);
  return f32(mix(hY.x, hY.y, f.x));
}
`)

const sunburstNoiseFp32: N = Fn(([x]: [N]) => {
  const i = floor(x).toVar() as N
  const f0 = fract(x).toVar() as N
  const f = f0.mul(f0).mul(float(3.0).sub(f0.mul(2.0))).toVar() as N
  // Share scaled integer lattice coordinates and vectorize the 8 corner hashes across two vec4 lanes.
  const iScaled = i.mul(0.3183099).add(0.1).toVar() as N
  const q0 = fract(iScaled).mul(17.0).toVar() as N
  const q1 = fract(iScaled.add(0.3183099)).mul(17.0).toVar() as N
  const qx = vec4(q0.x, q1.x, q0.x, q1.x)
  const qy = vec4(q0.y, q0.y, q1.y, q1.y)
  const pXY = qx.mul(qy).toVar() as N
  const sXY = qx.add(qy).toVar() as N
  const z0 = q0.z, z1 = q1.z
  const h0 = fract(pXY.mul(z0).mul(sXY.add(z0))).toVar() as N
  const h1 = fract(pXY.mul(z1).mul(sXY.add(z1))).toVar() as N
  const hZ = mix(h0, h1, f.z).toVar() as N
  const hY = mix(hZ.xy, hZ.zw, f.y).toVar() as N
  return mix(hY.x, hY.y, f.x)
}).setLayout({
  name: 'sunburstNoise',
  type: 'float',
  inputs: [{ name: 'p', type: 'vec3' }],
})

const noise = (x: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return sunburstNoiseF16({ x })
  }
  return sunburstNoiseFp32(x)
})()
/**
 * The burst toward `around` (unit 2D, round the sun), mean 1. `octaves` 3 is the full burst,
 * 2 drops the fine streaks for cheaper tiers.
 */
export function sunburstPattern(around: N, time: N, phase: N, octaves: 2 | 3, silk?: N): N {
  const phase17 = phase.mul(1.7).toVar()
  let sum: N = float(0)
  for (let o = 0; o < octaves; o++) {
    const k = OCTAVES[o]
    const p = vec3(around.x.mul(k.freq).add(k.offset).add(phase), around.y.mul(k.freq).add(k.offset), time.mul(k.rate).add(phase17)).toVar()
    const n = noise(p).toVar()
    const n2 = n.mul(n).toVar()
    const powered = k.power === 2 ? n2 : k.power === 3 ? n2.mul(n) : n2.mul(n2)
    sum = sum.add(powered.mul(k.weight))
  }
  const s = sum.toVar()
  if (!silk) {
    const cubed = s.mul(s).mul(s).toVar()
    return cubed.mul(1 / SUNBURST_MEAN[octaves]).div(cubed.mul(1 / SUNBURST_CEILING).add(1))
  }
  // Branch on silk uniform so silk mode skips cubing and the soft-ceiling GPU division completely.
  const pattern = float(0).toVar()
  If(silk.greaterThan(0.5), () => {
    pattern.assign(s.mul(1 / SILK_MEAN[octaves]))
  }).Else(() => {
    const cubed = s.mul(s).mul(s).toVar()
    pattern.assign(cubed.mul(1 / SUNBURST_MEAN[octaves]).div(cubed.mul(1 / SUNBURST_CEILING).add(1)))
  })
  return pattern
}

// ---- Shared by the post chain's rays and the sky's cheap rays ----------------------------
/**
 * The burst's settings as uniforms. The post chain (src/fx/post/PostChain.ts) draws the full
 * rays, with beams marched through the gaps between occluders; the sky shader
 * (src/world/sky/AlienSkyMesh.ts) draws the same burst over open sky as the cheap form, where
 * the post chain does not: at Minimal and Low, when the frame governor has shed post effects,
 * and while the sun is off screen. Both read one set of numbers, written by
 * `writeBurstFrame`, so the two forms hand over without a seam.
 */
export interface BurstUniforms {
  /** Unit vector toward the sun. */
  sun: N
  /** Two axes square to the sun: the burst's frame, fixed in the world. */
  across: N
  up: N
  time: N
  phase: N
  /** How strongly bright and dark streaks differ (post.shaftContrast). */
  contrast: N
  /** Radians over which the streaks fade with angle from the sun. */
  reach: N
  /** Precomputed -1 / reach to avoid a per-pixel division in the sky and shaft passes. */
  negInvReach: N
  /** Precomputed cos(min(PI, 6.91 * reach)) so pixels outside the burst cone skip acos() and exp(). */
  cosCutoff: N
  /** 1 draws the silk pattern (post.shaftRework), 0 the cubed one as shipped. */
  silk: N
}

/**
 * Deepest share of the light it carries a dark streak takes away, in both forms. The rays are
 * light through haze: they add light and barely darken anything. Deep gaps between them read
 * as hard spokes (the owner, on v26.11.1708: "awful and way too intense").
 */
export const RAY_DARK = 0.06

/** The streaks start this far (radians) from the sun's centre, so its core stays round. */
export const BURST_CORE = 0.012

/**
 * How far the pattern moves the light toward a unit world direction `ray`, before strength and
 * openness: (burst - 1) times contrast and the fade with angle from the sun. Mean about 0 round
 * the sun, so open sky keeps its brightness on average.
 */
export function burstSwing(ray: N, b: BurstUniforms, octaves: 2 | 3): N {
  const compute = Fn(([r]: [N]) => {
    const out = float(0).toVar()
    // Uniform guard skips acos(), exp(), and all 24 3D hashes whenever contrast is zero.
    If(b.contrast.greaterThan(0.001), () => {
      const cosA = clamp(dot(r, b.sun), -1, 1).toVar()
      // Skip acos(), exp(), and all hashes inside the sun core (angle < 0.012) or outside the burst cone.
      If(cosA.greaterThan(b.cosCutoff).and(cosA.lessThan(0.99993)), () => {
        const angle = acos(cosA).toVar()
        // Beyond BURST_CORE * 4 (0.048 rad, >99% of the burst cone), coreFade == 1: skip Hermite.
        const coreFade = float(1).toVar()
        If(angle.lessThan(BURST_CORE * 4), () => {
          const coreT = clamp(angle.sub(BURST_CORE).mul(1 / (BURST_CORE * 3)), 0, 1).toVar()
          coreFade.assign(coreT.mul(coreT).mul(float(3).sub(coreT.mul(2))))
        })
        const reach = coreFade.mul(exp(angle.mul(b.negInvReach))).toVar()
        If(reach.greaterThan(0.001), () => {
          const around = vec2(dot(r, b.across), dot(r, b.up)).toVar()
          const burst = sunburstPattern(around.mul(inverseSqrt(max(dot(around, around), 1e-10))).toVar(), b.time, b.phase, octaves, b.silk)
          out.assign(burst.sub(1).mul(b.contrast).mul(reach))
        })
      })
    })
    return out
  })
  return compute(ray).toVar()
}

/** Fresh burst uniforms. */
export function createBurstUniforms(): BurstUniforms {
  return {
    sun: uniform(new Vector3(0, 1, 0)), across: uniform(new Vector3(1, 0, 0)), up: uniform(new Vector3(0, 0, 1)),
    time: uniform(0), phase: uniform(0), contrast: uniform(1), reach: uniform(0.6), negInvReach: uniform(-1 / 0.6),
    cosCutoff: uniform(-1), silk: uniform(0),
  }
}

/**
 * The angle (radians) the streaks fade over: `lengthRad` at the horizon, three quarters of it
 * with a high sun, so a sun above the frame still reaches into it.
 */
export function burstReach(sunY: number, lengthRad: number): number {
  const low = 1 - smoothCpu(0.08, 0.55, sunY)
  return lengthRad * (0.75 + 0.25 * low)
}

/**
 * Write the burst's frame round `sun`. Its drift runs on the wall clock (`nowSeconds`) and its
 * phase on the world seed, so every player in a room sees the same burst; pass the previous
 * time to hold it still (reduced motion).
 */
let lastBurstReach = NaN
let lastBurstNegInv = -1 / 0.6
let lastBurstCos = -1
let lastBurstSeed = NaN
let lastBurstPhase = 0
const burstBasisCache = new WeakMap<BurstUniforms, { x: number; y: number; z: number }>()

export function writeBurstFrame(b: BurstUniforms, sun: Vector3, seed: number, nowSeconds: number, contrast: number, reach: number): void {
  ;(b.sun.value as Vector3).copy(sun)
  b.contrast.value = contrast
  b.reach.value = reach
  if (reach !== lastBurstReach) {
    lastBurstReach = reach
    lastBurstNegInv = -1 / Math.max(1e-5, reach)
    // exp(-6.91) < 0.001: skip acos() and exp() for any ray beyond 6.91 * reach from the sun.
    lastBurstCos = reach > 1e-5 ? Math.cos(Math.min(Math.PI, 6.91 * reach)) : 1
  }
  b.negInvReach.value = lastBurstNegInv
  b.cosCutoff.value = lastBurstCos
  if (seed !== lastBurstSeed) {
    lastBurstSeed = seed
    lastBurstPhase = ((Math.abs(seed) * 0.6180339887) % 1) * 50
  }
  b.phase.value = lastBurstPhase
  b.time.value = nowSeconds % 86400
  if (contrast <= 0.001) return
  const prev = burstBasisCache.get(b)
  if (prev && prev.x === sun.x && prev.y === sun.y && prev.z === sun.z) return
  if (prev) { prev.x = sun.x; prev.y = sun.y; prev.z = sun.z }
  else burstBasisCache.set(b, { x: sun.x, y: sun.y, z: sun.z })
  // Rotate the horizontal frame from zenith onto the sun. The singularity is
  // below the horizon, where the burst is invisible.
  const across = b.across.value as Vector3
  const k = 1 / Math.max(1e-8, 1 + sun.y)
  across.set(1 - sun.x * sun.x * k, -sun.x, -sun.x * sun.z * k).normalize()
  // sun and across are orthogonal unit vectors, so their cross product is already unit length.
  ;(b.up.value as Vector3).crossVectors(sun, across)
}

function smoothCpu(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}
