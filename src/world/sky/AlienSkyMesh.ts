/**
 * Preetham sky with clouds, adapted from three/examples/jsm/objects/SkyMesh.js (r187, MIT).
 *
 * Changes from the original:
 *  - Rayleigh scattering is a per channel colour instead of Earth's fixed wavelengths, so a
 *    sky can be butterscotch with a blue sunset, green or violet.
 *  - The per sky terms (betaR, betaM, sun intensity) are computed once per frame on the CPU
 *    by skyMath.ts and arrive as uniforms. The vertex stage used to compute them per vertex;
 *    moving them out means the CPU lighting and the GPU sky share one implementation.
 *  - The original's "sunfade" term divided a unit sun vector by 450000 and so did nothing;
 *    it is dropped.
 *  - A moonlit night (sky tint, moon disc opposite the sun, hashed stars) and a twilight
 *    glow, because Preetham's sky goes black two degrees after sunset.
 *  - The ratio betaTheta / beta is guarded so zeroing every channel cannot produce NaN.
 *  - With sky.planetaryAtmo on, the scattering is the planet's own shell of air instead
 *    (planetaryAtmo.ts, atmoNodes.ts): a sky from the ground, a glowing rim round a small
 *    planet from high up, with space above it. Off, every value below is Preetham's as before.
 */
