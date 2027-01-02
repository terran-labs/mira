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
import { cameraInLavaNode } from '../water/daylight'
import { openWaterLight, SNELL_EDGE_HI, SNELL_EDGE_LO } from '../water/underwater'
import { callLavaMediumGlow } from '../water/lavaMedium'
import { BackSide, BoxGeometry, LessEqualDepth, Mesh, NodeMaterial, Vector2, Vector3, Vector4, type Camera, type Node, type WebGPURenderer } from 'three/webgpu'
import { DataTexture, LinearFilter, RepeatWrapping, SRGBColorSpace } from 'three/webgpu'
import { texture } from 'three/tsl'
import type { Terrain } from '../Terrain'
import { MAX_CELESTIAL_BODIES } from './ephemeris'
import { glacialLight, iceLight, polarRibbon } from './glacialOrbitNodes'
import { glacialSkyRingNode } from './glacialSkyRing'
import { SKY_ATLAS_COLS, SKY_ATLAS_ROWS, SkyPlanetAtlas, skyBodyStyleForId, skyPlanetMapsDrawn, skyTexturedPlanets, skyTexturedPlanetsActive } from './skyPlanetAtlas'
import {
  Break, Fn, If, Loop, abs, acos, add, asin, atan, cameraPosition, clamp, context, cos, cross, dFdx, dFdy, dot, exp, float, floor, fract, inverseSqrt, length, max, min, mix,
  modelViewProjection, mul, normalize, positionWorld, pow, renderGroup, select, sin, smoothstep, sqrt, sub, time, uniform, uniformArray, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { RAY_DARK, burstSwing, createBurstUniforms } from '../../fx/post/sunburst'
import { FLAT_CLOUD_MOON, SIERRA_CLOUD_FILL } from '../../fx/post/cloudLook'
import { CLOUD_SUN_TRIGGER_LO, cloudCompositeHdr, cloudSolarExcessTrans, sierraCloudEdgeRadiance } from '../../fx/post/sunGlare'
import { HighCloudMap, domeHighCloudMap } from './highCloudMap'
import { createPaintedDeck, domePaintedDeck, paintedDeckBuilt, paintedDeckLook, setDomePaintedDeck } from './paintedDeck'
import { MIRE_SPORE_VEIL, mireSporeVeilActive } from '../weather/mireSporeVeil'
import { SKY_HAZE_TOP, hazeDirectionalColour, hazeTinted, skyHazeAmount, skyHazeDepth } from '../weather/haze'
import type { FogLayers } from '../weather/fog'
import { skyBankFactor, skyBankSeaLift, unifiedFogOn } from '../weather/unifiedFog'
import { seaShieldOpenSoft } from '../water/seaShield'
import { skyAuroraActivity, skyAuroraConfluence, skyBodyNightLift, skyBodyTerminatorSoftness, skyIonosphereAurora, skyLimbShafts, skyOrbitalStars, skyPlanetaryAtmo, skySunLook } from '../../../shared/previewParams'
import { cloudSpeed, skyCloudMap, skyIonoLayers, skyPaintedDeck, skyUnderwaterSun, skyViewLut } from './skyParams'
import { seaNoiseTime } from '../water/seaDetail'
import { sharedWeather } from '../weather/params'
import { sharedDomeTurn } from '../weather/weatherStateNodes'
import { params, volcanicSkyRegime, worldSeed } from '../../../shared/params'
import { volcanicSky, type VolcanicSky } from '../weather/volcanicSky'
import { volcanicDeck } from './volcanicNodes'
import { FIRE_COSMIC_VAULT } from '../weather/volcanicSky'
import { fireGalaxyNode } from './fireGalaxy'
import { seaLeadsWanted } from '../../../shared/seaLeadParams'
import { autoQuality, qualityLevel, qualityProfile, resolvedQualityProfile } from '../../core/quality'
import { enableF16, fastNoise2, useShaderF16 } from '../../core/shaderF16'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { COMET_CYCLE_SECONDS, auroraFrequency, cometFrequency, cometStrength } from '../weather/params'
import { AURORA_MIN_LEVEL, auroraLight, createAuroraUniforms, skyAuroraStyle } from './aurora'
import { ATMO_DEEP_COLUMN, ATMO_DEEP_GAIN, ATMO_DEEP_PALE, ATMO_DUSK_COLUMN, ATMO_DUSK_WARMTH, ATMO_POWER, NIGHT_GLOW_SUN_SUPPRESS, atmoLive } from './planetaryAtmo'
import { MARS_WISP, marsWispAlpha, marsWispPatch, MARS_GLOW_CLEAR_INNER, MARS_GLOW_CLEAR_OUTER, MARS_WISP_MAX_GAIN, MARS_WISP_OPACITY, MARS_WISP_SUN_INNER, MARS_WISP_SUN_OUTER, SUN_DISC_COS } from './marsSky'
import { MARS_WIND } from '../terrain/marsRegolith'
import { earthshineNode, iceHaloNode, lunarAureoleNode, twilightSkyNode } from './atmoOptics'
import { iceHaloSky } from './sunOpticsNodes'
import { SUN_LOOK_PHYSICAL } from './sunOptics'
import { sunDogForceFloor, sunDogWorldAffinity } from './sunDogOccurrence'
import { SUN_LOOK_FULL_COS, SUN_LOOK_GONE_COS } from './sunLookReach'
import { spaceSunU, atmoMarchNode, atmoOn, atmoTransmittanceNode, atmoU, cloudShellNode, type AtmoRayVars } from './atmoNodes'
import { SkyViewLut } from './SkyViewLut'
import { galacticSkyNode } from './galacticSky'
import { milkyWayLook } from './milkyWayParams'
import { drawnSunHeight, terminatorOn, terminatorU } from './terminatorNodes'
import { terminatorLive } from './terminator'
import { createIonoUniforms, ionoAuroraNode } from './ionoNodes'
import { CUTOFF_ANGLE, STEEPNESS, SUN_E_MAX, BETA_EPSILON, GLOW_CAP_COS, GLOW_SHARE_FROM, GLOW_SHARE_TO, GLOW_DESAT, GLOW_KNEE, GLOW_POWER, MIE_ZENITH_LENGTH, SAT_LEAN, SUN_DESAT, RAYLEIGH_ZENITH_LENGTH, SKY_FLOOR, SKY_SCALE, METEOR_LANE_PERIODS, METEOR_NIGHT_LANES, meteorLaneChance } from './skyMath'
import { ECLIPSE_ZENITH_TINT } from './eclipse'

type N = any // TSL node; the published types are too strict for shader code written like this

/** Water's refractive index (#648): a sight line from under water leaves the surface bent by this. */
const WATER_INDEX = 1.333
/** How far the waves tip a sight line through the window (radians, about), and how much more per metre down (scattering). */
const UNDER_WOBBLE = 0.008
const UNDER_WOBBLE_DEPTH = 0.0003
/** The sun's patch from under water: its angular width just under the surface (radians), how much wider per metre down, and its peak as a multiple of the sun's disc light. */
const UNDER_SUN_WIDTH = 0.02
const UNDER_SUN_SPREAD = 0.0012
const UNDER_SUN_GAIN = 6.0
/** The faint forward-scatter skirt round the patch, as a share of its core's peak. */
const UNDER_SUN_SKIRT = 0.06
/** How far the waves' caustics swing the patch's brightness either way. */
const UNDER_SUN_SHIMMER = 0.15
/** The patch's peak falls by e every this many metres down, on top of the path loss. */
const UNDER_SUN_FADE_M = 10
/** Depths (m) over which the patch goes from white to the water's own hue. */
const UNDER_SUN_TINT_FROM = 2
const UNDER_SUN_TINT_TO = 25

const hermite = (x: N, e0: number | N, invSpan: number | N): Node<'float'> => {
  if (typeof e0 === 'number' && typeof invSpan === 'number' && invSpan > 0) return smoothstep(e0, e0 + 1 / invSpan, x)
  const shifted = e0 === 0 ? x : x.sub(e0)
  return smoothstep(0, 1, invSpan === 1 ? shifted : shifted.mul(invSpan))
}
const invHermite = (x: N, e1: number | N, invSpan: number | N): Node<'float'> =>
  float(1.0).sub(hermite(x, e1, invSpan))

// Gradient noise with a sinless hash, as in SkyMesh. Explicit layout emits one shared WGSL
// function with local vars instead of inlining 12+ copies (~328 fract()s) into sky and RTT shaders.
const noiseFp32 = Fn(([p]: [N]) => {
  const i = floor(p).toVar() as N
  const f = fract(p).toVar() as N
  const u = f.mul(f).mul(f).mul(f.mul(f.mul(6.0).sub(15.0)).add(10.0)).toVar() as N
  const ix01 = vec2(i.x, i.x.add(1.0)) as N
  const iy01 = vec2(i.y, i.y.add(1.0)) as N
  const px = fract(ix01.mul(0.1031)).toVar() as N
  const py = fract(iy01.mul(0.103)).toVar() as N
  const pz = fract(ix01.mul(0.0973)).toVar() as N
  const s0 = px.x.add(pz.x).toVar(), s1 = px.y.add(pz.y).toVar()
  const b0 = px.x.mul(pz.x).add(s0.mul(33.33)).toVar(), b1 = px.y.mul(pz.y).add(s1.mul(33.33)).toVar()
  const c0 = s0.add(33.33).toVar(), c1 = s1.add(33.33).toVar()
  const gradDot = (pxv: N, pyv: N, pzv: N, dv: N, fxv: N, fyv: N): N => {
    const d = dv.toVar()
    const qx = pxv.add(d).toVar(), qy = pyv.add(d).toVar(), qz = pzv.add(d).toVar()
    const gx = fract(qx.add(qy).mul(qz)).mul(2.0).sub(1.0)
    const gy = fract(qx.add(qz).mul(qy)).mul(2.0).sub(1.0)
    return gx.mul(fxv).add(gy.mul(fyv))
  }
  const fx1 = f.x.sub(1.0).toVar(), fy1 = f.y.sub(1.0).toVar()
  const a = gradDot(px.x, py.x, pz.x, b0.add(py.x.mul(c0)), f.x, f.y)
  const b = gradDot(px.y, py.x, pz.y, b1.add(py.x.mul(c1)), fx1, f.y)
  const cc = gradDot(px.x, py.y, pz.x, b0.add(py.y.mul(c0)), f.x, fy1)
  const d = gradDot(px.y, py.y, pz.y, b1.add(py.y.mul(c1)), fx1, fy1)
  return mix(mix(a, b, u.x), mix(cc, d, u.x), u.y).mul(1.6)
}, { p: 'vec2', return: 'float' }) as (p: N) => N
const noise = (p: N): N => fastNoise2(p, noiseFp32)
/** The sky's own pattern, for what shows this sky somewhere else (`arch/FarView.ts`). */
export const skyNoise = noise
const hash3 = Fn(([q]: [N]) => {
  const p = fract(q.mul(vec3(0.1031, 0.103, 0.0973))).toVar() as N
  p.addAssign(dot(p, p.yxz.add(33.33)))
  return fract(p.xxy.add(p.yxx).mul(p.zyx))
}, { q: 'vec3', return: 'vec3' }) as (q: N) => N

/** Unit sphere hit in the atlas frame, before rotation. */
const celestialLocalNormal = Fn(([direction, disk]: [N, N]) => {
  const along = dot(direction, disk.xyz).toVar()
  const tanSq = max(0.0, float(1.0).sub(along.mul(along))).toVar()
  const hit = along.sub(sqrt(max(disk.w.mul(disk.w).sub(tanSq), 0)))
  const n = direction.mul(hit).sub(disk.xyz).mul(float(1).div(max(disk.w, 1e-5))).toVar()
  const upRef = select(abs(disk.y).lessThan(0.95), vec3(0, 1, 0), vec3(1, 0, 0))
  const right = normalize(cross(upRef, disk.xyz)).toVar()
  const up = cross(disk.xyz, right).toVar()
  return vec3(dot(n, right), dot(n, up), dot(n, disk.xyz.negate()))
}, { direction: 'vec3', disk: 'vec4', return: 'vec3' })

/** Resolve features smaller than a map cell on the rotating sphere. Both lighting
 * paths use the same full precision coordinates. No longitude seam in the noise.
 * The fourth channel fades the detail out before a disc gets too small to show it. */
const planetDetail = Fn(([ray, disk, bodyMeta, tint, mapped, enabled]: [N, N, N, N, N, N]) => {
  const result = vec4(0).toVar()
  // Evaluate derivatives outside the ray hit branch, including on WebGPU.
  const pixel = max(length(dFdy(ray)), 1e-6).toVar()
  const along = dot(ray, disk.xyz).toVar()
  const depth2 = disk.w.mul(disk.w).add(along.mul(along)).sub(1).toVar()
  const alpine = bodyMeta.z.greaterThan(.5).and(bodyMeta.z.lessThan(1.5))
  If(enabled.greaterThan(.5).and(tint.w.greaterThan(.5)).and(alpine.or(bodyMeta.y.greaterThanEqual(0)))
    .and(disk.w.greaterThan(pixel.mul(18)))
    .and(along.greaterThan(0)).and(depth2.greaterThan(0)), () => {
    const radius = disk.w.div(pixel).toVar()
    const local = celestialLocalNormal(ray, disk).toVar()
    const c = cos(bodyMeta.x), s = sin(bodyMeta.x)
    const p = vec3(local.x.mul(c).add(local.z.mul(s)), local.y, local.z.mul(c).sub(local.x.mul(s))).toVar()
    // Project onto different planes for successive scales so the poles and
    // the back of the planet don't repeat the front. Fade fine ridges at the limb.
    const span = radius.mul(clamp(sqrt(depth2).div(disk.w).mul(2), 0, 1)).toVar()
    const a = p.xy.add(p.z.mul(vec2(.57, -.38))).toVar()
    const b = p.yz.add(p.x.mul(vec2(-.65, .48))).toVar()
    const low = noiseFp32(a.mul(2.7).add(9.4)).toVar()
    const hills = noiseFp32(b.mul(7.5).add(low.mul(.85))).toVar()
    const crags = noiseFp32(a.mul(23).add(hills.mul(1.4))).toVar()
    const rock = noiseFp32(b.mul(73).add(crags)).mul(smoothstep(34, 110, span)).toVar()
    const relief = hills.mul(.34).add(crags.mul(.19)).add(rock.mul(.09)).toVar()
    const surface = vec3(mapped.rgb).toVar()
    If(alpine, () => {
      // Keep Alpine's mapped continents on High. On a phone the lowest
      // octave supplies the land mask without requiring a texture sampler.
      const sea = mapped.b.sub(mapped.g).div(mapped.b.add(.035))
      const coast = select(bodyMeta.y.greaterThanEqual(0), float(.26).sub(sea), low)
        .add(relief).toVar()
      const land = smoothstep(-.035, .035, coast)
      const water = mix(vec3(.009, .052, .16), vec3(.025, .23, .35), smoothstep(-.38, .01, coast))
      const pine = mix(vec3(.028, .098, .055), vec3(.24, .31, .125), smoothstep(-.12, .15, relief))
      const ridge = float(1).sub(abs(hills.add(crags.mul(.52)).add(rock.mul(.26)))).toVar()
      const cap = smoothstep(.65, .88, abs(p.y).add(relief.mul(.46)))
      const snow = smoothstep(.77, 1, ridge.add(low.mul(.28))).mul(smoothstep(.1, .38, coast))
      surface.assign(mix(mix(water, pine, land), vec3(.83, .9, .96), max(cap, snow)))
    })
    surface.mulAssign(float(1).add(crags.mul(.26)).add(rock.mul(.18)))
    If(alpine.or(bodyMeta.z.greaterThan(1.5).and(bodyMeta.z.lessThan(2.5))), () => {
      // Thin, broken fronts stretched along latitude and carried by the same spin.
      const front = vec2(p.x.sub(p.z.mul(.72)).mul(5).add(hills.mul(.78)),
        p.y.mul(9).add(low.mul(2)).add(hills.mul(.62))).toVar()
      const curl = noiseFp32(front).toVar()
      const cloud = curl.add(noiseFp32(front.mul(3.2).add(b.mul(6)).add(curl.mul(1.55))).mul(.64))
        .add(rock.mul(.25)).add(crags.mul(.24))
      surface.assign(mix(surface, vec3(.91, .96, 1), smoothstep(.22, .78, cloud).mul(.91)))
    })
    result.assign(vec4(surface, smoothstep(18, 48, radius)))
  })
  return result
}, { ray: 'vec3', disk: 'vec4', bodyMeta: 'vec4', tint: 'vec4', mapped: 'vec4', enabled: 'float', return: 'vec4' })

/** Pure leaf helper computing rotating equirectangular atlas UV on a hit celestial sphere (#545). */
export const celestialAtlasUvFn = Fn(([direction, disk, spin, slotIdx]: [N, N, N, N]) => {
  const local = celestialLocalNormal(direction, disk).toVar()
  const nx = local.x, ny = local.y, nz = local.z
  const uLocal = fract(atan(nx, nz).add(spin).mul(1 / (Math.PI * 2)).add(0.5))
  const vLocal = clamp(asin(clamp(ny, -1, 1)).mul(1 / Math.PI).add(0.5), 0.02, 0.98)
  const row = floor(slotIdx.mul(1 / SKY_ATLAS_COLS))
  const col = slotIdx.sub(row.mul(SKY_ATLAS_COLS))
  const uTile = col.add(mix(float(0.01), float(0.99), uLocal)).mul(1 / SKY_ATLAS_COLS)
  const vTile = row.add(mix(float(0.02), float(0.98), float(1).sub(vLocal))).mul(1 / SKY_ATLAS_ROWS)
  return vec2(uTile, vTile)
}, { direction: 'vec3', disk: 'vec4', spin: 'float', slotIdx: 'float', return: 'vec2' })

/** Hardware f16 celestial disc + globe shading (dpdx/dpdy in uniform control flow, sphere intersection f32, palettes/lighting f16). */
const celestialBodyDiscF16 = wgslFn(`
fn celestialBodyDiscF16(
  curCol : vec3<f32>, direction : vec3<f32>, disk : vec4<f32>, color : vec4<f32>,
  light : vec3<f32>, phase : f32, Fex : vec3<f32>, bg : vec3<f32>, behind : vec3<f32>, glare : vec3<f32>, sun : vec4<f32>,
  flags : vec4<f32>, vis : f32, bodyMeta : vec4<f32>, texSample : vec4<f32>, detail : vec4<f32>, soft : vec2<f32>
) -> vec3<f32> {
  let along = dot(direction, disk.xyz);
  let tanSq = max(0.0, 1.0 - along * along);
  let dist = sqrt(tanSq);
  let aa = max(abs(dpdx(dist)) + abs(dpdy(dist)), 0.00001);
  let lavaGlowWeight = max(bodyMeta.w, 0.0);
  let ringStrength = max(-bodyMeta.w, 0.0);
  let maxDist = select(disk.w, disk.w * 2.45, ringStrength > 0.001);
  if (flags.x <= 0.5 || along <= 0.0 || dist >= maxDist + aa) {
    return curCol;
  }
  let openAmt = flags.y;
  let shine = flags.w;
  let onDisc = dist < disk.w + aa;
  let hit = select(1.0, along - sqrt(max(disk.w * disk.w - tanSq, 0.0)), onDisc);
  let sunAlong = dot(disk.xyz, sun.xyz);
  let sunApart = select(2.0, sqrt(max(0.0, 1.0 - sunAlong * sunAlong)), sunAlong > 0.0);
  let front = bg + glare * smoothstep(disk.w - sun.w, disk.w + sun.w, sunApart);
  let bgH = vec3<f16>(clamp(front, vec3<f32>(0.0), vec3<f32>(65000.0)));
  let behindH = vec3<f16>(clamp(behind, vec3<f32>(0.0), vec3<f32>(65000.0)));
  let airFex = clamp(vec3<f16>(Fex) * f16(vis), vec3<f16>(0.0h), vec3<f16>(1.0h));

  // Optional procedural translucent ice rings (#1671), zero-cost uniform skip when ringStrength == 0.
  var ringAlphaBack : f32 = 0.0;
  var ringAlphaFront : f32 = 0.0;
  var ringThroughAir : vec3<f32> = curCol;
  if (ringStrength > 0.001) {
    let upRef = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(disk.y) < 0.95);
    let right = normalize(cross(upRef, disk.xyz));
    let up = cross(disk.xyz, right);
    let uAxis = -right * 0.352274 + up * 0.935897;
    let ringN = normalize(uAxis * 0.920505 - disk.xyz * 0.390731);
    let denom = dot(direction, ringN);
    if (abs(denom) > 0.05) {
      let tRing = dot(disk.xyz, ringN) / denom;
      if (tRing > 0.0) {
        let rel = direction * tRing - disk.xyz;
        let invR = 1.0 / max(disk.w, 1e-5);
        let rNorm = length(rel) * invR;
        let aaRing = aa * invR * 2.6;
        let edgeMask = smoothstep(1.62 - aaRing, 1.62 + aaRing, rNorm) * (1.0 - smoothstep(2.68 - aaRing, 2.68 + aaRing, rNorm));
        if (edgeMask > 0.001) {
          let innerVeil = smoothstep(1.62, 1.88, rNorm);
          let ringlets = 0.72 + 0.20 * sin(rNorm * 46.0) * cos(rNorm * 24.0 + 0.8) + 0.08 * sin(rNorm * 95.0);
          let bBand = 0.22 + 0.66 * innerVeil * ringlets;
          let aFade = 1.0 - 0.34 * smoothstep(2.31, 2.68, rNorm);
          let cassiniD = (rNorm - 2.28) * (1.0 / 0.032);
          let cassini = 1.0 - 0.90 * exp(-min(cassiniD * cassiniD, 16.0));
          let enckeD = (rNorm - 2.53) * (1.0 / 0.014);
          let encke = 1.0 - 0.48 * exp(-min(enckeD * enckeD, 16.0));
          let density = clamp(bBand * aFade * cassini * encke, 0.0, 1.0);
          let alongL = dot(rel, light);
          let perpL = length(rel - light * alongL) * invR;
          let shadow = select(1.0, smoothstep(0.93, 1.06, perpL), alongL < 0.0);
          let sunOnRing = 0.34 + 0.66 * (0.45 + 0.55 * abs(dot(ringN, light)));
          let ringTint = mix(vec3<f16>(0.93h, 0.96h, 1.00h), vec3<f16>(0.72h, 0.89h, 1.00h), f16(smoothstep(1.62, 2.68, rNorm)));
          let ringLit = ringTint * f16((0.04 + 0.96 * shadow) * sunOnRing * 0.78);
          ringThroughAir = vec3<f32>(bgH + (ringLit - behindH) * airFex);
          let aTotal = clamp(edgeMask * density * ringStrength * 0.84, 0.0, 0.88);
          if (tRing < hit) {
            ringAlphaFront = aTotal;
          } else {
            ringAlphaBack = aTotal;
          }
        }
      }
    }
  }

  var res = curCol;
  if (ringAlphaBack > 0.001) {
    res = mix(res, ringThroughAir, ringAlphaBack * openAmt);
  }
  if (onDisc) {
    let limb = f16(1.0 - smoothstep(disk.w - aa, disk.w + aa, dist));
    let n = (direction * hit - disk.xyz) / disk.w;
    let style = bodyMeta.z;
    let isIce = style > 3.5 && style < 4.5;
    let isArid = style > 4.5 && style < 5.5;
    var albedo : vec3<f16> = vec3<f16>(0.0h);
    var nightEmissive : f16 = 0.0h;
    if (bodyMeta.y >= 0.0) {
      albedo = vec3<f16>(texSample.rgb);
      nightEmissive = f16(texSample.a);
    } else {
      let cSpin = cos(bodyMeta.x);
      let sSpin = sin(bodyMeta.x);
      let nr = vec3<f32>(n.x * cSpin - n.z * sSpin, n.y, n.x * sSpin + n.z * cSpin);
      let p1 = nr * 4.2;
      let coarse = f16(dot(sin(p1), cos(p1.yzx + vec3<f32>(0.7, 2.5, 1.3))));
      let p2 = nr.zxy * 12.7 + f32(coarse) * 0.7;
      let fine = f16(dot(sin(p2), cos(p2.yzx + vec3<f32>(0.7, 2.5, 1.3))));
      let terrain = coarse + fine * 0.34h;
      let cw = f16(color.w);
      if (cw < 0.001h) {
        if (isIce) {
          let p3 = nr.yzx * 26.5 + vec3<f32>(f32(fine), -f32(coarse), f32(fine)) * 0.45;
          let micro = f16(dot(sin(p3), cos(p3.yzx + vec3<f32>(1.9, 0.4, 2.7))));
          let p4 = nr.zxy * 52.0 + vec3<f32>(f32(micro)) * 0.35;
          let grain = f16(dot(sin(p4), cos(p4.yzx + vec3<f32>(2.3, 1.1, 0.6))));
          // Broad subtle glacial maria basins vs bright frosted highlands + crisp fine micro-craters and Europa lineae.
          let basin = smoothstep(-0.30h, 0.18h, coarse * 0.72h + fine * 0.28h + micro * 0.10h);
          let mariaCol = mix(vec3<f16>(0.42h, 0.52h, 0.63h), vec3<f16>(0.80h, 0.86h, 0.92h), basin);
          let cGrid1 = fract(nr * 7.8 + f32(coarse) * 0.24) - 0.5;
          let cDist1 = length(cGrid1);
          let cGrid2 = fract(nr.yzx * 16.5 + f32(fine) * 0.22) - 0.5;
          let cDist2 = length(cGrid2);
          let bowl1 = f16(smoothstep(0.08, 0.24, cDist1));
          let rimD1 = (cDist1 - 0.24) * (1.0 / 0.028);
          let rim1 = f16(exp(-min(rimD1 * rimD1, 16.0)));
          let bowl2 = f16(smoothstep(0.07, 0.22, cDist2));
          let rimD2 = (cDist2 - 0.22) * (1.0 / 0.026);
          let rim2 = f16(exp(-min(rimD2 * rimD2, 16.0)));
          let craterShade = mix(0.84h, 1.0h, bowl1 * (0.45h + 0.55h * bowl2));
          let craterFrost = (rim1 * 0.18h + rim2 * 0.13h) * (0.40h + 0.60h * basin);
          let lineae = (1.0h - smoothstep(0.0h, 0.045h, abs(coarse + fine * 0.34h + micro * 0.08h))) * smoothstep(-0.15h, 0.50h, fine);
          let relief = 1.0h + micro * 0.055h + grain * 0.030h;
          albedo = mix(mariaCol * craterShade, vec3<f16>(0.94h, 0.97h, 1.00h), min(craterFrost, 0.55h)) * relief;
          albedo = mix(albedo, vec3<f16>(0.52h, 0.72h, 0.88h), lineae * 0.28h);
        } else {
          albedo = mix(vec3<f16>(0.38h, 0.40h, 0.43h), vec3<f16>(0.80h, 0.79h, 0.76h), smoothstep(-0.8h, 0.44h, terrain)) * (fine * 0.06h + 1.0h);
        }
      } else {
        var globe : vec3<f16> = vec3<f16>(0.0h);
        if (style > 0.5 && style < 1.5) {
          let pine = mix(vec3<f16>(0.07h, 0.16h, 0.11h), vec3<f16>(0.24h, 0.30h, 0.24h), smoothstep(-0.05h, 0.50h, terrain));
          let alpineSnow = smoothstep(0.12h, 0.54h, terrain + fine * 0.35h);
          let alpineLand = mix(pine, vec3<f16>(0.88h, 0.92h, 0.96h), alpineSnow);
          let baseAlpine = mix(vec3<f16>(0.025h, 0.09h, 0.22h), alpineLand, smoothstep(-0.18h, 0.06h, terrain));
          let polarCap = smoothstep(0.56h, 0.80h, f16(abs(n.y)) + coarse * 0.08h);
          globe = mix(baseAlpine, vec3<f16>(0.92h, 0.95h, 0.99h), polarCap);
        } else if (style > 1.5 && style < 2.5) {
          let lagoon = mix(vec3<f16>(0.02h, 0.24h, 0.42h), vec3<f16>(0.12h, 0.72h, 0.68h), smoothstep(-0.55h, 0.0h, terrain));
          let island = mix(vec3<f16>(0.82h, 0.76h, 0.54h), vec3<f16>(0.18h, 0.54h, 0.22h), smoothstep(0.06h, 0.32h, terrain));
          let baseArch = mix(lagoon, island, smoothstep(-0.02h, 0.14h, terrain));
          let wisps = smoothstep(0.68h, 1.40h, fine + f16(sin(nr.y * 19.0 + f32(coarse))) * 0.58h);
          globe = mix(baseArch, vec3<f16>(0.95h, 0.97h, 1.0h), wisps * 0.55h);
        } else if (style > 2.5 && style < 3.5) {
          let crust = mix(vec3<f16>(0.04h, 0.03h, 0.05h), vec3<f16>(color.rgb) * 0.55h, smoothstep(-0.2h, 0.4h, terrain));
          let seam = (1.0h - smoothstep(0.0h, 0.14h, abs(terrain))) * smoothstep(-0.2h, 0.4h, fine);
          globe = mix(crust, vec3<f16>(1.0h, 0.36h, 0.08h), seam * 0.85h);
          nightEmissive = seam;
        } else if (isIce) {
          let iceSheet = mix(vec3<f16>(0.28h, 0.54h, 0.70h), vec3<f16>(0.72h, 0.84h, 0.92h), smoothstep(-0.55h, 0.12h, terrain));
          let frostRidge = smoothstep(0.08h, 0.48h, terrain + fine * 0.32h);
          let fissure = (1.0h - smoothstep(0.0h, 0.12h, abs(terrain + 0.12h))) * smoothstep(-0.15h, 0.45h, fine);
          let polarIce = smoothstep(0.46h, 0.78h, f16(abs(n.y)) + coarse * 0.08h);
          globe = mix(mix(iceSheet, vec3<f16>(0.91h, 0.96h, 1.00h), max(frostRidge, polarIce * 0.85h)), vec3<f16>(0.08h, 0.24h, 0.42h), fissure * 0.65h);
        } else if (isArid) {
          let canyon = mix(vec3<f16>(0.16h, 0.055h, 0.035h), vec3<f16>(0.50h, 0.16h, 0.06h), smoothstep(-0.60h, -0.05h, terrain));
          let plateau = mix(vec3<f16>(0.68h, 0.29h, 0.11h), vec3<f16>(0.83h, 0.52h, 0.25h), smoothstep(0.05h, 0.55h, terrain + fine * 0.25h));
          let aridBase = mix(canyon, plateau, smoothstep(-0.12h, 0.16h, terrain));
          let dustBand = smoothstep(0.55h, 1.35h, fine + f16(sin(nr.y * 14.0 + f32(coarse))) * 0.45h);
          globe = mix(mix(aridBase, vec3<f16>(color.rgb), 0.20h), vec3<f16>(0.84h, 0.58h, 0.36h), dustBand * 0.32h);
        } else {
          let land = mix(vec3<f16>(color.rgb), vec3<f16>(0.23h, 0.48h, 0.28h), 0.55h);
          let seaLand = mix(vec3<f16>(0.035h, 0.17h, 0.34h), land, smoothstep(-0.10h, 0.12h, terrain));
          let clouds = smoothstep(0.58h, 1.42h, fine + f16(sin(nr.y * 19.0 + f32(coarse))) * 0.58h);
          globe = mix(seaLand, vec3<f16>(0.90h, 0.93h, 1.0h), clouds * 0.85h);
        }
        if (cw > 0.999h) {
          albedo = globe;
        } else {
          let lunar = mix(vec3<f16>(0.38h, 0.40h, 0.43h), vec3<f16>(0.80h, 0.79h, 0.76h), smoothstep(-0.8h, 0.44h, terrain)) * (fine * 0.06h + 1.0h);
          albedo = mix(lunar, globe, cw);
        }
      }
    }
    albedo = mix(albedo, vec3<f16>(detail.rgb), f16(detail.w));
    let ndotl = f16(dot(n, light));
    // A soft terminator (issue 640, sky.bodyTerminatorSoftness): Lambert outside a band of half width
    // soft.x round the line, (n.l + w)^2 / 4w inside it, so value and slope run on without a step.
    let sw = f16(soft.x);
    var lit = max(ndotl, 0.0h);
    if (sw > 0.0h && ndotl < sw) { let a = max(ndotl + sw, 0.0h); lit = a * a / (4.0h * sw); }
    let rimF = 1.0h - clamp(f16(dot(n, -direction)), 0.0h, 1.0h);
    let atmoWeight = clamp(f16(color.w), 0.0h, 1.0h);
    let iceMoonRim = select(0.0h, 0.34h, isIce && atmoWeight < 0.001h);
    let rim = rimF * rimF * rimF * lit * max(atmoWeight, iceMoonRim);
    let termDelta = (ndotl + 0.02h) * f16(1.0 / 0.14);
    let termBand = exp(-min(termDelta * termDelta, 16.0h)) * atmoWeight;
    let rimCol = select(select(vec3<f16>(0.23h, 0.52h, 0.86h), vec3<f16>(0.42h, 0.78h, 0.98h), isIce), vec3<f16>(0.76h, 0.44h, 0.26h), isArid);
    let twilightCol = select(select(vec3<f16>(0.52h, 0.22h, 0.09h), vec3<f16>(0.18h, 0.44h, 0.62h), isIce), vec3<f16>(0.60h, 0.25h, 0.11h), isArid);
    let twilightScatter = twilightCol * (termBand * 0.45h);
    let nightSide = 1.0h - smoothstep(-0.16h, 0.16h, ndotl);
    let lavaGlow = vec3<f16>(1.15h, 0.36h, 0.08h) * (nightEmissive * f16(lavaGlowWeight) * nightSide * 0.65h);
    var fill : vec3<f16> = vec3<f16>(0.025h);
    if (shine > 0.0) {
      let unlit = 1.0h - clamp(f16(phase), 0.0h, 1.0h);
      let bounce = (clamp(f16(-dot(n, disk.xyz)), 0.0h, 1.0h) * 0.86h + 0.14h) * (unlit * unlit);
      let w = clamp(f16(shine), 0.0h, 1.0h) * (1.0h - smoothstep(0.0h, 0.2h, lit));
      fill = mix(vec3<f16>(0.03h), vec3<f16>(0.035h, 0.061h, 0.099h) * bounce + 0.008h, w);
    }
    let nightLift = f16(soft.y) * (1.0h - min(lit, 1.0h));
    let surface = albedo * (lit * 0.97h + fill + nightLift) + rimCol * rim + twilightScatter + lavaGlow;
    // The globe hides only what is behind the air (issue 1061).
    let throughAir = bgH + (surface - behindH) * airFex;
    res = mix(res, vec3<f32>(throughAir), f32(limb) * openAmt);
  }
  if (ringAlphaFront > 0.001) {
    res = mix(res, ringThroughAir, ringAlphaFront * openAmt);
  }
  return res;
}
`)

/** Pure leaf WGSL helper for celestial body disc + surface shading (shared across all MAX_CELESTIAL_BODIES slots). */
const celestialBodyDiscFp32Fn = Fn(([curCol, direction, disk, color, light, phase, Fex, bg, behind, glare, sun, flags, vis, bodyMeta, texSample, detail, soft]: [N, N, N, N, N, N, N, N, N, N, N, N, N, N, N, N, N]) => {
  const out = vec3(curCol).toVar()
  const skyNeedOn = flags.x.greaterThan(0.5)
  const openAmt = flags.y
  const shine = flags.w
  const along = dot(direction, disk.xyz).toVar()
  const tanSq = max(0.0, float(1.0).sub(along.mul(along))).toVar()
  const distance = sqrt(tanSq).toVar()
  const aa = max(abs(dFdx(distance)).add(abs(dFdy(distance))), 0.00001).toVar()
  const lavaGlowWeight = max(bodyMeta.w, 0.0).toVar()
  const ringStrength = max(bodyMeta.w.negate(), 0.0).toVar()
  const maxDist = select(ringStrength.greaterThan(0.001), disk.w.mul(2.45), disk.w).toVar()
  // Skip limb smoothstep and globe shading on >99% of sky pixels outside the moon/ring footprint.
  If(skyNeedOn.and(along.greaterThan(0)).and(distance.lessThan(maxDist.add(aa))), () => {
    const onDisc = distance.lessThan(disk.w.add(aa))
    const hit = select(onDisc, along.sub(sqrt(max(disk.w.mul(disk.w).sub(tanSq), 0))), float(1.0)).toVar()
    const sunAlong = dot(disk.xyz, sun.xyz).toVar()
    const sunApart = select(sunAlong.greaterThan(0), sqrt(max(0, float(1).sub(sunAlong.mul(sunAlong)))), 2)
    const front = max(bg.add(glare.mul(smoothstep(disk.w.sub(sun.w), disk.w.add(sun.w), sunApart))), 0).toVar()
    const airFex = vis.mul(Fex).toVar()

    // Optional procedural translucent ice rings (#1671), zero-cost uniform skip when ringStrength == 0.
    const ringAlphaBack = float(0).toVar()
    const ringAlphaFront = float(0).toVar()
    const ringThroughAir = vec3(out).toVar()
    If(ringStrength.greaterThan(0.001), () => {
      const upRef = select(abs(disk.y).lessThan(0.95), vec3(0, 1, 0), vec3(1, 0, 0))
      const right = normalize(cross(upRef, disk.xyz)).toVar()
      const up = cross(disk.xyz, right).toVar()
      const uAxis = right.mul(-0.352274).add(up.mul(0.935897))
      const ringN = normalize(uAxis.mul(0.920505).sub(disk.xyz.mul(0.390731))).toVar()
      const denom = dot(direction, ringN).toVar()
      If(abs(denom).greaterThan(0.05), () => {
        const tRing = dot(disk.xyz, ringN).div(denom).toVar()
        If(tRing.greaterThan(0), () => {
          const rel = direction.mul(tRing).sub(disk.xyz).toVar()
          const invR = float(1).div(max(disk.w, 1e-5)).toVar()
          const rNorm = length(rel).mul(invR).toVar()
          const aaRing = aa.mul(invR).mul(2.6).toVar()
          const edgeMask = smoothstep(float(1.62).sub(aaRing), float(1.62).add(aaRing), rNorm)
            .mul(float(1).sub(smoothstep(float(2.68).sub(aaRing), float(2.68).add(aaRing), rNorm))).toVar()
          If(edgeMask.greaterThan(0.001), () => {
            const innerVeil = smoothstep(1.62, 1.88, rNorm)
            const ringlets = float(0.72).add(sin(rNorm.mul(46.0)).mul(cos(rNorm.mul(24.0).add(0.8))).mul(0.20)).add(sin(rNorm.mul(95.0)).mul(0.08))
            const bBand = float(0.22).add(innerVeil.mul(0.66).mul(ringlets))
            const aFade = float(1).sub(smoothstep(2.31, 2.68, rNorm).mul(0.34))
            const cassiniD = rNorm.sub(2.28).mul(1 / 0.032).toVar()
            const cassini = float(1).sub(exp(min(cassiniD.mul(cassiniD), 16.0).negate()).mul(0.90))
            const enckeD = rNorm.sub(2.53).mul(1 / 0.014).toVar()
            const encke = float(1).sub(exp(min(enckeD.mul(enckeD), 16.0).negate()).mul(0.48))
            const density = clamp(bBand.mul(aFade).mul(cassini).mul(encke), 0, 1)
            const alongL = dot(rel, light).toVar()
            const perpL = length(rel.sub(light.mul(alongL))).mul(invR)
            const shadow = select(alongL.lessThan(0), smoothstep(0.93, 1.06, perpL), float(1.0))
            const sunOnRing = float(0.34).add(float(0.45).add(abs(dot(ringN, light)).mul(0.55)).mul(0.66))
            const ringTint = mix(vec3(0.93, 0.96, 1.00), vec3(0.72, 0.89, 1.00), smoothstep(1.62, 2.68, rNorm))
            const ringLit = ringTint.mul(float(0.04).add(shadow.mul(0.96)).mul(sunOnRing).mul(0.78))
            ringThroughAir.assign(front.add(ringLit.sub(behind).mul(airFex)))
            const aTotal = clamp(edgeMask.mul(density).mul(ringStrength).mul(0.84), 0, 0.88).toVar()
            If(tRing.lessThan(hit), () => {
              ringAlphaFront.assign(aTotal)
            }).Else(() => {
              ringAlphaBack.assign(aTotal)
            })
          })
        })
      })
    })

    If(ringAlphaBack.greaterThan(0.001), () => {
      out.addAssign(ringThroughAir.sub(out).mul(ringAlphaBack.mul(openAmt)))
    })

    If(onDisc, () => {
      const limb = float(1).sub(smoothstep(disk.w.sub(aa), disk.w.add(aa), distance))
      const n = direction.mul(hit).sub(disk.xyz).mul(float(1).div(disk.w)).toVar() as N
      const style = bodyMeta.z.toVar()
      const isIce = style.greaterThan(3.5).and(style.lessThan(4.5))
      const isArid = style.greaterThan(4.5).and(style.lessThan(5.5))
      const albedo = vec3(0).toVar()
      const nightEmissive = float(0).toVar()
      // Textured High+ planet atlas (#545): real procedural world map rotating around polar axis.
      If(bodyMeta.y.greaterThanEqual(0), () => {
        albedo.assign(texSample.rgb)
        nightEmissive.assign(texSample.a)
      }).Else(() => {
        // Fast analytic globe fallback (Minimal/Low/Medium and moonlets/trojans), with differentiated
        // Alpine, Archipelago, Obsidian/Volcanic, Ice (#1632), and Arid (#1632) palettes.
        const cSpin = cos(bodyMeta.x).toVar()
        const sSpin = sin(bodyMeta.x).toVar()
        const nr = vec3(n.x.mul(cSpin).sub(n.z.mul(sSpin)), n.y, n.x.mul(sSpin).add(n.z.mul(cSpin))).toVar()
        const field = (p: N) => { const pv = vec3(p).toVar(); return dot(sin(pv), cos(vec3(pv.yzx).add(vec3(0.7, 2.5, 1.3)))) }
        const coarse = field(nr.mul(4.2)).toVar()
        const fine = field(nr.zxy.mul(12.7).add(coarse.mul(0.7))).toVar()
        const terrain = coarse.add(fine.mul(0.34)).toVar()
        If(color.w.lessThan(0.001), () => {
          If(isIce, () => {
            const p3 = nr.yzx.mul(26.5).add(vec3(fine, coarse.negate(), fine).mul(0.45)).toVar()
            const micro = dot(sin(p3), cos(vec3(p3.yzx).add(vec3(1.9, 0.4, 2.7)))).toVar()
            const p4 = nr.zxy.mul(52.0).add(vec3(micro).mul(0.35)).toVar()
            const grain = dot(sin(p4), cos(vec3(p4.yzx).add(vec3(2.3, 1.1, 0.6)))).toVar()
            const basin = smoothstep(-0.30, 0.18, coarse.mul(0.72).add(fine.mul(0.28)).add(micro.mul(0.10))).toVar()
            const mariaCol = mix(vec3(0.42, 0.52, 0.63), vec3(0.80, 0.86, 0.92), basin)
            const cGrid1 = fract(nr.mul(7.8).add(coarse.mul(0.24))).sub(0.5)
            const cDist1 = length(cGrid1).toVar()
            const cGrid2 = fract(nr.yzx.mul(16.5).add(fine.mul(0.22))).sub(0.5)
            const cDist2 = length(cGrid2).toVar()
            const bowl1 = smoothstep(0.08, 0.24, cDist1)
            const rimD1 = cDist1.sub(0.24).mul(1 / 0.028).toVar()
            const rim1 = exp(min(rimD1.mul(rimD1), 16.0).negate())
            const bowl2 = smoothstep(0.07, 0.22, cDist2)
            const rimD2 = cDist2.sub(0.22).mul(1 / 0.026).toVar()
            const rim2 = exp(min(rimD2.mul(rimD2), 16.0).negate())
            const craterShade = mix(0.84, 1.0, bowl1.mul(float(0.45).add(bowl2.mul(0.55))))
            const craterFrost = rim1.mul(0.18).add(rim2.mul(0.13)).mul(float(0.40).add(basin.mul(0.60)))
            const lineae = float(1).sub(smoothstep(0.0, 0.045, abs(coarse.add(fine.mul(0.34)).add(micro.mul(0.08))))).mul(smoothstep(-0.15, 0.50, fine))
            const relief = float(1).add(micro.mul(0.055)).add(grain.mul(0.030))
            const iceMoon = mix(mariaCol.mul(craterShade), vec3(0.94, 0.97, 1.00), min(craterFrost, 0.55)).mul(relief)
            albedo.assign(mix(iceMoon, vec3(0.52, 0.72, 0.88), lineae.mul(0.28)))
          }).Else(() => {
            albedo.assign(mix(vec3(0.38, 0.4, 0.43), vec3(0.8, 0.79, 0.76), hermite(terrain, -0.8, 1 / 1.24)).mul(fine.mul(0.06).add(1)))
          })
        }).Else(() => {
          const globe = vec3(0).toVar()
          If(style.greaterThan(0.5).and(style.lessThan(1.5)), () => {
            // Alpine: prominent white polar ice caps, snow-capped ridges, deep slate-pine & cold indigo sea.
            const pine = mix(vec3(0.07, 0.16, 0.11), vec3(0.24, 0.30, 0.24), hermite(terrain, -0.05, 1 / 0.55))
            const alpineSnow = hermite(terrain.add(fine.mul(0.35)), 0.12, 1 / 0.42)
            const alpineLand = mix(pine, vec3(0.88, 0.92, 0.96), alpineSnow)
            const coldSea = vec3(0.025, 0.09, 0.22)
            const baseAlpine = mix(coldSea, alpineLand, hermite(terrain, -0.18, 1 / 0.24))
            const polarCap = hermite(abs(n.y).add(coarse.mul(0.08)), 0.56, 1 / 0.24)
            globe.assign(mix(baseAlpine, vec3(0.92, 0.95, 0.99), polarCap))
          }).ElseIf(style.greaterThan(1.5).and(style.lessThan(2.5)), () => {
            // Archipelago: vivid tropical turquoise lagoons, bright emerald & warm sand atolls, zero polar ice.
            const lagoon = mix(vec3(0.02, 0.24, 0.42), vec3(0.12, 0.72, 0.68), hermite(terrain, -0.55, 1 / 0.55))
            const island = mix(vec3(0.82, 0.76, 0.54), vec3(0.18, 0.54, 0.22), hermite(terrain, 0.06, 1 / 0.26))
            const baseArch = mix(lagoon, island, hermite(terrain, -0.02, 1 / 0.16))
            const wisps = hermite(fine.add(sin(nr.y.mul(19).add(coarse)).mul(0.58)), 0.68, 1 / 0.72)
            globe.assign(mix(baseArch, vec3(0.95, 0.97, 1.0), wisps.mul(0.55)))
          }).ElseIf(style.greaterThan(2.5).and(style.lessThan(3.5)), () => {
            // Volcanic / Obsidian: dark basalt crust with glowing molten fissures.
            const crust = mix(vec3(0.04, 0.03, 0.05), color.rgb.mul(0.55), hermite(terrain, -0.2, 1 / 0.6))
            const seam = invHermite(abs(terrain), 0.0, 1 / 0.14).mul(hermite(fine, -0.2, 1 / 0.6))
            globe.assign(mix(crust, vec3(1.0, 0.36, 0.08), seam.mul(0.85)))
            nightEmissive.assign(seam)
          }).ElseIf(isIce, () => {
            // Ice / Glacial (#1632): pale glacier-blue shelves, deep blue ice fissures, and frost-white ridges.
            const iceSheet = mix(vec3(0.28, 0.54, 0.70), vec3(0.72, 0.84, 0.92), hermite(terrain, -0.55, 1 / 0.67))
            const frostRidge = hermite(terrain.add(fine.mul(0.32)), 0.08, 1 / 0.40)
            const fissure = invHermite(abs(terrain.add(0.12)), 0.0, 1 / 0.12).mul(hermite(fine, -0.15, 1 / 0.60))
            const polarIce = hermite(abs(n.y).add(coarse.mul(0.08)), 0.46, 1 / 0.32)
            globe.assign(mix(mix(iceSheet, vec3(0.91, 0.96, 1.00), max(frostRidge, polarIce.mul(0.85))), vec3(0.08, 0.24, 0.42), fissure.mul(0.65)))
          }).ElseIf(isArid, () => {
            // Arid (Ares / Desert / Badlands, #1632): rusty ochre-red canyons, warm sandstone plateaus, dusty highlands.
            const canyon = mix(vec3(0.16, 0.055, 0.035), vec3(0.50, 0.16, 0.06), hermite(terrain, -0.60, 1 / 0.55))
            const plateau = mix(vec3(0.68, 0.29, 0.11), vec3(0.83, 0.52, 0.25), hermite(terrain.add(fine.mul(0.25)), 0.05, 1 / 0.50))
            const aridBase = mix(canyon, plateau, hermite(terrain, -0.12, 1 / 0.28))
            const dustBand = hermite(fine.add(sin(nr.y.mul(14).add(coarse)).mul(0.45)), 0.55, 1 / 0.80)
            globe.assign(mix(mix(aridBase, color.rgb, 0.20), vec3(0.84, 0.58, 0.36), dustBand.mul(0.32)))
          }).Else(() => {
            const land = mix(color.rgb, vec3(0.23, 0.48, 0.28), 0.55)
            const seaLand = mix(vec3(0.035, 0.17, 0.34), land, hermite(terrain, -0.1, 1 / 0.22))
            const clouds = hermite(fine.add(sin(nr.y.mul(19).add(coarse)).mul(0.58)), 0.58, 1 / 0.84)
            globe.assign(mix(seaLand, vec3(0.9, 0.93, 1), clouds.mul(0.85)))
          })
          If(color.w.greaterThan(0.999), () => {
            albedo.assign(globe)
          }).Else(() => {
            const lunar = mix(vec3(0.38, 0.4, 0.43), vec3(0.8, 0.79, 0.76), hermite(terrain, -0.8, 1 / 1.24)).mul(fine.mul(0.06).add(1))
            albedo.assign(mix(lunar, globe, color.w))
          })
        })
      })
      albedo.assign(mix(albedo, detail.rgb, detail.w))
      const ndotl = dot(n, light).toVar()
      // A soft terminator (issue 640, sky.bodyTerminatorSoftness): see the f16 copy above.
      const lit = max(ndotl, 0).toVar()
      If(soft.x.greaterThan(0).and(ndotl.lessThan(soft.x)), () => {
        const a = max(ndotl.add(soft.x), 0)
        lit.assign(a.mul(a).div(soft.x.mul(4)))
      })
      const rimF = float(1).sub(clamp(dot(n, direction.negate()), 0, 1)).toVar()
      const atmoWeight = clamp(color.w, 0, 1).toVar()
      const iceMoonRim = select(isIce.and(atmoWeight.lessThan(0.001)), float(0.34), float(0))
      const rim = rimF.mul(rimF).mul(rimF).mul(lit).mul(max(atmoWeight, iceMoonRim))
      // Atmospheric limb and terminator scatter tinted for Ice (cool cyan) and Arid (dusty ochre) (#545, #1632).
      const termDelta = ndotl.add(0.02).mul(1 / 0.14).toVar()
      const termBand = exp(termDelta.mul(termDelta).negate()).mul(atmoWeight)
      const rimCol = select(isArid, vec3(0.76, 0.44, 0.26), select(isIce, vec3(0.42, 0.78, 0.98), vec3(0.23, 0.52, 0.86)))
      const twilightCol = select(isArid, vec3(0.60, 0.25, 0.11), select(isIce, vec3(0.18, 0.44, 0.62), vec3(0.52, 0.22, 0.09)))
      const twilightScatter = twilightCol.mul(termBand.mul(0.45))
      // Subtle night-side lava seam self-emission on Obsidian / Volcanic dark hemispheres (#545).
      const nightSide = invHermite(ndotl, -0.16, 1 / 0.32)
      const lavaGlow = vec3(1.15, 0.36, 0.08).mul(nightEmissive.mul(lavaGlowWeight).mul(nightSide).mul(0.65))
      const fill = vec3(0.025).toVar()
      If(shine.greaterThan(0), () => { fill.assign(earthshineNode(n, disk.xyz, phase, shine, lit)) })
      const nightLift = soft.y.mul(float(1).sub(min(lit, 1)))
      const surface = albedo.mul(lit.mul(0.97).add(fill).add(nightLift)).add(rimCol.mul(rim)).add(twilightScatter).add(lavaGlow)
      // Air stays in front of the opaque globe: only the night behind it is hidden. See the f16 copy above.
      const throughAir = front.add(surface.sub(behind).mul(airFex))
      out.addAssign(throughAir.sub(out).mul(limb.mul(openAmt)))
    })

    If(ringAlphaFront.greaterThan(0.001), () => {
      out.addAssign(ringThroughAir.sub(out).mul(ringAlphaFront.mul(openAmt)))
    })
  })
  return out
}, {
  curCol: 'vec3', direction: 'vec3', disk: 'vec4', color: 'vec4', light: 'vec3',
  phase: 'float', Fex: 'vec3', bg: 'vec3', behind: 'vec3', glare: 'vec3', sun: 'vec4', flags: 'vec4', vis: 'float', bodyMeta: 'vec4', texSample: 'vec4', detail: 'vec4', soft: 'vec2', return: 'vec3',
})

/**
 * The other worlds' terminator (issue 640): (half width of the soft band in n.l, night-side lift), from
 * sky.bodyTerminatorSoftness and sky.bodyNightLift, read once a frame. Softness S gives w = 0.135 (S - 1),
 * which widens the band from black to an eighth of full light about S times: 7 degrees at 1, 26 at 4, 55 at 8.
 */
const bodyTerminatorValue = new Vector2(0, 0)
const bodyTerminatorU = uniform(bodyTerminatorValue).setGroup(renderGroup).onRenderUpdate(() =>
  bodyTerminatorValue.set(0.135 * Math.max(0, skyBodyTerminatorSoftness.value - 1), Math.max(0, skyBodyNightLift.value)))

export const callCelestialBodyDisc = (
  curCol: N, direction: N, disk: N, color: N, light: N, phase: N, Fex: N, bg: N, behind: N, glare: N, sun: N, flags: N, vis: N, bodyMeta: N, texSample: N,
): N => Fn((_: unknown[], builder: N) => {
  const detail = planetDetail(direction, disk, bodyMeta, color, texSample, flags.x).toVar('skyPlanetDetail')
  if (useShaderF16(builder)) {
    enableF16(builder)
    return celestialBodyDiscF16({ curCol, direction, disk, color, light, phase, Fex, bg, behind, glare, sun, flags, vis, bodyMeta, texSample, detail, soft: bodyTerminatorU }) as N
  }
  return celestialBodyDiscFp32Fn(curCol, direction, disk, color, light, phase, Fex, bg, behind, glare, sun, flags, vis, bodyMeta, texSample, detail, bodyTerminatorU)
})()

/** The sky's cloud layer settings, as nodes. AlienSkyMesh passes its uniforms. */
export interface SkyCloudInputs {
  coverage: N; density: N; scale: N; elevation: N; speed: N; offset: N
  /** The eye, for the painted deck (sky.paintedDeck). Absent, the deck's own record of the player's camera. */
  origin?: N
  /** Fair Sierra daylight. The dome, reflection cube and solar masks read the same field. */
  glacialSheets?: N
  /** Optional CPU-precomputed per-frame uniforms: 1 / (0.03 + 0.06 * elevation) and scale / (1 - 0.9 * elevation). */
  invFadeTop?: N; scaleOverElev?: N
  /** Optional Mire Bioluminescent Spore-Veil cloud stretch (0 off, > 0 layered horizontal vapour veils, #1321). */
  mireStretch?: N
  /** The dome draws the map of High's clouds itself (sky.cloudMap): only its own layer is wanted here. */
  ownOnly?: boolean
}
/**
 * The sky's cloud layer toward a unit world direction: its noise, the coverage threshold,
 * the soft mask and its opacity. One definition for the sky shader that draws the clouds and
 * the sun shaft mask that lets them block the sun (src/fx/post/PostChain.ts), so beams fall
 * through the gaps the player sees. Opacity is 0 below the horizon and with no cover.
 * `shell` is the layer's place on the planet's shell of air, for a caller that has it already.
 */
export function skyCloudField(direction: N, c: SkyCloudInputs, shell: { dir: N; fade: N } = cloudShellNode(direction), leanOctaves = false): { noise: N; threshold: N; mask: N; fade: N; opacity: N } {
  // On the planet's shell of air the layer is a sphere round the planet (atmoNodes.cloudShellNode).
  const fade = Fn(() => {
    const f = float(0).toVar() as N
    If(atmoOn, () => {
      f.assign(shell.fade)
    }).ElseIf(direction.y.greaterThan(0), () => {
      if (c.invFadeTop) {
        f.assign(smoothstep(0.0, 1.0, direction.y.mul(c.invFadeTop)))
      } else {
        const top = add(0.03, mul(0.06, c.elevation))
        f.assign(smoothstep(0.0, top, direction.y))
      }
    })
    return f
  })().toVar() as N
  const cloudNoise = float(0.0).toVar() as N
  const threshold = float(1.0).toVar() as N
  const mask = float(0.0).toVar() as N
  const opacity = float(0.0).toVar() as N
  // With the painted deck on (sky.paintedDeck above 0, issue 954) the deck is this field: one definition
  // for the clouds the dome paints and for the sun shaft mask and glare that read them, so the sun is
  // covered or clear alike. Chosen here in JavaScript, when the graph is built: at 0 nothing of the deck
  // is in the shader, and with a look chosen the dome's own noise is not in it either. Every graph that
  // calls this is rebuilt behind the settings veil when the selector changes (the dome's by its build
  // flags, the post chain's by paintedDeckKey in its build key).
  const painted = paintedDeckBuilt() ? domePaintedDeck() : null
  if (painted) {
    If((painted.mode as N).greaterThan(0.5).and(c.coverage.greaterThan(0.0)), () => {
      const cover = painted.opacity(direction, c.origin ?? painted.eye).toVar()
      opacity.assign(cover)
      mask.assign(cover)
    })
    return { noise: cloudNoise, threshold, mask, fade, opacity }
  }
  // Evaluate coarse 1-octave region first; skip FBM and Beer-Lambert exp on clear patches
  // where threshold == 1.0 (depth = max(0, cloudNoise - 1) == 0) or below the horizon.
  If(c.coverage.greaterThan(0.0).and(fade.greaterThan(0.001)), () => {
    const toward = select(atmoOn, shell.dir, direction).toVar() as N
    const cloudUV = (c.scaleOverElev
      ? toward.xz.mul(c.scaleOverElev.div(max(toward.y, 1e-4)))
      : toward.xz.mul(float(1.0).div(max(toward.y, 1e-4).mul(mix(1.0, 0.1, c.elevation)))).mul(c.scale)
    ).add(c.offset).toVar() as N
    const sheet = c.glacialSheets
    if (sheet) {
      If(sheet.greaterThan(0.001), () => {
        cloudUV.mulAssign(mix(vec2(1), vec2(0.57, 1.27), sheet))
      })
    }
    if (c.mireStretch) {
      If(c.mireStretch.greaterThan(0.001), () => {
        const invS = float(1).div(c.mireStretch.max(0.5))
        cloudUV.mulAssign(vec2(invS, c.mireStretch.mul(0.92)))
      })
    }
    const region = noise(cloudUV.mul(300.0)).mul(0.37).add(0.5)
    const cov = clamp(c.coverage.add(region.sub(0.5).mul(0.6)), 0.0, 1.0).toVar()
    if (sheet) {
      If(sheet.greaterThan(0.001), () => {
        cov.assign(mix(cov, clamp(c.coverage.mul(1.5).add(region.mul(0.5)), 0, 1), sheet))
      })
    }
    If(cov.greaterThan(0.001), () => {
      // With weather.shared the noise turns over on the room's clock, the same for every player (#871).
      const evolve = sharedDomeTurn(time.mul(c.speed).mul(300.0)).toVar()
      const th = sub(1.0, cov).toVar() as N
      threshold.assign(th)
      const p1 = cloudUV.mul(1000.0).toVar()
      const p2 = p1.mul(2.0).add(evolve).toVar()
      const sum2 = noise(p1).add(noise(p2).mul(0.5)).toVar() as N
      const setOpacity = (dn: N) => {
        mask.assign(smoothstep(0.0, 0.3, dn).mul(fade))
        opacity.assign(sub(1.0, exp(dn.mul(c.density).mul(-12.0))).mul(fade))
        if (sheet) {
          If(sheet.greaterThan(0.001), () => {
            // Thin vapour has a broad shoulder instead of the dense deck's abrupt edge.
            opacity.mulAssign(mix(float(1), smoothstep(0, 0.28, dn).mul(0.76), sheet))
          })
        }
      }
      if (leanOctaves) {
        // 2-octave macro cloud shape (region + p1 + p2) for radial-blurred lite god-ray masks:
        // re-normalized by RMS ratio sqrt(1.328125 / 1.25) * 0.7 = 0.72154 so cloud density and
        // coverage threshold match the 4-octave mean while omitting fine octaves 3 & 4 (#445, #151).
        const n = sum2.mul(0.72154).add(0.5).clamp(0.0, 1.0).toVar() as N
        cloudNoise.assign(n)
        If(n.greaterThan(th), () => {
          setOpacity(n.sub(th).toVar())
        })
      } else {
        // Progressive exact FBM bound: |noise(p)| <= 1.6, so |oct3 + oct4| <= 0.6 and |oct4| <= 0.2.
        // Clear sky patches guaranteed <= th skip 1-2 fine octaves (4-8 gradient hashes) plus exp().
        const req = th.sub(0.5).mul(1 / 0.7).toVar() as N
        If(sum2.add(0.6).greaterThan(req), () => {
          const p3 = p2.mul(2.0).add(evolve).toVar()
          const sum3 = sum2.add(noise(p3).mul(0.25)).toVar() as N
          If(sum3.add(0.2).greaterThan(req), () => {
            const p4 = p3.mul(2.0).add(evolve)
            const n = sum3.add(noise(p4).mul(0.125)).mul(0.7).add(0.5).clamp(0.0, 1.0).toVar() as N
            cloudNoise.assign(n)
            If(n.greaterThan(th), () => {
              setOpacity(n.sub(th).toVar())
            })
          })
        })
      }
    })
  })
  // The sun's mask and glare: covered where the map of High's clouds covers it (sky.cloudMap).
  const high = !c.ownOnly && skyCloudMap.value ? domeHighCloudMap() : null
  if (high) If(high.share.greaterThan(0).and(c.coverage.greaterThan(0.0)), () => { opacity.assign(mix(opacity, high.node(direction).a, high.share)) })
  return { noise: cloudNoise, threshold, mask, fade, opacity }
}

/** The air stays in front of dome clouds. Celestial light already crossed that air, so
 * its remaining share must be 1 - opacity in every channel, even in thick haze (#742). */
export function domeCloudDelta(sky: N, cloud: N, throughAir: N, opacity: N, celestial: N | null): N {
  const delta = cloud.sub(sky).mul(throughAir.mul(opacity))
  return celestial === null ? delta : delta.sub(celestial.mul(throughAir.oneMinus()).mul(opacity))
}

/** The sky's scattering terms, as nodes. AlienSkyMesh passes its uniforms. */
export interface SkyScatterInputs {
  sunDirection: N; betaR: N; betaM: N; sunE: N; mieDirectionalG: N; glowTint: N
  /** Optional CPU-precomputed per-frame uniforms (1/max(betaR+betaM, eps), (g^2, (1-g^2)/(4*pi)), clamp((1-sunDir.y)^5,0,1)). */
  invBeta?: N; mieParams?: N; scatterHorizon?: N
}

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
export function skyScatter(direction: N, s: SkyScatterInputs, withGlow = true, preCosTheta?: N, preGrade?: N): { graded: N; glow: N; forward: (share: N) => N; Fex: N; L0: N; cosTheta: N; grade: N; c: N } {
  const RAD_TO_DEG = float(180.0 / Math.PI)
  const THREE_OVER_SIXTEENPI = float(0.05968310365946075)
  const ONE_OVER_FOURPI = float(0.07957747154594767)
  const sunDir = s.sunDirection as N, vBetaR = s.betaR as N, vBetaM = s.betaM as N, vSunE = s.sunE as N, g = s.mieDirectionalG as N

  // Optical length; the cutoff at 90 degrees avoids the formula's singularity.
  // Below the horizon (direction.y <= 0), cosZenith == 0 gives the exact constant optical length; skip acos/pow/div.
  const HORIZON_INVERSE = 1 / (0.15 * Math.pow(93.885 - 90, -1.253))
  const inverse = float(HORIZON_INVERSE).toVar() as N
  If(direction.y.greaterThan(0.0), () => {
    const cosZenith = direction.y
    const zenithAngle = acos(cosZenith) as N
    inverse.assign(float(1.0).div(cosZenith.add(float(0.15).mul(pow(float(93.885).sub(zenithAngle.mul(RAD_TO_DEG)), -1.253)))))
  })
  const sR = float(RAYLEIGH_ZENITH_LENGTH).mul(inverse)
  const sM = float(MIE_ZENITH_LENGTH).mul(inverse)
  const Fex = exp(mul(vBetaR, sR).add(mul(vBetaM, sM)).negate()).toVar() as N

  const cosTheta = (preCosTheta ?? dot(direction, sunDir).toVar()) as N
  const c = cosTheta.mul(0.5).add(0.5).toVar()
  const rPhase = THREE_OVER_SIXTEENPI.mul(float(1.0).add(c.mul(c)))
  const betaRTheta = vBetaR.mul(rPhase).toVar()
  const g2 = (s.mieParams ? s.mieParams.x : g.mul(g).toVar()) as N
  const mieScale = (s.mieParams ? s.mieParams.y : ONE_OVER_FOURPI.mul(float(1.0).sub(g2)).toVar()) as N
  const mie = (cosT: N) => {
    const denom = max(1e-6, float(1.0).sub(float(2.0).mul(g).mul(cosT)).add(g2))
    const invSqrtD = inverseSqrt(denom).toVar()
    return mieScale.mul(invSqrtD.mul(invSqrtD).mul(invSqrtD))
  }
  const invBeta = (s.invBeta ?? vec3(1.0).div(max(add(vBetaR, vBetaM), vec3(BETA_EPSILON))).toVar()) as N
  const horizon = (s.scatterHorizon ?? (() => {
    const h1 = sub(1.0, sunDir.y).toVar()
    const h2 = h1.mul(h1).toVar()
    return clamp(h2.mul(h2).mul(h1), 0.0, 1.0).toVar()
  })()) as N
  const L0 = vec3(0.1).mul(Fex).toVar()
  const grade = (preGrade ?? invHermite(sunDir.y, 0.02, 1 / 0.43).toVar()) as N
  const sky = (mPhase: N): N => {
    const ratio = add(betaRTheta, vBetaM.mul(mPhase)).mul(invBeta) as N
    const sr = vSunE.mul(ratio).toVar()
    const term1 = max(sr.mul(sub(1.0, Fex)), vec3(0.0)).toVar()
    const Lin = term1.mul(sqrt(term1)).toVar()
    // When the sun is high (horizon <= 0.001, sunDir.y >= 0.75), mix(1, sqrt(term2), horizon) is 1; skip 3 sqrts/pixel.
    If(horizon.greaterThan(0.001), () => {
      const term2 = max(sr.mul(Fex), vec3(0.0))
      Lin.mulAssign(mix(vec3(1.0), sqrt(term2), horizon))
    })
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
const meteorStreakFn = Fn(([dir, headVec, tanVec, packVec]: [N, N, N, N]) => {
  const out = vec3(0.0).toVar()
  const rel = dir.sub(headVec.xyz).toVar()
  const relSq = dot(rel, rel).toVar()
  If(relSq.lessThan(0.012), () => {
    const along = dot(rel, tanVec.xyz).toVar()
    const perpSq = max(0.0, relSq.sub(along.mul(along))).toVar() as N
    const invSizeSq = packVec.x
    const invTailLen = tanVec.w
    const headGlow = float(0.0).toVar()
    If(relSq.mul(invSizeSq).lessThan(1.5e-4), () => {
      headGlow.assign(exp(relSq.mul(-95000.0).mul(invSizeSq)))
    })
    const trail = float(0.0).toVar()
    If(along.lessThan(0.004).and(perpSq.mul(invSizeSq).lessThan(3.5e-5)), () => {
      const behind = clamp(along.negate().mul(invTailLen), 0.0, 1.0).toVar()
      If(behind.lessThan(1.0), () => {
        const inSpan = invHermite(along, 0, 250).mul(invHermite(behind, 0.75, 4))
        trail.assign(exp(perpSq.mul(-400000.0).mul(invSizeSq)).mul(inSpan).mul(float(1.0).sub(behind)))
      })
    })
    const streakRaw = headGlow.mul(packVec.y).add(trail.mul(packVec.z)).toVar()
    If(streakRaw.greaterThan(1e-6), () => {
      const streakLum = streakRaw.mul(hermite(dir.y, 0.05, 1 / 0.07))
      const streakColor = mix(vec3(0.72, 0.88, 1.0), vec3(1.0, 0.9, 0.68), packVec.w)
      out.assign(streakColor.mul(streakLum))
    })
  })
  return out
}, { dir: 'vec3', headVec: 'vec4', tanVec: 'vec4', packVec: 'vec4', return: 'vec3' })

const cometGlowFn = Fn(([dir, headVec, tailVec]: [N, N, N]) => {
  const out = vec3(0.0).toVar()
  const rel = dir.sub(headVec.xyz).toVar()
  const relSq = dot(rel, rel).toVar()
  If(relSq.lessThan(0.08), () => {
    const along = dot(rel, tailVec.xyz).toVar()
    const perpSq = max(relSq.sub(along.mul(along)), 0.0)
    const invTailLen = tailVec.w
    const halfWidth = float(0.0022).add(max(along, 0.0).mul(0.048)).toVar()
    const coma = float(0.0).toVar()
    const nucleus = float(0.0).toVar()
    If(relSq.lessThan(5e-4), () => {
      coma.assign(exp(relSq.mul(-24000.0)).mul(0.55))
      If(relSq.lessThan(5e-5), () => {
        nucleus.assign(exp(relSq.mul(-260000.0)).mul(2.1))
      })
    })
    const tailContrib = float(0.0).toVar()
    const alongFrac = along.mul(invTailLen).toVar() as N
    If(along.greaterThan(-0.002).and(alongFrac.lessThan(1.0)), () => {
      const tailCross = exp(perpSq.negate().div(halfWidth.mul(halfWidth)))
      const tLo = smoothstep(-0.002, 0.006, along)
      const tHi = float(1.0).sub(smoothstep(0.35, 1.0, alongFrac))
      const tailMask = tLo.mul(tHi).mul(exp(max(along, 0.0).mul(invTailLen).mul(-1 / 0.45)))
      tailContrib.assign(tailCross.mul(tailMask).mul(0.55))
    })
    const comaTint = vec3(0.95, 0.97, 1.0)
    const ionTint = vec3(0.62, 0.86, 1.0)
    out.assign(comaTint.mul(nucleus.add(coma)).add(ionTint.mul(tailContrib)))
  })
  return out
}, { dir: 'vec3', headVec: 'vec4', tailVec: 'vec4', return: 'vec3' })

const meteorStreakF16 = wgslFn(`
fn meteorStreakF16(dir : vec3<f32>, headVec : vec4<f32>, tanVec : vec4<f32>, packVec : vec4<f32>) -> vec3<f32> {
  let rel = dir - headVec.xyz;
  let relSq = dot(rel, rel);
  if (relSq >= 0.012) { return vec3<f32>(0.0); }
  let along = dot(rel, tanVec.xyz);
  let perpSq = max(0.0, relSq - along * along);
  let invSizeSq = packVec.x;
  var headGlow : f16 = 0.0h;
  if (relSq * invSizeSq < 1.5e-4) {
    headGlow = f16(exp(relSq * -95000.0 * invSizeSq));
  }
  var trail : f16 = 0.0h;
  if (along < 0.004 && perpSq * invSizeSq < 3.5e-5) {
    let behind = clamp(-along * tanVec.w, 0.0, 1.0);
    if (behind < 1.0) {
      let inSpan = (1.0h - smoothstep(0.0h, 0.004h, f16(along))) * (1.0h - smoothstep(0.75h, 1.0h, f16(behind)));
      trail = f16(exp(perpSq * -400000.0 * invSizeSq)) * inSpan * (1.0h - f16(behind));
    }
  }
  let streakRaw = headGlow * f16(packVec.y) + trail * f16(packVec.z);
  if (streakRaw <= 1e-6h) { return vec3<f32>(0.0); }
  let streakLum = streakRaw * smoothstep(0.05h, 0.12h, f16(dir.y));
  let streakColor = mix(vec3<f16>(0.72h, 0.88h, 1.0h), vec3<f16>(1.0h, 0.9h, 0.68h), f16(packVec.w));
  return vec3<f32>(streakColor * streakLum);
}
`)

const callMeteorStreak = (dir: N, headVec: N, tanVec: N, packVec: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return meteorStreakF16({ dir, headVec, tanVec, packVec })
  }
  return meteorStreakFn(dir, headVec, tanVec, packVec)
})()

const cometGlowF16 = wgslFn(`
fn cometGlowF16(dir : vec3<f32>, headVec : vec4<f32>, tailVec : vec4<f32>) -> vec3<f32> {
  let rel = dir - headVec.xyz;
  let relSq = dot(rel, rel);
  if (relSq >= 0.08) { return vec3<f32>(0.0); }
  let along = dot(rel, tailVec.xyz);
  let perpSq = max(relSq - along * along, 0.0);
  let invTailLen = tailVec.w;
  let halfWidth = 0.0022 + max(along, 0.0) * 0.048;
  var coma : f16 = 0.0h;
  var nucleus : f16 = 0.0h;
  if (relSq < 5e-4) {
    coma = f16(exp(relSq * -24000.0)) * 0.55h;
    if (relSq < 5e-5) {
      nucleus = f16(exp(relSq * -260000.0)) * 2.1h;
    }
  }
  var tailContrib : f16 = 0.0h;
  let alongFrac = along * invTailLen;
  if (along > -0.002 && alongFrac < 1.0) {
    let tailCross = f16(exp(max(-perpSq / (halfWidth * halfWidth), -20.0)));
    let tLo = smoothstep(-0.002h, 0.006h, f16(along));
    let tHi = 1.0h - smoothstep(0.35h, 1.0h, f16(alongFrac));
    let tailMask = tLo * tHi * f16(exp(max(max(along, 0.0) * invTailLen * (-1.0 / 0.45), -20.0)));
    tailContrib = tailCross * tailMask * 0.55h;
  }
  return vec3<f32>(vec3<f16>(0.95h, 0.97h, 1.0h) * (nucleus + coma) + vec3<f16>(0.62h, 0.86h, 1.0h) * tailContrib);
}
`)

const callCometGlow = (dir: N, headVec: N, tailVec: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return cometGlowF16({ dir, headVec, tailVec })
  }
  return cometGlowFn(dir, headVec, tailVec)
})()

