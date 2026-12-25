/**
 * Real-time 9-band L2 spherical harmonics atmospheric global illumination.
 *
 * Replaces the single vertical HemisphereLight's azimuth-blind sky/ground blend with a live
 * directional irradiance probe integrated from:
 *  - the planet's analytical sky dome (zenith, mid-sky, sunward horizon/Mie aureole, side
 *    horizon, anti-solar Belt of Venus / twilight shadow) via skyMath;
 *  - cloud cover softening (heavy overcast damps azimuthal sky contrast);
 *  - directional aurora curtain radiance toward the planet's magnetic pole at night;
 *  - directional lower-hemisphere ground and sunlit-hillside bounce.
 *
 * Exact basis decomposition & #1156 night-floor safety:
 * Any 9-band L2 spherical harmonic irradiance E(n) on the unit sphere decomposes uniquely into
 * the vertical hemisphere light already computed by HemisphereLightNode (span of {1, n.y}) plus
 * a 7-term directional residual:
 *
 *   delta(n) = c1*n.x + c2*n.z + c3*(n.x*n.z) + c4*(n.y*n.z)
 *            + c5*(n.x*n.y) + c6*(n.x^2 - n.z^2) + c7*(n.y^2 - 1)
 *
 * Because every term in delta(n) vanishes identically at zenith (0, 1, 0) and nadir (0, -1, 0):
 *  - Flat open ground (n = +Y) receives the exact calibrated hemi.color luminance, preserving
 *    auto-exposure, #715 night level, and #1156 dim-light floor invariants with zero drift.
 *  - Sloped terrain, vertical cliffs, vehicles, rocks, trees, and valley floors (via baked bent
 *    normals) receive full 9-band directional sunset/twilight/aurora/bounce radiance.
 *  - Setting light.atmosphericGI to 0 zeroes delta(n) identically with no shader rebuild.
 *
 * Zero renderer imports so CPU unit tests and GPU shaders share the exact same numbers.
 */
import { clamp, luminance, skyRadiance, smoothstep, type RGB, type SkyParams, type Vec3 } from './skyMath'

/** Real spherical harmonic normalization constants (Ramamoorthi & Hanrahan 2001). */
const Y00 = 0.28209479177387814 // 1 / (2 * sqrt(pi))
const Y1 = 0.4886025119029199   // sqrt(3 / (4 * pi))
const Y2M = 1.0925484305920792  // sqrt(15 / (4 * pi))
const Y20 = 0.31539156525252005 // sqrt(5 / (16 * pi))
const Y22 = 0.5462742152960396  // sqrt(15 / (16 * pi))

/**
 * Cosine-lobe convolution factors A_l / pi (normalized so a uniform unit sphere integrates to 1,
 * matching Three.js HemisphereLight irradiance convention where hemi.color already includes pi).
 */
const A0_NORM = 1.0          // pi / pi
const A1_NORM = 2 / 3        // (2*pi/3) / pi
const A2_NORM = 1 / 4        // (pi/4) / pi

/**
 * 14-direction quadrature over the sphere aligned to the sun's horizontal azimuth frame
 * (u = sunward horizontal, v = side horizontal, y = up). Weights sum to 4*pi (full sphere).
 *
 * Upper hemisphere (9 samples, sum = 2*pi):
 *   - 1 zenith cap (elevation 90 deg)
 *   - 4 mid-sky ring (elevation ~33 deg, y = 0.55)
 *   - 4 horizon ring (elevation ~6 deg, y = 0.10)
 * Lower hemisphere (5 samples, sum = 2*pi):
 *   - 4 lower bounce ring (elevation -22 deg, y = -0.37)
 *   - 1 nadir cap (elevation -90 deg)
 */
interface QuadSample {
  /** Local sun-azimuth coordinates: (along sunXZ, up, along sideXZ). */
  readonly u: number
  readonly y: number
  readonly v: number
  /** Solid angle weight (sum across all 14 samples = 4*pi). */
  readonly w: number
  readonly upper: boolean
}

const FOUR_PI = 4 * Math.PI
const TWO_PI = 2 * Math.PI
const MID_Y = 0.55
const MID_R = Math.sqrt(1 - MID_Y * MID_Y)
const HOR_Y = 0.10
const HOR_R = Math.sqrt(1 - HOR_Y * HOR_Y)
const LOW_Y = -0.37
const LOW_R = Math.sqrt(1 - LOW_Y * LOW_Y)