import { SHAFT_REACH, underwaterShafts } from '../water/shafts'
import { mediumHere } from '../water/drawnSurface'
import { scatteredWater } from '../water/underwater'
import { BackSide, BoxGeometry, Mesh, NodeMaterial, Vector2, Vector3, Vector4, type Camera } from 'three/webgpu'
import { DataTexture, LinearFilter, RepeatWrapping, SRGBColorSpace } from 'three/webgpu'
import { texture } from 'three/tsl'
import type { Terrain } from '../Terrain'
import { MAX_CELESTIAL_BODIES } from './ephemeris'
import {
  Fn, If, abs, acos, add, cameraPosition, clamp, cos, cross, dFdx, dFdy, dot, exp, float, floor, fract, inverseSqrt, length, max, min, mix,
  modelViewProjection, mul, normalize, positionWorld, pow, renderGroup, select, sin, smoothstep, sqrt, sub, time, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import { RAY_DARK, burstSwing, createBurstUniforms } from '../../fx/post/sunburst'
import { SKY_HAZE_TOP, hazeDirectionalColour, hazeTinted, skyHazeAmount, skyHazeDepth } from '../weather/haze'
import { skyAuroraConfluence } from '../../../shared/previewParams'
import { COMET_CYCLE_SECONDS, auroraFrequency, cometFrequency, cometStrength } from '../weather/params'
import { auroraLight, createAuroraUniforms } from './aurora'
import { ATMO_DEEP_COLUMN, ATMO_DEEP_GAIN, ATMO_DEEP_PALE, ATMO_DUSK_COLUMN, ATMO_DUSK_WARMTH, ATMO_POWER } from './planetaryAtmo'
import { atmoMarchNode, atmoOn, atmoU, cloudShellNode } from './atmoNodes'
import { drawnSunHeight, terminatorOn, terminatorU } from './terminatorNodes'
import { createIonoUniforms, ionoAuroraNode } from './ionoNodes'
import { CUTOFF_ANGLE, STEEPNESS, SUN_E_MAX, BETA_EPSILON, GLOW_CAP_COS, GLOW_SHARE_FROM, GLOW_SHARE_TO, GLOW_DESAT, GLOW_KNEE, GLOW_POWER, MIE_ZENITH_LENGTH, SAT_LEAN, SUN_DESAT, RAYLEIGH_ZENITH_LENGTH, SKY_FLOOR, SKY_SCALE } from './skyMath'

type N = any // TSL node; the published types are too strict for shader code written like this

// Gradient noise with a sinless hash, as in SkyMesh. Plain functions inline the code.
const gradient = (i: N): N => {
  const p = fract(i.xyx.mul(vec3(0.1031, 0.103, 0.0973))).toVar() as N
  p.addAssign(dot(p, p.yzx.add(33.33)))
  return fract(p.xx.add(p.yz).mul(p.zy)).mul(2.0).sub(1.0)
}
const noise = (p: N): N => {
  const i = floor(p) as N
  const f = fract(p) as N
  const u = f.mul(f).mul(f).mul(f.mul(f.mul(6.0).sub(15.0)).add(10.0)) as N
  const a = dot(gradient(i), f)
  const b = dot(gradient(i.add(vec2(1.0, 0.0))), f.sub(vec2(1.0, 0.0)))
  const cc = dot(gradient(i.add(vec2(0.0, 1.0))), f.sub(vec2(0.0, 1.0)))
  const d = dot(gradient(i.add(vec2(1.0, 1.0))), f.sub(vec2(1.0, 1.0)))
  return mix(mix(a, b, u.x), mix(cc, d, u.x), u.y).mul(1.6)
}
// Per octave drift makes clouds billow instead of scrolling as a rigid stamp.
const fbm = (position: N, drift: N): N => {
  let p: N = vec2(position)
  let result: N = noise(p)
  p = p.mul(2.0).add(drift)
  result = result.add(noise(p).mul(0.5))
  p = p.mul(2.0).add(drift)
  result = result.add(noise(p).mul(0.25))
  p = p.mul(2.0).add(drift)
  result = result.add(noise(p).mul(0.125))
  return result
}

const hash3 = (q: N): N => {
  const p = fract(q.mul(vec3(0.1031, 0.103, 0.0973))).toVar() as N
  p.addAssign(dot(p, p.yxz.add(33.33)))
  return fract(p.xxy.add(p.yxx).mul(p.zyx))
}


/** The sky's cloud layer settings, as nodes. AlienSkyMesh passes its uniforms. */
export interface SkyCloudInputs { coverage: N; density: N; scale: N; elevation: N; speed: N; offset: N }
/**
 * The sky's cloud layer toward a unit world direction: its noise, the coverage threshold,
 * the soft mask and its opacity. One definition for the sky shader that draws the clouds and
 * the sun shaft mask that lets them block the sun (src/fx/post/PostChain.ts), so beams fall
 * through the gaps the player sees. Opacity is 0 below the horizon and with no cover.
 * `shell` is the layer's place on the planet's shell of air, for a caller that has it already.
 */
export function skyCloudField(direction: N, c: SkyCloudInputs, shell: { dir: N; fade: N } = cloudShellNode(direction)): { noise: N; threshold: N; mask: N; fade: N; opacity: N } {
  const elevation = mix(1.0, 0.1, c.elevation)
  // On the planet's shell of air the layer is a sphere round the planet (atmoNodes.cloudShellNode).
  const toward = select(atmoOn, shell.dir, direction) as N
  const cloudUV = toward.xz.mul(float(1.0).div(max(toward.y, 1e-4).mul(elevation))).mul(c.scale).add(c.offset).toVar() as N
  const fade = select(atmoOn, shell.fade, smoothstep(0.0, add(0.03, mul(0.06, c.elevation)), direction.y)).toVar() as N
  const cloudNoise = float(0.0).toVar() as N
  const threshold = float(1.0).toVar() as N
  const mask = float(0.0).toVar() as N
  const opacity = float(0.0).toVar() as N
  // Evaluate coarse 1-octave region first; skip 4-octave FBM and Beer-Lambert exp on clear patches
  // where threshold == 1.0 (depth = max(0, cloudNoise - 1) == 0) or below the horizon.
  If(c.coverage.greaterThan(0.0).and(fade.greaterThan(0.001)), () => {
    const region = noise(cloudUV.mul(300.0)).mul(0.37).add(0.5)
    const cov = clamp(c.coverage.add(region.sub(0.5).mul(0.6)), 0.0, 1.0)
    If(cov.greaterThan(0.001), () => {
      const evolve = time.mul(c.speed).mul(300.0)
      cloudNoise.assign(fbm(cloudUV.mul(1000.0), evolve).mul(0.7).add(0.5).clamp(0.0, 1.0))
      threshold.assign(sub(1.0, cov))
      mask.assign(smoothstep(threshold, threshold.add(0.3), cloudNoise).mul(fade))
      const depth = max(0.0, cloudNoise.sub(threshold))
      opacity.assign(sub(1.0, exp(depth.mul(c.density).mul(-12.0))).mul(fade))
    })
  })
  return { noise: cloudNoise, threshold, mask, fade, opacity }
}

/** The sky's scattering terms, as nodes. AlienSkyMesh passes its uniforms. */
export interface SkyScatterInputs { sunDirection: N; betaR: N; betaM: N; sunE: N; mieDirectionalG: N; glowTint: N }

/**
 * Preetham single scattering toward a unit world direction with the low-sun grade
 * (skyMath.skyRadianceBase), and `glow`: the part of it the Mie forward lobe adds within
 * GLOW_CAP_DEG of a low sun, the light a cloud or ridge between the eye and the sun would
 * cut. It is the graded sky minus the same sky with the Mie phase held at its value at the
 * cap angle, so it is 0 beyond the cap and fades to 0 as the sun climbs (lowSunGrade).
 * skyMath.forwardGlow is the CPU copy. One definition for the sky shader and for the sun
 * shafts (src/fx/post/PostChain.ts), which draw their streaks as a share of that glow.
 * `forward(share)` is the same glow scaled by any share (a node): the rays pass
 * skyMath.rayGlowShare, which keeps some of it with the sun high.
 */
export function skyScatter(direction: N, s: SkyScatterInputs, withGlow = true): { graded: N; glow: N; forward: (share: N) => N; Fex: N; L0: N; cosTheta: N; grade: N; c: N } {
  const RAD_TO_DEG = float(180.0 / Math.PI)
  const THREE_OVER_SIXTEENPI = float(0.05968310365946075)
  const ONE_OVER_FOURPI = float(0.07957747154594767)
  const sunDir = s.sunDirection as N, vBetaR = s.betaR as N, vBetaM = s.betaM as N, vSunE = s.sunE as N, g = s.mieDirectionalG as N

  // Optical length; the cutoff at 90 degrees avoids the formula's singularity.
  const cosZenith = max(0.0, direction.y) as N
  const zenithAngle = acos(cosZenith) as N
  const inverse = float(1.0).div(cosZenith.add(float(0.15).mul(pow(float(93.885).sub(zenithAngle.mul(RAD_TO_DEG)), -1.253))))
  const sR = float(RAYLEIGH_ZENITH_LENGTH).mul(inverse)
  const sM = float(MIE_ZENITH_LENGTH).mul(inverse)
  const Fex = exp(mul(vBetaR, sR).add(mul(vBetaM, sM)).negate()).toVar() as N

  const cosTheta = dot(direction, sunDir).toVar() as N
  const c = cosTheta.mul(0.5).add(0.5)
  const rPhase = THREE_OVER_SIXTEENPI.mul(float(1.0).add(c.mul(c)))
  const betaRTheta = vBetaR.mul(rPhase)
  const g2 = g.mul(g)
  const mie = (cosT: N) => {
    const denom = max(1e-6, float(1.0).sub(float(2.0).mul(g).mul(cosT)).add(g2))
    const invSqrtD = inverseSqrt(denom)
    return ONE_OVER_FOURPI.mul(float(1.0).sub(g2)).mul(invSqrtD.mul(invSqrtD).mul(invSqrtD))
  }
  const invBeta = vec3(1.0).div(max(add(vBetaR, vBetaM), vec3(BETA_EPSILON)))
  const h1 = sub(1.0, sunDir.y)
  const h2 = h1.mul(h1)
  const horizon = clamp(h2.mul(h2).mul(h1), 0.0, 1.0)
  const L0 = vec3(0.1).mul(Fex)
  const grade = float(1.0).sub(smoothstep(0.02, 0.45, sunDir.y))
  const sky = (mPhase: N): N => {
    const ratio = add(betaRTheta, vBetaM.mul(mPhase)).mul(invBeta) as N
    const sr = vSunE.mul(ratio)
    const term1 = max(sr.mul(sub(1.0, Fex)), vec3(0.0))
    const term2 = max(sr.mul(Fex), vec3(0.0))
    const Lin = term1.mul(sqrt(term1)).mul(mix(vec3(1.0), sqrt(term2), horizon))
    return lowSunGraded(add(Lin, L0).mul(SKY_SCALE).add(vec3(...SKY_FLOOR)) as N, grade, s.glowTint as N)
  }
  const graded = sky(mie(cosTheta)).toVar() as N
  // Only near the sun, and only where the share is above 0: elsewhere the capped sky is the sky.
  const forward = (share: N): N => {
    const out = vec3(0.0).toVar() as N
    If(cosTheta.greaterThan(GLOW_CAP_COS).and(share.greaterThan(0.0)), () => {
      out.assign(max(graded.sub(sky(mie(float(GLOW_CAP_COS)))), vec3(0.0)).mul(share))
    })
    return out
  }
  // The low sun's share is 0 exactly where the grade is (sun up 27 degrees or set).
  const glow = withGlow ? forward(lowSunGlow(sunDir.y)) : vec3(0.0)
  return { graded, glow, forward, Fex, L0, cosTheta, grade, c }
}

/** The low sun grade, as skyMath.gradeGlow: a shoulder on the glow and a warm lean. */
function lowSunGraded(base: N, grade: N, glowTint: N): N {
  const compute = Fn(([b, g, tint]: [N, N, N]) => {
    const out = vec3(b).toVar()
    // When sunDir.y >= 0.45 (midday), grade == 0 and lowSunGraded is the exact identity function.
    If(g.greaterThan(0.001), () => {
      const lum = max(dot(b, vec3(0.2126, 0.7152, 0.0722)), 1e-9) as N
      const lumRatio = lum.mul(1 / GLOW_KNEE)
      const above = max(lumRatio, 1.0)
      const gradedLum = float(GLOW_KNEE).mul(min(lumRatio, 1.0)).mul(pow(above, float(1.0).sub(g.mul(1.0 - GLOW_POWER))))
      const hi = max(b.x, max(b.y, b.z)), lo = min(b.x, min(b.y, b.z))
      const invHi = float(1.0).div(max(hi, 1e-9))
      const sat = hi.sub(lo).mul(invHi)
      // skyMath.coolness: only cold hues (green or blue over red) take the saturation lean.
      const cool = smoothstep(0.0, 0.25, max(b.y, b.z).sub(b.x).mul(invHi))
      const lean = min(g.mul(1.5), 1.0).mul(max(float(GLOW_DESAT).mul(smoothstep(GLOW_KNEE, 6 * GLOW_KNEE, lum)), smoothstep(0.15, 0.6, sat).mul(SAT_LEAN).mul(cool)))
      out.assign(mix(b.mul(float(1.0).div(lum)), tint, lean).mul(gradedLum))
    })
    return out
  })
  return compute(base, grade, glowTint)
}

/**
 * The light the sun rays move toward a direction: the forward glow round the sun at `share`,
 * plus `fill` of the sky's own light at the same share. The glow ends 45 degrees from the sun;
 * the fill lets rays reach a frame edge with the sun well off to the side. Never more than the
 * sky holds there, so a dark streak cannot take a channel below zero.
 */
export function rayLight(scatter: { graded: N; forward: (share: N) => N }, share: N, fill: N): N {
  return min(scatter.forward(share).add(scatter.graded.mul(fill).mul(share)), scatter.graded)
}

/** skyMath.lowSunGlowShare as a node. */
const lowSunGlow = (y: N): N => float(1.0).sub(smoothstep(GLOW_SHARE_FROM, GLOW_SHARE_TO, y)).mul(smoothstep(-0.03, 0.02, y))

/** Star grid cells per unit of view direction (about 0.26 degrees a cell). */
const STAR_CELLS = 220
/** How far a star sits off its cell's centre, as a share of the cell. */
const STAR_JITTER = 0.3
/** A star's own radius in cells: its size where a pixel is small enough to show it. */
const STAR_RADIUS = 0.12
/** The largest disc drawn, in cells: with STAR_JITTER 0.3 a star sits at least 0.35 from its cell's edge. */
const STAR_MAX_RADIUS = 0.34
/** Twinkle speeds, radians a second, slowest to fastest star: a swell every 3 to 10 seconds. */
const STAR_TWINKLE_RATE = [0.6, 2.0] as const

export class AlienSkyMesh extends Mesh {
  /** Unit vector toward the sun. */
  readonly sunDirection = uniform(new Vector3(0, 1, 0))
  readonly celestialEnabled = uniform(0)
  readonly moonDirection = uniform(new Vector3(0, 1, 0))
  readonly moonStrength = uniform(1)
  readonly bodies = Array.from({ length: MAX_CELESTIAL_BODIES }, () => ({
    disk: uniform(new Vector4(0, 1, 0, 0)), color: uniform(new Vector4(0, 0, 0, 0)), light: uniform(new Vector3()),
  }))
  /** Rayleigh extinction per metre per channel, from skyMath.betaR. */
  readonly betaR = uniform(new Vector3(5.8e-6, 13.5e-6, 30.2e-6))
  /** Mie extinction per metre per channel, from skyMath.betaM. */
  readonly betaM = uniform(new Vector3(0, 0, 0))
  /** Preetham sun intensity, from skyMath.sunE. */
  readonly sunE = uniform(0)
  readonly mieDirectionalG = uniform(0.8)
  /** What the low sun's glow leans toward, luminance 1 (skyMath.glowTint). */
  readonly glowTint = uniform(new Vector3(1.229, 0.958, 0.737))
  readonly showSunDisc = uniform(1)
  /** Night sky radiance (already scaled by night amount). */
  readonly nightColor = uniform(new Vector3(0, 0, 0))
  /** Twilight glow colour (already scaled by twilight amount), see skyMath.twilightShape. */
  readonly twilightColor = uniform(new Vector3(0, 0, 0))
  /** Star and moon brightness (already scaled by night amount). */
  readonly starBrightness = uniform(0)
  readonly starFieldGain = uniform(0)
  readonly starCellRadius = uniform(STAR_RADIUS)
  /** How far a star's light dips as it twinkles, 0 steady to 1 (sky.starTwinkle). */
  readonly starTwinkle = uniform(0.25)
  /** The smallest a star is drawn across, in pixels (sky.starSize); its light is spread, not added. */
  readonly starSize = uniform(1.8)
  /** Night polar aurora curtain strength (sky.aurora). */
  readonly auroraStrength = uniform(0)
  /** Negative selects the shipped dome animation clock. */
  readonly curtainClock = uniform(-1)
  /** Weather-controlled rare aurora probability (weather.auroraFrequency). */
  readonly auroraFrequency = uniform(auroraFrequency.value).setGroup(renderGroup).onRenderUpdate(() => skyAuroraConfluence.value > 0 ? 1 : auroraFrequency.value)
  /** Lower horizon aurora ribbon tint. */
  readonly auroraColorA = uniform(new Vector3(0.12, 0.98, 0.56))
  /** Upper altitude aurora crest tint. */
  readonly auroraColorB = uniform(new Vector3(0.42, 0.24, 0.96))
  /** The three quiet treatments (sky.auroraStyle 1 to 3, aurora.ts). style 0 draws the curtains below. */
  readonly aurora = createAuroraUniforms()
  /** The aurora in the ionosphere's shell (sky.ionosphereAurora, ionoNodes.ts). With its steps above 0 it is drawn in place of the two above. */
  readonly iono = createIonoUniforms()
  /** Periodic night shooting-star intensity (sky.meteors). */
  readonly meteorStrength = uniform(0)
  /** Weather-controlled rare comet probability (weather.cometFrequency). */
  readonly cometFrequency = uniform(cometFrequency.value).setGroup(renderGroup).onRenderUpdate(() => cometFrequency.value)
  /** Comet coma and ion-tail brightness (weather.cometStrength). */
  readonly cometStrength = uniform(cometStrength.value).setGroup(renderGroup).onRenderUpdate(() => cometStrength.value)
  readonly cloudScale = uniform(0.0002)
  readonly cloudSpeed = uniform(0.00002)
  /** Cloud pattern offset, advanced each frame downwind by src/world/weather/clouds.ts. */
  readonly cloudOffset = uniform(new Vector2(0, 0))
  readonly cloudCoverage = uniform(0.4)
  readonly cloudDensity = uniform(0.4)
  readonly cloudElevation = uniform(0.5)
  readonly cloudNightGlow = uniform(1)
  /** Camera fallback only. Reflection captures temporarily enable this layer. */
  cloudLayerVisible = true
  private readonly cloudVisibility = uniform(1).setGroup(renderGroup).onRenderUpdate(() => this.cloudLayerVisible ? 1 : 0)


  /**
   * The cheap sun rays: the burst (src/fx/post/sunburst.ts) over open sky, drawn here where the
   * post chain does not draw its own (it writes these each frame). 0 strength draws nothing.
   * Ridges, vehicles and the sky's clouds cut them because they are drawn over the sky; there
   * are no beams in front of terrain. Only for `raysCamera`, so reflections stay still.
   */
  readonly rays = { burst: createBurstUniforms(), strength: uniform(0), share: uniform(0), fill: uniform(0) }
  /**
   * The haze band at the horizon (src/world/weather/haze.ts): the haze a sky ray crosses over
   * the curved planet, in the same colour the land's haze takes. Environment writes these
   * each frame. strength 0 draws the sky as it was.
   */
  readonly haze = {
    strength: uniform(0), density: uniform(0), height: uniform(40), aerialDensity: uniform(0), aerialHeight: uniform(1600),
    camDensity: uniform(0), camAerialDensity: uniform(0),
    curvedK: uniform(0), aerialCurvedK: uniform(0),
    uniformDensity: uniform(0),
    camAbove: uniform(2), invR: uniform(0),
    mid: uniform(new Vector3()), toward: uniform(new Vector3()), side: uniform(new Vector3()), away: uniform(new Vector3()),
    towardDelta: uniform(new Vector3()), awayDelta: uniform(new Vector3()),
    sunXZ: uniform(new Vector2(1, 0)), lobe: uniform(4), tint: uniform(new Vector3(1, 1, 1)), tintNorm: uniform(new Vector3(1, 1, 1)), tintAmount: uniform(0),
  }
  raysCamera: Camera | null = null
  private readonly raysOn = uniform(0).setGroup(renderGroup).onRenderUpdate(frame =>
    frame.camera === this.raysCamera ? 1 : 0)

  /** Camera-only water attenuation. The shared PMREM proxy uses other cameras. */
  underwaterCamera: Camera | null = null
  readonly underwaterShaftState = uniform(new Vector2()).setGroup(renderGroup).onRenderUpdate((): Vector2 => this.underwaterShaftState.value)
  underwaterExtinction = 0.06
  private readonly waterLoss = uniform(0.06).setGroup(renderGroup).onRenderUpdate(() => this.underwaterExtinction)
  underwaterAmount = 0
  private readonly underwaterColor = new Vector3(.018, .16, .21)
  readonly underwaterTint = uniform(this.underwaterColor).setGroup(renderGroup).onRenderUpdate(() => this.underwaterColor)
  private readonly underwaterMix = uniform(0).setGroup(renderGroup).onRenderUpdate(frame =>
    frame.camera === this.underwaterCamera ? this.underwaterAmount : 0)

  readonly orbitMap = new DataTexture(new Uint8Array(64 * 64 * 4), 64, 64)
  private readonly orbitTile = uniform(new Vector3())
  private mapKey?: string

  updateOrbitMap(terrain: Terrain, x: number, z: number): void {
    this.orbitTile.value.set(x, z, terrain.size)
    const key = terrain.mapColourKey?.()
    if (!terrain.mapColourAt || key === this.mapKey) return
    this.mapKey = key
    const { width, height } = this.orbitMap.image
    const data = this.orbitMap.image.data!
    for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
      const color = terrain.mapColourAt(((i + 0.5) / width - 0.5) * terrain.size, ((j + 0.5) / height - 0.5) * terrain.size)
      const offset = 4 * (j * width + i)
      data[offset] = color >> 16
      data[offset + 1] = color >> 8
      data[offset + 2] = color
      data[offset + 3] = 255
    }
    this.orbitMap.needsUpdate = true
  }

  constructor() {
    const material = new NodeMaterial()
    super(new BoxGeometry(1, 1, 1), material)

    this.orbitMap.colorSpace = SRGBColorSpace
    this.orbitMap.wrapS = this.orbitMap.wrapT = RepeatWrapping
    this.orbitMap.magFilter = this.orbitMap.minFilter = LinearFilter
    const orbitTexture = texture(this.orbitMap)
    const sunDir = this.sunDirection as N
    const vSunE = this.sunE as N

    const vertexNode = Fn(() => {
      const position = modelViewProjection as N
      position.z.assign(position.w) // pin to the far plane
      return position
    })()

    // Hoist uniform-only comet and meteor trajectory kinematics from ~1M sky fragments to the
    // 24 skybox vertices (all inputs depend solely on time, sunDir, and uniform frequencies).
    const cometFreqV = clamp(this.cometFrequency as N, 0.0, 1.0)
    const cometStrV = this.cometStrength as N
    const starsV = this.starBrightness as N
    const meteorStrV = this.meteorStrength as N
    const buildCometVertex = (part: 'head' | 'tail') => Fn(() => {
      const out = vec4(0.0, 1.0, 0.0, 0.0).toVar() as N
      If(starsV.greaterThan(0.0).and(cometFreqV.greaterThan(0.0)).and(cometStrV.greaterThan(0.0)), () => {
        const cCycle = time.mul(1 / COMET_CYCLE_SECONDS)
        const cSlot = floor(cCycle)
        const cU = fract(cCycle)
        const cHash = fract(sin(cSlot.mul(137.3).add(2.41)).mul(43758.5453))
        const cForce = smoothstep(0.96, 1.0, cometFreqV)
        const cTrigger = max(float(1.0).sub(smoothstep(cometFreqV.sub(0.01), cometFreqV.add(0.01), cHash)), cForce)
          .mul(smoothstep(0.0, 0.015, cometFreqV))
        const cSlotEnv = smoothstep(0.0, 0.14, cU).mul(float(1.0).sub(smoothstep(0.84, 1.0, cU)))
        const cGate = cTrigger.mul(max(cSlotEnv, cForce))
        If(cGate.greaterThan(0.001), () => {
          const cH = hash3(vec3(cSlot.add(31.0), float(5.3), float(17.9)))
          const cProgress = mix(cU, fract(cU.add(0.35)), cForce)
          const cAz = cH.y.mul(6.2831853)
          const cEl = mix(0.28, 0.72, cH.z)
          const baseDir = normalize(vec3(cos(cAz), cEl, sin(cAz)))
          const cSide = normalize(cross(vec3(0.0, 1.0, 0.0), baseDir))
          const cUp = normalize(cross(baseDir, cSide))
          const driftAng = mix(-0.7, 0.7, fract(cH.y.mul(7.13).add(cH.z)))
          const driftTan = normalize(cSide.mul(cos(driftAng)).add(cUp.mul(sin(driftAng))))
          const headDir = normalize(baseDir.add(driftTan.mul(cProgress.sub(0.5).mul(0.22))))
          if (part === 'head') {
            out.assign(vec4(headDir, cGate))
          } else {
            const antiSun = normalize(sunDir.negate().mul(0.75).sub(driftTan.mul(0.25)).add(vec3(0.0013, 0.0021, 0.0017)))
            const tailAxis = normalize(antiSun.sub(headDir.mul(dot(antiSun, headDir))).add(vec3(0.0007, 0.0011, 0.0009)))
            const tailLen = mix(0.14, 0.24, fract(cH.z.mul(5.7)))
            out.assign(vec4(tailAxis, tailLen))
          }
        })
      })
      return out
    })()
    const vCometHead = buildCometVertex('head').toVarying('vCometHead') as N
    const vCometTail = buildCometVertex('tail').toVarying('vCometTail') as N

    const buildMeteorVertex = (lane: number, part: 'head' | 'tan' | 'pack') => Fn(() => {
      const out = vec4(0.0, 1.0, 0.0, 0.0).toVar() as N
      If(meteorStrV.greaterThan(0.0), () => {
        const period = float(lane === 0 ? 7.2 : 10.3)
        const cycle = time.add(float(lane * 3.15)).div(period)
        const slot = floor(cycle)
        const frac = fract(cycle)
        const hB = hash3(vec3(slot.add(19.0), float(lane * 5.9 + 3.7), float(11.1)))
        const chance = smoothstep(0.81, 0.91, hB.x)
        If(chance.greaterThan(0.001), () => {
          const hC = hash3(vec3(slot.add(43.0), float(lane * 8.3 + 2.9), float(19.7)))
          const startDelay = mix(0.0, 0.24, hC.z)
          const span = mix(0.18, 0.44, hB.y)
          const rawU = clamp(frac.sub(startDelay).div(span), 0.0, 1.0)
          const env = smoothstep(0.0, 0.45, rawU).mul(float(1.0).sub(smoothstep(0.55, 1.0, rawU)))
          const active = env.mul(chance)
          If(active.greaterThan(0.001), () => {
            if (part === 'pack') {
              const sizeScale = mix(0.52, 0.86, hC.x.mul(hC.x))
              const invSizeSq = float(1.0).div(sizeScale.mul(sizeScale))
              out.assign(vec4(invSizeSq, mix(0.28, 0.65, hC.x).mul(active), mix(0.12, 0.36, hC.y).mul(active), hB.z))
            } else {
              const hA = hash3(vec3(slot, float(lane * 13.7 + 1.1), float(7.3)))
              const sy = mix(0.28, 0.86, hA.x)
              const rXZ = sqrt(max(0.2, float(1.0).sub(sy.mul(sy))))
              const phi = hA.y.mul(6.283185)
              const startDir = vec3(cos(phi).mul(rXZ), sy, sin(phi).mul(rXZ))
              const rightXZ = normalize(vec3(startDir.z.negate(), float(0.0), startDir.x))
              const downTan = normalize(cross(startDir, rightXZ))
              const tilt = hA.z.sub(0.5).mul(2.2)
              const tanDir = normalize(rightXZ.mul(sin(tilt)).add(downTan.mul(cos(tilt).mul(0.55).add(0.45))))
              if (part === 'head') {
                const u = mix(rawU, smoothstep(0.0, 1.0, rawU), 0.35)
                const arcDist = mix(0.14, 0.42, hB.z)
                const headDir = normalize(startDir.add(tanDir.mul(u.mul(arcDist))))
                out.assign(vec4(headDir, active))
              } else {
                const sizeScale = mix(0.52, 0.86, hC.x.mul(hC.x))
                const tailLen = mix(0.03, 0.085, hC.y).mul(sizeScale)
                out.assign(vec4(tanDir, tailLen))
              }
            }
          })
        })
      })
      return out
    })()
    const vMeteors = [0, 1].map((lane) => ({
      head: buildMeteorVertex(lane, 'head').toVarying(`vMeteorHead${lane}`) as N,
      tan: buildMeteorVertex(lane, 'tan').toVarying(`vMeteorTan${lane}`) as N,
      pack: buildMeteorVertex(lane, 'pack').toVarying(`vMeteorPack${lane}`) as N,
    }))

    const colorNode = Fn(() => {
      const sunAngularDiameterCos = float(0.9999566769464484)

      const direction = normalize((positionWorld as N).sub(cameraPosition)) as N
      // Underwater outside Snell's window (medium >= 0.999 and direction.y <= 0.45), transmission is
      // identically 0 so the final pixel is pure water scatter: skip sky scattering, clouds, and haze.
      const medium = (mediumHere(this.underwaterMix) as N).toVar()
      const skyNeed = medium.lessThan(0.999).or(direction.y.greaterThan(0.45))
      const cosTheta = dot(direction, sunDir).toVar() as N
      const c = cosTheta.mul(0.5).add(0.5)
      // Above the air the sky is graded for the brightest ground in view, not the ground under the camera (sky.orbitalTerminator).
      const grade = float(1.0).sub(smoothstep(0.02, 0.45, select(terminatorOn, terminatorU.shape.w, sunDir.y)))
      const graded = vec3(0.0).toVar() as N
      const Fex = vec3(1.0).toVar() as N

      // The planet's shell of air (sky.planetaryAtmo): only evaluate Preetham skyScatter when
      // atmoOn is off, skipping redundant Preetham pow/exp work on every sky pixel in planetary mode.
      const limb = atmoU.light.z as N
      const skyY = select(atmoOn, direction.y.add(limb).div(limb.add(1.0)), direction.y).toVar() as N
      const air = float(1.0).toVar() as N, open = float(1.0).toVar() as N
      const raysStrength = (this.rays.strength as N).mul(this.raysOn)
      const cheapRayLight = vec3(0.0).toVar() as N
      If(skyNeed, () => {
        If(atmoOn, () => {
          const ray = { light: vec3(0.0).toVar() as N, through: vec3(1.0).toVar() as N, column: float(0.0).toVar() as N, ground: float(0.0).toVar() as N }
          atmoMarchNode(direction, sunDir, this.mieDirectionalG as N, ray)
          air.assign(min(ray.column, 1.0).mul(atmoU.extra.w))
          open.assign(float(1.0).sub(ray.ground))
          // A low sun's light leans to the planet's glow tint along deep sight lines (planetaryAtmo.planetarySkyBase).
          const tint = this.glowTint as N
          const warm = mix(vec3(1.0), tint.mul(tint), grade.mul(ATMO_DUSK_WARMTH).mul(min(ray.column.mul(1 / ATMO_DUSK_COLUMN), 1.0)))
          // ATMO_POWER === 1.5 -> x^1.5 === x * sqrt(x), avoiding 3 exp2/log2 pow() calls per sky pixel.
          const rayLightSafe = max(ray.light, vec3(0.0))
          const rayPow = ATMO_POWER === 1.5 ? rayLightSafe.mul(sqrt(rayLightSafe)) : pow(rayLightSafe, vec3(ATMO_POWER))
          const scattered = rayPow.mul(atmoU.light.x).mul(warm).toVar() as N
          // Deep air glows pale: the light scattered more than once that single scattering leaves out.
          const deep = smoothstep(1.0, ATMO_DEEP_COLUMN, ray.column)
          const lit = mix(scattered, vec3(dot(scattered, vec3(0.2126, 0.7152, 0.0722))), deep.mul(ATMO_DEEP_PALE).mul(float(1.0).sub(grade))).mul(deep.mul(ATMO_DEEP_GAIN - 1).add(1.0))
          const base = lit.add(ray.through.mul(0.1 * SKY_SCALE).add(vec3(...SKY_FLOOR)).mul(air))
          graded.assign(lowSunGraded(base, grade, this.glowTint as N))
          Fex.assign(ray.through)
        }).Else(() => {
          const scatter = skyScatter(direction, this, false)
          graded.assign(scatter.graded)
          Fex.assign(scatter.Fex)
          If(raysStrength.greaterThan(0.0).and(skyY.greaterThan(-0.02)), () => {
            cheapRayLight.assign(rayLight(scatter, this.rays.share, this.rays.fill))
          })
        })
      })
      const L0 = vec3(0.1).mul(Fex)

      const sundisc = clamp(cosTheta.sub(sunAngularDiameterCos).mul(50000.0), 0.0, 1.0).mul(this.showSunDisc)
      const sundiscColor = min(select(atmoOn, atmoU.extra.z, vSunE).mul(Fex), 80.0).mul(760.0).mul(sundisc).mul(open).toVar() as N
      // The sun as a light in the sky (sky.sunLook), after the lobby's (src/ui/galaxy/Galaxy.ts): a
      // core, a bloom, a wide haze and rays, by the angle from it. The planet's sphere cuts across
      // all of it (`open`), and it sinks away as the sun goes behind the planet's edge.
      const look = terminatorU.sunLook as N
      If(skyNeed.and(terminatorOn).and(look.x.greaterThan(0.5)).and(cosTheta.greaterThan(0.0)).and(open.greaterThan(0.5)), () => {
        // The lobby measures across the screen's short side; here the same numbers are angles.
        const d = sqrt(max(float(2.0).sub(cosTheta.mul(2.0)), 0.0)).mul(look.w).mul(1 / 0.34).toVar() as N
        const across = vec2(dot(direction, terminatorU.sunRight), dot(direction, terminatorU.sunUp)) as N
        const round = across.mul(inverseSqrt(max(dot(across, across), 1e-10))).toVar() as N
        const behind = max((terminatorU.shape.z as N).negate(), 0.0)
        const hideCore = float(1.0).sub(smoothstep(0.0, 0.1, behind)), hideRays = float(1.0).sub(smoothstep(0.02, 0.32, behind))
        const WARM = vec3(1.0, 0.77, 0.5), ACCENT = vec3(0.56, 0.48, 1.0)
        const wave = (scale: number, shift: number, rate: number): N => clamp(noise(round.mul(scale).add(vec2(time.mul(rate).add(shift), time.mul(-rate * 0.6).add(shift * 1.7)))).mul(0.45).add(0.5), 0.0, 1.0)
        const core = vec3(1.0, 0.98, 0.94).mul(exp(d.mul(-42.0)).mul(2.4)).add(mix(WARM, vec3(1.0, 0.8, 0.55), 0.5).mul(exp(d.mul(-11.0)).mul(0.8)))
        const glow = core.toVar() as N, rays = vec3(0.0).toVar() as N
        If(look.x.lessThan(1.5), () => {
          // 1, the lobby's sun: a wide warm haze and three scales of moving shafts.
          glow.addAssign(mix(WARM, ACCENT, 0.35).mul(exp(d.mul(-2.8)).mul(0.14)))
          const s1 = wave(2.4, 0.0, 0.09), s2 = wave(6.5, 3.0, 0.15), s3 = wave(17.0, 9.0, 0.24), s32 = s3.mul(s3)
          const shafts = s1.mul(s1).mul(0.9).add(s2.mul(s2).mul(s2).mul(0.8)).add(s32.mul(s32).mul(0.6))
          rays.assign(mix(vec3(1.0, 0.86, 0.66), WARM, 0.3).mul(shafts.mul(exp(d.mul(-1.7))).mul(smoothstep(0.015, 0.14, d)).mul(0.7)))
        }).ElseIf(look.x.lessThan(2.5), () => {
          // 2, an eclipse corona: slow pearly streamers and fine filaments close in.
          const petal = wave(1.6, 5.0, 0.03), fine = wave(14.0, 2.0, 0.07)
          glow.addAssign(vec3(0.9, 0.94, 1.0).mul(exp(d.mul(-5.5)).mul(petal.mul(petal).mul(1.3).add(0.3)).mul(0.5)))
          rays.assign(vec3(0.95, 0.96, 1.0).mul(fine.mul(fine).mul(fine).mul(exp(d.mul(-9.0))).mul(smoothstep(0.01, 0.05, d)).mul(1.6)))
        }).Else(() => {
          // 3, a starburst: six fine spikes, six fainter between them and a trace of the shafts.
          const c3 = round.x.mul(round.x).mul(4.0).sub(3.0).mul(round.x), s3 = float(3.0).sub(round.y.mul(round.y).mul(4.0)).mul(round.y)
          const sharp = (v: N): N => { const v2 = v.mul(v), v8 = v2.mul(v2).mul(v2).mul(v2); return v8.mul(v8).mul(v8).mul(v8) }
          const spikes = sharp(c3).add(sharp(s3).mul(0.35))
          const soft = wave(6.5, 3.0, 0.12)
          glow.addAssign(mix(WARM, vec3(1.0), 0.5).mul(exp(d.mul(-4.0)).mul(0.14)))
          rays.assign(vec3(1.0, 0.95, 0.86).mul(spikes.mul(exp(d.mul(-3.2))).mul(1.5).add(soft.mul(soft).mul(exp(d.mul(-2.4))).mul(0.25)).mul(smoothstep(0.01, 0.08, d))))
        })
        sundiscColor.addAssign(glow.mul(look.y).mul(hideCore).add(rays.mul(look.z).mul(hideRays)).mul(Fex))
      })

      // Moonlit night: brighter toward the horizon, matching skyMath.skyRadiance.
      const nightShape = float(0.6).add(float(0.4).mul(sub(1.0, clamp(skyY, 0.0, 1.0))))
      const twiColor = this.twilightColor as N
      const twilightTerm = Fn(() => {
        const out = vec3(0.0).toVar()
        If(skyNeed.and(twiColor.r.add(twiColor.g).add(twiColor.b).greaterThan(0.0001)), () => {
          out.assign(twiColor.mul(c.mul(c).mul(c).mul(exp(max(skyY, 0.0).mul(-6.0)))))
        })
        return out
      })()
      const night = (this.nightColor as N).mul(nightShape).add(twilightTerm).mul(air)

      const texColor = graded.add(sundiscColor).add(night).toVar() as N
      // The planet itself, behind the terrain: what the sky's reflection and any gap see.
      If(skyNeed.and(atmoOn).and(open.lessThan(0.5)), () => {
        const radius = atmoU.shape.x as N
        const altitude = atmoU.shape.z as N
        const centerDistance = radius.add(altitude)
        const impact = centerDistance.mul(length(direction.xz))
        const chord = sqrt(max(0, radius.sub(impact).mul(radius.add(impact))))
        const hit = direction.y.negate().mul(centerDistance).sub(chord)
        const normal = direction.mul(hit).add(vec3(0, centerDistance, 0)).div(radius) as N
        // Invert curve.ts's radial bend: arc length on the sphere is distance on the tile.
        const arc = acos(clamp(normal.y, -1, 1)).mul(radius)
        const tile = this.orbitTile as N
        const offset = normal.xz.mul(arc.mul(inverseSqrt(max(dot(normal.xz, normal.xz), 1e-12))))
        const uv = tile.xy.add(offset).mul(float(1.0).div(max(1, tile.z))).add(0.5)
        const surface = orbitTexture.sample(uv).level(float(0)).rgb
        const daylight = max(0, dot(normal, sunDir)).mul(0.96).add(0.04)
        const blend = smoothstep(0.1, 1, altitude.div(atmoU.shape.y))
        texColor.addAssign(mix(atmoU.ground, surface.mul(daylight), blend).mul(Fex))
      })

      // Cheap sun rays, before the clouds so a cloud covers them. With no march toward the sun,
      // nothing dims the gaps round a sun hidden behind a ridge, so a dark streak takes at most
      // RAY_DARK of the light it carries: gaps read as shade between rays, never as a hole.
      If(skyNeed.and(raysStrength.greaterThan(0.0)).and(skyY.greaterThan(-0.02)), () => {
        const swing = burstSwing(direction, this.rays.burst, 2).mul(raysStrength).max(-RAY_DARK)
        const moved = vec3(0.0).toVar() as N
        If(atmoOn, () => {
          // The shell's sky has its forward glow in it already: the rays move a share of the sky's light near the sun.
          const near = max(cosTheta, 0.0).mul(max(cosTheta, 0.0))
          moved.assign(graded.mul((this.rays.share as N).mul(min(near.mul(near).add(this.rays.fill), 1.0))))
        }).Else(() => {
          moved.assign(cheapRayLight)
        })
        texColor.addAssign(moved.mul(swing))
      })

      // Stars: one candidate per cell of a 3D grid over the view direction. Sinless hash so
      // every GPU agrees; the cell jitter hides the grid. Extinction dims them at the horizon.
      const stars = this.starBrightness as N
      // Uniform guard: skip star-cell screen derivatives and hash math completely during bright daylight.
      const field = this.starFieldGain as N
      const starsPossible = field.greaterThan(0.0).or(atmoOn.and((atmoU.extra.y as N).greaterThan(0.0)))
      If(starsPossible, () => {
        // Above the air the stars are out by day wherever the sky is dark, and never in front of the planet.
        const dark = float(1.0).sub(smoothstep(0.02, 0.4, dot(graded, vec3(0.2126, 0.7152, 0.0722))))
        const starsHere = select(atmoOn, max(field, (atmoU.extra.y as N).mul(dark)).mul(open), field).toVar() as N
        // In the sky's own frame, so the stars turn with the hour and the place (the identity with sky.orbitalTerminator off).
        const sp = (terminatorU.starFrame as N).mul(direction).mul(STAR_CELLS).toVar() as N
        // Keep derivatives in uniform control flow (starsPossible is uniform); 1 sqrt instead of 2.
        const spDx = dFdx(sp) as N, spDy = dFdy(sp) as N
        const pixel = max(dot(spDx, spDx), dot(spDy, spDy)).sqrt().toVar() as N
        // Wherever the planet is not in the way, below the level of the eye too; else above the old horizon band.
        const starsClear = select(terminatorOn, open, select(skyY.greaterThan(-0.05), 1.0, 0.0))
        If(skyNeed.and(starsHere.greaterThan(0.0)).and(starsClear.greaterThan(0.5)), () => {
          const cell = floor(sp)
          const h = hash3(cell)
          // 93% of star cells are empty (present == 0): skip sqrt, smoothstep, and sin() twinkle on them.
          If(h.x.greaterThan(0.93), () => {
            const offset = fract(sp).sub(0.5).sub(h.sub(0.5).mul(STAR_JITTER)) as N
            const offsetSq = dot(offset, offset) as N
            const footprint = this.starSize
            const wanted = max(this.starCellRadius, pixel.mul(footprint).mul(0.5))
            const radius = min(wanted, STAR_MAX_RADIUS)
            // ~70% of occupied star cells lie outside the star disc (offsetSq >= radius^2): skip sqrt/sin/smoothstep.
            If(offsetSq.lessThan(radius.mul(radius)), () => {
              const spread = this.starCellRadius.div(wanted)
              const core = float(1.0).sub(smoothstep(0.0, radius, offsetSq.sqrt())).mul(spread.mul(spread))
              const present = smoothstep(0.93, 0.98, h.x)
              const rate = mix(STAR_TWINKLE_RATE[0], STAR_TWINKLE_RATE[1], h.z)
              const twinkle = float(1.0).sub((this.starTwinkle as N).mul(sin(time.mul(rate).add(h.y.mul(6.2832))).mul(0.5).add(0.5)))
              const tint = mix(vec3(1.0, 0.8, 0.65), vec3(0.7, 0.85, 1.0), h.z)
              texColor.addAssign(tint.mul(core.mul(present).mul(twinkle).mul(starsHere).mul(0.6).mul(Fex)))
            })
          })
          // Moon disc opposite the sun, so the moonlight direction has a visible source (skip when celestial moons active).
          If(stars.greaterThan(0.0).and(this.celestialEnabled.lessThan(0.5)), () => {
            const moonCos = dot(direction, sunDir.negate())
            const moon = smoothstep(0.99985, 0.99992, moonCos)
            texColor.addAssign(vec3(0.75, 0.8, 0.9).mul(moon).mul(stars).mul(0.5).mul(Fex))
          })
        })
      })

      If(this.celestialEnabled.greaterThan(0), () => {
        // By day a body is paled by the lit air in front of it. With sky.orbitalTerminator that is the
        // air this ray crosses, none above it, and the planet's sphere alone hides a body (`open` below).
        const dayPale = mix(1, 0.24, smoothstep(-0.1, 0.35, sunDir.y))
        const visibility = select(terminatorOn, mix(float(1), dayPale, air), smoothstep(-0.015, 0.08, skyY).mul(dayPale))
        for (const slot of this.bodies) {
          const disk = slot.disk as N
          // Uniform guard skips unused moon slots (dot, length, dFdx/dFdy, smoothstep) on every sky pixel.
          If(disk.w.greaterThan(0), () => {
            const along = dot(direction, disk.xyz)
            const tanSq = max(0.0, float(1.0).sub(along.mul(along)))
            const distance = sqrt(tanSq)
            const aa = max(abs(dFdx(distance)).add(abs(dFdy(distance))), 0.00001)
            const limb = float(1).sub(smoothstep(disk.w.sub(aa), disk.w.add(aa), distance))
            If(skyNeed.and(along.greaterThan(0)).and(limb.greaterThan(0)), () => {
              const hit = along.sub(sqrt(max(disk.w.mul(disk.w).sub(tanSq), 0)))
              const n = direction.mul(hit).sub(disk.xyz).mul(float(1).div(disk.w)).toVar() as N
              // Two scales of a continuous 3D field break up the coastlines and lunar basins.
              const field = (p: N) => dot(sin(vec3(p)), cos(vec3(p.yzx).add(vec3(0.7, 2.5, 1.3))))
              const coarse = field(n.mul(4.2))
              const fine = field(n.zxy.mul(12.7).add(coarse.mul(0.7)))
              const terrain = coarse.add(fine.mul(0.34))
              const color = slot.color as N
              const lunar = mix(vec3(0.38, 0.4, 0.43), vec3(0.8, 0.79, 0.76), smoothstep(-0.8, 0.44, terrain)).mul(fine.mul(0.06).add(1))
              const land = mix(color.rgb, vec3(0.23, 0.48, 0.28), 0.55)
              const globe = mix(vec3(0.035, 0.17, 0.34), land, smoothstep(-0.1, 0.12, terrain))
              const clouds = smoothstep(0.58, 1.42, fine.add(sin(n.y.mul(19).add(coarse)).mul(0.58)))
              const albedo = mix(lunar, mix(globe, vec3(0.9, 0.93, 1), clouds.mul(0.85)), color.w)
              const lit = max(dot(n, slot.light), 0)
              const rimF = float(1).sub(clamp(dot(n, direction.negate()), 0, 1))
              const rim = rimF.mul(rimF).mul(rimF).mul(lit).mul(color.w)
              const surface = albedo.mul(lit.mul(0.97).add(0.03)).add(vec3(0.23, 0.52, 0.86).mul(rim))
              // Air remains in front of the opaque globe. Background stars disappear even on its night side.
              const throughAir = mix(graded.add(night), surface, visibility.mul(Fex))
              texColor.addAssign(throughAir.sub(texColor).mul(limb.mul(open)))
            })
          })
        }
      })

      // Procedural polar aurora curtains folded by drifting simplex noise (0 extra draw calls).
      // Gated by weather.auroraFrequency so auroras stay a rare night-sky treat by default.
      const auroraStr = this.auroraStrength as N
      const auroraFreq = clamp(this.auroraFrequency as N, 0.0, 1.0)
      const auroraStyle = this.aurora.style as N
      // In the ionosphere's shell (sky.ionosphereAurora): light a ray gathers through a shell round
      // the planet, in place of both dome treatments below. The stretch in front of the shell's
      // hollow is added after the clouds and the haze, which lie under it.
      const ionoOn = atmoOn.and((this.iono.shell.z as N).greaterThan(0.5))
      const dome = ionoOn.not()
      const auroraFront = vec3(0.0).toVar() as N
      If(skyNeed.and(ionoOn).and((this.iono.shell.w as N).greaterThan(0.001)), () => {
        const auroraBack = vec3(0.0).toVar() as N
        ionoAuroraNode(direction, this.iono, this.auroraColorA as N, this.auroraColorB as N, auroraFront, auroraBack)
        texColor.addAssign(auroraBack.mul(Fex.mul(0.7).add(0.3)))
      })
      If(skyNeed.and(dome).and(auroraStyle.greaterThan(0.5)).and((this.aurora.gate as N).greaterThan(0.001)).and(skyY.greaterThan(0.01)), () => {
        texColor.addAssign(auroraLight(direction, this.aurora, this.auroraColorA as N, this.auroraColorB as N, noise, sunDir.negate()).mul(Fex.mul(0.7).add(0.3)))
      })
      If(skyNeed.and(dome).and(auroraStyle.lessThan(0.5)).and(auroraStr.mul(auroraFreq).greaterThan(0.0)).and(skyY.greaterThan(0.04)).and(direction.y.lessThan(0.82)), () => {
        const aGate = this.aurora.gate as N
        If(aGate.greaterThan(0.001), () => {
          const skyXZ = direction.xz.mul(float(1.0).div(direction.y.add(0.18))).toVar() as N
          const curtainTime = select((this.curtainClock as N).lessThan(0), time, this.curtainClock as N)
          const t1 = curtainTime.mul(0.032)
          const warp1 = noise(skyXZ.mul(1.8).add(vec2(t1, t1.mul(-0.6))))
          const warp2 = noise(skyXZ.mul(3.4).add(vec2(t1.mul(-0.8), t1.mul(0.9))))
          const fold1 = skyXZ.x.mul(1.35).add(skyXZ.y.mul(0.9)).add(warp1.mul(1.75)).add(warp2.mul(0.42))
          const fold2 = skyXZ.x.mul(-0.95).add(skyXZ.y.mul(1.45)).add(warp2.mul(1.55)).sub(t1.mul(1.4))
          const r1 = float(1.0).sub(abs(sin(fold1)).min(1.0)).max(1e-5)
          const r1_2 = r1.mul(r1)
          const ridge1 = r1_2.mul(r1_2).mul(r1.sqrt())
          const r2 = float(1.0).sub(abs(sin(fold2)).min(1.0)).max(1e-5)
          const r2_2 = r2.mul(r2)
          const ridge2 = r2_2.mul(r2_2).mul(r2)
          const az = skyXZ.x.mul(7.5).add(skyXZ.y.mul(5.2))
          const rays1 = sin(az.add(warp1.mul(6.0)).add(curtainTime.mul(0.45))).mul(0.32).add(0.68)
          const rays2 = sin(az.mul(-1.3).add(warp2.mul(5.0)).sub(curtainTime.mul(0.35))).mul(0.28).add(0.72)
          const hMask = smoothstep(0.04, 0.18, direction.y).mul(float(1.0).sub(smoothstep(0.32, 0.82, direction.y)))
          const bandMask = ridge1.mul(rays1).add(ridge2.mul(rays2).mul(0.65)).mul(hMask)
          const curtainColor = mix(this.auroraColorA as N, this.auroraColorB as N, smoothstep(0.12, 0.56, direction.y))
          texColor.addAssign(curtainColor.mul(bandMask).mul(auroraStr).mul(aGate).mul(0.28).mul(Fex.mul(0.7).add(0.3)))
        })
      })

      // Procedural rare deep-sky comet (fuzzy icy coma and sunlit ion tail); kinematics hoisted to vertex varyings.
      const cometStr = this.cometStrength as N
      If(skyNeed.and(vCometHead.w.greaterThan(0.001)).and(select(terminatorOn, open, select(skyY.greaterThan(0.03), 1.0, 0.0)).greaterThan(0.5)), () => {
        const rel = direction.sub(vCometHead.xyz)
        const relSq = dot(rel, rel).toVar()
        // Guard all 4 comet exp() calls to the ~2% sky cone around headDir + tail (max tailLen 0.24).
        If(relSq.lessThan(0.08), () => {
          const along = dot(rel, vCometTail.xyz)
          const perpSq = max(relSq.sub(along.mul(along)), 0.0)
          const tailLen = vCometTail.w
          const halfWidth = float(0.0022).add(max(along, 0.0).mul(0.048))
          const coma = exp(relSq.mul(-24000.0)).mul(0.55)
          const nucleus = exp(relSq.mul(-260000.0)).mul(2.1)
          const tailCross = exp(perpSq.negate().div(halfWidth.mul(halfWidth)))
          const tailMask = smoothstep(-0.002, 0.006, along)
            .mul(float(1.0).sub(smoothstep(tailLen.mul(0.35), tailLen, along)))
            .mul(exp(max(along, 0.0).negate().div(tailLen.mul(0.45))))
          const comaTint = vec3(0.95, 0.97, 1.0)
          const ionTint = vec3(0.62, 0.86, 1.0)
          const cometGlow = comaTint.mul(nucleus.add(coma)).add(ionTint.mul(tailCross.mul(tailMask).mul(0.55)))
          texColor.addAssign(cometGlow.mul(vCometHead.w).mul(cometStr).mul(stars).mul(Fex))
        })
      })

      // Periodic deterministic shooting stars; kinematics hoisted to vertex varyings (24 skybox vertices vs ~1M px).
      const meteorStr = this.meteorStrength as N
      If(skyNeed.and(meteorStr.greaterThan(0.0)).and(skyY.greaterThan(0.05)), () => {
        for (const m of vMeteors) {
          If(m.head.w.greaterThan(0.001), () => {
            const rel = direction.sub(m.head.xyz)
            const relSq = dot(rel, rel).toVar()
            // Guard both meteor exp() calls to the ~0.5% sky cone around the active streak (max tailLen 0.073).
            If(relSq.lessThan(0.012), () => {
              const along = dot(rel, m.tan.xyz)
              const perpSq = max(0.0, relSq.sub(along.mul(along)))
              const invSizeSq = m.pack.x
              const tailLen = m.tan.w
              const behind = clamp(along.negate().div(tailLen), 0.0, 1.0)
              const inSpan = float(1.0).sub(smoothstep(0.0, 0.004, along)).mul(float(1.0).sub(smoothstep(0.75, 1.0, behind)))
              const headGlow = exp(relSq.mul(-95000.0).mul(invSizeSq))
              const trail = exp(perpSq.mul(-400000.0).mul(invSizeSq)).mul(inSpan).mul(float(1.0).sub(behind))
              const streakLum = headGlow.mul(m.pack.y).add(trail.mul(m.pack.z)).mul(smoothstep(0.05, 0.12, direction.y))
              const streakColor = mix(vec3(0.72, 0.88, 1.0), vec3(1.0, 0.9, 0.68), m.pack.w)
              texColor.addAssign(streakColor.mul(streakLum).mul(meteorStr).mul(Fex))
            })
          })
        }
      })

      const coverage = this.cloudCoverage as N
      const elevationU = this.cloudElevation as N
      // Skip shell ray-sphere math on every sky pixel when volumetric clouds replace the dome layer.
      If(skyNeed.and(coverage.greaterThan(0.0)).and(this.cloudVisibility.greaterThan(0)), () => {
        // The layer's shell round the planet (atmoNodes.cloudShellNode): in view wherever the ray meets it.
        const shell = cloudShellNode(direction)
        If(select(atmoOn, shell.fade, direction.y).greaterThan(0.0), () => {
          const field = skyCloudField(direction, { coverage, density: this.cloudDensity, scale: this.cloudScale, elevation: elevationU, speed: this.cloudSpeed, offset: this.cloudOffset }, shell)
          const alpha = field.opacity
          // Skip cloud lighting, Beer-Lambert exp, and silver-lining scatter on clear sky pixels.
          If(alpha.greaterThan(0.001), () => {
            const cloudNoise = field.noise, threshold = field.threshold, cloudMask = field.mask

            // The sun's height over the cloud itself (sky.orbitalTerminator): where the ray meets the
            // layer's shell. Off, the camera's own, and every value below is as it was.
            const sunHere = float(sunDir.y).toVar() as N, sunEHere = float(vSunE).toVar() as N, gradeHere = float(grade).toVar() as N
            If(terminatorOn, () => {
              const rc = (atmoU.shape.x as N).add(atmoU.shape.z), shellR = (atmoU.shape.x as N).add(atmoU.extra.x)
              const b = rc.mul(direction.y), rs = rc.mul(length(direction.xz))
              const root = sqrt(max(shellR.sub(rs).mul(shellR.add(rs)), 0.0))
              const t = select((atmoU.shape.z as N).lessThan(atmoU.extra.x), root.sub(b), b.negate().sub(root))
              sunHere.assign(drawnSunHeight(vec3(direction.x.mul(t), rc.add(direction.y.mul(t)), direction.z.mul(t)).div(shellR)))
              sunEHere.assign(max(0.0, float(1.0).sub(exp(float(CUTOFF_ANGLE).sub(acos(sunHere)).mul(-1 / STEEPNESS)))).mul(SUN_E_MAX))
              gradeHere.assign(float(1.0).sub(smoothstep(0.02, 0.45, sunHere)))
            })
            // Clouds are lit by the same scattering, so they turn the sky's colours at dusk.
            const dayFactor = smoothstep(-0.08, 0.3, sunHere)
            // Sunlit cloud takes the graded sun and sky too (skyMath.sunlightColor, gradeGlow).
            const rawSun = sunEHere.mul(Fex).mul(0.22 * 0.04) as N
            const sunColor = rawSun.toVar() as N
            // When sunDir.y >= 0.45 (daytime), grade == 0 so sunColor === rawSun; skip dot/div/smoothstep.
            If(gradeHere.greaterThan(0.001), () => {
              const sunLum = dot(rawSun, vec3(0.2126, 0.7152, 0.0722))
              const sunHi = max(rawSun.x, max(rawSun.y, rawSun.z))
              const sunCool = smoothstep(0.0, 0.25, max(rawSun.y, rawSun.z).sub(rawSun.x).div(max(sunHi, 1e-9)))
              sunColor.assign(mix(rawSun, (this.glowTint as N).mul(sunLum), gradeHere.mul(SUN_DESAT).mul(sunCool)))
            })
            const skyAmbient = graded.add(night)

            const depth = max(0.0, cloudNoise.sub(threshold)).toVar() as N
            const beer = exp(depth.mul(-4.0)).toVar() as N
            const powder = sub(1.0, beer.mul(beer))
            const shade = mix(0.45, 1.0, beer.mul(powder).mul(2.6).clamp(0.0, 1.0))
            const sd = max(sub(1.49, cosTheta.mul(1.4)), 0.05)
            const invSqrtSd = inverseSqrt(sd)
            const silver = invSqrtSd.mul(invSqrtSd).mul(invSqrtSd).mul(0.51).clamp(0.0, 3.0)
            const edge = cloudMask.mul(sub(1.0, cloudMask)).mul(4.0)

            const dayCloud = skyAmbient.add(sunColor.mul(shade)).add(sunColor.mul(silver).mul(edge).mul(0.6)).mul(max(dayFactor, 0.02))
            const nightGlow = float(1.0).sub(smoothstep(-0.2, 0.0, sunHere)).mul(this.cloudNightGlow)
            const nightWeight = nightGlow.min(1.0).mul(float(1.0).sub(dayFactor)).toVar() as N
            const cloudColor = dayCloud.toVar() as N
            // Uniform guard skips moon silver-lining and night cloud lighting on daytime skies.
            If(nightWeight.greaterThan(0.001), () => {
              const moonDir = mix(sunDir.negate(), this.moonDirection, this.celestialEnabled)
              const moonCos = dot(direction, moonDir)
              const md = sub(1.45, moonCos.mul(1.35)).max(0.05)
              const invSqrtMd = inverseSqrt(md)
              const moonSilver = invSqrtMd.mul(invSqrtMd).mul(invSqrtMd).mul(0.45).clamp(0.0, 2.5)
              const moonLight = vec3(0.20, 0.25, 0.38).mul(this.starBrightness.max(nightGlow.mul(0.25))).mul(0.65).mul(this.moonStrength)
              const nightCloud = skyAmbient.mul(0.75).add(moonLight.mul(shade.mul(0.6).add(0.25))).add(moonLight.mul(moonSilver).mul(edge).mul(0.55))
              cloudColor.assign(mix(dayCloud, nightCloud, nightWeight))
            })

            texColor.subAssign(L0.mul(0.04).add(sundiscColor).mul(alpha))
            // Algebraically mix(texColor, mix(texColor, cloudColor, Fex), alpha) == texColor + (cloudColor - texColor) * Fex * alpha.
            texColor.addAssign(cloudColor.sub(texColor).mul(Fex.mul(alpha)))
          })
        })
      })

      // The horizon's haze band, after the clouds so a cloud low on the horizon fades too.
      const haze = this.haze as Record<string, N>
      If(skyNeed.and(haze.strength.greaterThan(0.0)).and(direction.y.lessThan(SKY_HAZE_TOP)), () => {
        const tau = skyHazeDepth(direction, haze as never)
        const colour = hazeTinted(hazeDirectionalColour(direction, haze as never), haze.tint, haze.tintAmount, haze.tintNorm)
        // Faded out before the test's edge, so no line is drawn across the sky there.
        const fade = float(1.0).sub(smoothstep(SKY_HAZE_TOP * 0.35, SKY_HAZE_TOP, direction.y))
        // The band is haze in the planet's air. A ray that crosses none of that air has none of it:
        // from high up it stood across black space at the level of the eye and swallowed the sun
        // there (the owner, 5 December 2026). With sky.orbitalTerminator it thins with the air crossed.
        const hazeAir = select(terminatorOn, min(air.div(max(atmoU.extra.w, 1e-3)), 1.0), 1.0)
        texColor.addAssign(colour.sub(texColor).mul(skyHazeAmount(tau, haze.strength).mul(fade).mul(hazeAir)))
      })

      // The ionosphere's near stretch: above the clouds and the haze band, so over them.
      texColor.addAssign(auroraFront)

      // The medium this pixel is seen from: per pixel at the sea's surface (water/drawnSurface.ts),
      // so the sky below the waterline on the lens takes the water's colour and above it does not.
      // Guard underwater path/transmission/scatter behind medium > 0 so dry-air sky pixels skip exp().
      const baseOut = max(texColor, vec3(0.0))
      const outColor = baseOut.toVar() as N
      If(medium.greaterThan(0.001), () => {
        const level = this.underwaterShaftState.x
        const depthCam = level.sub(cameraPosition.y).max(0)
        const pathToAir = float(SHAFT_REACH).toVar()
        const transmission = float(0).toVar()
        If(direction.y.greaterThan(0), () => {
          const distSurf = depthCam.div(direction.y.max(1e-5))
          pathToAir.assign(distSurf.min(SHAFT_REACH))
          // Outside Snell's window (direction.y <= 0.45), smoothstep is 0; skip exp().
          If(direction.y.greaterThan(0.45), () => {
            transmission.assign(exp(distSurf.mul(this.waterLoss).negate()).mul(smoothstep(0.45, 0.72, direction.y)))
          })
        })
        const shafts = float(0).toVar()
        If(this.underwaterShaftState.y.greaterThan(0), () => {
          shafts.assign(underwaterShafts(direction, pathToAir, level, sunDir, this.underwaterShaftState.y))
        })
        const water = scatteredWater(this.underwaterTint, shafts)
        outColor.assign(mix(baseOut, water, medium.mul(float(1).sub(transmission))))
      })
      return vec4(outColor, 1.0)
    })()

    material.side = BackSide
    material.depthWrite = false
    material.fog = false
    material.vertexNode = vertexNode
    material.colorNode = colorNode
    this.frustumCulled = false
    this.renderOrder = -1000
  }
}