function legacyAurora(dir: N, colA: N, colB: N, curtainTime: N): N {
  return Fn(() => {
    const out = vec3(0.0).toVar()
    const skyXZ = dir.xz.mul(float(1.0).div(dir.y.add(0.18))).toVar() as N
    const t1 = curtainTime.mul(0.032).toVar()
    const warp1 = noise(skyXZ.mul(1.8).add(vec2(t1, t1.mul(-0.6)))).toVar()
    const warp2 = noise(skyXZ.mul(3.4).add(vec2(t1.mul(-0.8), t1.mul(0.9)))).toVar()
    const fold1 = skyXZ.x.mul(1.35).add(skyXZ.y.mul(0.9)).add(warp1.mul(1.75)).add(warp2.mul(0.42))
    const fold2 = skyXZ.x.mul(-0.95).add(skyXZ.y.mul(1.45)).add(warp2.mul(1.55)).sub(t1.mul(1.4))
    const r1 = float(1.0).sub(abs(sin(fold1)).min(1.0)).max(1e-5).toVar()
    const ridge1 = float(0.0).toVar()
    If(r1.greaterThan(0.05), () => {
      const r1_2 = r1.mul(r1).toVar()
      ridge1.assign(r1_2.mul(r1_2).mul(r1.sqrt()))
    })
    const r2 = float(1.0).sub(abs(sin(fold2)).min(1.0)).max(1e-5).toVar()
    const r2_2 = r2.mul(r2).toVar()
    const ridge2 = r2_2.mul(r2_2).mul(r2).toVar()
    If(ridge1.add(ridge2).greaterThan(0.001), () => {
      const az = skyXZ.x.mul(7.5).add(skyXZ.y.mul(5.2)).toVar()
      const rays1 = sin(az.add(warp1.mul(6.0)).add(curtainTime.mul(0.45))).mul(0.32).add(0.68)
      const rays2 = sin(az.mul(-1.3).add(warp2.mul(5.0)).sub(curtainTime.mul(0.35))).mul(0.28).add(0.72)
      const hMask = smoothstep(0.04, 0.18, dir.y).mul(float(1.0).sub(smoothstep(0.32, 0.82, dir.y)))
      const bandMask = ridge1.mul(rays1).add(ridge2.mul(rays2).mul(0.65)).mul(hMask)
      const cT = smoothstep(0.12, 0.56, dir.y)
      out.assign(mix(colA, colB, cT).mul(bandMask))
    })
    return out
  })()
}