// Solid-angle zone areas (2*pi * delta(sin(elev))):
// Zenith cap [0.78..1.0]: 0.22 * 2*pi
// Mid-sky band [0.30..0.78]: 0.48 * 2*pi (split across 4 azimuths)
// Horizon band [0.0..0.30]: 0.30 * 2*pi (split across 4 azimuths)
// Lower bounce band [-0.65..0.0]: 0.65 * 2*pi (split across 4 azimuths)
// Nadir cap [-1.0..-0.65]: 0.35 * 2*pi
const QUAD_SAMPLES: readonly QuadSample[] = [
  { u: 0, y: 1, v: 0, w: 0.22 * TWO_PI, upper: true },
  { u: MID_R, y: MID_Y, v: 0, w: 0.12 * TWO_PI, upper: true },
  { u: -MID_R, y: MID_Y, v: 0, w: 0.12 * TWO_PI, upper: true },
  { u: 0, y: MID_Y, v: MID_R, w: 0.12 * TWO_PI, upper: true },
  { u: 0, y: MID_Y, v: -MID_R, w: 0.12 * TWO_PI, upper: true },
  { u: HOR_R, y: HOR_Y, v: 0, w: 0.075 * TWO_PI, upper: true },
  { u: -HOR_R, y: HOR_Y, v: 0, w: 0.075 * TWO_PI, upper: true },
  { u: 0, y: HOR_Y, v: HOR_R, w: 0.075 * TWO_PI, upper: true },
  { u: 0, y: HOR_Y, v: -HOR_R, w: 0.075 * TWO_PI, upper: true },
  { u: LOW_R, y: LOW_Y, v: 0, w: 0.1625 * TWO_PI, upper: false },
  { u: -LOW_R, y: LOW_Y, v: 0, w: 0.1625 * TWO_PI, upper: false },
  { u: 0, y: LOW_Y, v: LOW_R, w: 0.1625 * TWO_PI, upper: false },
  { u: 0, y: LOW_Y, v: -LOW_R, w: 0.1625 * TWO_PI, upper: false },
  { u: 0, y: -1, v: 0, w: 0.35 * TWO_PI, upper: false },
]

export interface ShIrradianceInputs {
  /** Unit sun direction (world space: +Y up). */
  readonly sun: Readonly<Vec3>
  /** Preetham sky parameters for the current planet. */
  readonly skyParams: SkyParams
  /** Calibrated sky zenith/upper ambient colour from Environment.ts (linear, includes pi). */
  readonly hemiColor: Readonly<RGB>
  /** Calibrated ground bounce colour from Environment.ts (linear, includes pi). */
  readonly groundColor: Readonly<RGB>
  /** Direct sun colour (linear, includes intensity) for directional hillside bounce. */
  readonly sunColor: Readonly<RGB>
  /** Biome ground bounce albedo (linear RGB) for valley/hillside bounce. */
  readonly bounceAlbedo: Readonly<RGB>
  /** Cloud coverage 0..1: thick overcast softens azimuthal sky contrast. */
  readonly cloudCoverage: number
  /** Aurora directional glow strength (already scaled by AURORA_SKYLIGHT * auroraLit). */
  readonly auroraStrength: number
  /** Primary aurora colour (linear RGB). */
  readonly auroraColorA: Readonly<RGB>
  /** Secondary aurora colour (linear RGB). */
  readonly auroraColorB: Readonly<RGB>
  /** Aurora magnetic pole heading in radians (from auroraPoleHeading). */
  readonly auroraHeading: number
  /** Atmospheric visibility 0..1 (0 on airless Moon, 1 Earthlike). */
  readonly airVis: number
  /** Night factor 0..1 (0 day, 1 full night). */
  readonly night: number
  /** Global user strength from light.atmosphericGI (0..2). */
  readonly strength: number
  /** Valley wall bounce strength from light.valleyBounce (0..2). */
  readonly valleyBounceStrength: number
  /** Current light.bounce setting (0..2) so valley bounce respects it without double-counting. */
  readonly bounceSetting?: number
}

/**
 * Live directional L2 SH residual coefficients + valley bounce uniforms.
 * Updated once per frame by Environment.ts; read by terminatorNodes.ts via renderGroup uniforms.
 */