const flatCloudShadeF16 = wgslFn(`
fn flatCloudShadeF16(
  rawSunIn: vec3<f32>, gradeHereIn: f32, glowTintIn: vec3<f32>, skyAmbientIn: vec3<f32>,
  cloudNoiseIn: f32, thresholdIn: f32, cloudMaskIn: f32, cosThetaIn: f32,
  dayFactorIn: f32, nightGlowIn: f32, directionIn: vec3<f32>, moonDirIn: vec3<f32>,
  starBrightnessIn: f32, moonStrengthIn: f32, cloudNightFillIn: vec3<f32>,
  cloudLitTintIn: vec3<f32>, cloudShadeTintIn: vec3<f32>
) -> vec3<f32> {
  let rawSun = vec3<f16>(min(max(rawSunIn, vec3<f32>(0.0)), vec3<f32>(60000.0)));
  let gradeHere = f16(gradeHereIn);
  var sunColor = rawSun;
  if (gradeHere > 0.001h) {
    let sunCoolRaw = max(rawSun.y, rawSun.z) - rawSun.x;
    if (sunCoolRaw > 0.0h) {
      let sunLum = dot(rawSun, vec3<f16>(0.2126h, 0.7152h, 0.0722h));
      let sunHi = max(rawSun.x, max(rawSun.y, rawSun.z));
      let scIn = sunCoolRaw / max(sunHi, 0.0001h);
      var sunCool: f16 = 1.0h;
      if (scIn < 0.25h) {
        let t = clamp(scIn * 4.0h, 0.0h, 1.0h);
        sunCool = t * t * (3.0h - 2.0h * t);
      }
      let gTint = vec3<f16>(min(max(glowTintIn, vec3<f32>(0.0)), vec3<f32>(60000.0)));
      sunColor = mix(rawSun, gTint * sunLum, gradeHere * f16(${SUN_DESAT}) * sunCool);
    }
  }
  let skyAmbient = vec3<f16>(min(max(skyAmbientIn, vec3<f32>(0.0)), vec3<f32>(60000.0)));
  let depth = f16(max(0.0, cloudNoiseIn - thresholdIn));
  let beer = exp(depth * -4.0h);
  let powder = 1.0h - beer * beer;
  let shade = mix(0.45h, 1.0h, clamp(beer * powder * 2.6h, 0.0h, 1.0h));
  let cm = f16(cloudMaskIn);
  let edge = cm * (1.0h - cm) * 4.0h;
  var dayLight = sunColor * shade;
  if (edge > 0.001h) {
    let sd = max(1.49h - f16(cosThetaIn) * 1.4h, 0.05h);
    let invS = inverseSqrt(sd);
    let silver = clamp(invS * invS * invS * 0.51h, 0.0h, 3.0h);
    dayLight = dayLight + sunColor * (silver * edge * 0.6h);
  }
  let dayFactor = f16(dayFactorIn);
  let nightGlow = f16(nightGlowIn);
  let litTint = vec3<f16>(clamp(cloudLitTintIn, vec3<f32>(0.0), vec3<f32>(4.0)));
  let shadeTint = vec3<f16>(clamp(cloudShadeTintIn, vec3<f32>(0.0), vec3<f32>(4.0)));
  let dayCloud = (skyAmbient * shadeTint + dayLight * litTint) * max(dayFactor, 0.02h);
  let nightWeight = min(nightGlow, 1.0h) * (1.0h - dayFactor);
  var cloudColor = dayCloud;
  if (nightWeight > 0.001h) {
    var moonEdge: f16 = 0.0h;
    if (edge > 0.001h) {
      let moonCos = f16(dot(directionIn, moonDirIn));
      let md = max(1.45h - moonCos * 1.35h, 0.05h);
      let invM = inverseSqrt(md);
      moonEdge = clamp(invM * invM * invM * 0.45h, 0.0h, 2.5h) * edge * 0.55h;
    }
    let moonLight = vec3<f16>(0.20h, 0.25h, 0.38h) * (max(f16(starBrightnessIn), nightGlow * 0.25h) * 0.65h * f16(moonStrengthIn));
    let nFill = vec3<f16>(min(max(cloudNightFillIn, vec3<f32>(0.0)), vec3<f32>(60000.0)));
    let nightCloud = skyAmbient * (shadeTint * 0.75h) + nFill * (shadeTint * (shade * 0.5h + 0.5h)) + moonLight * (litTint * (f16(${FLAT_CLOUD_MOON}) * (shade * 0.6h + 0.25h + moonEdge)));
    cloudColor = mix(dayCloud, nightCloud, nightWeight);
  }
  return vec3<f32>(cloudColor);
}
`)