export interface ShIrradianceState {
  /** Active strength gate (0..2); 0 skips SH evaluation in shader. */
  active: number
  /** Strength of terrain bent-normal tilt (0..1.5). */
  bentStrength: number
  /** Analytical sunlit opposite-wall valley bounce irradiance colour (linear RGB, already includes pi & sun elevation). */
  readonly valleyBounce: RGB
  /** Unit horizontal sun direction (x, z) for valley opposite-wall bounce. */
  sunXzX: number
  sunXzZ: number
  /**
   * 7 directional L2 SH polynomial coefficients (linear RGB):
   *   c[0]: n.x
   *   c[1]: n.z
   *   c[2]: n.x * n.z
   *   c[3]: n.y * n.z
   *   c[4]: n.x * n.y
   *   c[5]: n.x^2 - n.z^2
   *   c[6]: n.y^2 - 1   (zero at zenith & nadir, peaks at horizon)
   */
  readonly c: readonly [RGB, RGB, RGB, RGB, RGB, RGB, RGB]
}

export function createShIrradianceState(): ShIrradianceState {
  return {
    active: 0,
    bentStrength: 0,
    valleyBounce: [0, 0, 0],
    sunXzX: 1,
    sunXzZ: 0,
    c: [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ],
  }
}

/** Singleton live state updated by Environment.ts and read by TerminatorSkyLightNode. */
export const shIrradianceLive: ShIrradianceState = createShIrradianceState()

/** Zero out all live directional SH terms (used on dispose or when light.atmosphericGI === 0). */
export function resetShIrradiance(state: ShIrradianceState = shIrradianceLive): void {
  state.active = 0
  state.bentStrength = 0
  state.valleyBounce[0] = state.valleyBounce[1] = state.valleyBounce[2] = 0
  for (let i = 0; i < 7; i++) {
    state.c[i][0] = 0
    state.c[i][1] = 0
    state.c[i][2] = 0
  }
}

// Reusable scratch buffers (zero per-frame heap allocation).
const _dir: Vec3 = [0, 1, 0]
const _rad: RGB = [0, 0, 0]
// Raw 9 SH coefficients: [0]=L00, [1]=L1,-1(y), [2]=L1,0(z), [3]=L1,1(x),
// [4]=L2,-2(xy), [5]=L2,-1(yz), [6]=L2,0(3y^2-1), [7]=L2,1(xz), [8]=L2,2(x^2-z^2)
const _shR = new Float64Array(9)
const _shG = new Float64Array(9)
const _shB = new Float64Array(9)
const _upperSamples: RGB[] = Array.from({ length: 9 }, () => [0, 0, 0])

/**
 * Integrate the current atmospheric sky, aurora curtain, and directional biome ground bounce into
 * zenith/nadir-anchored L2 SH directional residual coefficients (`state.c[0..6]`) plus analytical
 * sunlit valley bounce (`state.valleyBounce`).
 */
export function updateShIrradiance(inp: ShIrradianceInputs, state: ShIrradianceState = shIrradianceLive): ShIrradianceState {
  const strength = Number.isFinite(inp.strength) ? clamp(inp.strength, 0, 2) : 0
  if (strength <= 1e-4) {
    resetShIrradiance(state)
    return state
  }

  const sun = inp.sun
  let hx = sun[0], hz = sun[2]
  const hLen = Math.hypot(hx, hz)
  if (hLen > 1e-6) {
    hx /= hLen
    hz /= hLen
  } else {
    hx = 1
    hz = 0
  }
  const sx = -hz, sz = hx // horizontal vector perpendicular to sun azimuth
  state.sunXzX = hx
  state.sunXzZ = hz

  // Analytical sunlit opposite-wall valley bounce (daytime only, strictly 0 at night for #1156 safety).
  // Scales cleanly with light.bounce so valley bounce never double-counts or overrides light.bounce = 0.
  const vbStrength = Number.isFinite(inp.valleyBounceStrength) ? clamp(inp.valleyBounceStrength, 0, 2) : 0
  const bounceScale = inp.bounceSetting === undefined ? 1 : clamp(Number.isFinite(inp.bounceSetting) ? inp.bounceSetting : 1, 0, 1.5)
  const sunElev = smoothstep(0.0, 0.28, sun[1])
  if (sunElev > 1e-4 && vbStrength > 1e-4 && bounceScale > 1e-4) {
    // Irradiance bounced off a sunlit canyon wall of albedo rho: ~0.55 * rho * sunColor * elev.
    const gain = 0.55 * sunElev * vbStrength * bounceScale * Math.min(strength, 1.5)
    const r = inp.bounceAlbedo[0] * inp.sunColor[0] * gain
    const g = inp.bounceAlbedo[1] * inp.sunColor[1] * gain
    const b = inp.bounceAlbedo[2] * inp.sunColor[2] * gain
    state.valleyBounce[0] = Number.isFinite(r) ? clamp(r, 0, 8) : 0
    state.valleyBounce[1] = Number.isFinite(g) ? clamp(g, 0, 8) : 0
    state.valleyBounce[2] = Number.isFinite(b) ? clamp(b, 0, 8) : 0
  } else {
    state.valleyBounce[0] = state.valleyBounce[1] = state.valleyBounce[2] = 0
  }

  // Evaluate raw upper-hemisphere directional sky samples from skyMath.
  const air = clamp(Number.isFinite(inp.airVis) ? inp.airVis : 1, 0, 1)
  const cloudSoft = 1 - 0.65 * clamp(Number.isFinite(inp.cloudCoverage) ? inp.cloudCoverage : 0, 0, 1)
  const night = clamp(Number.isFinite(inp.night) ? inp.night : 0, 0, 1)
  const aurora = Math.max(0, Number.isFinite(inp.auroraStrength) ? inp.auroraStrength : 0)
  const safeHeading = Number.isFinite(inp.auroraHeading) ? inp.auroraHeading : 0
  const auroraX = Math.cos(safeHeading)
  const auroraZ = Math.sin(safeHeading)

  let upperSumR = 0, upperSumG = 0, upperSumB = 0
  let upperCosSum = 0

  for (let i = 0; i < 9; i++) {
    const q = QUAD_SAMPLES[i]
    const dx = q.u * hx + q.v * sx
    const dy = q.y
    const dz = q.u * hz + q.v * sz
    _dir[0] = dx; _dir[1] = dy; _dir[2] = dz

    if (air > 1e-3) {
      skyRadiance(_dir, sun as Vec3, inp.skyParams, _rad)
      // Cap extreme horizon glare so SH L2 never rings negative on opposite cliffs.
      const rLum = luminance(_rad)
      if (rLum > 12) {
        const sc = 12 / rLum
        _rad[0] *= sc; _rad[1] *= sc; _rad[2] *= sc
      }
      // On partially airless worlds, blend toward uniform zenith sky.
      if (air < 0.999) {
        _rad[0] = inp.hemiColor[0] * (1 - air) + _rad[0] * air
        _rad[1] = inp.hemiColor[1] * (1 - air) + _rad[1] * air
        _rad[2] = inp.hemiColor[2] * (1 - air) + _rad[2] * air
      }
    } else {
      _rad[0] = inp.hemiColor[0]
      _rad[1] = inp.hemiColor[1]
      _rad[2] = inp.hemiColor[2]
    }

    // Store raw sample and accumulate cosine-weighted zenith irradiance for exact calibration.
    const dst = _upperSamples[i]
    dst[0] = Number.isFinite(_rad[0]) ? Math.max(0, _rad[0]) : 0
    dst[1] = Number.isFinite(_rad[1]) ? Math.max(0, _rad[1]) : 0
    dst[2] = Number.isFinite(_rad[2]) ? Math.max(0, _rad[2]) : 0

    const cw = q.w * dy
    upperCosSum += cw
    upperSumR += dst[0] * cw
    upperSumG += dst[1] * cw
    upperSumB += dst[2] * cw
  }

  // Normalize upper-hemisphere samples so their zenith irradiance matches Environment's calibrated
  // hemiColor luminance, preserving exact exposure & #1156 night level calibration while keeping
  // true chromatic and directional ratios across azimuth & elevation.
  const invUpperCos = upperCosSum > 1e-6 ? 1 / upperCosSum : 1
  const rawZenR = upperSumR * invUpperCos
  const rawZenG = upperSumG * invUpperCos
  const rawZenB = upperSumB * invUpperCos
  const rawZenLum = 0.2126 * rawZenR + 0.7152 * rawZenG + 0.0722 * rawZenB
  const targetZenLum = 0.2126 * inp.hemiColor[0] + 0.7152 * inp.hemiColor[1] + 0.0722 * inp.hemiColor[2]
  // Soft per-channel calibration: keep raw chromaticity contrast (sunset warm vs indigo anti-solar)
  // while anchoring overall sky brightness to hemiColor.
  const lumScale = rawZenLum > 1e-6 ? clamp(targetZenLum / rawZenLum, 0, 20) : 0
  // Soft hue-preserving luminance knee on scaled sky samples: prevents the 1-deg direct solar
  // aureole (already cast by TerminatorSunLight) from dominating L2 SH and causing ringing, while
  // keeping the full golden-sunset vs cool-anti-solar chromaticity intact.
  const skySampleCeil = Math.max(targetZenLum * 5.0, 0.08)
  // Cloud softening + night damping of Preetham contrast (at night, starlight + aurora carry direction).
  const skyContrast = cloudSoft * (1 - 0.55 * night)

  _shR.fill(0)
  _shG.fill(0)
  _shB.fill(0)

  const addSample = (dx: number, dy: number, dz: number, w: number, r: number, g: number, b: number) => {
    const b0 = Y00 * w
    const b1 = Y1 * dy * w
    const b2 = Y1 * dz * w
    const b3 = Y1 * dx * w
    const b4 = Y2M * (dx * dy) * w
    const b5 = Y2M * (dy * dz) * w
    const b6 = Y20 * (3 * dy * dy - 1) * w
    const b7 = Y2M * (dx * dz) * w
    const b8 = Y22 * (dx * dx - dz * dz) * w

    _shR[0] += r * b0; _shG[0] += g * b0; _shB[0] += b * b0
    _shR[1] += r * b1; _shG[1] += g * b1; _shB[1] += b * b1
    _shR[2] += r * b2; _shG[2] += g * b2; _shB[2] += b * b2
    _shR[3] += r * b3; _shG[3] += g * b3; _shB[3] += b * b3
    _shR[4] += r * b4; _shG[4] += g * b4; _shB[4] += b * b4
    _shR[5] += r * b5; _shG[5] += g * b5; _shB[5] += b * b5
    _shR[6] += r * b6; _shG[6] += g * b6; _shB[6] += b * b6
    _shR[7] += r * b7; _shG[7] += g * b7; _shB[7] += b * b7
    _shR[8] += r * b8; _shG[8] += g * b8; _shB[8] += b * b8
  }

  for (let i = 0; i < 9; i++) {
    const q = QUAD_SAMPLES[i]
    const dx = q.u * hx + q.v * sx
    const dy = q.y
    const dz = q.u * hz + q.v * sz
    const raw = _upperSamples[i]
    let sr = raw[0] * lumScale
    let sg = raw[1] * lumScale
    let sb = raw[2] * lumScale
    const sLum = 0.2126 * sr + 0.7152 * sg + 0.0722 * sb
    if (sLum > 1e-6) {
      // Smooth Reinhard shoulder preserves exact RGB hue while excluding the direct sun disk spike.
      const compressed = (sLum * skySampleCeil) / (sLum + skySampleCeil)
      const k = compressed / sLum
      sr *= k; sg *= k; sb *= k
    }
    let r = inp.hemiColor[0] + (sr - inp.hemiColor[0]) * skyContrast
    let g = inp.hemiColor[1] + (sg - inp.hemiColor[1]) * skyContrast
    let b = inp.hemiColor[2] + (sb - inp.hemiColor[2]) * skyContrast

    // Directional aurora curtain lobe: concentrated toward the magnetic pole at mid-sky elevation.
    if (aurora > 1e-5) {
      const poleDot = clamp(dx * auroraX + dz * auroraZ, -1, 1)
      const curtain = Math.pow(0.5 + 0.5 * poleDot, 2.2) * (1 - 0.55 * dy)
      // Zero-mean directional tilt around the average curtain weight (~0.35) so zenith floor
      // stays anchored while pole-facing cliffs/snow/ice glow vividly with aurora colour.
      const dirGain = (curtain - 0.32) * aurora * 3.6
      const colorMix = clamp(dy * 1.4, 0, 1)
      const ar = inp.auroraColorA[0] + (inp.auroraColorB[0] - inp.auroraColorA[0]) * colorMix
      const ag = inp.auroraColorA[1] + (inp.auroraColorB[1] - inp.auroraColorA[1]) * colorMix
      const ab = inp.auroraColorA[2] + (inp.auroraColorB[2] - inp.auroraColorA[2]) * colorMix
      r += ar * dirGain
      g += ag * dirGain
      b += ab * dirGain
    }

    addSample(dx, dy, dz, q.w, Math.max(0, r), Math.max(0, g), Math.max(0, b))
  }

  // Lower hemisphere: energy-conserving directional redistribution of groundColor across azimuth.
  // groundColor ALREADY includes applyBounce (light.bounce), so we NEVER add a second copy of
  // bounceAlbedo * sunColor here: only tilt existing bounce energy slightly toward sunlit opposite
  // terrain (-sunXZ) when the sun is high enough to illuminate broad slopes, while keeping nadir
  // (0, -1, 0) anchored to groundColor and letting sunset/twilight sky chromaticity own low-sun
  // vertical faces (canyon wall bounce at low/mid sun is handled explicitly by valleyBounce).
  const highSunBounce = smoothstep(0.18, 0.55, sun[1])
  const bounceDirAmp = 0.28 * highSunBounce * cloudSoft
  for (let i = 9; i < 14; i++) {
    const q = QUAD_SAMPLES[i]
    const dx = q.u * hx + q.v * sx
    const dy = q.y
    const dz = q.u * hz + q.v * sz
    // Zero-mean azimuthal tilt: q.u > 0 toward sun, q.u < 0 opposite sun (sunlit hillsides facing back).
    const directional = 1 - bounceDirAmp * q.u
    const r = Math.max(0, inp.groundColor[0] * directional)
    const g = Math.max(0, inp.groundColor[1] * directional)
    const b = Math.max(0, inp.groundColor[2] * directional)
    addSample(dx, dy, dz, q.w, r, g, b)
  }

  // Convert projected SH radiance coefficients L_lm into pre-convolved polynomial irradiance
  // coefficients over the basis {nx, nz, nx*nz, ny*nz, nx*ny, nx^2 - nz^2, ny^2 - 1}.
  //
  // Normalization: a constant radiance C integrates over 4*pi to L00 = C * sqrt(4*pi) = C / Y00.
  // Multiplying by Y_lm * A_l_norm / (4*pi / pi?) -> Let's verify exact factor:
  //   E(n) = (1/pi) * sum_{l,m} A_l * L_lm * Y_lm(n)
  //   For constant L = 1: L00 = Y00 * 4*pi. Then (1/pi) * A_0 * L00 * Y00 = (1/pi) * pi * (Y00 * 4*pi) * Y00
  //   = 4*pi * (1 / (4*pi)) = 1.0! Exact!
  // Therefore multiplying each L_lm by (A_l_norm * basisConst_lm) gives exact irradiance in Three's scale!
  //
  // Check the (3*y^2 - 1) term:
  //   k6 * (3*y^2 - 1) = 3*k6 * (y^2 - 1) + 2*k6.
  //   The constant +2*k6 is absorbed into the DC anchor so delta(0, +/-1, 0) === 0 identically,
  //   leaving c[6] = 3 * k6 multiplying (y^2 - 1)!
  const scale = strength * 0.95
  // Keep horizontal contrast cleanly bounded against ringing.
  const k1 = A1_NORM * Y1 * scale
  const k2m = A2_NORM * Y2M * scale
  const k20 = A2_NORM * Y20 * 3 * scale
  const k22 = A2_NORM * Y22 * scale

  // Hue-preserving vector clamp relative to total ambient energy: never clip RGB channels
  // independently (which desaturates golden sunset lobes toward white), while keeping directional
  // contrast cleanly bounded against ringing or over-brightening vertical cliffs.
  const maxAmbient = Math.max(
    0.05,
    inp.hemiColor[0], inp.hemiColor[1], inp.hemiColor[2],
    inp.groundColor[0], inp.groundColor[1], inp.groundColor[2],
  )
  const cap = maxAmbient * 0.95 * Math.min(strength, 1.5)
  const writeBand = (dst: RGB, rIn: number, gIn: number, bIn: number) => {
    const r = Number.isFinite(rIn) ? rIn : 0
    const g = Number.isFinite(gIn) ? gIn : 0
    const b = Number.isFinite(bIn) ? bIn : 0
    const mag = Math.max(Math.abs(r), Math.abs(g), Math.abs(b))
    const s = mag > cap ? cap / mag : 1
    dst[0] = r * s
    dst[1] = g * s
    dst[2] = b * s
  }

  // c[0]: n.x (L1,1 -> index 3)
  writeBand(state.c[0], _shR[3] * k1, _shG[3] * k1, _shB[3] * k1)
  // c[1]: n.z (L1,0 -> index 2)
  writeBand(state.c[1], _shR[2] * k1, _shG[2] * k1, _shB[2] * k1)
  // c[2]: n.x * n.z (L2,1 -> index 7)
  writeBand(state.c[2], _shR[7] * k2m, _shG[7] * k2m, _shB[7] * k2m)
  // c[3]: n.y * n.z (L2,-1 -> index 5)
  writeBand(state.c[3], _shR[5] * k2m, _shG[5] * k2m, _shB[5] * k2m)
  // c[4]: n.x * n.y (L2,-2 -> index 4)
  writeBand(state.c[4], _shR[4] * k2m, _shG[4] * k2m, _shB[4] * k2m)
  // c[5]: n.x^2 - n.z^2 (L2,2 -> index 8)
  writeBand(state.c[5], _shR[8] * k22, _shG[8] * k22, _shB[8] * k22)
  // c[6]: n.y^2 - 1 (L2,0 -> index 6; vanishes at zenith & nadir, peaks at horizon)
  writeBand(state.c[6], _shR[6] * k20, _shG[6] * k20, _shB[6] * k20)

  state.active = strength
  state.bentStrength = clamp(0.75 * strength, 0, 1.25)
  return state
}