const lowSunGradedFn = Fn(([b, g, tint]: [N, N, N]) => {
  const out = vec3(b).toVar()
  // When sunDir.y >= 0.45 (midday), grade == 0 and lowSunGraded is the exact identity function.
  If(g.greaterThan(0.001), () => {
    const lum = max(dot(b, vec3(0.2126, 0.7152, 0.0722)), 1e-9).toVar() as N
    const lumRatio = lum.mul(1 / GLOW_KNEE).toVar()
    // Most dusk/dawn sky pixels away from the solar cone have lumRatio <= 1 (above == 1, desat == 0); skip pow(1, p) and lum smoothstep.
    const gradedLum = float(lum).toVar()
    const desat = float(0.0).toVar()
    If(lumRatio.greaterThan(1.0), () => {
      gradedLum.assign(float(GLOW_KNEE).mul(pow(lumRatio, float(1.0).sub(g.mul(1.0 - GLOW_POWER)))))
      desat.assign(float(GLOW_DESAT).mul(smoothstep(GLOW_KNEE, 6 * GLOW_KNEE, lum)))
    })
    const hi = max(b.x, max(b.y, b.z)).toVar(), lo = min(b.x, min(b.y, b.z))
    const invHi = float(1.0).div(max(hi, 1e-9)).toVar()
    const sat = hi.sub(lo).mul(invHi).toVar()
    // skyMath.coolness: only cold hues (green or blue over red) and sat > 0.15 take the saturation lean.
    const coolRaw = max(b.y, b.z).sub(b.x)
    const cool = smoothstep(0.0, 0.25, coolRaw.mul(invHi))
    const satH = smoothstep(0.15, 0.6, sat)
    const satTerm = satH.mul(SAT_LEAN).mul(cool)
    const lean = min(g.mul(1.5), 1.0).mul(max(desat, satTerm))
    out.assign(mix(b.mul(float(1.0).div(lum)), tint, lean).mul(gradedLum))
  })
  return out
}, { b: 'vec3', g: 'float', tint: 'vec3', return: 'vec3' })

const lowSunGradedF16 = wgslFn(`
fn lowSunGradedF16(b : vec3<f32>, g : f32, tint : vec3<f32>) -> vec3<f32> {
  if (g <= 0.001) { return b; }
  let lum = max(dot(b, vec3<f32>(0.2126, 0.7152, 0.0722)), 1e-9);
  let lumRatio = lum * ${ (1 / GLOW_KNEE).toFixed(7) };
  var gradedLum = lum;
  var desat : f16 = 0.0h;
  if (lumRatio > 1.0) {
    gradedLum = ${ GLOW_KNEE.toFixed(6) } * pow(lumRatio, 1.0 - g * ${ (1.0 - GLOW_POWER).toFixed(6) });
    desat = ${ GLOW_DESAT.toFixed(6) }h * smoothstep(${ GLOW_KNEE.toFixed(5) }h, ${ (6 * GLOW_KNEE).toFixed(5) }h, f16(min(lum, 65000.0)));
  }
  let hi = max(b.x, max(b.y, b.z));
  let lo = min(b.x, min(b.y, b.z));
  let invHi = 1.0 / max(hi, 1e-9);
  let sat = f16((hi - lo) * invHi);
  let coolRaw = max(b.y, b.z) - b.x;
  let cool = smoothstep(0.0h, 0.25h, f16(clamp(coolRaw * invHi, 0.0, 1.0)));
  let satTerm = smoothstep(0.15h, 0.6h, sat) * ${ SAT_LEAN.toFixed(6) }h * cool;
  let lean = min(f16(g) * 1.5h, 1.0h) * max(desat, satTerm);
  let normB = vec3<f16>(b * (1.0 / lum));
  return vec3<f32>(mix(normB, vec3<f16>(tint), lean)) * gradedLum;
}
`)

function lowSunGraded(base: N, grade: N, glowTint: N): N {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return lowSunGradedF16({ b: base, g: grade, tint: glowTint })
    }
    return lowSunGradedFn(base, grade, glowTint)
  })()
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
const lowSunGlow = (y: N): N => invHermite(y, GLOW_SHARE_FROM, 1 / (GLOW_SHARE_TO - GLOW_SHARE_FROM)).mul(hermite(y, -0.03, 20))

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

/** A uniform in the shared render group: one buffer per pass, not one copy per object (see `haze`). */
const shared = <T extends { setGroup(group: typeof renderGroup): T }>(node: T): T => node.setGroup(renderGroup)

export class AlienSkyMesh extends Mesh {
  /** Unit vector toward the sun. */
  readonly sunDirection = uniform(new Vector3(0, 1, 0))
  /** Air for the dome fallback, twilight window, ice halo window and lunar visibility. */
  readonly optics = uniform(new Vector4(0, 0, 0, 0))
  /**
   * The physical sun (sky.sunLook 4, issue 470), from sunOptics.ts each frame: (1 / corona width,
   * corona, wide lobe, ice halo), (corona colour, parhelic band) and (sundogs, their azimuth from
   * the sun in radians, 0, 0). All zero but the width and colour on a world with no air.
   */
  readonly sunPhysA = uniform(new Vector4(1, 0, 0, 0))
  readonly sunPhysB = uniform(new Vector4(1, 0.97, 0.92, 0))
  readonly sunPhysC = uniform(new Vector4(0, 0.38, 0, 0))
  readonly celestialEnabled = uniform(0)
  readonly moonDirection = uniform(new Vector3(0, 1, 0))
  readonly moonStrength = uniform(1)
  readonly skyPlanetAtlas = new SkyPlanetAtlas()
  private readonly bodyDiskVecs = Array.from({ length: MAX_CELESTIAL_BODIES }, () => new Vector4(0, 1, 0, 0))
  private readonly bodyColorVecs = Array.from({ length: MAX_CELESTIAL_BODIES }, () => new Vector4(0, 0, 0, 0))
  private readonly bodyLightPhaseVecs = Array.from({ length: MAX_CELESTIAL_BODIES }, () => new Vector4(0, 0, 0, 0))
  private readonly bodyMetaVecs = Array.from({ length: MAX_CELESTIAL_BODIES }, () => new Vector4(0, -1, 0, 0))
  private readonly bodyDiskArr: N = (uniformArray(this.bodyDiskVecs, 'vec4') as N).setGroup(renderGroup)
  private readonly bodyColorArr: N = (uniformArray(this.bodyColorVecs, 'vec4') as N).setGroup(renderGroup)
  private readonly bodyMetaArr: N = (uniformArray(this.bodyMetaVecs, 'vec4') as N).setGroup(renderGroup)
  private readonly bodyLightPhaseArr: N = (uniformArray(this.bodyLightPhaseVecs, 'vec4') as N).setGroup(renderGroup).onRenderUpdate(() => {
    for (let i = 0; i < MAX_CELESTIAL_BODIES; i++) {
      const b = this.bodies[i]
      const l = b.light.value
      this.bodyLightPhaseVecs[i].set(l.x, l.y, l.z, b.phase.value)
    }
    return this.bodyLightPhaseVecs
  })
  readonly bodies = Array.from({ length: MAX_CELESTIAL_BODIES }, (_, i) => ({
    disk: { value: this.bodyDiskVecs[i] },
    color: { value: this.bodyColorVecs[i] },
    light: { value: new Vector3() },
    phase: { value: 0 },
    /** (spinRad, atlasSlotIndex or -1, analyticStyle, nightLavaGlow) (#545). */
    meta: { value: this.bodyMetaVecs[i] },
  }))
  /** Update packed procedural sky planet atlas slots for visible bodies on High+ quality (#545, #1671). */
  syncCelestialMeta(slotIndex: number, id: string | undefined, spin: number, budget: { remaining: number }, ringStrength = 0): void {
    const slot = this.bodies[slotIndex]
    if (!slot) return
    const atlasSlot = this.skyPlanetAtlas.syncSlot(slotIndex, id, skyPlanetMapsDrawn(), budget)
    const style = skyBodyStyleForId(id)
    const packedW = ringStrength > 0.001 ? -Math.min(1, ringStrength) : style.nightGlow
    slot.meta.value.set(spin, atlasSlot, style.style, packedW)
  }
  /** Rayleigh extinction per metre per channel, from skyMath.betaR. */
  readonly betaR = uniform(new Vector3(5.8e-6, 13.5e-6, 30.2e-6))
  /** Mie extinction per metre per channel, from skyMath.betaM. */
  readonly betaM = uniform(new Vector3(0, 0, 0))
  /** Preetham sun intensity, from skyMath.sunE. */
  readonly sunE = uniform(0)
  readonly mieDirectionalG = uniform(0.8)
  /** What the low sun's glow leans toward, luminance 1 (skyMath.glowTint). */
  readonly glowTint = uniform(new Vector3(1.229, 0.958, 0.737))
  /** What a low sun's deep sight lines lean toward (planetaryAtmo.duskTint): the glow tint everywhere but Mars. */
  readonly duskTint = uniform(new Vector3(1.229, 0.958, 0.737))
  /** The sun disc's edge cosine and the scale of its edge sharpness (marsSky.sunDiscShape): (SUN_DISC_COS, 1) as shipped. */
  readonly sunDisc = uniform(new Vector2(SUN_DISC_COS, 1))
  /**
   * Thin high ice wisps on Mars (sky.marsRealism, marsSky.ts): (amount, streaking, size, the sun's
   * height for the wisps), and the wind's direction across the sky. Amount 0 draws none.
   */
  /** Re-sync compile-time sky feature branches when world or settings change (zero-cost no-op when unchanged). */
  syncShaderFeatures: () => void = () => {}
  private autoDropAllowedOverride: boolean | null = null
  /**
   * Notify the sky dome whether Auto quality-drop latches may engage (false when the player
   * manually pins a fixed quality level in Settings while gfx.auto stays true, #408).
   */
  setAutoDropAllowed(allowed: boolean): void {
    if (this.autoDropAllowedOverride === allowed) return
    this.autoDropAllowedOverride = allowed
    if (!allowed) this.syncShaderFeatures()
  }
  /** Pre-march the 192x108 Sky-View LUT when enabled (no-op when sky.viewLut is off or sky state is unchanged). */
  updateViewLut: (renderer: WebGPURenderer) => void = () => {}
  discoverViewLut: (renderer: WebGPURenderer) => void = () => {}
  /** Release the optional Sky-View LUT target and material. */
  disposeViewLut: () => void = () => {}
  /** Access the active Sky-View LUT instance for diagnostics and tests (null when unused). */
  getViewLut: () => SkyViewLut | null = () => null

  readonly marsCirrus = uniform(new Vector4(0, 7, 1, 0))
  readonly marsCirrusWind = uniform(new Vector2(MARS_WIND[0], MARS_WIND[1]))
  /** Mars: how far the horizon haze band steps aside inside a low sun's glow (strength, outer and inner cosine). Strength 0 elsewhere. */
  readonly marsGlowClear = uniform(new Vector3(0, MARS_GLOW_CLEAR_OUTER, MARS_GLOW_CLEAR_INNER))
  /** Mars: the sun's disc through the dust's whole column (marsSky.marsSunsetDisc). 1 everywhere else. */
  readonly marsDiscDim = uniform(1)
  /** Mars: draw the wisps' own opacity alone (sky.marsWispsDebug), for captures that measure it. 0 everywhere else. */
  readonly marsWispsDebug = uniform(0)
  /** The wisps' patch mask toward a unit direction, on the CPU (marsSky.marsWispPatch): for captures that aim at one. */
  /** The wisps' opacity toward a unit direction on the CPU (marsSky.marsWispAlpha), for captures that check the debug view against it. */
  marsWispAlphaAt(dir: [number, number, number], sun: [number, number, number], drift = 0): number {
    const c = this.marsCirrus.value, w = this.marsCirrusWind.value
    return marsWispAlpha(dir, atmoLive, sun, { amount: c.x, streak: c.y, scale: c.z, wind: [w.x, w.y], drift })
  }
  marsWispPatchAt(dir: [number, number, number]): number {
    const c = this.marsCirrus.value, w = this.marsCirrusWind.value
    return marsWispPatch(dir, atmoLive, c.x, c.z, [w.x, w.y])
  }
  /** Precomputed per-frame scattering uniforms shared with skyScatter (avoid per-pixel div/pow5). */
  private readonly invBetaVec = new Vector3(1, 1, 1)
  readonly invBeta = uniform(this.invBetaVec).setGroup(renderGroup).onRenderUpdate(() => {
    const r = this.betaR.value, m = this.betaM.value
    return this.invBetaVec.set(
      1 / Math.max(r.x + m.x, BETA_EPSILON),
      1 / Math.max(r.y + m.y, BETA_EPSILON),
      1 / Math.max(r.z + m.z, BETA_EPSILON),
    )
  })
  private readonly mieParamsVec = new Vector2(0.64, 0.07957747154594767 * 0.36)
  readonly mieParams = uniform(this.mieParamsVec).setGroup(renderGroup).onRenderUpdate(() => {
    const g = this.mieDirectionalG.value, g2 = g * g
    return this.mieParamsVec.set(g2, 0.07957747154594767 * (1 - g2))
  })
  readonly scatterHorizon = uniform(0).setGroup(renderGroup).onRenderUpdate(() => {
    const h1 = 1 - this.sunDirection.value.y
    const h2 = h1 * h1
    return Math.max(0, Math.min(1, h2 * h2 * h1))
  })
  readonly showSunDisc = uniform(1)
  /** 1 while the sky dome paints open-sky fog banks before transparents (#1048); 0 when CloudBackdrop paints them or during cubemap capture. */
  readonly skyBankOn = uniform(1).setGroup(renderGroup)
  private skyBanks: FogLayers | null = null
  /** Attach the world's fog layers so open-sky fog banks paint on the sky dome before transparents (#1048). */
  setSkyBanks: (layers: FogLayers | null) => void = () => {}
  /** The night's fill on the flat cloud layer, linear rgb: what lights the land at night, by the night's share (Environment). */
  readonly cloudNightFill = uniform(new Vector3())
  /** Biome-accented sunlit and shadowed flat-cloud palette tints (cloudLook.ts cloudPalette, #677). */
  readonly cloudLitTint = uniform(new Vector3(1, 1, 1))
  readonly cloudShadeTint = uniform(new Vector3(1, 1, 1))
  readonly volcanicObsidian = uniform(0)
  /** Fire cosmic violet vault, storm escalation, dusk caldera rim, and daytime star/nebula lift (#1695). Strictly zero outside Fire. */
  readonly volcanicCosmic = uniform(new Vector4(0, 0, 0, 0))
  readonly volcanicVent = uniform(new Vector4(0, 0, 0, 0))
  readonly volcanicSpire = uniform(new Vector3())
  readonly volcanicStorm = uniform(new Vector4(0, 0, 4, 0))
  /**
   * What lights a volcanic sky (#1373, volcanicLight in src/world/weather/volcanicSky.ts), each frame:
   * the key (the sun, or the night's moon or starlight) as the radiance of white cloud facing it, with
   * the glow's gain in w; its direction; the sky's fill with the cloud's density in w; the ground's
   * bounce with the grey share of the inspect view in w.
   */
  readonly volcanicKey = uniform(new Vector4(0, 0, 0, 1))
  readonly volcanicKeyDir = uniform(new Vector3(0, 1, 0))
  readonly volcanicFill = uniform(new Vector4(0, 0, 0, 1))
  readonly volcanicBounce = uniform(new Vector4(0, 0, 0, 0))
  /** The ring's axis with its lane phase in w, and (ring brightness, caps in the stack, ash shafts, 0). */
  readonly volcanicRing = uniform(new Vector4(0.25, 0.84, 0.51, 0))
  readonly volcanicLook = uniform(new Vector4(1, 3, 1, 0))
  readonly cloudGlacialDaylight = uniform(0)
  readonly cloudGlacialSheets = uniform(0)
  /** Glacial's canonical overhead icy planetary ring arch plane normal (xyz) and strength (w, 0 outside Glacial) (#1671, #1678). */
  readonly glacialRingAxis = uniform(new Vector4(0, 1, 0, 0))
  /** Mire Bioluminescent Spore-Veil dome cloud uniforms (#1321): (stretch, bellyContrast, riftStrength, 0), strictly 0 outside Mire. */
  private readonly mireDomeMorphVec = new Vector4(0, 0, 0, 0)
  private readonly mireDomeRiftVec = new Vector3(0, 0, 0)
  readonly mireDomeMorph = uniform(this.mireDomeMorphVec).setGroup(renderGroup).onRenderUpdate(() => {
    if (!mireSporeVeilActive()) return this.mireDomeMorphVec.set(0, 0, 0, 0)
    const cm = MIRE_SPORE_VEIL.cloudMorph
    return this.mireDomeMorphVec.set(cm.stretch, cm.bellyContrast, cm.riftStrength, 0)
  })
  readonly mireDomeRift = uniform(this.mireDomeRiftVec).setGroup(renderGroup).onRenderUpdate(() => {
    if (!mireSporeVeilActive()) return this.mireDomeRiftVec.set(0, 0, 0)
    const r = MIRE_SPORE_VEIL.cloudMorph.riftTint
    return this.mireDomeRiftVec.set(r[0], r[1], r[2])
  })
  /** Night sky radiance (already scaled by night amount). */
  readonly nightColor = uniform(new Vector3(0, 0, 0))
  /** Twilight glow colour (already scaled by twilight amount), see skyMath.twilightShape. */
  readonly twilightColor = uniform(new Vector3(0, 0, 0))
  /**
   * Solar eclipse uniforms (#1596): (fraction, coronaGain, occulterRadius, zenithDeepen), and
   * omnidirectional 360-degree warm horizon ring radiance. All strictly zero when no eclipse.
   */
  readonly eclipse = uniform(new Vector4(0, 0, 0, 0))
  readonly eclipseHorizon = uniform(new Vector3(0, 0, 0))
  /** Star and moon brightness (already scaled by night amount). */
  readonly starBrightness = uniform(0)
  readonly starFieldGain = uniform(0)
  readonly orbitalStars = uniform(0)
  readonly milkyWay = uniform(0)
  readonly orbitalStarBoost = uniform(1)
  readonly spaceClarity = uniform(0)
  readonly daylightStarGain = uniform(0)
  readonly starExposure = uniform(1)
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
  /** How many times more often than usual shooting stars appear (#808). Read on the CPU only. */
  meteorRate = 1
  /** Weather-controlled rare comet probability (weather.cometFrequency). */
  readonly cometFrequency = uniform(cometFrequency.value).setGroup(renderGroup).onRenderUpdate(() => cometFrequency.value)
  /** Comet coma and ion-tail brightness (weather.cometStrength). */
  readonly cometStrength = uniform(cometStrength.value).setGroup(renderGroup).onRenderUpdate(() => cometStrength.value)
  readonly cloudScale = uniform(0.0002)
  readonly cloudSpeed = uniform(cloudSpeed.def.default)
  /** Cloud pattern offset, advanced each frame downwind by src/world/weather/clouds.ts. */
  readonly cloudOffset = uniform(new Vector2(0, 0))
  readonly cloudCoverage = uniform(0.4)
  readonly cloudDensity = uniform(0.4)
  readonly cloudElevation = uniform(0.5)
  private readonly cloudInvFadeTop = uniform(1 / (0.03 + 0.06 * 0.5)).setGroup(renderGroup).onRenderUpdate(() => 1 / (0.03 + 0.06 * this.cloudElevation.value))
  private readonly cloudScaleOverElev = uniform(0.0002 / 0.55).setGroup(renderGroup).onRenderUpdate(() => this.cloudScale.value / (1.0 - 0.9 * this.cloudElevation.value))
  readonly cloudNightGlow = uniform(1)
  /** Camera fallback only. Reflection captures temporarily enable this layer. */
  cloudLayerVisible = true
  cloudDomeBlend = 0
  // The reflection capture forces cloudLayerVisible and always sees the whole dome.
  private readonly cloudVisibility = uniform(1).setGroup(renderGroup).onRenderUpdate(() => this.cloudLayerVisible ? 1 : this.cloudDomeBlend)
  /** The march's deck painted on the dome where no level marches it (sky.paintedDeck, paintedDeck.ts, issue 954). */
  readonly paintedDeck = (() => { const deck = createPaintedDeck(); setDomePaintedDeck(deck); return deck })()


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
   *
   * In the shared render group (`shared`): the land's height fog reads them too, so they are in
   * nearly every material. In the default per-object group every mesh carried its own copy, and
   * `mid` changing each frame made every static mesh's uniform buffer dirty and re-uploaded in
   * every pass. Written once a frame from the main camera, so every pass sees the same values.
   */
  readonly haze = {
    strength: shared(uniform(0)), density: shared(uniform(0)), height: shared(uniform(40)), aerialDensity: shared(uniform(0)), aerialHeight: shared(uniform(1600)),
    camDensity: shared(uniform(0)), camAerialDensity: shared(uniform(0)),
    curvedK: shared(uniform(0)), aerialCurvedK: shared(uniform(0)),
    uniformDensity: shared(uniform(0)),
    camAbove: shared(uniform(2)), invR: shared(uniform(0)),
    mid: shared(uniform(new Vector3())), toward: shared(uniform(new Vector3())), side: shared(uniform(new Vector3())), away: shared(uniform(new Vector3())),
    towardDelta: shared(uniform(new Vector3())), awayDelta: shared(uniform(new Vector3())),
    sunXZ: shared(uniform(new Vector2(1, 0))), lobe: shared(uniform(4)), tint: shared(uniform(new Vector3(1, 1, 1))), tintNorm: shared(uniform(new Vector3(1, 1, 1))), tintAmount: shared(uniform(0)),
  }
  raysCamera: Camera | null = null
  private readonly raysOn = uniform(0).setGroup(renderGroup).onRenderUpdate(frame =>
    frame.camera === this.raysCamera ? 1 : 0)

  /** Camera-only water attenuation. The shared PMREM proxy uses other cameras. */
  underwaterCamera: Camera | null = null
  readonly underwaterShaftState = uniform(new Vector2()).setGroup(renderGroup).onRenderUpdate((): Vector2 => this.underwaterShaftState.value)
  underwaterExtinction = 0.06
  /** The sun's patch seen from under water (#648, sky.underwaterSun): 0 hides it. */
  private readonly underwaterSun = uniform(skyUnderwaterSun.value).setGroup(renderGroup).onRenderUpdate(() => skyUnderwaterSun.value)
  private readonly waterLoss = uniform(0.06).setGroup(renderGroup).onRenderUpdate(() => this.underwaterExtinction)
  underwaterAmount = 0
  private readonly underwaterColor = new Vector3(.018, .16, .21)
  readonly underwaterTint = uniform(this.underwaterColor).setGroup(renderGroup).onRenderUpdate(() => this.underwaterColor)
  private readonly underwaterMix = uniform(0).setGroup(renderGroup).onRenderUpdate(frame =>
    frame.camera === this.underwaterCamera ? this.underwaterAmount : 0)
  /** Latch water/lava support if Underwater enters an inland lake/lava pool on a dry preset. */
  private latchedLiquidMode = 0
  ensureLiquidMedia: (needWater: boolean, needLava: boolean) => void = () => {}

  readonly orbitMap = new DataTexture(new Uint8Array(64 * 64 * 4), 64, 64)
  private readonly orbitTile = uniform(new Vector3())
  private mapKey?: string

  updateOrbitMap(terrain: Terrain, x: number, z: number): void {
    const safeX = Number.isFinite(x) ? x : 0
    const safeZ = Number.isFinite(z) ? z : 0
    this.orbitTile.value.set(safeX, safeZ, 1 / Math.max(1, terrain.size))
    const key = terrain.mapPictureKey?.() ?? terrain.mapColourKey?.()
    if (!terrain.mapColourAt || key === this.mapKey) return
    this.mapKey = key
    const { width, height } = this.orbitMap.image
    const data = this.orbitMap.image.data!
    const size = terrain.size, invW = 1 / width, invH = 1 / height
    for (let j = 0; j < height; j++) {
      const z = ((j + 0.5) * invH - 0.5) * size
      const row = j * width
      for (let i = 0; i < width; i++) {
        const color = terrain.mapColourAt(((i + 0.5) * invW - 0.5) * size, z)
        const offset = 4 * (row + i)
        data[offset] = color >> 16
        data[offset + 1] = color >> 8
        data[offset + 2] = color
        data[offset + 3] = 255
      }
    }
    this.orbitMap.needsUpdate = true
  }