/**
 * Pure CPU mirror of the GPU shader evaluation in TerminatorSkyLightNode.
 * Evaluates total diffuse sky+ground irradiance for unit world normal (nx, ny, nz).
 */
export function evaluateShIrradiance(
  state: Readonly<ShIrradianceState>,
  hemiColor: Readonly<RGB>,
  groundColor: Readonly<RGB>,
  nx: number,
  ny: number,
  nz: number,
  out: RGB = [0, 0, 0],
  landSkyShare = 1,
): RGB {
  const w = 0.5 * ny + 0.5
  const skyR = hemiColor[0] * landSkyShare
  const skyG = hemiColor[1] * landSkyShare
  const skyB = hemiColor[2] * landSkyShare
  let r = groundColor[0] + (skyR - groundColor[0]) * w
  let g = groundColor[1] + (skyG - groundColor[1]) * w
  let b = groundColor[2] + (skyB - groundColor[2]) * w
  if (state.active > 1e-4) {
    const c = state.c
    const nxz = nx * nz
    const nyz = ny * nz
    const nxy = nx * ny
    const x2mz2 = nx * nx - nz * nz
    const y2m1 = ny * ny - 1
    // Scale directional residual gently with mountain skylight shadow in the upper hemisphere.
    const dirMask = 0.55 + (landSkyShare - 0.55) * clamp(w, 0, 1)
    const dr = (c[0][0] * nx + c[1][0] * nz + c[2][0] * nxz + c[3][0] * nyz + c[4][0] * nxy + c[5][0] * x2mz2 + c[6][0] * y2m1) * dirMask
    const dg = (c[0][1] * nx + c[1][1] * nz + c[2][1] * nxz + c[3][1] * nyz + c[4][1] * nxy + c[5][1] * x2mz2 + c[6][1] * y2m1) * dirMask
    const db = (c[0][2] * nx + c[1][2] * nz + c[2][2] * nxz + c[3][2] * nyz + c[4][2] * nxy + c[5][2] * x2mz2 + c[6][2] * y2m1) * dirMask
    r = Math.max(0, r + dr)
    g = Math.max(0, g + dg)
    b = Math.max(0, b + db)
  }
  out[0] = r
  out[1] = g
  out[2] = b
  return out
}

/** Suppress unused constant lint while keeping A0_NORM documented with A1_NORM / A2_NORM. */
export const SH_CONVOLUTION_NORM = { a0: A0_NORM, a1: A1_NORM, a2: A2_NORM, fourPi: FOUR_PI } as const