  constructor() {
    const material = new NodeMaterial()
    material.name = 'sky-dome'
    // The dome emits sky radiance. Surface AO would sample the beauty pass's
    // screen texture even though the unlit output never reads ambient occlusion.
    material.contextNode = context({ ao: null, indirectDiffuse: null })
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

    // Compute frame-uniform comet and meteor kinematics once per render on CPU instead of
    // interpolating 8 vec4 varyings (32 floats/px) across every skybox pixel. Also makes
    // comet/meteor fragment guards uniform so inactive frames warp-skip them completely.
    const smoothstepCpu = (e0: number, e1: number, x: number): number => {
      const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)))
      return t * t * (3 - 2 * t)
    }
    const fractCpu = (x: number): number => x - Math.floor(x)
    const hashOut = [0, 0, 0]
    const hash3Cpu = (x: number, y: number, z: number): number[] => {
      let px = fractCpu(x * 0.1031), py = fractCpu(y * 0.103), pz = fractCpu(z * 0.0973)
      const d = px * (py + 33.33) + py * (pz + 33.33) + pz * (px + 33.33)
      px += d; py += d; pz += d
      hashOut[0] = fractCpu((px + py) * pz)
      hashOut[1] = fractCpu((px + px) * py)
      hashOut[2] = fractCpu((py + px) * px)
      return hashOut
    }
    const uCometHead = new Vector4(0, 1, 0, 0)
    const uCometTail = new Vector4(0, 1, 0, 0)
    // Meteors in flight are packed to the front, so the shader stops at the first empty one.
    const uMeteorHeadVecs = METEOR_LANE_PERIODS.map(() => new Vector4(0, 1, 0, 0))
    const uMeteorTanVecs = METEOR_LANE_PERIODS.map(() => new Vector4(0, 1, 0, 0))
    const uMeteorPackVecs = METEOR_LANE_PERIODS.map(() => new Vector4(0, 1, 0, 0))
    let lastKinematicsTime = -1
    const updateKinematics = (now: number) => {
      if (now === lastKinematicsTime) return
      lastKinematicsTime = now
      // Comet kinematics
      const starsNow = this.starBrightness.value
      const cFreq = Math.max(0, Math.min(1, cometFrequency.value))
      const cStr = cometStrength.value
      uCometHead.set(0, 1, 0, 0)
      uCometTail.set(0, 1, 0, 0)
      if (starsNow > 0 && cFreq > 0 && cStr > 0) {
        const cCycle = now / COMET_CYCLE_SECONDS
        const cSlot = Math.floor(cCycle)
        const cU = cCycle - cSlot
        const cHash = fractCpu(Math.sin(cSlot * 137.3 + 2.41) * 43758.5453)
        const cForce = smoothstepCpu(0.96, 1.0, cFreq)
        const cTrigger = Math.max(1.0 - smoothstepCpu(cFreq - 0.01, cFreq + 0.01, cHash), cForce)
          * smoothstepCpu(0.0, 0.015, cFreq)
        const cSlotEnv = smoothstepCpu(0.0, 0.14, cU) * (1.0 - smoothstepCpu(0.84, 1.0, cU))
        const cGate = cTrigger * Math.max(cSlotEnv, cForce)
        if (cGate > 0.001) {
          const ch = hash3Cpu(cSlot + 31.0, 5.3, 17.9)
          const cHy = ch[1], cHz = ch[2]
          const cProgress = cU + (fractCpu(cU + 0.35) - cU) * cForce
          const cAz = cHy * 6.2831853
          const cEl = 0.28 + (0.72 - 0.28) * cHz
          let bx = Math.cos(cAz), by = cEl, bz = Math.sin(cAz)
          let inv = 1 / Math.sqrt(bx * bx + by * by + bz * bz)
          bx *= inv; by *= inv; bz *= inv
          // cross((0,1,0), baseDir) = (bz, 0, -bx)
          let sx = bz, sy = 0, sz = -bx
          inv = 1 / (Math.sqrt(sx * sx + sz * sz) || 1)
          sx *= inv; sz *= inv
          // cross(baseDir, cSide)
          let ux = by * sz, uy = bz * sx - bx * sz, uz = -by * sx
          inv = 1 / (Math.sqrt(ux * ux + uy * uy + uz * uz) || 1)
          ux *= inv; uy *= inv; uz *= inv
          const driftAng = -0.7 + 1.4 * fractCpu(cHy * 7.13 + cHz)
          const ca = Math.cos(driftAng), sa = Math.sin(driftAng)
          let dtx = sx * ca + ux * sa, dty = uy * sa, dtz = sz * ca + uz * sa
          inv = 1 / (Math.sqrt(dtx * dtx + dty * dty + dtz * dtz) || 1)
          dtx *= inv; dty *= inv; dtz *= inv
          const step = (cProgress - 0.5) * 0.22
          let hx = bx + dtx * step, hy = by + dty * step, hz = bz + dtz * step
          inv = 1 / (Math.sqrt(hx * hx + hy * hy + hz * hz) || 1)
          hx *= inv; hy *= inv; hz *= inv
          uCometHead.set(hx, hy, hz, cGate)
          const sd = this.sunDirection.value
          let ax = -sd.x * 0.75 - dtx * 0.25 + 0.0013
          let ay = -sd.y * 0.75 - dty * 0.25 + 0.0021
          let az = -sd.z * 0.75 - dtz * 0.25 + 0.0017
          inv = 1 / (Math.sqrt(ax * ax + ay * ay + az * az) || 1)
          ax *= inv; ay *= inv; az *= inv
          const dAH = ax * hx + ay * hy + az * hz
          let tx = ax - hx * dAH + 0.0007, ty = ay - hy * dAH + 0.0011, tz = az - hz * dAH + 0.0009
          inv = 1 / (Math.sqrt(tx * tx + ty * ty + tz * tz) || 1)
          tx *= inv; ty *= inv; tz *= inv
          const tailLen = 0.14 + (0.24 - 0.14) * fractCpu(cHz * 5.7)
          uCometTail.set(tx, ty, tz, 1 / tailLen)
        }
      }
      // Shooting-star kinematics: two lanes every night, the rest only during a meteor shower (#808)
      const mStr = this.meteorStrength.value
      const lanes = !(mStr > 0) ? 0 : this.meteorRate > 1 ? METEOR_LANE_PERIODS.length : METEOR_NIGHT_LANES
      let flying = 0
      for (let lane = 0; lane < lanes; lane++) {
        const period = METEOR_LANE_PERIODS[lane]
        const cycle = (now + lane * 3.15) / period
        const slot = Math.floor(cycle)
        const frac = cycle - slot
        const hb = hash3Cpu(slot + 19.0, lane * 5.9 + 3.7, 11.1)
        const hBx = hb[0], hBy = hb[1], hBz = hb[2]
        const chance = meteorLaneChance(lane, hBx, this.meteorRate)
        if (!(chance > 0.001)) continue
        const hc = hash3Cpu(slot + 43.0, lane * 8.3 + 2.9, 19.7)
        const hCx = hc[0], hCy = hc[1], hCz = hc[2]
        const startDelay = 0.24 * hCz
        const span = 0.18 + (0.44 - 0.18) * hBy
        const rawU = Math.max(0, Math.min(1, (frac - startDelay) / span))
        const env = smoothstepCpu(0.0, 0.45, rawU) * (1.0 - smoothstepCpu(0.55, 1.0, rawU))
        const active = env * chance
        if (!(active > 0.001)) continue
        const sizeScale = 0.52 + (0.86 - 0.52) * (hCx * hCx)
        const invSizeSq = 1.0 / (sizeScale * sizeScale)
        uMeteorPackVecs[flying].set(invSizeSq, (0.28 + (0.65 - 0.28) * hCx) * active, (0.12 + (0.36 - 0.12) * hCy) * active, hBz)
        const ha = hash3Cpu(slot, lane * 13.7 + 1.1, 7.3)
        const hAx = ha[0], hAy = ha[1], hAz = ha[2]
        const sy = 0.28 + (0.86 - 0.28) * hAx
        const rXZ = Math.sqrt(Math.max(0.2, 1.0 - sy * sy))
        const phi = hAy * 6.283185
        const stx = Math.cos(phi) * rXZ, sty = sy, stz = Math.sin(phi) * rXZ
        let rx = -stz, rz = stx
        let inv = 1 / (Math.sqrt(rx * rx + rz * rz) || 1)
        rx *= inv; rz *= inv
        // cross(startDir, (rx, 0, rz))
        let dx = sty * rz, dy = stz * rx - stx * rz, dz = -sty * rx
        inv = 1 / (Math.sqrt(dx * dx + dy * dy + dz * dz) || 1)
        dx *= inv; dy *= inv; dz *= inv
        const tilt = (hAz - 0.5) * 2.2
        const st = Math.sin(tilt), ct = Math.cos(tilt) * 0.55 + 0.45
        let tnx = rx * st + dx * ct, tny = dy * ct, tnz = rz * st + dz * ct
        inv = 1 / (Math.sqrt(tnx * tnx + tny * tny + tnz * tnz) || 1)
        tnx *= inv; tny *= inv; tnz *= inv
        const u = rawU + (smoothstepCpu(0.0, 1.0, rawU) - rawU) * 0.35
        const arcDist = 0.14 + (0.42 - 0.14) * hBz
        let hx = stx + tnx * u * arcDist, hy = sty + tny * u * arcDist, hz = stz + tnz * u * arcDist
        inv = 1 / (Math.sqrt(hx * hx + hy * hy + hz * hz) || 1)
        hx *= inv; hy *= inv; hz *= inv
        uMeteorHeadVecs[flying].set(hx, hy, hz, active)
        uMeteorTanVecs[flying].set(tnx, tny, tnz, 1 / ((0.03 + (0.085 - 0.03) * hCy) * sizeScale))
        flying++
      }
      for (let i = flying; i < uMeteorHeadVecs.length; i++) uMeteorHeadVecs[i].set(0, 1, 0, 0)
    }
    const uSunTerms = new Vector4(0, 1, 0, 0) // (grade, dayFactor, nightGlow, celestialSunVis)
    const sunTerms = uniform(uSunTerms).setGroup(renderGroup).onRenderUpdate(() => {
      const sy = this.sunDirection.value.y
      // Above the air the sky is graded for the brightest ground in view, not the ground under the
      // camera (sky.orbitalTerminator): terminatorU.shape.w, read here so the shader pays nothing for it.
      const g = 1.0 - smoothstepCpu(0.02, 0.45, terminatorLive.on > 0 ? terminatorLive.skyGradeHeight : sy)
      const df = smoothstepCpu(-0.08, 0.3, sy)
      const ng = (1.0 - smoothstepCpu(-0.2, 0.0, sy)) * this.cloudNightGlow.value
      const cv = 1.0 + (0.24 - 1.0) * smoothstepCpu(-0.1, 0.35, sy)
      return uSunTerms.set(g, df, ng, cv)
    }) as N
    const vCometHead = uniform(uCometHead).setGroup(renderGroup).onRenderUpdate(frame => { updateKinematics(frame.time); return uCometHead }) as N
    const vCometTail = uniform(uCometTail).setGroup(renderGroup).onRenderUpdate(frame => { updateKinematics(frame.time); return uCometTail }) as N
    const vMeteorHeadArr = (uniformArray(uMeteorHeadVecs, 'vec4') as N).setGroup(renderGroup).onRenderUpdate((frame: { time: number }) => { updateKinematics(frame.time); return uMeteorHeadVecs })
    const vMeteorTanArr = (uniformArray(uMeteorTanVecs, 'vec4') as N).setGroup(renderGroup).onRenderUpdate((frame: { time: number }) => { updateKinematics(frame.time); return uMeteorTanVecs })
    const vMeteorPackArr = (uniformArray(uMeteorPackVecs, 'vec4') as N).setGroup(renderGroup).onRenderUpdate((frame: { time: number }) => { updateKinematics(frame.time); return uMeteorPackVecs })

    const nightGlowU = uniform(new Vector3()).setGroup(renderGroup).onRenderUpdate((_: unknown, self: { value: Vector3 }) => self.value.fromArray(atmoLive.nightGlow)) as N
    const planetshineU = uniform(new Vector3()).setGroup(renderGroup).onRenderUpdate((_: unknown, self: { value: Vector3 }) => self.value.fromArray(atmoLive.planetshine)) as N
    const planetshineDirU = uniform(new Vector3(0, 1, 0)).setGroup(renderGroup).onRenderUpdate((_: unknown, self: { value: Vector3 }) => self.value.fromArray(atmoLive.planetshineDir)) as N
    const gradePlanetarySky = (ray: AtmoRayVars, gradeIn: N, glowTintIn: N, duskTintIn: N, viewDir?: N): N => {
      const airLocal = min(ray.column, 1.0).mul(atmoU.extra.w)
      // ATMO_POWER === 1.5 -> x^1.5 === x * sqrt(x), avoiding 3 exp2/log2 pow() calls per sky pixel.
      const rayLightSafe = max(ray.light, vec3(0.0)).toVar()
      const rayPow = ATMO_POWER === 1.5 ? rayLightSafe.mul(sqrt(rayLightSafe)) : pow(rayLightSafe, vec3(ATMO_POWER))
      const scattered = rayPow.mul(atmoU.light.x).toVar() as N
      // The upper air's daylight hold (planetaryAtmo.upperDaylightGain): a thin sight line's column
      // raised by e^lift up to one zenith column, to ATMO_POWER. A uniform branch: 0 below the hold and in space.
      const lift = atmoU.daylightLift as N
      If(lift.greaterThan(0).and(ray.column.lessThan(1)), () => {
        const raise = min(exp(lift), float(1).div(max(ray.column, 1e-4))).toVar()
        scattered.mulAssign(ATMO_POWER === 1.5 ? raise.mul(sqrt(raise)) : pow(raise, float(ATMO_POWER)))
      })
      // A low sun's light leans to the planet's glow tint along deep sight lines (skip on daytime skies where grade == 0).
      If(gradeIn.greaterThan(0.001), () => {
        const warm = mix(vec3(1.0), duskTintIn.mul(duskTintIn), gradeIn.mul(ATMO_DUSK_WARMTH).mul(min(ray.column.mul(1 / ATMO_DUSK_COLUMN), 1.0)))
        scattered.mulAssign(warm)
      })
      // Deep air glows pale: the light scattered more than once that single scattering leaves out.
      // When ray.column <= 1.0 (upper/overhead sky), deep == 0 so lit === scattered: skip Hermite, luminance dot, and mix.
      const lit = vec3(scattered).toVar() as N
      If(ray.column.greaterThan(1.0), () => {
        const deep = float(1.0).toVar()
        If(ray.column.lessThan(ATMO_DEEP_COLUMN), () => {
          deep.assign(hermite(ray.column, 1.0, 1 / (ATMO_DEEP_COLUMN - 1.0)))
        })
        const scLum = dot(scattered, vec3(0.2126, 0.7152, 0.0722))
        lit.assign(mix(scattered, vec3(scLum), deep.mul(ATMO_DEEP_PALE).mul(float(1.0).sub(gradeIn))).mul(deep.mul(ATMO_DEEP_GAIN - 1).add(1.0)))
      })
      // The owner's night-side glow (sky.nightGlow, #607): faint airglow in its own colour, strongest
      // where the sight line grazes deep air (the limb), and only where the sun's own light in the air is
      // dim, so the day side is unchanged. 0 from the ground (it fades in with height) and in production.
      // Planetshine (sky.nightGlowPlanetshine) leans toward the side of the sky its neighbour is on.
      If(nightGlowU.x.add(nightGlowU.y).add(nightGlowU.z).add(planetshineU.x).add(planetshineU.y).add(planetshineU.z).greaterThan(0), () => {
        const c2 = ray.column.mul(ray.column)
        const shape = c2.div(c2.add(16))
        const lean = viewDir ? smoothstep(-0.3, 0.9, dot(viewDir, planetshineDirU)).mul(1.5).add(0.25) : float(1)
        // The air's own glow is strongest beside the terminator, where it joins the day arc, and falls away
        // smoothly to a quarter of that opposite the sun, so the sunlit side stays plainly the brighter arc
        // (the coordinator's review of the #607 frames: a ring the same all round read as a copy of the day halo).
        // Keyed on where the sight line grazes the planet, not on the view direction: from orbit the whole
        // ring sits within a few degrees of one heading, so the view direction alone left it uniform. The
        // camera is straight above the centre in the sky's frame (the view LUT's model), so the grazing
        // point's up is the part of +y square to the ray.
        let dayCut: N = float(1)
        let towardDusk: N = float(1)
        if (viewDir) {
          const across = vec3(0.0, 1.0, 0.0).sub(viewDir.mul(viewDir.y)).toVar() as N
          const limbUp = across.div(max(length(across), 1e-4))
          // Full just past the terminator, a quarter opposite the sun, and nothing on the sunlit limb, where
          // the day halo is the light (at 8ff18947b the glow tinted the day halo green at the beta default).
          // Ascending smoothstep bounds keep WGSL and GLSL strictly well defined across every GPU.
          const sunUp = dot(limbUp, this.sunDirection as N).toVar() as N
          dayCut = float(1).sub(smoothstep(0.0, 0.35, sunUp)).toVar()
          towardDusk = smoothstep(-0.7, 0.0, sunUp).mul(0.75).add(0.25).mul(dayCut)
        }
        const glow = nightGlowU.mul(towardDusk).add(planetshineU.mul(lean).mul(dayCut)).toVar()
        const litLum = dot(lit, vec3(0.2126, 0.7152, 0.0722))
        // Suppress against a fixed share of the sky's sunlit scale (independent of sky.nightGlow and
        // towardDusk) so the night limb stays linear in the slider and never drops out opposite the sun,
        // while handing over monotonically to the sunlit blue halo with zero sunlit tint (#607).
        const dayRef = atmoU.light.x.mul(NIGHT_GLOW_SUN_SUPPRESS).max(1e-5)
        lit.addAssign(glow.mul(shape).mul(float(1).sub(smoothstep(dayRef.mul(0.25), dayRef, litLum))))
      })
      const base = lit.add(ray.through.mul(0.1 * SKY_SCALE).add(vec3(...SKY_FLOOR)).mul(airLocal))
      return lowSunGraded(base, gradeIn, glowTintIn)
    }

    let viewLut: SkyViewLut | null = null
    let highMap: HighCloudMap | null = null
    const ensureHighMap = (): HighCloudMap => {
      if (!highMap) { highMap = new HighCloudMap(() => this.paintedDeck.source, this.geometry, vertexNode); this.add(highMap.cover) }
      return highMap
    }
    const ensureViewLut = (): SkyViewLut => {
      if (!viewLut) {
        viewLut = new SkyViewLut({
          sunDirection: this.sunDirection,
          mieDirectionalG: this.mieDirectionalG,
          mieParams: this.mieParams,
          glowTint: this.glowTint,
          duskTint: this.duskTint,
          sunTerms,
          gradePlanetarySky,
        })
      }
      return viewLut
    }

    const buildSkyColorNode = (
      sunLookMode: number,
      includeIono: boolean,
      domeAuroraMask: number,
      includeLimbShafts: boolean,
      includeMarsCirrus: boolean,
      useViewLut: boolean,
      includePreethamFallback: boolean,
      includeLegacyStars: boolean,
      includeTexturedPlanets: boolean,
      milkyWayLookMode: 0 | 1,
      skyLiquidMode: 0 | 1 | 2 | 3,
      includeIceHalo: boolean,
      includeLegacyIceHalo: boolean,
      leanMilkyWay: boolean,
      paintedLook: 0 | 1 | 2 | 3,
      highMap: boolean,
      volcanic: VolcanicSky,
      includeSkyBanks: boolean,
    ) => Fn(() => {
      const includePaintedDeck = paintedLook > 0
      const hasLavaMedia = (skyLiquidMode & 1) !== 0
      const hasWaterMedia = (skyLiquidMode & 2) !== 0
      // The disc's edge: as shipped, or two thirds the size on Mars (marsSky.sunDiscShape).
      const sunAngularDiameterCos = (this.sunDisc as N).x

      const direction = normalize((positionWorld as N).sub(cameraPosition)).toVar() as N
      // Underwater outside Snell's window (medium >= 0.999 and direction.y <= SNELL_EDGE_LO), transmission is
      // identically 0 so the final pixel is pure water scatter: skip sky scattering, clouds, and haze.
      // 2-bit skyLiquidMode mask: bit 0 = lava medium, bit 1 = water medium (0 = dry, 1 = lava-only,
      // 2 = water-only, 3 = water+lava). Prunes dead lavaMediumGlow on water worlds and Snell/water
      // shafts on lava-only worlds.
      const medium = skyLiquidMode > 0
        ? (mediumHere(this.underwaterMix, undefined, true) as N).toVar()
        : float(0)
      // Under water (#648) the sky is seen through the surface: every sight line inside Snell's
      // window is bent to the air direction it came from (n = 1.333), so the whole sky squeezes
      // into a cone of about 48.6 degrees and wobbles with the water's own waves. `viewDir` keeps
      // the line in the water, for the path length and the window's edge.
      const viewDir = vec3(direction).toVar() as N
      // Optics that exist only in air (the sun's disc and corona, ice halos and sundogs, a moon's
      // aureole): gone where this pixel looks out of water. 1 in air.
      const airOnly = skyLiquidMode > 0 ? float(1).sub(smoothstep(0.25, 0.75, medium)).toVar() as N : float(1)
      // Under lava there is no window: molten rock is opaque to the sky (its 24 m of visibility is
      // for what glows inside it), so nothing of the sky is drawn there at all.
      const inLava = hasLavaMedia && hasWaterMedia ? (cameraInLavaNode as N).greaterThan(0.5) : null
      if (hasWaterMedia) {
        const snellCond = inLava
          ? medium.greaterThan(0.5).and(direction.y.greaterThan(SNELL_EDGE_LO)).and(inLava.not())
          : medium.greaterThan(0.5).and(direction.y.greaterThan(SNELL_EDGE_LO))
        If(snellCond, () => {
          const sinW = sqrt(max(float(1).sub(direction.y.mul(direction.y)), 0)).toVar() as N
          const sinA = min(sinW.mul(WATER_INDEX), 1).toVar() as N
          const across = direction.xz.div(max(sinW, 1e-4)).mul(sinA)
          // The surface's slopes tip each sight line a little, on the water's own clock, and the deeper
          // the camera the more the water's forward scattering smears it: a moon or a planet shimmers
          // and loses its hard edge with depth.
          const t = seaNoiseTime as N
          const depthHere = (this.underwaterShaftState.x as N).sub(cameraPosition.y).clamp(0, 60)
          // Slow, broad swells only: a high angular frequency here crinkles a disc into a lumpy,
          // squarish outline (#648 frames, 12 December 2026).
          const wob = vec2(
            sin(t.mul(1.1).add(direction.x.mul(6.0)).add(direction.z.mul(2.5))).add(sin(t.mul(1.9).add(direction.z.mul(8.5)).add(1.3)).mul(0.4)),
            sin(t.mul(0.9).add(direction.z.mul(5.0)).sub(direction.x.mul(3.0))).add(sin(t.mul(1.7).add(direction.x.mul(7.5)).add(2.1)).mul(0.4)),
          ).mul(depthHere.mul(UNDER_WOBBLE_DEPTH).add(UNDER_WOBBLE))
          direction.assign(normalize(vec3(across.x.add(wob.x), sqrt(max(float(1).sub(sinA.mul(sinA)), 0)), across.y.add(wob.y))))
        })
      }
      const skyNeed = skyLiquidMode === 0
        ? float(1).greaterThan(0)
        : !hasWaterMedia
          ? medium.lessThan(0.999).toVar()
          : inLava
            ? medium.lessThan(0.999).or(viewDir.y.greaterThan(SNELL_EDGE_LO).and(inLava.not())).toVar()
            : medium.lessThan(0.999).or(viewDir.y.greaterThan(SNELL_EDGE_LO)).toVar()
      const cosTheta = float(0.0).toVar() as N
      const grade = float(0.0).toVar() as N
      const graded = vec3(0.0).toVar() as N
      const Fex = vec3(1.0).toVar() as N

      // The planet's shell of air (sky.planetaryAtmo): only evaluate Preetham skyScatter when
      // atmoOn is off, skipping redundant Preetham pow/exp work on every sky pixel in planetary mode.
      const limb = atmoU.light.z as N
      const skyY = select(atmoOn, direction.y.add(limb).mul(atmoU.derived3.x), direction.y).toVar() as N
      const air = float(1.0).toVar() as N, open = float(1.0).toVar() as N
      const optics = this.optics as N
      // Planetary rays carry the column they actually crossed, including the distant limb.
      const opticalAir = select(atmoOn, air as Node<'float'>, optics.x.mul(hermite(skyY, -0.015, 1 / 0.03)) as Node<'float'>)
      const openSky = open.greaterThan(0.5)
      const raysStrength = (this.rays.strength as N).mul(this.raysOn).toVar()
      const sundiscColor = vec3(0.0).toVar() as N
      // The disc alone. It is behind the moons and planets; the glare added to it in sundiscColor is in front (#1061).
      const sunItself = vec3(0.0).toVar() as N
      const night = vec3(0.0).toVar() as N
      const texColor = vec3(0.0).toVar() as N
      If(skyNeed, () => {
        cosTheta.assign(dot(direction, sunDir))
        grade.assign(sunTerms.x)
        const cheapRayLight = includePreethamFallback ? vec3(0.0).toVar() as N : null
        const atmoBranch = () => {
          if (useViewLut) {
            const lut = ensureViewLut()
            const rc = atmoU.derived.y as N
            const Rg = atmoU.floor.x as N
            const dirFlat = length(direction.xz).toVar() as N
            const rs = rc.mul(dirFlat).toVar() as N
            const discGround = Rg.sub(rs).mul(Rg.add(rs)).toVar() as N
            const isGround = direction.y.lessThan(0.0).and(discGround.greaterThan(0.0)).toVar()
            open.assign(select(isGround, 0.0, 1.0))
            const lutSample = lut.sampleNode(direction, isGround).toVar() as N
            graded.assign(lutSample.rgb)
            air.assign(min(lutSample.a, 1.0).mul(atmoU.extra.w))
            Fex.assign(atmoTransmittanceNode(direction, isGround, rs))
          } else {
            const ray = { light: vec3(0.0).toVar() as N, through: vec3(1.0).toVar() as N, column: float(0.0).toVar() as N, ground: float(0.0).toVar() as N }
            atmoMarchNode(direction, sunDir, this.mieDirectionalG as N, ray, cosTheta, this.mieParams as N, includeLimbShafts)
            air.assign(min(ray.column, 1.0).mul(atmoU.extra.w))
            open.assign(float(1.0).sub(ray.ground))
            graded.assign(gradePlanetarySky(ray, grade, this.glowTint as N, this.duskTint as N, direction))
            Fex.assign(ray.through)
          }
        }
        if (includePreethamFallback) {
          If(atmoOn, atmoBranch).Else(() => {
            const scatter = skyScatter(direction, this, false, cosTheta, grade)
            graded.assign(scatter.graded)
            Fex.assign(scatter.Fex)
            If(raysStrength.greaterThan(0.0).and(skyY.greaterThan(-0.02)), () => {
              cheapRayLight!.assign(rayLight(scatter, this.rays.share, this.rays.fill))
            })
          })
        } else {
          If(atmoOn, atmoBranch)
        }

        // Guard sun-disc radiance math to the tiny solar cone (<0.01% of sky pixels).
        // Above the air the disc has a hard edge (sky.spaceSun, issue 387): with no air to blur it the sun is a cut circle.
        const sundisc = clamp(cosTheta.sub(sunAngularDiameterCos).mul(spaceSunU.mul(190000.0).add(50000.0).mul((this.sunDisc as N).y)), 0.0, 1.0).mul(this.showSunDisc).toVar() as N
        If(sundisc.greaterThan(0.0), () => {
          sundiscColor.assign(min(select(atmoOn, atmoU.extra.z, vSunE).mul(Fex), 80.0).mul(760.0).mul(sundisc).mul(open).mul(this.marsDiscDim))
          sunItself.assign(sundiscColor)
        })
        // The sun as a light in the sky (sky.sunLook), after the lobby's (src/ui/galaxy/Galaxy.ts): a
        // core, a bloom, a wide haze and rays, by the angle from it. Compile-time prune inactive sun looks.
        const look = terminatorU.sunLook as N
        // It fades out by the angle from the sun (sunLookReach.ts, issue 492): it used to stop dead at 90
        // degrees and at a chord of 5.5, where dusty air's wide corona, lobe and fans were still strong,
        // which drew a straight edge down the sky.
        if (sunLookMode > 0) If(terminatorOn.and(look.x.greaterThan(0.5)).and(cosTheta.greaterThan(SUN_LOOK_GONE_COS)).and(open.greaterThan(0.5)), () => {
          // The lobby measures across the screen's short side; here the same numbers are angles.
          const d = sqrt(max(float(2.0).sub(cosTheta.mul(2.0)), 0.0)).mul(look.w).mul(1 / 0.34).toVar() as N
          const behind = max((terminatorU.shape.z as N).negate(), 0.0).toVar() as N
          const hcT = clamp(behind.mul(1 / 0.1), 0.0, 1.0).toVar() as N
          const hrT = clamp(behind.sub(0.02).mul(1 / 0.3), 0.0, 1.0).toVar() as N
          const coreGain = look.y.mul(float(1.0).sub(hcT.mul(hcT).mul(float(3.0).sub(hcT.mul(2.0))))).toVar() as N
          const rayGain = look.z.mul(float(1.0).sub(hrT.mul(hrT).mul(float(3.0).sub(hrT.mul(2.0))))).toVar() as N
          If(coreGain.add(rayGain).greaterThan(0.0005), () => {
            const across = vec2(dot(direction, terminatorU.sunRight), dot(direction, terminatorU.sunUp)).toVar() as N
            const round = across.mul(inverseSqrt(max(dot(across, across), 1e-10))).toVar() as N
            const wave = (scale: number, shift: number, rate: number): N => clamp(noise(round.mul(scale).add(vec2(time.mul(rate).add(shift), time.mul(-rate * 0.6).add(shift * 1.7)))).mul(0.45).add(0.5), 0.0, 1.0)
            const glow = vec3(0.0).toVar() as N, rays = vec3(0.0).toVar() as N
            If(coreGain.greaterThan(0.0005), () => {
              // The space sun: the white core tightens and brightens, and the warm bloom round it, which is
              // air's doing, draws in and dims. At 0 both are the shipped numbers.
              const crisp = spaceSunU as N
              glow.assign(vec3(1.0, 0.98, 0.94).mul(exp(d.mul(crisp.mul(-38.0).sub(42.0))).mul(crisp.mul(1.3).add(2.4))).add(vec3(1.0, 0.785, 0.525).mul(exp(d.mul(crisp.mul(-7.0).sub(11.0))).mul(float(0.8).sub(crisp.mul(0.4))))))
            })
            // Fine diffraction spikes, four and four fainter between: a lens's mark on a point of light with no air round it.
            // Not on the physical sun (look 4): the owner wants no spikes round the Moon's sun (issue 470).
            if (sunLookMode < 4) If(spaceSunU.greaterThan(0.01).and(rayGain.greaterThan(0.0005)), () => {
              const c2 = round.x.mul(round.x).sub(round.y.mul(round.y)).toVar() as N, s2 = round.x.mul(round.y).mul(2.0).toVar() as N
              const fine = (v: N): N => { const v2 = v.mul(v).toVar(), v4 = v2.mul(v2).toVar(), v8 = v4.mul(v4).toVar(), v16 = v8.mul(v8).toVar(), v32 = v16.mul(v16).toVar(); return v32.mul(v32) }
              const cross = fine(c2).add(fine(s2).mul(0.3))
              const sT = clamp(d.sub(0.008).mul(1 / 0.05), 0.0, 1.0).toVar() as N
              rays.addAssign(vec3(0.97, 0.98, 1.0).mul(cross.mul(exp(d.mul(-4.6))).mul(sT.mul(sT).mul(float(3.0).sub(sT.mul(2.0)))).mul(spaceSunU).mul(0.9)))
            })
            if (sunLookMode === 1) {
              // 1, the lobby's sun: a wide warm haze and three scales of moving shafts.
              If(coreGain.greaterThan(0.0005), () => {
                glow.addAssign(vec3(0.846, 0.6685, 0.675).mul(exp(d.mul(-2.8)).mul(float(0.14).sub(spaceSunU.mul(0.1)))))
              })
              If(rayGain.greaterThan(0.0005), () => {
                const s1 = wave(2.4, 0.0, 0.09).toVar(), s2 = wave(6.5, 3.0, 0.15).toVar(), s3 = wave(17.0, 9.0, 0.24).toVar(), s32 = s3.mul(s3).toVar()
                const shafts = s1.mul(s1).mul(0.9).add(s2.mul(s2).mul(s2).mul(0.8)).add(s32.mul(s32).mul(0.6))
                const rT = clamp(d.sub(0.015).mul(1 / 0.125), 0.0, 1.0).toVar() as N
                rays.assign(vec3(1.0, 0.833, 0.612).mul(shafts.mul(exp(d.mul(-1.7))).mul(rT.mul(rT).mul(float(3.0).sub(rT.mul(2.0)))).mul(0.7)))
              })
            } else if (sunLookMode === 2) {
              // 2, an eclipse corona: slow pearly streamers and fine filaments close in.
              If(coreGain.greaterThan(0.0005), () => {
                const petal = wave(1.6, 5.0, 0.03).toVar()
                glow.addAssign(vec3(0.9, 0.94, 1.0).mul(exp(d.mul(-5.5)).mul(petal.mul(petal).mul(1.3).add(0.3)).mul(0.5)))
              })
              If(rayGain.greaterThan(0.0005), () => {
                const fine = wave(14.0, 2.0, 0.07).toVar()
                const rT = clamp(d.sub(0.01).mul(1 / 0.04), 0.0, 1.0).toVar() as N
                rays.assign(vec3(0.95, 0.96, 1.0).mul(fine.mul(fine).mul(fine).mul(exp(d.mul(-9.0))).mul(rT.mul(rT).mul(float(3.0).sub(rT.mul(2.0)))).mul(1.6)))
              })
            } else if (sunLookMode === 3) {
              // 3, a starburst: six fine spikes, six fainter between them and a trace of the shafts.
              If(coreGain.greaterThan(0.0005), () => {
                glow.addAssign(vec3(1.0, 0.885, 0.75).mul(exp(d.mul(-4.0)).mul(0.14)))
              })
              If(rayGain.greaterThan(0.0005), () => {
                const c3 = round.x.mul(round.x).mul(4.0).sub(3.0).mul(round.x).toVar(), s3 = float(3.0).sub(round.y.mul(round.y).mul(4.0)).mul(round.y).toVar()
                const sharp = (v: N): N => { const v2 = v.mul(v).toVar(), v4 = v2.mul(v2).toVar(), v8 = v4.mul(v4).toVar(), v16 = v8.mul(v8).toVar(); return v16.mul(v16) }
                const spikes = sharp(c3).add(sharp(s3).mul(0.35))
                const soft = wave(6.5, 3.0, 0.12).toVar()
                const rT = clamp(d.sub(0.01).mul(1 / 0.07), 0.0, 1.0).toVar() as N
                rays.assign(vec3(1.0, 0.95, 0.86).mul(spikes.mul(exp(d.mul(-3.2))).mul(1.5).add(soft.mul(soft).mul(exp(d.mul(-2.4))).mul(0.25)).mul(rT.mul(rT).mul(float(3.0).sub(rT.mul(2.0))))))
              })
            } else {
              // 4, the physical sun (the owner, 8 December 2026, issue 470: "much smoother sun shafts with
              // far fewer individual filament tendrils"). The look is the air's: sunOptics.ts turns the
              // world's live atmosphere into the numbers here. Nothing finer than two slow noise octaves,
              // no spikes and no hairlines. With no air every air term is 0 and this is the clean aureole.
              const phys = this.sunPhysA as N, physTint = this.sunPhysB as N, dogs = this.sunPhysC as N
              If(coreGain.greaterThan(0.0005), () => {
                // The aureole the eye and lens give any point of light: a close exponential core and a
                // wide inverse-square skirt, the same with or without air.
                glow.addAssign(vec3(1.0, 0.97, 0.92).mul(exp(d.mul(-9.0)).mul(0.35).add(float(0.005).div(d.mul(d).mul(8.0).add(0.05)))))
                If(phys.y.add(phys.z).greaterThan(0.0005), () => {
                  // In air the forward scattering round the sun: a measured solar aureole falls about as the
                  // inverse square of the angle, over a soft core, and dust adds a wide glow beyond.
                  const dw = d.mul(phys.x).toVar() as N
                  const corona = exp(dw.mul(-2.2)).mul(0.16).add(float(0.006).div(dw.mul(dw).add(0.12))).mul(phys.y)
                  const lobe = exp(dw.mul(-0.9)).mul(0.07).mul(phys.z)
                  glow.addAssign(physTint.xyz.mul(corona.add(lobe)))
                })
                if (includeIceHalo) {
                  If(phys.w.greaterThan(0.0005), () => {
                    glow.addAssign(iceHaloSky(direction, sunDir, cosTheta, phys.w, physTint.w, dogs.x, dogs.y))
                  })
                }
              })
              If(rayGain.greaterThan(0.0005).and(phys.y.greaterThan(0.0005)), () => {
                // The silky corona's few broad fans (the study's look 4): the two slowest octaves only,
                // as wide as the corona, and only where there is air to carry them.
                const f1 = wave(0.85, 0.0, 0.012).toVar(), f2 = wave(1.45, 5.0, 0.018).toVar()
                const fans = f1.mul(f1).mul(0.75).add(f2.mul(f2).mul(0.4))
                const rT = clamp(d.sub(0.02).mul(1 / 0.3), 0.0, 1.0).toVar() as N
                rays.assign(physTint.xyz.mul(fans.mul(exp(d.mul(phys.x).negate())).mul(rT.mul(rT).mul(float(3.0).sub(rT.mul(2.0)))).mul(min(phys.y, 1.5)).mul(0.35)))
              })
            }
            const reach = smoothstep(SUN_LOOK_GONE_COS, SUN_LOOK_FULL_COS, cosTheta)
            sundiscColor.addAssign(glow.mul(coreGain).add(rays.mul(rayGain)).mul(Fex).mul(reach))
          })
        })

        // Pearly solar-eclipse corona (#1596): slow pearly streamers, fine radial filaments, and an
        // inner chromospheric ring radiating cleanly from the occulting disc's limb. Uniform-guarded
        // behind eclipse.y > 0.0005 so normal midday pays zero ALU cost and compiles zero extra shaders.
        const eclipseU = this.eclipse as N
        If(eclipseU.y.greaterThan(0.0005).and(cosTheta.greaterThan(SUN_LOOK_GONE_COS)).and(open.greaterThan(0.5)), () => {
          const ang = sqrt(max(float(2.0).sub(cosTheta.mul(2.0)), 0.0)).toVar() as N
          const rimR = max(eclipseU.z, float(0.0093)).toVar() as N
          const limbDist = max(ang.sub(rimR), float(0.0)).toVar() as N
          const dNorm = limbDist.div(max(rimR, float(0.008))).toVar() as N
          const across = vec2(dot(direction, terminatorU.sunRight), dot(direction, terminatorU.sunUp)).toVar() as N
          const round = across.mul(inverseSqrt(max(dot(across, across), 1e-10))).toVar() as N
          const cWave = (scale: number, shift: number, rate: number): N =>
            clamp(noise(round.mul(scale).add(vec2(time.mul(rate).add(shift), time.mul(-rate * 0.6).add(shift * 1.7)))).mul(0.45).add(0.5), 0.0, 1.0)
          const innerRing = exp(dNorm.mul(-2.8)).mul(2.6).add(exp(dNorm.mul(-0.95)).mul(0.72))
          const eqBias = round.x.mul(round.x).mul(0.65).add(0.35)
          const petal = cWave(1.6, 5.0, 0.025).toVar()
          const streamers = exp(dNorm.mul(-0.38)).mul(petal.mul(petal).mul(1.55).add(0.34)).mul(eqBias).mul(1.05)
          const fine = cWave(12.0, 2.0, 0.05).toVar()
          const filaments = fine.mul(fine).mul(fine).mul(exp(dNorm.mul(-1.1))).mul(1.1)
          const reach = smoothstep(SUN_LOOK_GONE_COS, SUN_LOOK_FULL_COS, cosTheta)
          const coronaCol = vec3(0.94, 0.96, 1.0).mul(innerRing)
            .add(vec3(0.86, 0.92, 1.0).mul(streamers))
            .add(vec3(0.96, 0.97, 1.0).mul(filaments))
          sundiscColor.addAssign(coronaCol.mul(eclipseU.y).mul(Fex).mul(reach))
        })

        // Moonlit night + twilight: skip completely during bright daylight when both uniforms are zero.
        const nColor = this.nightColor as N
        const twiColor = this.twilightColor as N
        const hasNight = nColor.r.add(nColor.g).add(nColor.b).greaterThan(0.0001)
        const hasTwi = twiColor.r.add(twiColor.g).add(twiColor.b).greaterThan(0.0001)
        If(hasNight.or(hasTwi), () => {
          const nightBase = vec3(0.0).toVar() as N
          If(hasNight, () => {
            const nightShape = float(0.6).add(float(0.4).mul(sub(1.0, clamp(skyY, 0.0, 1.0))))
            nightBase.assign(nColor.mul(nightShape))
          })
          If(hasTwi, () => {
            const c = cosTheta.mul(0.5).add(0.5).toVar()
            const twiFall = float(1.0).toVar()
            If(skyY.greaterThan(0.0), () => { twiFall.assign(exp(skyY.mul(-6.0))) })
            nightBase.addAssign(twiColor.mul(c.mul(c).mul(c).mul(twiFall)))
          })
          night.assign(nightBase.mul(air))
        })

        // Solar-eclipse twilight zenith deepening & 360-degree warm horizon band (#1596).
        // Evaluated identically across per-pixel raymarch, Mobile Sky-View LUT, and Preetham fallback;
        // skipped entirely at midday when eclipse.w === 0.
        If(eclipseU.w.greaterThan(0.0005), () => {
          const upMask = smoothstep(0.02, 0.55, skyY)
          const zenithTint = mix(vec3(1.0), vec3(...ECLIPSE_ZENITH_TINT), eclipseU.w.mul(upMask))
          graded.mulAssign(zenithTint)
          const hRing = exp(max(skyY, 0.0).mul(-9.5)).mul(smoothstep(-0.05, 0.015, skyY))
          night.addAssign((this.eclipseHorizon as N).mul(hRing).mul(air))
        })

        If(optics.y.greaterThan(0).and(openSky), () => {
          const diffuse = graded.add(night).toVar()
          night.addAssign(twilightSkyNode(diffuse, direction, sunDir, opticalAir, optics.y, skyY).sub(diffuse))
        })
        if (volcanic) {
          // The broad solar corona lives in sundiscColor, outside the daylight
          // and twilight terms. Clear it above the rim but preserve the core.
          const upper = smoothstep(-0.12, 0.27, direction.y)
          const keep = smoothstep(0.994, 1, cosTheta)
          const tint = mix(vec3(0.68, 0.34, 0.23), vec3(0.018, 0.065, 0.25), upper)
          const bounce = vec3(0.105, 0.026, 0.012).mul(exp(abs(direction.y).mul(-11)))
          const strength = volcanic === 1 ? float(1) : (this.volcanicObsidian as N).mul(volcanic === 4 ? 0.76 : 1)
          const vault = graded.mul(tint).add(bounce).add(vec3(0.002, 0.005, 0.016).mul(upper))
          const amount = (this.volcanicVent as N).w.mul(open).mul(float(1).sub(keep)).mul(strength).toVar()
          graded.assign(mix(graded, vault, amount))
          const clear = mix(vec3(1), vec3(0.016, 0.071, 0.29), amount.mul(upper))
          night.mulAssign(clear)
          sundiscColor.mulAssign(clear)
          sunItself.mulAssign(clear)

          // Fire cosmic plum-violet dome and smooth molten caldera horizon anchored to curved horizon skyY (#1695).
          // Shares FIRE_COSMIC_VAULT constants verbatim with CPU Environment.ts for strict land-fog parity.
          const cosmic = this.volcanicCosmic as N
          If(cosmic.x.greaterThan(0.001), () => {
            const V = FIRE_COSMIC_VAULT
            const cUpper = smoothstep(V.upperLo, V.upperHi, skyY).toVar()
            const cMid = smoothstep(V.midLo, V.midHi, skyY)
              .mul(float(1).sub(smoothstep(V.midFadeLo, V.midFadeHi, skyY))).toVar()
            const cStorm = cosmic.y
            const cDusk = cosmic.z
            const dayOrDusk = smoothstep(V.daySunLo, V.daySunHi, sunDir.y).mul(V.dayScale).add(V.dayBase)
            const hTint = mix(vec3(...V.hTintClear), vec3(...V.hTintStorm), cStorm)
            const zTint = mix(vec3(...V.zTintClear), vec3(...V.zTintStorm), cStorm)
            const cTint = mix(hTint, zTint, cUpper).add(vec3(...V.midTint).mul(cMid).mul(float(1).sub(cStorm.mul(V.midStormDamp))))
            const cRim = vec3(...V.rimColor)
              .mul(float(V.rimBase).add(cDusk.mul(V.rimDusk)).add(cStorm.mul(V.rimStorm)))
              .mul(float(1).sub(cStorm.mul(V.rimStormDamp)))
              .mul(dayOrDusk)
              .mul(exp(max(skyY, 0.0).mul(V.rimDecay)))
              .mul(smoothstep(V.rimLo, V.rimHi, skyY))
            const cSpace = vec3(...V.spaceColor).mul(cUpper).mul(float(1).sub(cStorm.mul(V.spaceStormDamp)))
            const cAmt = (this.volcanicVent as N).w.mul(open).mul(float(1).sub(keep)).mul(cosmic.x).toVar()
            const cPlain = vec3(dot(graded, vec3(0.2126, 0.7152, 0.0722)))
            const cVault = mix(cPlain, graded, cStorm).mul(cTint).add(cRim).add(cSpace).toVar() as N
            // Violet galactic clouds over the dark dome, gone behind storm ash (#1813).
            const cGalaxy = smoothstep(V.nebulaLo, V.nebulaHi, skyY).mul(float(1).sub(cStorm)).toVar() as N
            If(cGalaxy.mul(cAmt).greaterThan(0.001), () => {
              const late = mix(float(V.nebulaNight), float(1), smoothstep(-0.22, 0.1, sunDir.y))
              cVault.addAssign(fireGalaxyNode(noise, direction, leanMilkyWay).mul(late).mul(cGalaxy))
            })
            graded.assign(mix(graded, cVault, cAmt))
            const cClear = mix(vec3(1), vec3(...V.sunClear), cAmt.mul(cUpper))
            night.mulAssign(mix(vec3(1), vec3(0.84, 0.56, 1.12), cAmt.mul(cUpper)))
            sundiscColor.mulAssign(cClear)
            sunItself.mulAssign(cClear)
          })
        }
        texColor.assign(graded.add(sundiscColor.mul(airOnly)).add(night))
        if (includeLegacyIceHalo) {
          If(optics.z.greaterThan(0).and(openSky).and(airOnly.greaterThan(0)), () => {
            texColor.addAssign(iceHaloNode(direction, sunDir, opticalAir, optics.z, skyY).mul(Fex).mul(airOnly))
          })
        }

        // The planet itself, behind the terrain: what the sky's reflection and any gap see.
        If(atmoOn.and(open.lessThan(0.5)), () => {
          const radius = atmoU.floor.x as N
          const centerDistance = atmoU.derived.y as N
          const impact = centerDistance.mul(length(direction.xz)).toVar()
          const chord = sqrt(max(0, radius.sub(impact).mul(radius.add(impact))))
          const hit = direction.y.negate().mul(centerDistance).sub(chord)
          const normal = direction.mul(hit).add(vec3(0, centerDistance, 0)).mul(atmoU.floor.z).toVar() as N
          // Invert curve.ts's radial bend: arc length on the sphere is distance on the tile. The
          // angle round the planet is the same on the lowered ground's sphere, the length is the planet's.
          const arc = acos(clamp(normal.y, -1, 1)).mul(atmoU.shape.x as N)
          const tile = this.orbitTile as N
          const offset = normal.xz.mul(arc.mul(inverseSqrt(max(dot(normal.xz, normal.xz), 1e-12))))
          const uv = tile.xy.add(offset).mul(tile.z).add(0.5)
          const surface = orbitTexture.sample(uv).level(float(0)).rgb
          const daylight = max(0, dot(normal, sunDir)).mul(0.96).add(0.04)
          const blend = atmoU.derived3.w as N
          const ground = mix(atmoU.ground, surface.mul(daylight), blend).toVar()
          If(iceLight.x.greaterThan(0), () => {
            ground.assign(glacialLight(ground, tile.xy.add(offset)))
          })
          texColor.addAssign(ground.mul(Fex))
        })

        // Cheap sun rays, before the clouds so a cloud covers them. With no march toward the sun,
        // nothing dims the gaps round a sun hidden behind a ridge, so a dark streak takes at most
        // RAY_DARK of the light it carries: gaps read as shade between rays, never as a hole.
        If(raysStrength.greaterThan(0.0).and(skyY.greaterThan(-0.02)), () => {
          const swing = burstSwing(direction, this.rays.burst, 2).mul(raysStrength).max(-RAY_DARK)
          if (includePreethamFallback) {
            const moved = vec3(0.0).toVar() as N
            If(atmoOn, () => {
              // The shell's sky has its forward glow in it already: the rays move a share of the sky's light near the sun.
              const nearC = max(cosTheta, 0.0).toVar()
              const near2 = nearC.mul(nearC).toVar()
              moved.assign(graded.mul((this.rays.share as N).mul(min(near2.mul(near2).add(this.rays.fill), 1.0))))
            }).Else(() => {
              moved.assign(cheapRayLight!)
            })
            texColor.addAssign(moved.mul(swing))
          } else {
            const nearC = max(cosTheta, 0.0).toVar()
            const near2 = nearC.mul(nearC).toVar()
            const moved = graded.mul((this.rays.share as N).mul(min(near2.mul(near2).add(this.rays.fill), 1.0)))
            texColor.addAssign(moved.mul(swing))
          }
        })
      })

      // Bracket just the stars, moons, planets and their aureoles. Keep the Sun's own
      // extinction and the later aurora out of the correction. Every profile draws the dome
      // when the volume is off (desktop Minimal to Medium, phone up to High), so all take it (#742).
      const beforeBodies = vec3(texColor).toVar()
      // Stars: one candidate per cell of a 3D grid over the view direction. Sinless hash so
      // every GPU agrees; the cell jitter hides the grid. Extinction dims them at the horizon.
      const stars = this.starBrightness as N
      // Uniform guard: skip star-cell screen derivatives and hash math completely during bright daylight.
      const field = this.starFieldGain as N
      const legacyField = this.orbitalStars.lessThan(0.5)
      const legacyMoon = stars.greaterThan(0).and(this.celestialEnabled.lessThan(0.5))
      const originalPossible = field.greaterThan(0.0).or(atmoOn.and((atmoU.extra.y as N).greaterThan(0.0)))
      const galacticPossible = legacyField.not().and(stars.greaterThan(0).or(this.daylightStarGain.greaterThan(0)))
      const starsPossible = originalPossible.and(legacyField.or(legacyMoon)).or(galacticPossible)
      If(starsPossible, () => {
        // Above the air the stars are out by day wherever the sky is dark, and never in front of the planet.
        // Uniform-guard sky luminance dot + smoothstep so ground-level night skies (extra.y == 0) skip them.
        const starsHere = float(field).toVar() as N
        If(atmoOn, () => {
          const dayStar = atmoU.extra.y as N
          If(dayStar.greaterThan(0.001), () => {
            const skyLum = dot(graded, vec3(0.2126, 0.7152, 0.0722)).toVar()
            const dark = float(0).toVar()
            If(skyLum.lessThan(0.4), () => {
              If(skyLum.greaterThan(0.02), () => { dark.assign(invHermite(skyLum, 0.02, 1 / 0.38)) })
                .Else(() => { dark.assign(1) })
            })
            starsHere.assign(max(field, dayStar.mul(dark)).mul(open))
          }).Else(() => {
            starsHere.assign(field.mul(open))
          })
        })
        // In the sky's own frame, so the stars turn with the hour and the place (the identity with sky.orbitalTerminator off).
        const skyDir = (terminatorU.starFrame as N).mul(direction).toVar() as N
        const sp = skyDir.mul(STAR_CELLS).toVar() as N
        // Keep derivatives in uniform control flow (starsPossible is uniform); defer sqrt() to occupied star cells.
        const spDx = dFdx(sp).toVar() as N, spDy = dFdy(sp).toVar() as N
        const pixelSq = max(dot(spDx, spDx), dot(spDy, spDy)).toVar() as N
        // Wherever the planet is not in the way, below the level of the eye too; else above the old horizon band,
        // and wherever the planet's lowered ground is not in the way (issue 489: a dry world, or a camera below the floor).
        const starsClear = select(terminatorOn, open, select(skyY.greaterThan(-0.05).or(atmoU.floor.y.greaterThan(0.5).and(openSky)), 1.0, 0.0))
        const moon = float(0).toVar()
        If(legacyMoon.and(skyNeed).and(starsHere.greaterThan(0)).and(starsClear.greaterThan(0.5)), () => {
          moon.assign(hermite(dot(direction, sunDir.negate()), 0.99985, 1 / 0.00007))
        })
        If(galacticPossible.and(skyNeed).and(starsClear.greaterThan(0.5)), () => {
          const skyLumG = dot(graded, vec3(0.2126, 0.7152, 0.0722)).toVar()
          const dark = invHermite(skyLumG, 0.015, 1 / 0.32).toVar()
          if (volcanic) {
            const cStar = (this.volcanicCosmic as N).w
            If(cStar.greaterThan(0.001), () => {
              const sunMask = float(1).sub(smoothstep(0.96, 0.996, cosTheta))
              // Midday stars start just above the blue horizon glow and fade strictly with the sky's brightness.
              const dayVaultDark = invHermite(skyLumG, 0.020, 1 / 0.26).mul(smoothstep(FIRE_COSMIC_VAULT.starLo, FIRE_COSMIC_VAULT.starHi, skyY)).mul(sunMask).mul(cStar)
              dark.assign(max(dark, dayVaultDark))
            })
          }
          const gain = this.starBrightness.max(this.daylightStarGain).mul(dark)
            .mul(open as Node<'float'>).mul(float(1).sub(moon)).toVar()
          If(gain.greaterThan(0), () => {
            const radiance = galacticSkyNode({ skyDir, pixelAngle: sqrt(pixelSq).div(STAR_CELLS), gain,
              starSize: this.starSize, radius: this.starCellRadius, twinkle: this.starTwinkle,
              clarity: this.spaceClarity, orbitalStars: this.orbitalStars, milkyWay: this.milkyWay,
              boost: this.orbitalStarBoost, exposure: this.starExposure, milkyWayLookMode, leanMobile: leanMilkyWay }).toVar()
            if (volcanic) {
              // Tint daytime Fire galactic nebula toward magenta and blue so it reads as cosmic vapor, never grey-brown (#1695).
              const cNebula = (this.volcanicCosmic as N).w.mul(smoothstep(-0.05, 0.25, sunDir.y))
              radiance.mulAssign(mix(vec3(1), vec3(1.18, 0.72, 1.48), cNebula))
            }
            texColor.addAssign(radiance.mul(Fex))
          })
        })
        if (includeLegacyStars) If(legacyField.and(skyNeed).and(starsHere.greaterThan(0.0)).and(starsClear.greaterThan(0.5)), () => {
          const cell = floor(sp)
          const h = hash3(cell).toVar()
          // 93% of star cells are empty (present == 0): skip pixelSq.sqrt(), offset sqrt, smoothstep, and sin() twinkle on them.
          If(h.x.greaterThan(0.93), () => {
            const offset = fract(sp).sub(0.5).sub(h.sub(0.5).mul(STAR_JITTER)).toVar() as N
            const offsetSq = dot(offset, offset).toVar() as N
            const footprint = this.starSize
            const wanted = max(this.starCellRadius, pixelSq.sqrt().mul(footprint).mul(0.5)).toVar()
            const radius = min(wanted, STAR_MAX_RADIUS).toVar()
            // ~70% of occupied star cells lie outside the star disc (offsetSq >= radius^2): skip sqrt/sin/smoothstep.
            If(offsetSq.lessThan(radius.mul(radius)), () => {
              const spread = this.starCellRadius.div(wanted).toVar()
              const core = float(1.0).sub(smoothstep(0.0, radius, offsetSq.sqrt())).mul(spread.mul(spread))
              const present = float(1.0).toVar()
              If(h.x.lessThan(0.98), () => { present.assign(hermite(h.x, 0.93, 20)) })
              const rate = mix(STAR_TWINKLE_RATE[0], STAR_TWINKLE_RATE[1], h.z)
              const twinkle = float(1.0).sub((this.starTwinkle as N).mul(sin(time.mul(rate).add(h.y.mul(6.2832))).mul(0.5).add(0.5)))
              const tint = mix(vec3(1.0, 0.8, 0.65), vec3(0.7, 0.85, 1.0), h.z)
              texColor.addAssign(tint.mul(core.mul(present).mul(twinkle).mul(starsHere).mul(0.6).mul(Fex)))
            })
          })
        })
        If(optics.w.greaterThan(0).and(legacyMoon).and(skyNeed).and(openSky).and(starsHere.greaterThan(0)), () => {
          const source = sunDir.negate()
          If(source.y.add(select(atmoOn, limb, 0)).greaterThan(0), () => {
            const glow = lunarAureoleNode(direction, source, float(0.01732), float(1), opticalAir.mul(optics.w))
            texColor.addAssign(glow.mul(Fex).mul(moon.oneMinus()).mul(stars).mul(airOnly))
          })
        })
        // Moon disc opposite the sun, independent of the selected star field.
        If(moon.greaterThan(0), () => {
          texColor.addAssign(vec3(0.75, 0.8, 0.9).mul(moon).mul(stars).mul(0.5).mul(Fex))
        })
      })

      If(this.celestialEnabled.greaterThan(0), () => {
        // Compute slot-invariant terms once before the body loop and delegate per-body disc,
        // aureole, and globe shading to one typed WGSL helper instead of unrolling 8 inline copies.
        const bodyBg = graded.add(night).toVar()
        // What the sun adds in the air and in the eye: its glow, the ice halo and the cheap rays, without its own disc.
        const bodyGlare = beforeBodies.sub(bodyBg).sub(sunItself.mul(airOnly)).toVar()
        const bodySun: N = (vec4 as N)(sunDir, sqrt(max(float(1).sub(sunAngularDiameterCos.mul(sunAngularDiameterCos)), 1e-8))).toVar()
        const bodyVis = select(terminatorOn, mix(float(1), sunTerms.w, air), hermite(skyY, -0.015, 1 / 0.095).mul(sunTerms.w)).toVar() as N
        if (volcanic) {
          // Thin cosmic violet Fire skies keep neighbor planets visibly crisp by day while storms hide them (#1695).
          const cPlanet = (this.volcanicCosmic as N).w.mul((this.volcanicVent as N).w).mul(smoothstep(0.06, 0.22, direction.y))
          bodyVis.assign(mix(bodyVis, max(bodyVis, float(0.82)), cPlanet))
        }
        const bodyHorizon: N = select(atmoOn, atmoU.light.z, float(0)).toVar()
        const bodyAureole: N = select(skyNeed.and(openSky).and(optics.w.greaterThan(0)), opticalAir.mul(optics.w).mul(airOnly), float(0)).toVar()
        const bodyFlags: N = (vec4 as N)(select(skyNeed, float(1), float(0)), open, bodyHorizon, bodyAureole).toVar()
        const planetAtlas = includeTexturedPlanets ? this.skyPlanetAtlas.texture : null
        const zeroTexSample = vec4(0, 0, 0, 0)
        // Single uniform-trip TSL loop over 4 vec4 uniformArrays instead of unrolling 8 inline
        // copies into WGSL/GLSL (~14 KB FS saved). Uniform index + uniform disk.w guard keep
        // callCelestialBodyDisc's dpdx/dpdy in strictly uniform control flow (#151).
        Loop(MAX_CELESTIAL_BODIES, ({ i }: { i: Node<'int'> }) => {
          const disk: N = this.bodyDiskArr.element(i).toVar()
          // Uniform guard skips unused moon slots on every sky pixel.
          If(disk.w.greaterThan(0), () => {
            const meta: N = this.bodyMetaArr.element(i).toVar()
            const lp: N = this.bodyLightPhaseArr.element(i).toVar()
            const col: N = this.bodyColorArr.element(i).toVar()
            If(bodyAureole.greaterThan(0).and(disk.y.add(bodyHorizon).greaterThan(0)), () => {
              texColor.addAssign(lunarAureoleNode(direction, disk.xyz, disk.w, lp.w, bodyAureole).mul(Fex))
            })
            if (includeTexturedPlanets) {
              const texSample = vec4(0, 0, 0, 0).toVar()
              // Sample the 4x2 procedural planet atlas ONLY on High+ hit pixels with explicit mip 0 (WGSL uniformity safe).
              If(meta.y.greaterThanEqual(0).and(skyNeed), () => {
                const alongHit = dot(direction, disk.xyz).toVar()
                const tanSqHit = max(0.0, float(1.0).sub(alongHit.mul(alongHit)))
                const distHit = sqrt(tanSqHit)
                If(alongHit.greaterThan(0).and(distHit.lessThan(disk.w.add(0.002))), () => {
                  const atlasUv = celestialAtlasUvFn(direction, disk, meta.x, meta.y)
                  texSample.assign(texture(planetAtlas!, atlasUv).level(float(0)))
                })
              })
              texColor.assign(callCelestialBodyDisc(texColor, direction, disk, col, lp.xyz, lp.w, Fex, bodyBg, night, bodyGlare, bodySun, bodyFlags, bodyVis, meta, texSample))
            } else {
              texColor.assign(callCelestialBodyDisc(texColor, direction, disk, col, lp.xyz, lp.w, Fex, bodyBg, night, bodyGlare, bodySun, bodyFlags, bodyVis, meta, zeroTexSample))
            }
          })
        })
        // Glacial's own canonical translucent icy planetary ring arch sweeps above Glacial's air
        // and sun glare, in front of stars and distant neighbour planets (uniform + skyNeed guarded).
        glacialSkyRingNode(texColor, direction, sunDir, this.glacialRingAxis, Fex, bodyBg, bodyGlare, night, open, bodyVis, skyNeed, this.starExposure, hash3)
      })

      const celestial = texColor.sub(beforeBodies).toVar()
      // Collapse aurora, comet, meteors, clouds, and horizon haze behind one outer skyNeed guard
      // (none use implicit derivatives) so underwater pixels outside Snell's window skip all of them at once.
      If(skyNeed, () => {
        // Procedural polar aurora curtains folded by drifting simplex noise (0 extra draw calls).
        // Gated by weather.auroraFrequency so auroras stay a rare night-sky treat by default.
        const auroraStr = this.auroraStrength as N
        const auroraFreq = clamp(this.auroraFrequency as N, 0.0, 1.0)
        const auroraStyle = this.aurora.style as N
        // In the ionosphere's shell (sky.ionosphereAurora): light a ray gathers through a shell round
        // the planet, in place of both dome treatments below. Compile-time prune whichever aurora
        // renderer is inactive (dome auroras when ionosphere shell is active, or ionosphere shell when off).
        const auroraFront = includeIono ? vec3(0.0).toVar() as N : null
        if (includeIono) {
          const ionoOn = atmoOn.and((this.iono.shell.z as N).greaterThan(0.5))
          If(ionoOn.and((this.iono.shell.w as N).greaterThan(0.001)), () => {
            const auroraBack = vec3(0.0).toVar() as N
            ionoAuroraNode(direction, this.iono, this.auroraColorA as N, this.auroraColorB as N, auroraFront, auroraBack)
            texColor.addAssign(auroraBack.mul(Fex.mul(0.7).add(0.3)))
          })
        } else if (domeAuroraMask !== 0) {
          const quietMask = domeAuroraMask >> 1
          if (quietMask !== 0) {
            If(auroraStyle.greaterThan(0.5).and((this.aurora.gate as N).greaterThan(0.001)).and(skyY.greaterThan(0.01)), () => {
              texColor.addAssign(auroraLight(direction, this.aurora, this.auroraColorA as N, this.auroraColorB as N, noise, sunDir.negate(), quietMask).mul(Fex.mul(0.7).add(0.3)))
            })
          }
          if ((domeAuroraMask & 1) !== 0) {
            If(auroraStyle.lessThan(0.5).and(auroraStr.mul(auroraFreq).greaterThan(0.0)).and(skyY.greaterThan(0.04)).and(direction.y.lessThan(0.82)), () => {
              const aGate = this.aurora.gate as N
              If(aGate.greaterThan(0.001), () => {
                const curtainTime = select((this.curtainClock as N).lessThan(0), time, this.curtainClock as N)
                texColor.addAssign(legacyAurora(direction, this.auroraColorA as N, this.auroraColorB as N, curtainTime).mul(auroraStr).mul(aGate).mul(0.28).mul(Fex.mul(0.7).add(0.3)))
              })
            })
          }
        }

        // Procedural rare deep-sky comet (fuzzy icy coma and sunlit ion tail); kinematics uniform per frame.
        const cometStr = this.cometStrength as N
        If(vCometHead.w.greaterThan(0.001).and(cometStr.greaterThan(0.001)).and(stars.greaterThan(0.001)).and(select(terminatorOn, open, select(skyY.greaterThan(0.03), 1.0, 0.0)).greaterThan(0.5)), () => {
          texColor.addAssign(callCometGlow(direction, vCometHead, vCometTail).mul(vCometHead.w).mul(cometStr).mul(stars).mul(Fex))
        })

        // Periodic deterministic shooting stars; kinematics uniform per frame.
        // One TSL Loop over 3 vec4 uniformArrays, left at the first empty entry: with none in flight
        // a pixel pays one uniform test.
        const meteorStr = this.meteorStrength as N
        If(meteorStr.greaterThan(0.0).and(skyY.greaterThan(0.05)), () => {
          Loop(METEOR_LANE_PERIODS.length, ({ i }: { i: Node<'int'> }) => {
            const head: N = vMeteorHeadArr.element(i).toVar()
            If(head.w.lessThanEqual(0.001), () => { Break() })
            texColor.addAssign(callMeteorStreak(direction, head, vMeteorTanArr.element(i), vMeteorPackArr.element(i)).mul(meteorStr).mul(Fex))
          })
        })

        const coverage = this.cloudCoverage as N
        const elevationU = this.cloudElevation as N
        // Skip shell ray-sphere math on every sky pixel when volumetric clouds replace the dome layer.
        // The painted deck (sky.paintedDeck above 0, issue 954): the march's own deck in place of the dome's
        // noise clouds, composited as the post chain composites the volume, so both levels show one sky.
        // A build flag, not a shader test: at 0 this block is not in the graph and the one below is as shipped.
        if (volcanic) {
          If((this.volcanicVent as N).w.greaterThan(0).and(openSky), () => {
            volcanicDeck(volcanic, texColor, direction, sunDir, this.volcanicVent, this.volcanicSpire, this.volcanicStorm, this.starExposure, noise, {
              key: this.volcanicKey, keyDir: this.volcanicKeyDir, fill: this.volcanicFill, bounce: this.volcanicBounce,
              ring: this.volcanicRing, look: this.volcanicLook, cosmic: this.volcanicCosmic,
            })
          })
        } else if (includePaintedDeck) If((this.paintedDeck.mode as N).greaterThan(0.5).and(coverage.greaterThan(0.0)).and(this.cloudVisibility.greaterThan(0)), () => {
          // The deck at its own opacity. Every look term below reads this, never the faded share: a solid cloud
          // at a tenth of its share during a level's cross-fade is still a solid cloud, not a thin edge.
          const deck = (this.paintedDeck.node(direction, cameraPosition, this.haze as never) as N).toVar()
          If(deck.a.greaterThan(0.0005), () => {
            // Thin Alpine edges take the sky behind them (PostChain's backdrop composite, issue 800).
            const daylight = this.cloudGlacialDaylight as N
            If(daylight.greaterThan(0.001).and(deck.a.lessThan(0.60)).and(direction.y.greaterThan(0.015)).and(cosTheta.lessThan(0.9975)), () => {
              If(max(texColor.r, max(texColor.g, texColor.b)).lessThanEqual(CLOUD_SUN_TRIGGER_LO), () => {
                deck.rgb.assign(sierraCloudEdgeRadiance(deck.rgb, texColor.mul(deck.a), deck.a, daylight))
              })
            })
            // The dome's share (cloudLayerVisible, cloudDomeBlend) scales the finished blend alone: a plain fade
            // between the sky without the cloud and the sky with it. The composite itself reads the deck's own
            // opacity (its hold on the sun's excess is not linear in it).
            texColor.assign(mix(texColor, cloudCompositeHdr(texColor, deck), this.cloudVisibility))
          })
        })
        else {
        // High's clouds from the map of the sky (sky.cloudMap, issue 954), while no cloud can stand before land or sea.
        const high = highMap ? ensureHighMap() : null
        if (high) If(high.domeShare.greaterThan(0).and(coverage.greaterThan(0.0)).and(this.cloudVisibility.greaterThan(0)), () => {
          const deck = high.node(direction).toVar()
          If(deck.a.greaterThan(0.0005), () => {
            const daylight = this.cloudGlacialDaylight as N
            If(daylight.greaterThan(0.001).and(deck.a.lessThan(0.60)).and(direction.y.greaterThan(0.015)).and(cosTheta.lessThan(0.9975)), () => {
              If(max(texColor.r, max(texColor.g, texColor.b)).lessThanEqual(CLOUD_SUN_TRIGGER_LO), () => {
                deck.rgb.assign(sierraCloudEdgeRadiance(deck.rgb, texColor.mul(deck.a), deck.a, daylight))
              })
            })
            texColor.assign(mix(texColor, cloudCompositeHdr(texColor, deck), (this.cloudVisibility as N).mul(high.domeShare)))
          })
        })
        const ownShare: N = this.cloudVisibility
        if (!high) If(coverage.greaterThan(0.0).and(ownShare.greaterThan(0)), () => {
          // The layer's shell round the planet (atmoNodes.cloudShellNode): in view wherever the ray meets it.
          const shell = cloudShellNode(direction)
          If(select(atmoOn, shell.fade, direction.y).greaterThan(0.0), () => {
            const field = skyCloudField(direction, {
              coverage, density: this.cloudDensity, scale: this.cloudScale, elevation: elevationU,
              speed: this.cloudSpeed, offset: this.cloudOffset,
              glacialSheets: this.cloudGlacialSheets,
              invFadeTop: this.cloudInvFadeTop, scaleOverElev: this.cloudScaleOverElev,
              mireStretch: (this.mireDomeMorph as N).x, ownOnly: true,
            }, shell)
            // The cloud's own opacity shapes its look; the share it is drawn at only scales how much of it
            // lands (#954). Shaped from the faded alpha, a cloud fading in was all thin edge, without its
            // cream body or white sheet, and at a low sun that bare colour is darker than the sky behind it:
            // the dome's clouds arrived as dark shapes and turned pale as the fade went on.
            const own = field.opacity
            const alpha = own.mul(ownShare).mul(iceLight.x.oneMinus()).toVar()
            // Skip cloud lighting, Beer-Lambert exp, and silver-lining scatter on clear sky pixels.
            If(alpha.greaterThan(0.001), () => {
              const cloudNoise = field.noise, threshold = field.threshold, cloudMask = field.mask

              // Clouds are lit by the same scattering, so they turn the sky's colours at dusk.
              // The sun's height over the cloud itself (sky.orbitalTerminator): where the ray meets the
              // layer's shell. Off, the camera's own per-frame terms, and every value below is as it was.
              const dayFactor = float(sunTerms.y).toVar() as N, nightGlow = float(sunTerms.z).toVar() as N
              const sunEHere = float(vSunE).toVar() as N, gradeHere = float(grade).toVar() as N
              If(terminatorOn, () => {
                const rc = (atmoU.shape.x as N).add(atmoU.shape.z), shellR = (atmoU.shape.x as N).add(atmoU.extra.x)
                const b = rc.mul(direction.y), rs = rc.mul(length(direction.xz))
                const root = sqrt(max(shellR.sub(rs).mul(shellR.add(rs)), 0.0))
                const t = select((atmoU.shape.z as N).lessThan(atmoU.extra.x), root.sub(b), b.negate().sub(root))
                const sunHere = drawnSunHeight(vec3(direction.x.mul(t), rc.add(direction.y.mul(t)), direction.z.mul(t)).div(shellR)).toVar() as N
                sunEHere.assign(max(0.0, float(1.0).sub(exp(float(CUTOFF_ANGLE).sub(acos(sunHere)).mul(-1 / STEEPNESS)))).mul(SUN_E_MAX))
                const ghT = clamp(sunHere.sub(0.02).mul(1 / 0.43), 0.0, 1.0).toVar() as N
                gradeHere.assign(float(1.0).sub(ghT.mul(ghT).mul(float(3.0).sub(ghT.mul(2.0)))))
                const dfT = clamp(sunHere.add(0.08).mul(1 / 0.38), 0.0, 1.0).toVar() as N
                dayFactor.assign(dfT.mul(dfT).mul(float(3.0).sub(dfT.mul(2.0))))
                const ngT = clamp(sunHere.add(0.2).mul(5.0), 0.0, 1.0).toVar() as N
                nightGlow.assign(float(1.0).sub(ngT.mul(ngT).mul(float(3.0).sub(ngT.mul(2.0)))).mul(this.cloudNightGlow))
              })
              // Dim flat dome clouds smoothly in lockstep with volumetric clouds during solar eclipse (#1596).
              If((this.eclipse as N).x.greaterThan(0.0005), () => {
                const eclOpen = float(1.0).sub((this.eclipse as N).x).max(0.0)
                sunEHere.mulAssign(eclOpen.mul(eclOpen).mul(0.985).add(0.015))
                dayFactor.mulAssign(eclOpen.mul(0.75).add(0.25))
              })
              // Sunlit cloud takes the graded sun and sky too (skyMath.sunlightColor, gradeGlow).
              const rawSun = sunEHere.mul(Fex).mul(0.22 * 0.04).toVar() as N
              const skyAmbient = graded.add(night).toVar()
              const moonDir = mix(sunDir.negate(), this.moonDirection, this.celestialEnabled)
              const cloudColor = (Fn((_: unknown[], builder: N) => {
                if (useShaderF16(builder)) {
                  enableF16(builder)
                  return flatCloudShadeF16({
                    rawSunIn: rawSun, gradeHereIn: gradeHere, glowTintIn: this.glowTint, skyAmbientIn: skyAmbient,
                    cloudNoiseIn: cloudNoise, thresholdIn: threshold, cloudMaskIn: cloudMask, cosThetaIn: cosTheta,
                    dayFactorIn: dayFactor, nightGlowIn: nightGlow, directionIn: direction, moonDirIn: moonDir,
                    starBrightnessIn: this.starBrightness, moonStrengthIn: this.moonStrength, cloudNightFillIn: this.cloudNightFill,
                    cloudLitTintIn: this.cloudLitTint, cloudShadeTintIn: this.cloudShadeTint,
                  })
                }
                const sunColor = vec3(rawSun).toVar() as N
                // When sunDir.y >= 0.45 (daytime), grade == 0 so sunColor === rawSun; skip dot/div/smoothstep.
                If(gradeHere.greaterThan(0.001), () => {
                  const sunCoolRaw = max(rawSun.y, rawSun.z).sub(rawSun.x).toVar()
                  If(sunCoolRaw.greaterThan(0.0), () => {
                    const sunLum = dot(rawSun, vec3(0.2126, 0.7152, 0.0722))
                    const sunHi = max(rawSun.x, max(rawSun.y, rawSun.z))
                    const scIn = sunCoolRaw.div(max(sunHi, 1e-9)).toVar()
                    const sunCool = float(1.0).toVar()
                    If(scIn.lessThan(0.25), () => { sunCool.assign(hermite(scIn, 0, 4)) })
                    sunColor.assign(mix(rawSun, (this.glowTint as N).mul(sunLum), gradeHere.mul(SUN_DESAT).mul(sunCool)))
                  })
                })
                const depth = max(0.0, cloudNoise.sub(threshold)).toVar() as N
                const beer = exp(depth.mul(-4.0)).toVar() as N
                const powder = sub(1.0, beer.mul(beer))
                const shade = mix(0.45, 1.0, beer.mul(powder).mul(2.6).clamp(0.0, 1.0)).toVar()
                const edge = cloudMask.mul(sub(1.0, cloudMask)).mul(4.0).toVar()
                // Skip inverseSqrt silver-lining phase on opaque cloud interiors where edge == 0.
                const dayLight = sunColor.mul(shade).toVar()
                If(edge.greaterThan(0.001), () => {
                  const sd = max(sub(1.49, cosTheta.mul(1.4)), 0.05)
                  const invSqrtSd = inverseSqrt(sd).toVar()
                  const silver = invSqrtSd.mul(invSqrtSd).mul(invSqrtSd).mul(0.51).clamp(0.0, 3.0)
                  dayLight.addAssign(sunColor.mul(silver).mul(edge).mul(0.6))
                })
                const litTint = this.cloudLitTint as N
                const shadeTint = this.cloudShadeTint as N
                const dayCloud = skyAmbient.mul(shadeTint).add(dayLight.mul(litTint)).mul(max(dayFactor, 0.02)).toVar()
                const nightWeight = nightGlow.min(1.0).mul(float(1.0).sub(dayFactor)).toVar() as N
                const cOut = vec3(dayCloud).toVar() as N
                // Uniform guard skips moon silver-lining and night cloud lighting on daytime skies.
                If(nightWeight.greaterThan(0.001), () => {
                  const moonEdge = float(0.0).toVar()
                  If(edge.greaterThan(0.001), () => {
                    const moonCos = dot(direction, moonDir)
                    const md = sub(1.45, moonCos.mul(1.35)).max(0.05)
                    const invSqrtMd = inverseSqrt(md).toVar()
                    moonEdge.assign(invSqrtMd.mul(invSqrtMd).mul(invSqrtMd).mul(0.45).clamp(0.0, 2.5).mul(edge).mul(0.55))
                  })
                  const moonLight = vec3(0.20, 0.25, 0.38).mul(this.starBrightness.max(nightGlow.mul(0.25))).mul(0.65).mul(this.moonStrength).toVar()
                  // The flat layer is lit at night as the volume is (issues 434 and 438): the night's own fill
                  // that lights the land, and more of the moon, so a level that draws no volume has no black clouds.
                  const nightCloud = skyAmbient.mul(shadeTint).mul(0.75).add(this.cloudNightFill.mul(shadeTint).mul(shade.mul(0.5).add(0.5))).add(moonLight.mul(litTint).mul(FLAT_CLOUD_MOON).mul(shade.mul(0.6).add(0.25).add(moonEdge)))
                  cOut.assign(mix(dayCloud, nightCloud, nightWeight))
                })
                return cOut
              })() as N).toVar()

              If((this.mireDomeMorph as N).y.greaterThan(0.001), () => {
                const core = smoothstep(0.16, 0.72, own).toVar()
                const edgeRim = smoothstep(0.03, 0.24, own).mul(float(1).sub(smoothstep(0.24, 0.65, own)))
                const bellyDark = core.mul((this.mireDomeMorph as N).y).mul(0.76).mul(dayFactor.mul(0.75).add(0.25))
                cloudColor.mulAssign(float(1).sub(bellyDark))
                const rimLuma = max(dot(skyAmbient, vec3(0.2126, 0.7152, 0.0722)), float(0.045))
                cloudColor.addAssign((this.mireDomeRift as N).mul((this.mireDomeMorph as N).z).mul(edgeRim).mul(rimLuma).mul(0.72))
              })

              const cloudAirShade = float(1).toVar()
              If(this.cloudGlacialDaylight.greaterThan(0.001), () => {
                const daylight = (this.cloudGlacialDaylight as N).mul(dayFactor)
                const body = smoothstep(SIERRA_CLOUD_FILL.bodyFrom, SIERRA_CLOUD_FILL.bodyTo, own).toVar()
                const fill = daylight.mul(mix(SIERRA_CLOUD_FILL.edgeShare, SIERRA_CLOUD_FILL.bodyShare, body))
                const skyLight = dot(skyAmbient, vec3(0.2126, 0.7152, 0.0722))
                const cream = vec3(...SIERRA_CLOUD_FILL.cream).mul(skyLight).add(rawSun.mul(SIERRA_CLOUD_FILL.sunlight))
                // Use the diffuse sky, excluding the solar disc and celestial bodies.
                const scattered = mix(skyAmbient, cream, body)
                cloudColor.assign(mix(cloudColor, max(cloudColor, scattered), fill))
                cloudColor.assign(sierraCloudEdgeRadiance(cloudColor, skyAmbient, own, daylight))
                const look = SIERRA_CLOUD_FILL
                const white = vec3(...look.cream).mul(max(skyAmbient.r, max(skyAmbient.g, skyAmbient.b)).mul(look.sheetWhiteScale))
                const whiteShare = (this.cloudGlacialSheets as N).mul(dayFactor)
                  .mul(smoothstep(look.sheetWhiteFrom, look.sheetWhiteTo, own)).mul(look.sheetWhiteShare)
                cloudColor.assign(mix(cloudColor, max(cloudColor, white), whiteShare))
                cloudAirShade.subAssign(fill)
              })
              texColor.subAssign(Fex.mul(0.004).mul(alpha).mul(cloudAirShade).add(sundiscColor.mul(float(1.0).sub(cloudSolarExcessTrans(alpha)))))
              texColor.addAssign(domeCloudDelta(texColor, cloudColor, Fex, alpha, celestial))
            })
          })
        })
        }

        // Thin high ice wisps (Mars, sky.marsRealism, marsSky.ts): ultra-delicate. At a glance the sky is
        // clear; on a second look a few faint, soft, slightly curved fibres lie in one part of it. Fibres
        // of varying length are combed loosely along the wind and bent by a slow curl; patches are rare.
        // They stay out of the sun's few degrees, go dim with the dusk sky except where the low sun still
        // reaches them (from higher up than the land), and are never brighter than the sky behind them by
        // more than a little. Uniform guard: nothing is evaluated anywhere else, or with the amount at 0.
        const cirrus = this.marsCirrus as N
        if (includeMarsCirrus) {
          // The debug view starts from black sky, so only the wisps' opacity is left on it.
          If(cirrus.x.greaterThan(0.001).and(this.marsWispsDebug.greaterThan(0.5)), () => { texColor.assign(vec3(0.0)) })
          If(cirrus.x.greaterThan(0.001).and(skyY.greaterThan(0.0)), () => {
          const shell = cloudShellNode(direction)
          const toward = select(atmoOn, shell.dir, direction).toVar() as N
          const fade = select(atmoOn, shell.fade, smoothstep(0.0, 0.08, direction.y))
            .mul(smoothstep(0.08, 0.24, direction.y))
            .mul(float(1.0).sub(smoothstep(MARS_WISP_SUN_OUTER, MARS_WISP_SUN_INNER, cosTheta))).toVar() as N
          If(fade.greaterThan(0.001), () => {
            const uv = toward.xz.div(max(toward.y, 0.04)).mul(cirrus.z).toVar() as N
            const wind = this.marsCirrusWind as N
            const drift = time.mul(this.cloudSpeed).mul(300.0)
            const q = vec2(dot(uv, wind), dot(uv, vec2(wind.y.negate(), wind.x))).mul(5.0).toVar() as N
            // The shape's numbers are marsSky.MARS_WISP, shared with the CPU mirror (marsWispAlpha) the tests tune on.
            const W = MARS_WISP
            // Where there are any: a broad, slowly wandering mask, rare at the default amount.
            const patch = smoothstep(float(W.patchBase).sub(cirrus.x.mul(W.patchSlope)), W.patchTop, noise(q.mul(vec2(W.patchFreq[0], W.patchFreq[1])).add(vec2(3.1, 7.7))).mul(0.5).add(0.5)).toVar() as N
            If(patch.greaterThan(0.001), () => {
              // A slow curl bends the fibres, and the streaking varies along them so their lengths differ.
              const curl = vec2(noise(q.mul(W.curlFreq).add(vec2(1.7, 9.2))), noise(q.mul(W.curlFreq).add(vec2(8.3, 2.8)))).mul(W.curl)
              const stretch = cirrus.y.mul(noise(q.mul(W.stretchFreq).add(vec2(4.4, 0.6))).mul(W.stretchShare).add(W.stretchBase))
              const p = vec2(q.x.div(stretch).add(drift), q.y).add(curl).toVar() as N
              // Soft ridged fibres: a broad ridge, not a hard line, and a fainter finer one.
              const r1 = float(1.0).sub(abs(noise(p.mul(vec2(W.fine1[0], W.fine1[1]))))).toVar() as N
              const r2 = float(1.0).sub(abs(noise(p.mul(vec2(W.fine2[0], W.fine2[1])).add(vec2(5.2, 1.3))))).toVar() as N
              const fibres = smoothstep(W.ridge1, 1.0, r1).mul(W.weight1).add(smoothstep(W.ridge2, 1.0, r2).mul(W.weight2))
              const alpha = clamp(fibres.mul(patch), 0.0, 1.0).mul(cirrus.x).mul(MARS_WISP_OPACITY).mul(fade).toVar() as N
              // The debug view (sky.marsWispsDebug): the opacity alone, ten times, on black.
              If(this.marsWispsDebug.greaterThan(0.5), () => { texColor.assign(vec3(alpha.mul(10.0))) })
              If(alpha.greaterThan(0.0005).and(this.marsWispsDebug.lessThan(0.5)), () => {
                // The sun as the wisps see it, from their height (cirrus.w, the sun's sine there).
                const sunHere = cirrus.w as N
                const sunEHere = max(0.0, float(1.0).sub(exp(float(CUTOFF_ANGLE).sub(acos(clamp(sunHere, -1.0, 1.0))).mul(-1 / STEEPNESS)))).mul(SUN_E_MAX)
                const rawSun = sunEHere.mul(Fex).mul(0.22 * 0.04).toVar() as N
                const lean = clamp(float(1.0).sub(sunHere.sub(0.02).mul(1 / 0.43)), 0.0, 1.0).mul(SUN_DESAT).toVar() as N
                const sunColor = mix(rawSun, (this.glowTint as N).mul(dot(rawSun, vec3(0.2126, 0.7152, 0.0722))), lean)
                // Ice's forward lobe, gentle: a thin veil is a little brighter toward the sun.
                const fd = max(float(1.25).sub(cosTheta.mul(1.0)), 0.25)
                const invF = inverseSqrt(fd).toVar() as N
                const forward = invF.mul(invF).mul(invF).mul(0.25)
                const wisp = texColor.mul(0.95).add(sunColor.mul(this.cloudLitTint as N).mul(forward.add(0.35))).toVar() as N
                // High-altitude Martian ice wisps stay subtly luminous (never darkening a bright sunset horizon
                // into a grey smudge, and never brighter than the sky behind them by more than MARS_WISP_MAX_GAIN).
                const lumBehind = dot(texColor, vec3(0.2126, 0.7152, 0.0722)).toVar() as N
                const lumWisp = dot(wisp, vec3(0.2126, 0.7152, 0.0722)).toVar() as N
                const targetLum = clamp(lumWisp, lumBehind.mul(1.03), lumBehind.mul(MARS_WISP_MAX_GAIN))
                const capped = wisp.mul(targetLum.add(1e-4).div(max(lumWisp, 1e-6)))
                texColor.addAssign(capped.sub(texColor).mul(Fex.mul(alpha)))
              })
            })
          })
          })
        }

        // The horizon's haze band, anchored to the curved planet's dipped horizon skyY (#496) so
        // no horizontal dir.y = 0 shelf floats across the open sky at altitude.
        const haze = this.haze as Record<string, N>
        If(haze.strength.greaterThan(0.0).and(skyY.lessThan(SKY_HAZE_TOP)).and(terminatorOn.not().or(air.greaterThan(1e-6))), () => {
          const tau = skyHazeDepth(direction, haze as never, skyY).toVar()
          If(tau.greaterThan(1e-5), () => {
            const colour = hazeTinted(hazeDirectionalColour(direction, haze as never, skyY), haze.tint, haze.tintAmount, haze.tintNorm)
            // Faded out before the test's edge, so no line is drawn across the sky there.
            const fade = float(1.0).toVar()
            If(skyY.greaterThan(SKY_HAZE_TOP * 0.35), () => {
              fade.assign(invHermite(skyY, SKY_HAZE_TOP * 0.35, 1 / (SKY_HAZE_TOP * 0.65)))
            })
            // The band is haze in the planet's air. A ray that crosses none of that air has none of it:
            // from high up it stood across black space at the level of the eye and swallowed the sun
            // there (the owner, 5 December 2026). With sky.orbitalTerminator it thins with the air crossed.
            const hazeAir = select(terminatorOn, min(air.mul(atmoU.derived3.y), 1.0), 1.0)
            // On Mars (sky.marsRealism, marsSky.ts) the band is the same dust the march already draws: inside a low
            // sun's forward glow it steps aside, so the dust's blue glow shows instead of a warm wash over it.
            const glowClear = this.marsGlowClear as N
            const clearHere = float(1.0).toVar() as N
            If(glowClear.x.greaterThan(0.001), () => {
              clearHere.assign(float(1.0).sub(glowClear.x.mul(smoothstep(glowClear.y, glowClear.z, cosTheta))))
            })
            if (volcanic) {
              const obsThin = volcanic === 4 ? float(0) : (volcanic === 1 ? float(1) : this.volcanicObsidian as N)
              const cX = (this.volcanicCosmic as N).x
              const thin = max(obsThin, cX.mul(0.86))
              const elevY = select(cX.greaterThan(0.001), skyY, direction.y)
              clearHere.mulAssign(float(1).sub(thin.mul(smoothstep(-0.08, 0.25, elevY))))
            }
            texColor.addAssign(colour.sub(texColor).mul(skyHazeAmount(tau, haze.strength).mul(fade).mul(hazeAir).mul(clearHere)))
          })
        })

        // The ionosphere's near stretch: above the clouds and the haze band, so over them.
        if (auroraFront) texColor.addAssign(auroraFront)
        if (includeIono || domeAuroraMask) {
          polarRibbon(direction, atmoU.derived.y.mul(atmoU.derived3.z), this.glacialRingAxis.xyz, sunDir, texColor)
        }

        // Distant open-sky fog banks painted in the sky pass before transparents (headlight beams,
        // flames, sparks) so near beams crossing open sky are never dimmed by a 1200 m post pass (#1048).
        if (includeSkyBanks && this.skyBanks?.openBank) {
          const banks = this.skyBanks
          const bankInput = banks.openBank!.input
          If(this.skyBankOn.greaterThan(0.5).and(unifiedFogOn.greaterThan(0.5)).and(bankInput.detail.greaterThan(0.5)).and(bankInput.weights.x.add(bankInput.weights.y).greaterThan(0)), () => {
            const vis = skyLiquidMode > 0 ? float(1).sub(medium).toVar() : float(1)
            const evalBank = () => {
              const openSkyAboveSea = seaShieldOpenSoft(cameraPosition.y.add(skyBankSeaLift(cameraPosition.y)), viewDir.y).toVar()
              If(openSkyAboveSea.greaterThan(0.005), () => {
                const share = skyBankFactor(banks, cameraPosition, viewDir)!.mul(vis).mul(openSkyAboveSea).toVar()
                If(share.greaterThan(0), () => {
                  texColor.assign(mix(max(texColor, vec3(0.0)), banks.bankColor, share))
                })
              })
            }
            if (skyLiquidMode > 0) {
              If(vis.greaterThan(0.0005), evalBank)
            } else {
              evalBank()
            }
          })
        }
      })

      // The medium this pixel is seen from: per pixel at the sea's surface (water/drawnSurface.ts),
      // so the sky below the waterline on the lens takes the water's colour and above it does not.
      // Guard underwater path/transmission/scatter behind medium > 0 so dry-air sky pixels skip exp().
      const baseOut = max(texColor, vec3(0.0)).toVar()
      if (skyLiquidMode === 0) return vec4(baseOut, 1.0)
      const outColor = vec3(baseOut).toVar() as N
      If(medium.greaterThan(0.001), () => {
        if (!hasWaterMedia) {
          outColor.assign(mix(baseOut, callLavaMediumGlow(cameraPosition, viewDir, this.underwaterTint, time), medium))
        } else {
          const level = this.underwaterShaftState.x
          const depthCam = level.sub(cameraPosition.y).max(0)
          const pathToAir = float(SHAFT_REACH).toVar()
          const transmission = float(0).toVar()
          If(viewDir.y.greaterThan(0), () => {
            const distSurf = depthCam.div(viewDir.y.max(1e-5)).toVar()
            pathToAir.assign(distSurf.min(SHAFT_REACH))
            // Snell's window: total internal reflection past its edge (cos 0.661), softened a little
            // by the waves and by Fresnel loss near it. Outside it nothing of the sky comes through.
            If(viewDir.y.greaterThan(SNELL_EDGE_LO), () => {
              const snellH = hermite(viewDir.y, SNELL_EDGE_LO, 1 / (SNELL_EDGE_HI - SNELL_EDGE_LO))
              const tWater = exp(distSurf.mul(this.waterLoss).negate()).mul(snellH)
              transmission.assign(inLava ? tWater.mul(select(inLava, float(0), float(1))) : tWater)
            })
          })
          const shafts = float(0).toVar()
          If(this.underwaterShaftState.y.greaterThan(0), () => {
            shafts.assign(underwaterShafts(viewDir, pathToAir, level, sunDir, this.underwaterShaftState.y))
          })
          // The sun from below (#648): not a disc with a halo but a soft bright patch where the sun
          // stands in the window, bent toward the zenith by refraction, spread wider and dimmer the
          // deeper the camera (scattering in the water), wobbling with the waves, and losing light
          // along its whole path down. Only in water, only by day.
          const sunPatch = vec3(0).toVar() as N
          const sunPatchCond = inLava
            ? sunDir.y.greaterThan(0).and(viewDir.y.greaterThan(SNELL_EDGE_LO)).and(this.underwaterSun.greaterThan(0)).and(inLava.not())
            : sunDir.y.greaterThan(0).and(viewDir.y.greaterThan(SNELL_EDGE_LO)).and(this.underwaterSun.greaterThan(0))
          If(sunPatchCond, () => {
            const sinSa = sqrt(max(float(1).sub(sunDir.y.mul(sunDir.y)), 0)).toVar() as N
            // The sun's line in the water, bent toward the zenith: its height sets the light's path down.
            const sinSw = sinSa.div(WATER_INDEX).toVar() as N
            const cosSw = sqrt(max(float(1).sub(sinSw.mul(sinSw)), 0)).toVar() as N
            const width = float(UNDER_SUN_WIDTH).add(depthCam.mul(UNDER_SUN_SPREAD)).toVar() as N
            // Measured in the air (where `direction` now points, wobble and all) and brought back
            // into the water's angles, so the patch moves with the window's sky.
            const a = acos(clamp(dot(direction, sunDir), -1, 1)).div(WATER_INDEX).div(width)
            // A small soft core, and a faint skirt three times as wide: the light the water scatters
            // forward round the sun. Together still well inside the window (#648 review).
            const lobe = exp(a.mul(a).negate()).add(exp(a.mul(a).mul(-1 / 9)).mul(UNDER_SUN_SKIRT))
            // Gentle caustic shimmer: the waves above focus and spread the light a little, slowly.
            const tt = seaNoiseTime as N
            const shimmer = sin(tt.mul(2.3).add(direction.x.mul(14.0))).mul(sin(tt.mul(1.7).add(direction.z.mul(17.0)))).mul(UNDER_SUN_SHIMMER).add(1)
            const sunPath = depthCam.div(max(cosSw, 0.05))
            const keep = exp(sunPath.mul(this.waterLoss).negate())
            const peak = float(UNDER_SUN_WIDTH).div(width).pow(2).mul(UNDER_SUN_GAIN).mul(this.underwaterSun)
            // Deeper down the patch dims past what the path loss alone gives the capped disc light, and
            // takes the water's colour: a white glow just under the surface, a dim tinted one at 30 m
            // (#648 review: at 30 m it stayed white while the window darkened).
            const fade = exp(depthCam.div(UNDER_SUN_FADE_M).negate())
            const tint = this.underwaterTint as N
            const hue = tint.div(max(max(tint.x, tint.y), max(tint.z, float(1e-4))))
            const colour = mix(vec3(1), hue, smoothstep(UNDER_SUN_TINT_FROM, UNDER_SUN_TINT_TO, depthCam))
            sunPatch.assign(min(select(atmoOn, atmoU.extra.z, vSunE).mul(Fex), 80.0).mul(colour).mul(lobe).mul(shimmer).mul(keep).mul(peak).mul(fade))
          })
          const mediumCol = vec3(0).toVar()
          const open = this.underwaterTint.mul(openWaterLight(viewDir.y, sunDir.y, shafts))
          if (inLava) {
            If(inLava, () => {
              mediumCol.assign(callLavaMediumGlow(cameraPosition, viewDir, this.underwaterTint, time))
            }).Else(() => {
              mediumCol.assign(open)
            })
          } else {
            mediumCol.assign(open)
          }
          outColor.assign(mix(baseOut, mediumCol, medium.mul(float(1).sub(transmission))).add(sunPatch.mul(medium)))
        }
      })
      return vec4(outColor, 1.0)
    })()

    const skyColorCache = new Map<number, N>()
    // One-way session latches (#408): Auto quality drops (Desktop 5..0, Mobile 5..0) shed sky ALU
    // via runtime uniforms (atmoRaySteps, shadeU.x, iono.shell.z, aurora.gate, atlasSlot, marsCirrus.x)
    // without recompiling sky-dome or Sky-View LUT mid-drive. Cold entry at lean tiers keeps exact
    // 0 B parity, upward promotion latches cleanly, manual Settings drops (gfx.auto off) and
    // gfx.profile switches reset quality latches, and world changes reset world-specific latches.
    let lastProfile = resolvedQualityProfile()
    let lastTerrainLook = Math.round(Number(params.get('terrain.look')?.value ?? 2))
    let lastTerrainDry = Number(params.get('terrain.dry')?.value ?? 0) > 0
    let latchedFullSky = false
    let latchedDirectAtmo = false
    let latchedIono = false
    let latchedDomeAuroraMask = 0
    let latchedLimbShafts = false
    let latchedMarsCirrus = false
    let latchedTexturedPlanets = false
    let latchedIceHalo = false
    let latchedLegacyIceHalo = false
    const resetQualityLatches = () => {
      latchedFullSky = false
      latchedDirectAtmo = false
      latchedIono = false
      latchedDomeAuroraMask = 0
      latchedLimbShafts = false
      latchedTexturedPlanets = false
    }
    const resetWorldLatches = () => {
      latchedDomeAuroraMask = 0
      latchedMarsCirrus = false
      latchedIceHalo = false
      latchedLegacyIceHalo = false
    }
    const wantSkyFlags = () => {
      const profile = resolvedQualityProfile()
      const profileChanged = profile !== lastProfile
      const terrainLook = Math.round(Number(params.get('terrain.look')?.value ?? 2))
      const dry = Number(params.get('terrain.dry')?.value ?? 0) > 0
      if (profileChanged) {
        lastProfile = profile
        resetQualityLatches()
        resetWorldLatches()
      }
      if (terrainLook !== lastTerrainLook || dry !== lastTerrainDry) {
        lastTerrainLook = terrainLook
        lastTerrainDry = dry
        resetWorldLatches()
      }
      // Do not re-latch on the exact gfx.profile change callback (before the new profile's
      // qualityLevel and preset params are written) or when Auto quality is disabled or pinned.
      const autoAllowed = this.autoDropAllowedOverride !== null
        ? (autoQuality.value && this.autoDropAllowedOverride)
        : autoQuality.value
      const autoDrop = autoAllowed && !profileChanged
      if (!autoAllowed) {
        resetQualityLatches()
        resetWorldLatches()
      }
      const level = Math.round(qualityLevel.value)
      // Mobile High (level 3) shares Mobile Medium's lean sky tier (viewLut=1, limbShafts=0) so
      // Mobile 2 <-> 3 Auto transitions never recompile the sky dome (#151).
      // Once full sky (Mobile Cinematic/Ultra) or direct raymarch (!useViewLut) is compiled in this
      // session, Auto dropping to <= 3 keeps it while sky.atmoRaySteps drops dynamically at runtime.
      const rawLeanMobile = profile === 'mobile' && level <= 3
      if (autoDrop && !rawLeanMobile) latchedFullSky = true
      const leanMobile = rawLeanMobile && !(autoDrop && latchedFullSky)
      const rawUseViewLut = skyViewLut.value > 0
      if (autoDrop && !rawLeanMobile && !rawUseViewLut) {
        latchedDirectAtmo = true
      } else if (!rawLeanMobile && rawUseViewLut) {
        // Explicit manual sky.viewLut = 1 on Desktop or Mobile Cinematic+: respect it immediately.
        latchedDirectAtmo = false
      }
      // Suppress preset-driven sky.viewLut = 1 only on Auto drops from full sky into Mobile <= 3.
      const useViewLut = rawUseViewLut && !(autoDrop && rawLeanMobile && latchedDirectAtmo)
      const sunLookMode = Math.max(0, Math.min(4, Math.round(skySunLook.value)))
      const auroraActive = auroraFrequency.value > 0 || skyAuroraActivity.value > 0 || skyAuroraConfluence.value > 0
      // Consistent Low (1) / Minimal (0) aurora policy (#408): aurora runs at Medium (AURORA_MIN_LEVEL)
      // and above only. Cold Low/Minimal omits all aurora shaders; Auto drops from Medium+ keep the
      // already-compiled aurora branch so sky-dome never recompiles mid-drive while Environment.ts
      // zeroes sky.iono.shell.z and sky.aurora.gate at runtime.
      const wantIono = auroraActive && !leanMobile && skyIonosphereAurora.value > 0 && level >= AURORA_MIN_LEVEL && skyIonoLayers.value >= 1
      if (!autoDrop) {
        latchedIono = false
      } else if (level >= AURORA_MIN_LEVEL && skyIonoLayers.value < 1) {
        // Owner explicitly set sky.ionoLayers = 0 ("0 dome aurora") at Medium+: release iono latch.
        latchedIono = false
      } else if (wantIono) {
        latchedIono = true
      }
      const includeIono = auroraActive && !leanMobile && skyIonosphereAurora.value > 0 && (wantIono || (autoDrop && latchedIono))
      let domeAuroraMask = 0
      if (!includeIono && auroraActive) {
        const wanted = Math.max(0, Math.min(4, Math.round(skyAuroraStyle.value)))
        if (level >= AURORA_MIN_LEVEL) {
          domeAuroraMask = (wanted === 0 || (terrainLook !== 2 && terrainLook !== 4))
            ? 1 // legacy curtains only; quiet treatments never activate on non-cold worlds
            : (wanted === 4 ? 6 : (1 << wanted))
          if (autoDrop) latchedDomeAuroraMask = domeAuroraMask
        } else if (autoDrop && latchedDomeAuroraMask !== 0) {
          domeAuroraMask = latchedDomeAuroraMask
        }
      }
      const includePreethamFallback = !leanMobile || skyPlanetaryAtmo.value <= 0
      const includeLegacyStars = !leanMobile || skyOrbitalStars.value <= 0
      if (autoDrop && !leanMobile && skyTexturedPlanetsActive()) latchedTexturedPlanets = true
      const includeTexturedPlanets = !leanMobile && (skyTexturedPlanetsActive() || (autoDrop && latchedTexturedPlanets && skyTexturedPlanets.value > 0.5))
      if (autoDrop && !leanMobile && !useViewLut && skyLimbShafts.value > 0) latchedLimbShafts = true
      const includeLimbShafts = !leanMobile && !useViewLut && (skyLimbShafts.value > 0 || (autoDrop && latchedLimbShafts))
      const rawMarsCirrus = this.marsCirrus.value.x > 0.001
      if (autoDrop && rawMarsCirrus) latchedMarsCirrus = true
      const includeMarsCirrus = rawMarsCirrus || (autoDrop && latchedMarsCirrus)
      const milkyWayLookMode: 0 | 1 = Math.round(milkyWayLook.value) >= 1 ? 1 : 0
      const seaKind = Number(params.get('world.seaKind')?.value ?? 1)
      const terrainKind = Number(params.get('terrain.kind')?.value ?? 1)
      const seaFrozen = params.get('world.seaFrozen')?.value === true
      const hasWater = !dry && seaKind === 1 && (!seaFrozen || seaLeadsWanted())
      const hasLava = !dry && (seaKind === 0 || terrainKind === 0)
      const baseLiquidMode = (hasLava ? 1 : 0) | (hasWater ? 2 : 0)
      this.latchedLiquidMode |= baseLiquidMode
      const skyLiquidMode = (leanMobile ? this.latchedLiquidMode : 3) as 0 | 1 | 2 | 3
      const sunDogFreq = Number(params.get('weather.sunDogFrequency')?.value ?? 0.5)
      const sunHaloVal = Number(params.get('sky.sunHalo')?.value ?? 1)
      const snowLineVal = Number(params.get('terrain.snowLine')?.value ?? 2)
      const cloudsOn = Number(params.get('post.clouds')?.value ?? 0) > 0
      const canIceHalo = sunHaloVal > 0 && sunDogFreq > 0 && (
        (sunDogWorldAffinity(terrainLook) > 0 && (snowLineVal < 1.5 || cloudsOn))
        || sunDogForceFloor(sunDogFreq) > 0
      )
      const rawIceHalo = !leanMobile || canIceHalo || this.sunPhysA.value.w > 0.0005
      if (autoDrop && rawIceHalo) latchedIceHalo = true
      const includeIceHalo = rawIceHalo || (autoDrop && latchedIceHalo)
      const rawLegacyIceHalo = this.optics.value.z > 0 || (sunLookMode !== SUN_LOOK_PHYSICAL && (!leanMobile || canIceHalo))
      if (autoDrop && rawLegacyIceHalo) latchedLegacyIceHalo = true
      const includeLegacyIceHalo = rawLegacyIceHalo || (autoDrop && latchedLegacyIceHalo)
      const volcanic = volcanicSky(terrainLook)
      return {
        sunLookMode,
        includeIono,
        domeAuroraMask,
        includeLimbShafts,
        includeMarsCirrus,
        useViewLut,
        includePreethamFallback,
        includeLegacyStars,
        includeTexturedPlanets,
        milkyWayLookMode,
        skyLiquidMode,
        includeIceHalo,
        includeLegacyIceHalo,
        leanMilkyWay: leanMobile,
        // Not a latch: the selector is changed only behind the settings veil, where a rebuild is covered.
        volcanic,
        // Volcanic skies replace the painted deck. Its settings cannot change this graph.
        paintedLook: volcanic ? 0 as const : paintedDeckLook(),
        highMap: !volcanic && paintedDeckLook() === 0 && skyCloudMap.value,
        // The clouds' noise turns over on the room's clock or the page's (weatherStateNodes.ts sharedTurn), the dome's own
        // and the painted deck's: another shader, so another key. It follows sharedWeather(), which moves only behind the
        // settings veil, and these flags are read again every frame. It changes nothing the builder is handed: both read
        // it as they build.
        roomClock: sharedWeather(),
        includeSkyBanks: Boolean(this.skyBanks?.openBank),
      }
    }
    const skyFlagKey = (f: ReturnType<typeof wantSkyFlags>) =>
      (f.includeIono ? 1 : 0)
      | (f.includeLimbShafts ? 2 : 0)
      | (f.includeMarsCirrus ? 4 : 0)
      | (f.useViewLut ? 8 : 0)
      | (f.includePreethamFallback ? 16 : 0)
      | (f.includeLegacyStars ? 32 : 0)
      | (f.includeTexturedPlanets ? 64 : 0)
      | (f.sunLookMode << 7)
      | (f.domeAuroraMask << 10)
      | (f.milkyWayLookMode << 14)
      | (f.skyLiquidMode << 15)
      | (f.includeIceHalo ? (1 << 17) : 0)
      | (f.includeLegacyIceHalo ? (1 << 18) : 0)
      | (f.leanMilkyWay ? (1 << 19) : 0)
      | (f.paintedLook << 20)
      | (f.roomClock ? (1 << 22) : 0)
      | (f.volcanic << 23)
      | (f.includeSkyBanks ? (1 << 26) : 0)
      | (f.highMap ? (1 << 27) : 0)
    const getSkyColorNode = (f: ReturnType<typeof wantSkyFlags>) => {
      const key = skyFlagKey(f)
      let cached = skyColorCache.get(key)
      if (!cached) {
        // Construct the LUT shader before entering the dome's TSL stack. Otherwise r188
        // appends the LUT raymarch to the very fragment shader it replaces.
        if (f.useViewLut) ensureViewLut()
        if (f.highMap) ensureHighMap()
        cached = buildSkyColorNode(
          f.sunLookMode, f.includeIono, f.domeAuroraMask, f.includeLimbShafts, f.includeMarsCirrus, f.useViewLut,
          f.includePreethamFallback, f.includeLegacyStars, f.includeTexturedPlanets,
          f.milkyWayLookMode, f.skyLiquidMode,
          f.includeIceHalo, f.includeLegacyIceHalo, f.leanMilkyWay, f.paintedLook, f.highMap, f.volcanic, f.includeSkyBanks,
        )
        skyColorCache.set(key, cached)
      }
      return cached
    }
    let skyFlags = wantSkyFlags()
    let skyKey = skyFlagKey(skyFlags)
    const syncSkyTier = () => {
      const next = wantSkyFlags()
      const nextKey = skyFlagKey(next)
      if (nextKey === skyKey) return
      skyFlags = next
      skyKey = nextKey
      material.colorNode = getSkyColorNode(next)
      material.needsUpdate = true
    }
    this.syncShaderFeatures = syncSkyTier
    this.setSkyBanks = (layers: FogLayers | null) => {
      if (layers === this.skyBanks) return
      const prevHad = Boolean(this.skyBanks?.openBank)
      this.skyBanks = layers
      if (prevHad) {
        for (const key of Array.from(skyColorCache.keys())) {
          if ((key & (1 << 26)) !== 0) skyColorCache.delete(key)
        }
      }
      const next = wantSkyFlags()
      const nextKey = skyFlagKey(next)
      skyFlags = next
      skyKey = nextKey
      material.colorNode = getSkyColorNode(next)
      material.needsUpdate = true
    }
    this.ensureLiquidMedia = (needWater: boolean, needLava: boolean) => {
      const next = this.latchedLiquidMode | (needLava ? 1 : 0) | (needWater ? 2 : 0)
      if (next === this.latchedLiquidMode) return
      this.latchedLiquidMode = next
      syncSkyTier()
    }
    this.updateViewLut = (renderer: WebGPURenderer) => {
      if (skyFlags.highMap) ensureHighMap().update(renderer)
      else if (highMap) highMap.cover.visible = false
      if (!skyFlags.useViewLut) return
      ensureViewLut().update(renderer)
    }
    this.discoverViewLut = (renderer: WebGPURenderer) => {
      if (skyFlags.highMap) ensureHighMap().discover(renderer)
      if (!skyFlags.useViewLut) return
      ensureViewLut().discover(renderer)
    }
    this.disposeViewLut = () => {
      viewLut?.dispose()
      viewLut = null
    }
    this.getViewLut = () => viewLut
    const unlistenTier = params.onChange((id) => {
      if (
        id === qualityLevel.def.id
        || id === qualityProfile.def.id
        || id === autoQuality.def.id
        || id === skyLimbShafts.def.id
        || id === skySunLook.def.id
        || id === skyIonosphereAurora.def.id
        || id === skyIonoLayers.def.id
        || id === skyAuroraStyle.def.id
        || id === auroraFrequency.def.id
        || id === skyAuroraActivity.def.id
        || id === skyAuroraConfluence.def.id
        || id === 'terrain.look'
        || id === volcanicSkyRegime.def.id
        || id === worldSeed.def.id
        || id === 'terrain.dry'
        || id === 'terrain.kind'
        || id === 'world.seaKind'
        || id === 'world.seaFrozen'
        || id === skyViewLut.def.id
        || id === skyPlanetaryAtmo.def.id
        || id === skyOrbitalStars.def.id
        || id === skyTexturedPlanets.def.id
        || id === milkyWayLook.def.id
        || id === 'weather.sunDogFrequency'
        || id === 'sky.sunHalo'
        || id === 'terrain.snowLine'
        || id === 'post.clouds'
        || id === skyPaintedDeck.def.id
        || id === skyCloudMap.def.id
      ) syncSkyTier()
    })
    const origDispose = material.dispose.bind(material)
    let disposed = false
    material.dispose = () => {
      if (disposed) return
      disposed = true
      unlistenTier()
      this.paintedDeck.dispose()
      highMap?.dispose()
      this.disposeViewLut()
      this.skyPlanetAtlas.dispose()
      deferTextureDispose(this.orbitMap)
      origDispose()
    }

    material.side = BackSide
    material.depthTest = true
    material.depthFunc = LessEqualDepth
    material.depthWrite = false
    material.fog = false
    material.vertexNode = vertexNode
    material.colorNode = getSkyColorNode(skyFlags)
    material.customProgramCacheKey = () => `sky:${skyKey}`
    this.frustumCulled = false
    // Draw the far-plane sky dome LAST in the opaque pass (still before every transparent pass,
    // including WATER_RENDER_ORDER = -2) so hardware Early-Z / Hi-Z rejects the 55-75% of screen
    // pixels occluded by terrain, vehicles, rocks, monuments, trees, and grass before fragment shading.
    this.renderOrder = 1000
  }
}
