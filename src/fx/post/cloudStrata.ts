/**
 * The cloud volume with strata and sunlit scattering (issue #327, preview `post.cloudLook`).
 *
 * Three layers in the rendered world's space, each a shell round the planet (a slab or plane on
 * a flat world):
 *
 *   low deck   marched: heaped cumulus with rounded tops and flat bases, flat stratus or
 *              anvil-topped cloud by planet (cloudLook.ts CLOUD_STRATA)
 *   mid layer  one sample where the sight line crosses its shell: rippled rows or lens bands
 *   cirrus     one sample on a higher shell: wind-drawn streaks and fibres
 *
 * Light: a dual-lobe Henyey-Greenstein phase with a tight silver-lining lobe, Beer's law with
 * a deep share for light scattered many times and the powder term, the zenith sky on tops and
 * the horizon's glow and the lit ground on bases, and per layer the sunlight that layer still
 * sees (a layer keeps the sun after the ground has lost it; cloudLook.ts layerSunlight).
 *
 * The march starts each pixel at one of nine offsets, laid out so that every 3x3 block of
 * pixels holds all nine. `filterCloudVolume` averages exactly such a block, depth aware, at the
 * volume's own low resolution, so every pixel gets the same nine offsets; a second, lighter
 * pass takes out what is left where cloud changes from pixel to pixel. No pattern remains.
 *
 * Look 2 (issue #384) draws the low deck from baked noise instead of a hashed lattice: a 3D
 * Perlin-Worley shape and a finer detail volume (cloudAtlas.ts) placed by the world's weather
 * map (src/world/weather/weatherMap.ts: cover, kind, moisture and the land's lift), and lights
 * it with octaves of multiply scattered light and a fill that keeps bases luminous
 * (cloudLook.ts). Look 1 is the lattice deck as it was, kept for comparing the two.
 *
 * No textures are downloaded. Everything adjustable is on the registry (params.ts).
 */
import { Vector2, Vector3, Vector4 } from 'three/webgpu'
import {
  Fn, If, Loop, Break, abs, acos, clamp, dot, exp, float, floor, fract, getViewPosition,
  inverseSqrt, max, min, mix, renderGroup, rtt,
  screenCoordinate, select, sin, smoothstep, sqrt, texture, texture3D, time, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { shellDetail, thinShellIntersection, visitHighLayers } from './cloudHighLayers'
import { cloudMarchJitter } from './cloudTemporal'
import { curveFactor } from '../../world/curve'
import { SKY_HAZE_TOP, hazeDirectionalColour, hazeTinted, skyHazeAmount, skyHazeDepth } from '../../world/weather/haze'
import { drawnSunHeight, placeLight, terminatorOn } from '../../world/sky/terminatorNodes'
import { nightClouds } from '../../world/weather/params'
import { neutralWeatherTexture } from '../../world/weather/weatherMap'
import type { CloudInputs } from '../../world/Environment'
import type { SunSource } from './PostChain'
import { cloudAtlas } from './cloudAtlas'
import {
  ATLAS_CELLS_PER_TILE, COVER_FILL, COVER_MOST, DEEP_REACH, DEEP_SHARE, KIND_TOP, LIFT_COVER, MOIST_TOP, MS_ATTENUATION, MS_ECCENTRICITY, PHASE_BACK, PHASE_BACK_SHARE, PHASE_CAP, PHASE_FORWARD, PHASE_SILVER, SILVER_CAP, SUN_LIFT, deckThickness, layerLightShares, layerSunlight, octaveShare, strataAltitudes, strataFor, cloudNightScattering, cloudZenith, fullNightMoonShare, nightColumnGain,
} from './cloudLook'
import {
  postCloudBase, postCloudBillow, postCloudCirrus, postCloudCirrusHeight, postCloudDepth, postCloudDetail, postCloudFill, postCloudMid,
  postCloudMidHeight, postCloudMultiScatter, postCloudPowder, postCloudSilver, postCloudSunset, postCloudWeather, postClouds,
} from './params'

type N = any

const hermite = (x: N, lo: N, invSpan: N): N => {
  const shifted = lo === 0 ? x : x.sub(lo)
  const u = (invSpan === 1 ? shifted : shifted.mul(invSpan)).clamp(0, 1).toVar()
  return u.mul(u).mul(float(3).sub(u.mul(2)))
}
const invHermite = (x: N, lo: N, invSpan: N): N => float(1).sub(hermite(x, lo, invSpan))

/** Most a thin layer (mid or cirrus) hides of what is behind it: the sun shows through as a veiled disc. */
export const THIN_LAYER_CAP = 0.45

/** A folded octave averages lower than a plain one; this much is added back so coverage holds. */
const FOLD_LIFT = 0.05

/** Extinction per metre of full-density cloud: along the sight line, and toward the sun (less, so cores keep some light). */
const EXTINCTION = 0.04, SUN_EXTINCTION = 0.025

/** Detail tiles to a shape tile: wisps of 40 m and finer. */
const DETAIL_TILES = 4
/** Cover a tower's spreading top adds. The rest of look 2's cover numbers are in cloudLook.ts, shared with the shadows. */
const ANVIL_COVER = 0.3
/** How far a thick body's base falls into shade: light scattered many times thins on its way down. */
const BASE_SHADE = 0.65
/** How far the cell noise cuts creases into the shape, and what the kind's profile takes off toward its top. */
const CREASE_CUT = 0.6, PROFILE_CUT = 0.45
/** Light a base takes from the sunlit cloud above it, as a share of the sun; and its ground bounce. */
const BASE_BLEED = 0.03, GROUND_BOUNCE = 0.09
/**
 * Look 2's balance of sun to sky. Look 1 lights a cloud mostly by its fill, which is even, so a
 * cloud has little modelling. Here the sun does the work: the lit side is as bright as before,
 * the side turned from the sun falls to about half of it and takes the sky's colour.
 */
const SUN_GAIN = 2.2, FILL_GAIN = 0.45
/** How much more a shadow tap darkens than in look 1: the bodies are rounder and shade themselves. */
const SHADOW_GAIN = 2.5

/**
 * Depth-aware 3x3 average of the cloud volume at its own resolution (premultiplied rgba).
 * The march's nine start offsets tile every 3x3 block, so this average gives each pixel all
 * nine and removes the pattern a single offset leaves. A neighbour is taken unless what stands
 * behind it is far nearer or farther than at the centre, so cloud behind a ridge does not bleed
 * onto it. The test is loose on purpose: sea or ground seen at a grazing angle changes distance
 * quickly from row to row, and refusing those rows would leave the pattern in. The
 * full-resolution reconstruction (clouds.ts sampleCompositeCloud) keeps the strict test at
 * silhouettes.
 *
 * `kernel` 'box' is that average. 'cross' is a second, lighter pass over its result (the centre
 * twice, its four neighbours once): where cloud changes from pixel to pixel the nine offsets do
 * not cancel exactly, and what is left alternates from one pixel to the next, which this removes.
 */
export function filterCloudVolume(volume: N, depth: N, projInv: N, scale: number, kernel: 'box' | 'cross' = 'box'): N {
  const target = rtt(Fn(() => {
    const p = uv()
    const texel = vec2(1).div(vec2(volume.size())).toVar()
    const centerOwn = kernel === 'cross' ? 2 : 1
    const totalWeight = kernel === 'cross' ? 6 : 9
    const centerCloud = volume.sample(p).level(float(0)).toVar()
    const uLo = p.x.sub(texel.x).toVar(), uHi = p.x.add(texel.x).toVar()
    const vLo = p.y.sub(texel.y).toVar(), vHi = p.y.add(texel.y).toVar()
    const xs = [uLo, p.x, uHi] as const
    const ys = [vLo, p.y, vHi] as const
    const neighbours: { tap: N; cloud: N }[] = []
    let peak: N = max(centerCloud.a, max(centerCloud.r, max(centerCloud.g, centerCloud.b)))
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
      if (!x && !y) continue
      if (kernel === 'cross' && x && y) continue
      const tap = vec2(xs[x + 1], ys[y + 1])
      const cloud = volume.sample(tap).level(float(0)).toVar()
      neighbours.push({ tap, cloud })
      peak = max(peak, max(cloud.a, max(cloud.r, max(cloud.g, cloud.b))))
    }
    const out = vec4(0).toVar()
    // Empty ground/terrain and clear-sky blocks (~75-85% of screen) skip all depth reads,
    // getViewPosition mat4 multiplies, lengths, and bilateral smoothsteps.
    If(peak.greaterThan(0.0001), () => {
      const d0 = depth.sample(p).level(float(0)).r.toVar()
      const tds: N[] = []
      let minTd: N = d0
      for (const n of neighbours) {
        const td = depth.sample(n.tap).level(float(0)).r.toVar()
        tds.push(td)
        minTd = min(minTd, td)
      }
      const sky0 = d0.greaterThanEqual(0.99995).toVar()
      // Open-sky cloud interior: every bilateral weight is 1, so skip all getViewPosition math.
      If(sky0.and(minTd.greaterThanEqual(0.99995)), () => {
        let total = centerCloud.mul(centerOwn)
        for (const n of neighbours) total = total.add(n.cloud)
        out.assign(total.mul(1 / totalWeight))
      }).Else(() => {
        const v0 = getViewPosition(p, d0, projInv).toVar()
        const v0Sq = max(dot(v0, v0), 1).toVar()
        const invDistance = inverseSqrt(v0Sq).toVar()
        const distance = v0Sq.mul(invDistance).toVar()
        const sum = centerCloud.mul(centerOwn).toVar(), weights = float(centerOwn).toVar()
        for (let i = 0; i < neighbours.length; i++) {
          const { tap, cloud } = neighbours[i], td = tds[i]
          const weight = float(0).toVar()
          If(sky0.and(td.greaterThanEqual(0.99995)), () => { weight.assign(1) }).Else(() => {
            const tapDistance = getViewPosition(tap, td, projInv).length()
            const relDiff = abs(tapDistance.sub(distance)).mul(invDistance).toVar()
            If(relDiff.lessThan(0.7), () => {
              If(relDiff.greaterThan(0.3), () => { weight.assign(invHermite(relDiff, 0.3, 2.5)) })
                .Else(() => { weight.assign(1) })
            })
          })
          sum.addAssign(cloud.mul(weight)); weights.addAssign(weight)
        }
        out.assign(sum.mul(float(1).div(weights)))
      })
    })
    return out
  })()).setResolutionScale(scale)
  target.renderTarget!.texture.name = kernel === 'cross' ? 'Cloud radiance and opacity, smoothed' : 'Cloud radiance and opacity, filtered'
  return target
}

export function cloudVolumeStrata(
  depth: N,
  camera: { projInv: N; camWorld: N; camPos: N },
  source: SunSource & { clouds: CloudInputs },
  options: { scale: number; steps: number; lightTaps: number; look?: number; skipHighLayers?: boolean; temporalJitter?: boolean },
  inlineDeck?: N,
): N {
  const marchSteps = options.steps
  const weatherNode: N = texture(neutralWeatherTexture())
  /** Look 2: the low deck from baked noise and the weather map, lit by scattering octaves. */
  const atlasLook = (options.look ?? 1) >= 2
  const live = (read: () => number): N => uniform(0).setGroup(renderGroup).onRenderUpdate(read)

  // Everything a frame's light and layout need, worked out once a render and read by the
  // uniforms below.
  const s = {
    id: -1 as number | undefined, strata: strataFor(2, 1), thickness: 0, invThickness: 1, base: 0, altitude: { mid: 0, cirrus: 0 },
    dir: [new Vector3(0, 1, 0), new Vector3(0, 1, 0), new Vector3(0, 1, 0)], sun: [new Vector3(), new Vector3(), new Vector3()],
    zenith: new Vector3(), horizon: new Vector3(), under: new Vector3(), albedo: new Vector3(1, 1, 1), cells: 1, invCells: 1,
    planetCover: 0, cover: 0, density: 0, threshold: 0.85, frequency: 1, invTileSize: 1, speed: 0, invR: 0, radius: 1e6,
    ambient: 1, moon: 1, night: 0, drift: new Vector2(), wave3: 0, wave4: 0, lightStep: 0, lightK: 0,
    roundness: 0.3, anvil: 0, midAmount: 0, cirrusAmount: 0, lastCells: -1,
    cirrusPatch: 2, invCirrusPatch: 0.5, warpCells: 2, invWarpCells: 0.5,
    cirrusLong: 3, invCirrusLong: 1 / 3, cirrusAcross: 6, invCirrusAcross: 1 / 6,
    midPatch: 2, invMidPatch: 0.5, midAcross: 4, invMidAcross: 0.25,
    midLong: 2, invMidLong: 0.5, midLumps: 3, invMidLumps: 1 / 3,
    lensLong: 3, invLensLong: 1 / 3, lensAcross: 5, invLensAcross: 0.2,
    tileScale: 1 / 1000, driftScale: 0, usualKind: 0.5, under2: new Vector3(),
    driftTile: new Vector2(), atlasCoverBase: 0, atlasCoverScale: 0, atlasLiftScale: 0, atlasAnvilScale: 0, atlasMoistScale: 0,
    midShell: new Vector4(0, 1e-6, 1, 1), cirrusShell: new Vector4(0, 1e-6, 1, 1),
  }
  const lifts = [SUN_LIFT.low, SUN_LIFT.mid, SUN_LIFT.cirrus]
  const shares = { sun: 0, moon: 0 }
  const rgb: [number, number, number] = [0, 0, 0], sunVec: [number, number, number] = [0, 1, 0]
  const refresh = (frame?: { renderId?: number }): typeof s => {
    const id = frame?.renderId
    if (id !== undefined && id === s.id) return s
    s.id = id
    const clouds = source.clouds, sky = clouds.sky
    s.strata = strataFor(clouds.look ?? 2, clouds.atmosphere)
    s.base = postCloudBase.value * (0.5 + clouds.elevation)
    s.thickness = deckThickness(postCloudDepth.value, s.strata, postCloudBillow.value)
    s.invThickness = 1 / Math.max(1e-6, s.thickness)
    strataAltitudes(s.base + s.thickness, postCloudMidHeight.value, postCloudCirrusHeight.value, s.altitude)
    s.invTileSize = 1 / Math.max(1, clouds.worldSize)
    s.cells = Math.max(1, Math.round(clouds.worldSize * clouds.scale * (1 / 0.024)))
    if (s.cells !== s.lastCells) {
      s.lastCells = s.cells
      s.invCells = 1 / s.cells
      const wave = (Math.PI * 2) * s.invCells
      s.wave3 = wave * 3
      s.wave4 = wave * 4
      s.cirrusPatch = Math.max(2, Math.round(s.cells * 0.2)); s.invCirrusPatch = 1 / s.cirrusPatch
      s.warpCells = Math.max(2, Math.round(s.cells * 0.3)); s.invWarpCells = 1 / s.warpCells
      s.cirrusLong = Math.max(3, Math.round(s.cells * 0.5)); s.invCirrusLong = 1 / s.cirrusLong
      s.cirrusAcross = Math.max(6, Math.round(s.cells * 2.2)); s.invCirrusAcross = 1 / s.cirrusAcross
      s.midPatch = s.cirrusPatch; s.invMidPatch = s.invCirrusPatch
      s.midAcross = Math.max(4, Math.round(s.cells * 1.6)); s.invMidAcross = 1 / s.midAcross
      s.midLong = Math.max(2, Math.round(s.cells * 0.35)); s.invMidLong = 1 / s.midLong
      s.midLumps = Math.max(3, Math.round(s.cells * 0.8)); s.invMidLumps = 1 / s.midLumps
      s.lensLong = Math.max(3, Math.round(s.cells * 0.45)); s.invLensLong = 1 / s.lensLong
      s.lensAcross = Math.max(5, Math.round(s.cells * 1.2)); s.invLensAcross = 1 / s.lensAcross
    }
    if (atlasLook) {
      // Whole shape tiles across the world; the wind's drift, kept in lattice cells, in tiles.
      const tiles = Math.max(1, Math.round(s.cells / ATLAS_CELLS_PER_TILE))
      s.tileScale = tiles * s.invTileSize
      s.driftScale = tiles * s.invCells
      s.usualKind = Math.min(1, Math.max(0, 0.1 + 0.42 * Math.min(1, s.strata.billow) + 0.4 * s.strata.anvil))
      weatherNode.value = clouds.weatherMap?.texture ?? neutralWeatherTexture()
    }
    const postCloudVal = postClouds.value
    const atmoCap = Math.min(1, clouds.atmosphere)
    const cloudCap = Math.min(1, postCloudVal)
    s.planetCover = clouds.coverage
    s.cover = Math.min(1, clouds.coverage * s.strata.cumulus)
    s.density = clouds.density * clouds.atmosphere * postCloudVal
    s.threshold = 0.85 - s.cover * 0.65
    s.frequency = s.cells * s.invTileSize
    s.speed = clouds.speed
    s.roundness = 0.3 * Math.min(1.5, s.strata.billow * postCloudBillow.value)
    s.anvil = 0.1 * s.strata.anvil
    s.midAmount = s.strata.mid * postCloudMid.value * Math.min(1, clouds.coverage * (1 / 0.35)) * atmoCap * cloudCap
    s.cirrusAmount = s.strata.cirrus * postCloudCirrus.value * (0.55 + 0.45 * Math.min(1, clouds.coverage * 2.5)) * atmoCap * cloudCap
    const cf = curveFactor()
    s.invR = cf
    s.radius = 1 / Math.max(cf, 1e-6)
    const midAlt = s.altitude.mid, cirrusAlt = s.altitude.cirrus
    s.midShell.set(midAlt, 1 / Math.max(1e-6, s.radius + midAlt), 1 / Math.max(1e-4, midAlt * 0.3), 1 / Math.max(1e-4, midAlt * 0.5))
    s.cirrusShell.set(cirrusAlt, 1 / Math.max(1e-6, s.radius + cirrusAlt), 1 / Math.max(1e-4, cirrusAlt * 0.3), 1 / Math.max(1e-4, cirrusAlt * 0.5))
    s.drift.set(clouds.offset.x * 1000, clouds.offset.y * 1000)
    if (atlasLook) {
      const wAmt = Math.max(0, Math.min(1, postCloudWeather.value))
      s.driftTile.set(s.drift.x * s.driftScale, s.drift.y * s.driftScale)
      s.atlasCoverBase = s.cover * (1 - 0.9 * wAmt)
      s.atlasCoverScale = s.cover * 1.8 * wAmt
      s.atlasLiftScale = wAmt * LIFT_COVER * Math.min(1, s.planetCover)
      s.atlasAnvilScale = s.strata.anvil * ANVIL_COVER
      s.atlasMoistScale = wAmt * MOIST_TOP
    }
    const sunDirection = source.sunDirection, moonDirection = source.lightDirection ?? sunDirection
    const lamp = source.sunColor, horizon = source.horizonColor
    cloudNightScattering(sunDirection.y, nightClouds.value, s)
    sunVec[0] = sunDirection.x; sunVec[1] = sunDirection.y; sunVec[2] = sunDirection.z
    for (let i = 0; i < 3; i++) {
      layerLightShares(sunDirection.y, lifts[i], shares)
      if (sky && shares.sun > 0) {
        layerSunlight(sunVec, lifts[i], sky.params, postCloudSunset.value, sky.twilight, rgb)
        const k = sky.intensity * shares.sun
        s.dir[i].copy(sunDirection); s.sun[i].set(rgb[0] * k, rgb[1] * k, rgb[2] * k)
      } else {
        // A source without a sky supplies its own direct light through dusk.
        const k = sky ? shares.moon * s.moon : s.moon
        s.dir[i].copy(moonDirection); s.sun[i].set((lamp?.r ?? 0) * k, (lamp?.g ?? 0) * k, (lamp?.b ?? 0) * k)
      }
    }
    s.lightStep = (s.thickness * 0.25) / Math.max(Math.abs(s.dir[0].y), 0.35)
    s.lightK = s.lightStep * SUN_EXTINCTION
    s.horizon.set(horizon?.r ?? 0, horizon?.g ?? 0, horizon?.b ?? 0)
    if (sky) {
      // Tops take the zenith, and a trace of an aurora when one is out.
      s.zenith.fromArray(cloudZenith(sky, rgb))
      // Bases take the horizon's glow, half of it from under the sun, and the sunlit ground.
      const ground = Math.max(0, sunDirection.y) * 0.035, low = s.sun[0]
      s.under.set(
        0.5 * s.horizon.x + 0.5 * Math.min(sky.toward[0], 40) + low.x * ground,
        0.5 * s.horizon.y + 0.5 * Math.min(sky.toward[1], 40) + low.y * ground * 0.92,
        0.5 * s.horizon.z + 0.5 * Math.min(sky.toward[2], 40) + low.z * ground * 0.8,
      )
    } else { s.zenith.copy(s.horizon); s.under.copy(s.horizon) }
    if (atlasLook) {
      // Look 2's bases: the same glow, with the sunlit ground's light counted in full.
      const more = sky ? Math.max(0, sunDirection.y) * (GROUND_BOUNCE - 0.035) : 0, low = s.sun[0]
      s.under2.set(s.under.x + low.x * more, s.under.y + low.y * more * 0.92, s.under.z + low.z * more * 0.8)
    }
    const ash = s.strata.ash, tint = s.strata.tint
    s.albedo.set(1 + (tint[0] - 1) * ash, 1 + (tint[1] - 1) * ash, 1 + (tint[2] - 1) * ash)
    return s
  }
  type Frame = { renderId?: number }
  const frameNumber = (read: (state: typeof s) => number): N => uniform(0).setGroup(renderGroup).onRenderUpdate((frame: Frame) => read(refresh(frame)))
  const frameVec = (read: (state: typeof s) => Vector3): N => uniform(new Vector3()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector3 }) => { self.value.copy(read(refresh(frame))) })

  const planetCover = frameNumber(f => f.planetCover)
  const cover = frameNumber(f => f.cover)
  const density = frameNumber(f => f.density)
  const base = frameNumber(f => f.base)
  const thickness = frameNumber(f => f.thickness)
  const invThickness = frameNumber(f => f.invThickness)
  const threshold = frameNumber(f => f.threshold)
  const lightStepUniform = frameNumber(f => f.lightStep)
  const lightKUniform = frameNumber(f => f.lightK)
  const night = frameNumber(f => f.night)
  const fullNightMoon = live(() => fullNightMoonShare(nightClouds.value))
  const roundness = frameNumber(f => f.roundness)
  const anvil = frameNumber(f => f.anvil)
  // The shells thin with the planet's coverage, cirrus less than the mid layer.
  const midAmount = frameNumber(f => f.midAmount)
  const cirrusAmount = frameNumber(f => f.cirrusAmount)
  const lens = frameNumber(f => f.strata.lens)
  const midShell: N = uniform(new Vector4()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector4 }) => { self.value.copy(refresh(frame).midShell) })
  const cirrusShell: N = uniform(new Vector4()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector4 }) => { self.value.copy(refresh(frame).cirrusShell) })
  const midAltitude = midShell.x
  const cirrusAltitude = cirrusShell.x
  const lowDir = frameVec(f => f.dir[0]), lowSun = frameVec(f => f.sun[0])
  const midDir = frameVec(f => f.dir[1]), midSun = frameVec(f => f.sun[1])
  const cirrusDir = frameVec(f => f.dir[2]), cirrusSun = frameVec(f => f.sun[2])
  const zenith = frameVec(f => f.zenith), horizon = frameVec(f => f.horizon), under = frameVec(f => f.under)
  const albedo = frameVec(f => f.albedo)
  const silver = live(() => postCloudSilver.value)
  const powder = live(() => Math.max(0, Math.min(1, postCloudPowder.value)))
  const fill = frameNumber(f => postCloudFill.value * f.ambient)

  // Fit whole lattice cells to the wrapping tile. At scale .0002 a cell is about 120 m;
  // each octave repeats at the tile boundary, including while wind moves the field.
  const invTileSize = frameNumber(f => f.invTileSize)
  const cells = frameNumber(f => f.cells)
  const invCells = frameNumber(f => f.invCells)
  // Whole cells across the tile for each shell pattern, cached in refresh() when cells changes.
  const cirrusPatch = frameNumber(f => f.cirrusPatch), invCirrusPatch = frameNumber(f => f.invCirrusPatch)
  const warpCells = frameNumber(f => f.warpCells), invWarpCells = frameNumber(f => f.invWarpCells)
  const cirrusLong = frameNumber(f => f.cirrusLong), invCirrusLong = frameNumber(f => f.invCirrusLong)
  const cirrusAcross = frameNumber(f => f.cirrusAcross), invCirrusAcross = frameNumber(f => f.invCirrusAcross)
  const midPatch = frameNumber(f => f.midPatch), invMidPatch = frameNumber(f => f.invMidPatch)
  const midAcross = frameNumber(f => f.midAcross), invMidAcross = frameNumber(f => f.invMidAcross)
  const midLong = frameNumber(f => f.midLong), invMidLong = frameNumber(f => f.invMidLong)
  const midLumps = frameNumber(f => f.midLumps), invMidLumps = frameNumber(f => f.invMidLumps)
  const lensLong = frameNumber(f => f.lensLong), invLensLong = frameNumber(f => f.invLensLong)
  const lensAcross = frameNumber(f => f.lensAcross), invLensAcross = frameNumber(f => f.invLensAcross)
  const frequency = frameNumber(f => f.frequency)
  const speed = frameNumber(f => f.speed)
  const invR = frameNumber(f => f.invR)
  const drift = uniform(new Vector2()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector2 }) => {
    self.value.copy(refresh(frame).drift)
  })
  const radius = frameNumber(f => f.radius)
  const centre: N = vec3(camera.camPos.x, radius.negate(), camera.camPos.z)

  // Lattice corner hash on cell numbers already wrapped to the tile; factor per-axis fract() and XY sums across 8 corners.
  const cornerHash = (cXY: N, sXY: N, py: N, px19: N, pz: N, pz19: N) => {
    const d = cXY.add(py.mul(pz19)).add(pz.mul(px19)).toVar()
    return fract(sXY.add(d.mul(2)).mul(pz.add(d)))
  }
  /** Value noise that repeats every `period.x` cells along x and `period.y` along z. */
  const noise = Fn(([point, period, invPeriod]: N[]) => {
    const cell = floor(vec3(point)).toVar(), f = fract(vec3(point)).toVar()
    const t = f.mul(f).mul(float(3).sub(f.mul(2))).toVar()
    const per = vec2(period)
    const invPer = vec2(invPeriod)
    const xz0: N = cell.xz.sub(floor(cell.xz.mul(invPer)).mul(per)).toVar()
    const xz1Next: N = xz0.add(1).toVar()
    const xz1: N = select(xz1Next.greaterThanEqual(per), vec2(0, 0), xz1Next).toVar()
    const y0 = cell.y, y1 = cell.y.add(1)
    const pxz0: N = fract(xz0.mul(vec2(0.1031, 0.13787))).toVar()
    const pxz1: N = fract(xz1.mul(vec2(0.1031, 0.13787))).toVar()
    const px0 = pxz0.x, px1 = pxz1.x, pz0 = pxz0.y, pz1 = pxz1.y
    const py0 = fract(y0.mul(0.11369)).toVar(), py1 = fract(y1.mul(0.11369)).toVar()
    const pxz0_19: N = pxz0.add(19.19).toVar(), pxz1_19: N = pxz1.add(19.19).toVar()
    const px0_19 = pxz0_19.x, px1_19 = pxz1_19.x, pz0_19 = pxz0_19.y, pz1_19 = pxz1_19.y
    const py0_19 = py0.add(19.19).toVar(), py1_19 = py1.add(19.19).toVar()
    const c00 = px0.mul(py0_19).toVar(), s00 = px0.add(py0).toVar()
    const c10 = px1.mul(py0_19).toVar(), s10 = px1.add(py0).toVar()
    const c01 = px0.mul(py1_19).toVar(), s01 = px0.add(py1).toVar()
    const c11 = px1.mul(py1_19).toVar(), s11 = px1.add(py1).toVar()
    const low = mix(
      mix(cornerHash(c00, s00, py0, px0_19, pz0, pz0_19), cornerHash(c10, s10, py0, px1_19, pz0, pz0_19), t.x),
      mix(cornerHash(c01, s01, py1, px0_19, pz0, pz0_19), cornerHash(c11, s11, py1, px1_19, pz0, pz0_19), t.x),
      t.y,
    )
    const high = mix(
      mix(cornerHash(c00, s00, py0, px0_19, pz1, pz1_19), cornerHash(c10, s10, py0, px1_19, pz1, pz1_19), t.x),
      mix(cornerHash(c01, s01, py1, px0_19, pz1, pz1_19), cornerHash(c11, s11, py1, px1_19, pz1, pz1_19), t.x),
      t.y,
    )
    return mix(low, high, t.z)
  })

  const billowed = (n: N): N => abs(n.mul(2).sub(1))
  const evolve: N = time.mul(speed).mul(300)
  const square: N = vec2(cells, cells)
  const invSquare: N = vec2(invCells, invCells)
  const square2: N = square.mul(2), invSquare2: N = invSquare.mul(0.5)
  const square4: N = square.mul(4), invSquare4: N = invSquare.mul(0.25)
  /** Three and four waves to the tile, in radians per lattice cell (precomputed per frame). */
  const wave3 = frameNumber(f => f.wave3)
  const wave4 = frameNumber(f => f.wave4)

  /**
   * The low deck's density at a point, and its height in the deck (0 base, 1 top), as a vec2.
   * A column reaches higher the further its base noise clears the coverage threshold, so the
   * middle of a cloud stands tall and its rim stays low: rounded tops over a flat base.
   * `blur` widens the cloud's edge for a march whose steps are long (a grazing sight line through
   * a kilometre of deck): detail finer than a step can only alias, so it is smoothed away.
   */
  const sampleDensityLattice = Fn(([point, coarse, blur]: N[]) => {
    const radial = point.sub(centre).toVar()
    const invDist = float(1).toVar()
    const xz2 = float(0).toVar()
    const altitude = float(point.y).toVar()
    If(invR.greaterThan(0), () => {
      const rXZ2 = radial.x.mul(radial.x).add(radial.z.mul(radial.z)).toVar()
      xz2.assign(rXZ2)
      const d2 = rXZ2.add(radial.y.mul(radial.y)).max(1e-8).toVar()
      const invD = inverseSqrt(d2).toVar()
      invDist.assign(invD)
      altitude.assign(d2.mul(invD).sub(radius))
    })
    const h: N = altitude.sub(base).mul(invThickness).toVar()
    const result = float(0).toVar()
    If(h.greaterThan(0).and(h.lessThan(1)), () => {
      // Higher needs more: domes. An anvil lets the top spread again.
      // Check against the strict mathematical upper bound (0.75 coarse, 1.0 + FOLD_LIFT full) before
      // running spherical acos, inverseSqrt, meander sines, and 8-corner 3D lattice hashes.
      const anvilW = float(0).toVar()
      If(h.greaterThan(0.55), () => {
        If(h.lessThan(0.9), () => { anvilW.assign(hermite(h, 0.55, 1 / 0.35).mul(anvil)) }).Else(() => { anvilW.assign(anvil) })
      })
      const need: N = threshold.add(h.mul(h).sub(0.2).mul(roundness)).sub(anvilW).sub(blur.mul(0.5)).toVar()
      const maxField = select(coarse.greaterThan(0.5), float(0.75), float(1.0 + FOLD_LIFT))
      If(need.lessThan(maxField), () => {
        // Defer spherical arc-length acos + sqrt until the sample is inside the cloud layer and clearable.
        const horizontal = point.xz.toVar()
        If(invR.greaterThan(0), () => {
          const angle = acos(clamp(radial.y.mul(invDist), -1, 1))
          horizontal.assign(camera.camPos.xz.add(radial.xz.mul(inverseSqrt(xz2.max(1e-8))).mul(angle).mul(radius)))
        })
        // Value noise lies on a square grid, and heaped cloud drawn straight from it lines up in
        // rows and blocks. Each axis is pushed by a wave along the other, a whole number of waves
        // to the tile so the field still wraps: the grid's straight lines become meanders.
        const gx = horizontal.x.mul(frequency).add(drift.x).toVar(), gz = horizontal.y.mul(frequency).add(drift.y).toVar()
        // Gentle: a stronger push shears heaped cloud into streaks.
        const p: N = vec3(gx.add(sin(gz.mul(wave3)).mul(0.14)), h.mul(1.6), gz.add(sin(gx.mul(wave4)).mul(0.14))).toVar()
        const oct1: N = noise(p, square, invSquare).mul(0.5).toVar()
        const envelopeAt = () => {
          // Rise [0, 0.07] and fall [0.88, 1.0] never overlap: skip both Hermites across the middle 81% of cloud height.
          const env = float(density).toVar()
          If(h.lessThan(0.07), () => { env.mulAssign(hermite(h, 0, 1 / 0.07)) })
            .ElseIf(h.greaterThan(0.88), () => { env.mulAssign(invHermite(h, 0.88, 1 / 0.12)) })
          return env
        }
        If(coarse.greaterThan(0.5), () => {
          // Light-march shadow taps only need low-frequency base density (3x fewer hashes);
          // defer vertical envelope curves until the coarse field clears the threshold.
          const approx = oct1.add(0.25).toVar()
          If(approx.greaterThan(need), () => {
            const envelope = envelopeAt()
            const da = approx.sub(need).toVar()
            const ah = float(1).toVar()
            If(da.lessThan(0.1), () => { ah.assign(hermite(da, 0, 10)) })
            result.assign(ah.mul(envelope))
          })
        }).Else(() => {
          // Exact early-out: octaves 2 + 3 and the lift sum to at most 0.6, so empty air skips both octaves.
          If(oct1.add(0.5 + FOLD_LIFT).greaterThan(need), () => {
            const ev = evolve.toVar()
            // Folded about its middle, an octave is round bulges with creases between: heaped cloud.
            const oct12 = oct1.add(billowed(noise(p.mul(2).add(vec3(11.1, ev, 4.7)), square2, invSquare2)).mul(0.3)).toVar()
            // Exact early-out: octave 3 and the lift contribute at most 0.3.
            If(oct12.add(0.2 + FOLD_LIFT).greaterThan(need), () => {
              const field = oct12.add(FOLD_LIFT).add(billowed(noise(p.mul(4).add(vec3(ev, 7.3, 19.1)), square4, invSquare4)).mul(0.2)).toVar()
              If(field.greaterThan(need), () => {
                const envelope = envelopeAt()
                // Edges soften with height into wisps; dense cloud interior (field >= softTop) skips smoothstep division.
                const softTop = need.add(h.mul(0.1).add(0.06)).add(blur.mul(1.5)).toVar()
                const edgeVal = float(1).toVar()
                If(field.lessThan(softTop), () => { edgeVal.assign(smoothstep(need, softTop, field)) })
                result.assign(edgeVal.mul(envelope).mul(h.mul(0.6).add(0.7)))
              })
            })
          })
        })
      })
    })
    return vec2(result, h)
  })

  // Look 2 ---------------------------------------------------------------------------------
  const tileScale = frameNumber(f => f.tileScale)
  const driftTile: N = uniform(new Vector2()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector2 }) => { self.value.copy(refresh(frame).driftTile) })
  const usualKind = frameNumber(f => f.usualKind)
  const atlasCoverBase = frameNumber(f => f.atlasCoverBase)
  const atlasCoverScale = frameNumber(f => f.atlasCoverScale)
  const atlasLiftScale = frameNumber(f => f.atlasLiftScale)
  const atlasAnvilScale = frameNumber(f => f.atlasAnvilScale)
  const atlasMoistScale = frameNumber(f => f.atlasMoistScale)
  const under2 = frameVec(f => f.under2)
  const detailAmount = live(() => Math.max(0, Math.min(1, postCloudDetail.value)))
  const weatherAmount = live(() => Math.max(0, Math.min(1, postCloudWeather.value)))
  const octave = live(() => octaveShare(postCloudMultiScatter.value))
  const evShape = evolve.mul(0.004)
  const evDetail = evolve.mul(0.02)
  const OCTAVE_WEIGHTS = vec3(0.625, 0.25, 0.125)
  // Baked on the first look 2 graph, behind the entry cover or the settings veil; never in look 1.
  const atlas = atlasLook ? cloudAtlas() : null
  const shapeNode: N = atlas ? texture3D(atlas.shape) : null
  const detailNode: N = atlas ? texture3D(atlas.detail) : null

  /**
   * Look 2's low deck: density and height in the deck, as sampleDensityLattice returns them.
   * The weather map says how much cloud stands here, of what kind and how tall; the shape noise
   * is cut by that, and the detail noise eats the edge that is left. A shadow tap (`coarse`)
   * stops at the shape: one weather read and one shape read.
   */
  const sampleDensityAtlas = Fn(([point, coarse, blur]: N[]) => {
    const radial = point.sub(centre).toVar()
    const invDist = float(1).toVar()
    const xz2 = float(0).toVar()
    const altitude = float(point.y).toVar()
    If(invR.greaterThan(0), () => {
      const rXZ2 = radial.x.mul(radial.x).add(radial.z.mul(radial.z)).toVar()
      xz2.assign(rXZ2)
      const d2 = rXZ2.add(radial.y.mul(radial.y)).max(1e-8).toVar()
      const invD = inverseSqrt(d2).toVar()
      invDist.assign(invD)
      altitude.assign(d2.mul(invD).sub(radius))
    })
    const lift: N = altitude.sub(base).toVar()
    const h: N = lift.mul(invThickness).toVar()
    const result = float(0).toVar()
    // Height within this cloud, 0 its base and 1 its own top: what its light is graded by.
    const within = float(h).toVar()
    If(h.greaterThan(0).and(h.lessThan(1)), () => {
      const horizontal = point.xz.toVar()
      If(invR.greaterThan(0), () => {
        const angle = acos(clamp(radial.y.mul(invDist), -1, 1))
        horizontal.assign(camera.camPos.xz.add(radial.xz.mul(inverseSqrt(xz2.max(1e-8))).mul(angle).mul(radius)))
      })
      // The map is fixed to the ground, centred on the origin as the terrain is.
      const weather = weatherNode.sample(horizontal.mul(invTileSize).add(0.5)).level(float(0)).toVar()
      const kind = mix(usualKind, weather.g, weatherAmount).toVar()
      const k2 = kind.mul(2).toVar()
      const top = min(1, mix(float(KIND_TOP.sheet), float(KIND_TOP.cumulus), clamp(k2, 0, 1))
        .add(clamp(k2.sub(1), 0, 1).mul(KIND_TOP.tower - KIND_TOP.cumulus))
        .add(weather.b.mul(atlasMoistScale))).toVar()
      // Steps above this column's cloud top (h >= top) have profile == 0: skip h/top, profile, local, and 3D shape sample.
      If(h.lessThan(top), () => {
        const w = h.div(top).toVar()
        within.assign(w)
        // Heaped cloud rounds off toward its top; a flat sheet keeps its body: roundness is the planet's.
        const baseProf = float(1).toVar()
        If(h.lessThan(0.08), () => { baseProf.assign(hermite(h, 0, 12.5)) })
        const topProf = float(1).toVar()
        If(w.greaterThan(0.35), () => { topProf.assign(invHermite(w, 0.35, 1 / 0.65)) })
        const profile = baseProf.mul(topProf).toVar()
        const anvilH = float(0).toVar()
        If(atlasAnvilScale.greaterThan(0.001).and(h.greaterThan(0.6)), () => {
          If(h.lessThan(0.9), () => { anvilH.assign(hermite(h, 0.6, 1 / 0.3)) }).Else(() => { anvilH.assign(1) })
        })
        const local = clamp(
          atlasCoverBase.add(weather.r.mul(atlasCoverScale))
            .add(weather.a.mul(atlasLiftScale))
            .add(anvilH.mul(kind).mul(atlasAnvilScale)),
          0, COVER_MOST).toVar()
        If(profile.mul(local).greaterThan(0.004), () => {
          // Higher in its profile a column needs more: heads round off, and a tower's is the tallest.
          const need = float(1).sub(local.mul(COVER_FILL)).add(float(1).sub(profile).mul(PROFILE_CUT)).sub(blur.mul(0.5)).toVar()
          // Exact upper bound: shape.r is in [0, 1], so shape.r + CREASE_CUT * 0.5 <= 1 + CREASE_CUT * 0.5.
          // Skip the 3D shape atlas fetch on thin top/base fringe steps where need cannot be cleared.
          If(need.lessThan(1 + CREASE_CUT * 0.5), () => {
            // The noise is the same size up as across, so a head is a ball; the wind carries it, and it
            // turns over slowly as it goes.
            const placeXZ = horizontal.mul(tileScale).add(driftTile)
            const place = vec3(placeXZ.x, lift.mul(tileScale).add(evShape), placeXZ.y).toVar()
            const shape = shapeNode.sample(place).level(float(0)).toVar()
            If(shape.r.add(CREASE_CUT * 0.5).greaterThan(need), () => {
              const cells3 = dot(shape.gba, OCTAVE_WEIGHTS)
              // The base shape with creases cut into it by the cell noise.
              const body = shape.r.sub(float(1).sub(cells3).mul(CREASE_CUT)).add(CREASE_CUT * 0.5).toVar()
              If(body.greaterThan(need), () => {
                const edge = w.mul(0.03).add(0.025).add(blur.mul(1.5)).toVar()
                const diff = body.sub(need).toVar()
                const dense = float(1).toVar()
                If(diff.lessThan(edge), () => {
                  const td = diff.div(edge).toVar()
                  dense.assign(td.mul(td).mul(float(3).sub(td.mul(2))))
                })
                If(coarse.greaterThan(0.5), () => {
                  result.assign(dense.mul(density))
                }).Else(() => {
                  const detailWeight = detailAmount.mul(float(1).sub(clamp(blur.mul(5), 0, 1))).toVar()
                  const kept = dense.toVar()
                  // When dense == 1 (interior steps where diff >= edge), (1 - 0) / (1 - 0.6 * eaten) >= 1,
                  // so clamp(..., 0, 1) is identically 1: skip the 3D detail atlas fetch completely.
                  If(detailWeight.greaterThan(0.001).and(dense.lessThan(0.9999)), () => {
                    const wisps = detailNode.sample(place.mul(DETAIL_TILES).add(vec3(0, evDetail, 0))).level(float(0))
                    const fine = dot(wisps.rgb, OCTAVE_WEIGHTS)
                    // Curls at the base, round billows above: the detail turns over with height.
                    const eaten = mix(fine, float(1).sub(fine), clamp(h.mul(4), 0, 1)).mul(detailWeight).toVar()
                    // Eats most where the cloud is thin (its edge) and leaves the core whole.
                    kept.assign(clamp(dense.sub(eaten.mul(float(1).sub(dense))).div(float(1).sub(eaten.mul(0.6))), 0, 1))
                  })
                  result.assign(kept.mul(density).mul(h.mul(0.6).add(0.7)))
                })
              })
            })
          })
        })
      })
    })
    return vec2(result, within)
  })
  const sampleDensity = atlasLook ? sampleDensityAtlas : sampleDensityLattice

  // Since centre = (camPos.x, -radius, camPos.z), origin - centre = (0, origin.y + radius, 0),
  // so b = (origin.y + radius) * direction.y and relSq = (origin.y + radius)^2 are shared across all shells.
  const sphereHitsFrom = Fn(([b, relSq, r]: N[]) => {
    const disc = b.mul(b).sub(relSq.sub(r.mul(r))).toVar()
    const hits = vec2(1, -1).toVar()
    If(disc.greaterThanEqual(0), () => {
      const nb = b.negate().toVar()
      const root = sqrt(max(disc, 0)).toVar()
      hits.assign(vec2(nb.sub(root), nb.add(root)))
    })
    return hits
  })

  const origin = camera.camPos

  const shellHitFrom = thinShellIntersection(origin, invR, radius, sphereHitsFrom)

  /** How far inside the planet's disc a sight line passes: 0 at its edge and outside, rising inward. */
  const planetShareFrom = Fn(([direction, relSq, b]: N[]) => {
    // The discriminant of the sight line against the planet, as a share of the squared distance to its centre.
    return b.mul(b).sub(relSq.sub(radius.mul(radius))).div(relSq).mul(select(direction.y.lessThan(0), float(1), float(0)))
  })

  /** A point's place on the wrapping tile, as fractions of it, following the planet's curve. */
  const tilePlace = Fn(([point]: N[]) => {
    const horizontal = vec2(point.x, point.z).toVar()
    If(invR.greaterThan(0), () => {
      const radial = point.sub(centre).toVar()
      const rXZ2 = radial.x.mul(radial.x).add(radial.z.mul(radial.z)).toVar()
      const invD = inverseSqrt(rXZ2.add(radial.y.mul(radial.y)).max(1e-8))
      const angle = acos(clamp(radial.y.mul(invD), -1, 1))
      horizontal.assign(camera.camPos.xz.add(radial.xz.mul(inverseSqrt(rXZ2.max(1e-8))).mul(angle).mul(radius)))
    })
    return horizontal.mul(invTileSize)
  })
  const layerNoise = (g: N, nx: N, nz: N, invNx: N, invNz: N, y: N | number): N =>
    noise(vec3(g.x.mul(nx), y, g.y.mul(nz)), vec2(nx, nz), vec2(invNx, invNz))

  /** Cirrus: long streaks drawn out along x, bent by a slow warp, with finer fibres in them. Optical depth. */
  const cirrusField = Fn(([g]: N[]) => {
    const out = float(0).toVar()
    const ev = evolve.toVar()
    const patch = layerNoise(g, cirrusPatch, cirrusPatch, invCirrusPatch, invCirrusPatch, ev.mul(0.05).add(3.1))
    const patchScale = patch.mul(1.4).add(0.25).toVar()
    // Exact upper bound: streak*0.62 + fibre*0.38 <= 1, so skip warp/streak/fibre where patchScale <= 0.5.
    If(patchScale.greaterThan(0.5), () => {
      const warp = layerNoise(g, warpCells, warpCells, invWarpCells, invWarpCells, 7.7).sub(0.5)
      const bent = vec2(g.x, g.y.add(warp.mul(1.3).mul(invCirrusAcross))).toVar()
      const streak = layerNoise(bent, cirrusLong, cirrusAcross, invCirrusLong, invCirrusAcross, ev.mul(0.1).add(1.3)).toVar()
      // Exact upper bound: fibre <= 1, so skip fibre noise where streak*0.62 + 0.38 cannot clear 0.5.
      If(streak.mul(0.62).add(0.38).mul(patchScale).greaterThan(0.5), () => {
        const fibre = layerNoise(bent, cirrusLong.mul(3), cirrusAcross.mul(3), invCirrusLong.mul(1 / 3), invCirrusAcross.mul(1 / 3), 5.9)
        const cIn = streak.mul(0.62).add(fibre.mul(0.38)).mul(patchScale).toVar()
        If(cIn.greaterThan(0.5), () => {
          const d = float(1).toVar()
          If(cIn.lessThan(0.92), () => { d.assign(hermite(cIn, 0.5, 1 / 0.42)) })
          out.assign(d.mul(d).mul(0.5).add(d.mul(0.08)))
        })
      })
    })
    return out
  })

  /** The mid layer: rows rippled across x in patches, or smooth lens-shaped bands. Optical depth. */
  const midField = Fn(([g]: N[]) => {
    const out = float(0).toVar()
    const ev = evolve.toVar()
    const patch = layerNoise(g, midPatch, midPatch, invMidPatch, invMidPatch, ev.mul(0.05).add(11.3)).toVar()
    const ripScale = patch.mul(1.2).add(0.4).toVar()
    const hasLens = lens.greaterThan(0.001).toVar()
    const hasRip = float(1).sub(lens).greaterThan(0.001).and(ripScale.greaterThan(0.58)).toVar()
    If(hasLens.or(hasRip), () => {
      const warp = layerNoise(g, warpCells, warpCells, invWarpCells, invWarpCells, 9.1).sub(0.5)
      const bent = vec2(g.x.add(warp.mul(invMidAcross)), g.y)
      const rows = layerNoise(bent, midAcross, midLong, invMidAcross, invMidLong, 2.7).toVar()
      const rippled = float(0).toVar()
      // Exact upper bound: lumps <= 1, so skip lumps noise where rows*0.55 + 0.45 cannot clear 0.58.
      If(hasRip.and(rows.mul(0.55).add(0.45).mul(ripScale).greaterThan(0.58)), () => {
        const lumps = layerNoise(g, midLumps, midLumps, invMidLumps, invMidLumps, ev.mul(0.1).add(6.1))
        const rIn = rows.mul(0.55).add(lumps.mul(0.45)).mul(ripScale).toVar()
        If(rIn.greaterThan(0.58), () => {
          If(rIn.lessThan(0.86), () => { rippled.assign(hermite(rIn, 0.58, 1 / 0.28)) }).Else(() => { rippled.assign(1) })
        })
      })
      const lensShape = float(0).toVar()
      If(hasLens, () => {
        // A lens is smooth inside and soft at its rim, drawn out along x, with a trace of the rows in it.
        const lIn = layerNoise(g, lensLong, lensAcross, invLensLong, invLensAcross, 4.4).mul(patch.mul(0.5).add(0.75)).toVar()
        If(lIn.greaterThan(0.62), () => {
          const lh = float(1).toVar()
          If(lIn.lessThan(0.8), () => { lh.assign(hermite(lIn, 0.62, 1 / 0.18)) })
          lensShape.assign(lh.mul(rows.mul(0.2).add(0.8)))
        })
      })
      out.assign(mix(rippled, lensShape, lens))
    })
    return out
  })

  const hgNode = (cos: N, g: number): N => {
    const d = max(1e-4, float(1 + g * g).sub(cos.mul(2 * g)))
    const invSqrtD = inverseSqrt(d).toVar()
    return float(1 - g * g).mul(invSqrtD).mul(invSqrtD).mul(invSqrtD)
  }
  /** Light a cloud sends toward the eye per unit of sunlight: both lobes, an even floor, the silver lobe. */
  const directScale = (cos: N): N => {
    const phase = min(PHASE_CAP, hgNode(cos, PHASE_FORWARD).mul(1 - PHASE_BACK_SHARE).add(hgNode(cos, PHASE_BACK).mul(PHASE_BACK_SHARE)))
    return phase.mul(0.09).add(0.05).add(min(SILVER_CAP, hgNode(cos, PHASE_SILVER)).mul(silver).mul(0.004))
  }

  /** One thin layer where the sight line crosses its shell: premultiplied colour and opacity. */
  const shellLayer = (field: N, shell: N, amount: N, lightDir: N, sunlight: N, driftSpeed: number) => Fn(([direction, t, seen, relSq, b, hazeColour, hazeMix]: N[]) => {
    const altitude = shell.x, invShellRadius = shell.y, invHazeSpan = shell.w
    const out = vec4(0).toVar()
    const point = origin.add(direction.mul(t))
    const g = tilePlace(point).add(drift.mul(invCells.mul(driftSpeed))).toVar()
    const envelope = field(g).mul(amount)
    const tau = (inlineDeck ? envelope.mul(shellDetail(g, field === cirrusField, lens)) : envelope).toVar()
    If(tau.greaterThan(0.002), () => {
      // A grazing sight line crosses more of a thin layer, and at the shell's own limb the
      // layer is edge on: it thins out there rather than ending in a hard arc.
      // Algebraic identity on the shell sphere (|point - centre| = radius + altitude):
      // dot(direction, (point - centre) / |point - centre|) = (b + t) / (radius + altitude).
      const across = select(invR.greaterThan(0), abs(b.add(t)).mul(invShellRadius), abs(direction.y)).toVar()
      // Limb pixels with across <= 0.04 have hermite(across, 0.04, 1/0.18) == 0: skip exp() and planetShareFrom().
      If(across.greaterThan(0.04), () => {
        // Seen from above, a thin layer shows over the planet and fades out beyond its
        // edge: a veil against black space reads as a grey smudge.
        const overPlanet = float(1).toVar()
        If(invR.greaterThan(0).and(origin.y.greaterThan(altitude)), () => {
          const ps = planetShareFrom(direction, relSq, b).toVar()
          If(ps.lessThan(0.06), () => {
            If(ps.greaterThan(0), () => { overPlanet.assign(hermite(ps, 0, 1 / 0.06)) }).Else(() => { overPlanet.assign(0) })
          })
        })
        const acrossW = float(1).toVar()
        If(across.lessThan(0.22), () => { acrossW.assign(hermite(across, 0.04, 1 / 0.18)) })
        const alpha = float(1).sub(exp(tau.div(across.max(0.3)).negate())).mul(seen).mul(acrossW).mul(overPlanet).min(THIN_LAYER_CAP).toVar()
        // Skip Henyey-Greenstein scattering, 2x exp(), ambient, and haze mix on zero-alpha limb/space pixels.
        If(alpha.greaterThan(0.0005), () => {
          // The light of the layer's own place (sky.orbitalTerminator); off, the camera's as it was.
          const sunHere = float(0).toVar()
          If(terminatorOn, () => { sunHere.assign(drawnSunHeight(point.sub(centre).normalize())) })
          const here = placeLight(sunHere, sunlight, lightDir, fullNightMoon)
          const lightHere = here.sunlight.toVar()
          const direct = vec3(0).toVar()
          If(max(lightHere.r, max(lightHere.g, lightHere.b)).greaterThan(0.001), () => {
            const cos = dot(direction, here.toward).toVar()
            // Lit from behind, thick parts are dark and thin ones glow; lit from the front, thick parts are bright.
            const shade = mix(exp(tau.mul(-1.3)), float(1).sub(exp(tau.mul(-2))).mul(0.3).add(0.7), cos.mul(-0.5).add(0.5))
            direct.assign(lightHere.mul(shade).mul(directScale(cos)))
          })
          const ambient = zenith.mul(0.17).add(horizon.mul(0.1)).add(under.mul(0.07)).mul(fill).mul(here.ambient)
          // The horizon's haze lies under the layer: none of it is in the way from above.
          const baseCol = direct.add(ambient).mul(albedo).toVar()
          const colour: N = vec3(baseCol).toVar()
          If(hazeMix.greaterThan(0.001), () => {
            const hm = float(1).toVar()
            If(origin.y.greaterThan(altitude.mul(0.5)), () => { hm.assign(invHermite(origin.y, altitude.mul(0.5), invHazeSpan)) })
            colour.assign(mix(baseCol, hazeColour, hazeMix.mul(hm)))
          })
          out.assign(vec4(colour.mul(alpha), alpha))
        })
      })
    })
    return out
  })
  const midLayer = shellLayer(midField, midShell, midAmount, midDir, midSun, 1.25)
  const cirrusLayer = shellLayer(cirrusField, cirrusShell, cirrusAmount, cirrusDir, cirrusSun, 1.7)

  /**
   * Where in its first step a pixel's march starts: one of nine evenly spaced offsets, laid out
   * so that every 3x3 block of pixels holds each of the nine once. filterCloudVolume averages
   * exactly such a block, so every pixel ends up with the same nine offsets and none of the
   * pattern is left, which a random or interleaved-gradient offset cannot promise.
   */
  const marchOffset = (): N => {
    const cell = floor(screenCoordinate.xy).toVar()
    const third = (v: N): N => { const u = v.toVar(); return u.sub(floor(u.mul(1 / 3)).mul(3)) }
    const x = third(cell.x).toVar(), y = third(cell.y).toVar()
    return third(x.add(y)).mul(3).add(third(x.add(y.mul(2)))).add(0.5).mul(1 / 9)
  }

  // Shadow taps toward the light: where along the way, and how much of it each stands for.
  const taps: readonly (readonly [number, number])[] = options.lightTaps >= 3 ? [[0.5, 1], [1.5, 1], [2.5, 1]] : [[0.6, 1.2], [2.1, 1.8]]

  const volume = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    If(planetCover.greaterThan(0.001).and(density.greaterThan(0.001)), () => {
      const p = uv()
      const view = getViewPosition(p, depth.sample(p).level(float(0)).r, camera.projInv).toVar()
      const viewLenSq = dot(view, view).max(1e-10).toVar()
      const invViewLen = inverseSqrt(viewLenSq).toVar()
      const viewLen = viewLenSq.mul(invViewLen)
      // camera.camWorld is an orthonormal rigid transform, so rotating a unit vector preserves unit length.
      const direction = camera.camWorld.mul(vec4(view.mul(invViewLen), 0)).xyz.toVar()
      const stop0 = min(viewLen, 10000).toVar()
      const stop = stop0.toVar()
      const relSq = float(1).toVar(), b = float(0).toVar()
      If(invR.greaterThan(0), () => {
        const relY = origin.y.add(radius).toVar()
        const rSq = relY.mul(relY).toVar()
        const bVal = relY.mul(direction.y).toVar()
        relSq.assign(rSq); b.assign(bVal)
        // Compute planet body occlusion once (only downward rays can hit the planet) and reuse across shells.
        If(direction.y.lessThan(0), () => {
          const planet = sphereHitsFrom(bVal, rSq, radius).toVar()
          If(planet.y.greaterThanEqual(planet.x).and(planet.x.greaterThan(0)), () => { stop.assign(min(stop0, planet.x)) })
        })
      })
      const start = float(0).toVar(), end = float(0).toVar()
      // A stretch of clear air inside the march's range that the steps skip: where it starts, how long it is.
      const gapStart = float(1e9).toVar(), gap = float(0).toVar()
      if (!inlineDeck) If(cover.greaterThan(0.001), () => {
        If(invR.greaterThan(0), () => {
          const outer = sphereHitsFrom(b, relSq, radius.add(base).add(thickness)).toVar()
          const s0 = max(0, outer.x).toVar()
          const e0 = min(stop, outer.y).toVar()
          start.assign(s0); end.assign(e0)
          // Starting below the layer: skip the empty distance to its inner boundary.
          If(origin.y.lessThan(base), () => {
            start.assign(max(s0, sphereHitsFrom(b, relSq, radius.add(base)).y))
          })
          // From above the deck's base a sight line that dips under the deck crosses clear air
          // there. No step is spent on it: the march ends at the base, or, where the line comes
          // up through the deck again beyond the planet's curve, skips to that far crossing.
          If(origin.y.greaterThanEqual(base), () => {
            const inner = sphereHitsFrom(b, relSq, radius.add(base)).toVar()
            If(inner.y.greaterThanEqual(inner.x).and(inner.x.greaterThan(s0)).and(inner.x.lessThan(e0)), () => {
              If(e0.greaterThan(inner.y), () => { gapStart.assign(inner.x); gap.assign(inner.y.sub(inner.x)) })
                .Else(() => { end.assign(inner.x) })
            })
          })
        }).Else(() => {
          If(abs(direction.y).greaterThan(1e-5), () => {
            const invDirY = float(1).div(direction.y).toVar()
            const a = base.sub(origin.y).mul(invDirY).toVar()
            const bHit = base.add(thickness).sub(origin.y).mul(invDirY).toVar()
            start.assign(max(0, min(a, bHit))); end.assign(min(stop, max(a, bHit)))
          }).Else(() => {
            If(origin.y.greaterThanEqual(base).and(origin.y.lessThanEqual(base.add(thickness))), () => { end.assign(stop) })
          })
        })
      })

      // Check thin-shell intersections up front so foreground terrain/sea/vehicle pixels that
      // never reach any cloud layer skip skyHazeDepth, hazeDirectionalColour, and hazeTinted.
      // When skipHighLayers is true (deck-only pass), skip all 4 shell visibility Hermites completely.
      const midSeen = float(0).toVar()
      const cirrusSeen = float(0).toVar()
      const tMid = float(-1).toVar()
      const tCirrus = float(-1).toVar()
      if (!options.skipHighLayers) {
        If(origin.y.lessThan(midAltitude), () => {
          midSeen.assign(invHermite(origin.y, midAltitude.mul(0.35), midShell.z))
        }).Else(() => {
          midSeen.assign(hermite(origin.y, midAltitude.add(12), 1 / 68))
        })
        If(origin.y.lessThan(cirrusAltitude), () => {
          cirrusSeen.assign(invHermite(origin.y, cirrusAltitude.mul(0.35), cirrusShell.z))
        }).Else(() => {
          cirrusSeen.assign(hermite(origin.y, cirrusAltitude.add(12), 1 / 68))
        })
        If(midAmount.mul(midSeen).greaterThan(0.001), () => {
          tMid.assign(shellHitFrom(direction, midAltitude, relSq, b))
        })
        If(cirrusAmount.mul(cirrusSeen).greaterThan(0.001), () => {
          tCirrus.assign(shellHitFrom(direction, cirrusAltitude, relSq, b))
        })
      }
      const deckHits = inlineDeck ? inlineDeck.a.greaterThan(0) : end.greaterThan(start).toVar()
      const midHits = tMid.greaterThan(0).and(tMid.lessThan(stop)).toVar()
      const cirrusHits = tCirrus.greaterThan(0).and(tCirrus.lessThan(stop)).toVar()

      If(deckHits.or(midHits).or(cirrusHits), () => {
        // The horizon's haze, which every layer fades into as the sky does.
        const air = source.clouds.haze
        const band = float(0).toVar()
        If(direction.y.lessThan(SKY_HAZE_TOP), () => {
          If(direction.y.greaterThan(SKY_HAZE_TOP * 0.35), () => {
            band.assign(invHermite(direction.y, SKY_HAZE_TOP * 0.35, 1 / (SKY_HAZE_TOP * 0.65)))
          }).Else(() => {
            band.assign(1)
          })
        })
        const hasHaze = air ? band.greaterThan(0.001).and(air.strength.greaterThan(0)) : band.greaterThan(0.001)
        const hazeColour = vec3(horizon).toVar()
        const column = float(0).toVar()
        const farHaze = float(0).toVar()
        if (air) {
          If(hasHaze, () => {
            const col = skyHazeDepth(direction, air).mul(air.strength).toVar()
            hazeColour.assign(hazeTinted(hazeDirectionalColour(direction, air), air.tint, air.tintAmount, air.tintNorm))
            column.assign(col)
            farHaze.assign(skyHazeAmount(col, float(1)).mul(band))
          })
        }

        // Layers between the eye and the deck, nearest first: from above the cirrus, both shells.
        const transmission = float(1).toVar(), radiance = vec3(0).toVar()
        const behind = (layer: N) => {
          const l = layer.toVar()
          radiance.addAssign(l.rgb.mul(transmission))
          transmission.mulAssign(float(1).sub(l.a))
        }
        const drawHigh = (front: boolean) => visitHighLayers(front, name => {
          const mid = name === 'mid'
          const altitude = mid ? midAltitude : cirrusAltitude
          const hits = mid ? midHits : cirrusHits
          const layer = mid ? midLayer : cirrusLayer
          const side = front ? origin.y.greaterThan(altitude) : origin.y.lessThanEqual(altitude)
          If(hits.and(side), () => {
            behind(layer(direction, mid ? tMid : tCirrus, mid ? midSeen : cirrusSeen, relSq, b, hazeColour, farHaze))
          })
        })
        if (!options.skipHighLayers) drawHigh(true)

        if (inlineDeck) behind(inlineDeck)
        else If(deckHits, () => {
          const step = end.sub(start).sub(gap).mul(1 / marchSteps).toVar()
          const jitter = options.temporalJitter ? cloudMarchJitter() : marchOffset()
          // The light of the place the ray enters the deck (sky.orbitalTerminator); off, the camera's as it was.
          const sunDeck = float(0).toVar()
          If(terminatorOn, () => { sunDeck.assign(drawnSunHeight(origin.add(direction.mul(start)).sub(centre).normalize())) })
          const deck = placeLight(sunDeck, lowSun, lowDir, fullNightMoon)
          // Look 2 strengthens sunlight for its multiple scattering octaves. Moonlight
          // already has its cloud scattering share and needs no daytime boost.
          const deckSun = atlasLook
            ? deck.sunlight.mul(mix(float(1), float(1 / SUN_GAIN), select(terminatorOn, deck.night, night))).toVar()
            : deck.sunlight.toVar()
          const deckDir = deck.toward.toVar()
          const hasLowSun = max(deckSun.r, max(deckSun.g, deckSun.b)).greaterThan(0.001).toVar()
          const powderShare = float(0).toVar()
          const hasPowder = float(0).greaterThan(1).toVar()
          const lightVec = vec3(0, 1, 0).toVar()
          const lightTapVecs = taps.map(([, share]) => [vec3(0, 0, 0).toVar(), share] as const)
          const lightKMarch = float(0).toVar()
          const lowSunForward: N = !atlasLook ? vec3(0).toVar() : null
          const lowSunDiffuse: N = !atlasLook ? vec3(0).toVar() : null
          const lowSunOctave1: N = atlasLook ? vec3(0).toVar() : null
          const lowSunOctave2: N = atlasLook ? vec3(0).toVar() : null
          const lowSunFloor: N = atlasLook ? vec3(0).toVar() : null
          const lowSunSingle: N = atlasLook ? vec3(0).toVar() : null
          const bleed: N = atlasLook ? vec3(0).toVar() : null
          // Skip all 7 Henyey-Greenstein phase inverseSqrts, lightStep division, and tap vectors when deck sunlight is zero.
          If(hasLowSun, () => {
            const cos = dot(direction, deckDir).toVar()
            // Toward the sun the powder term would dull the silver lining: take it looking away.
            If(cos.lessThan(0.7), () => {
              If(cos.greaterThan(-0.3), () => { powderShare.assign(powder.mul(invHermite(cos, -0.3, 1))) })
                .Else(() => { powderShare.assign(powder) })
            })
            hasPowder.assign(powderShare.greaterThan(0.001))
            // A low sun's light crosses the deck at a slant: the shadow samples reach further.
            // The step is cached per frame for the camera's own light; a place far round the planet has its own slant.
            const lightStep = float(lightStepUniform).toVar()
            const lightK = float(lightKUniform).toVar()
            If(terminatorOn, () => {
              const ls = thickness.mul(0.25).div(abs(deckDir.y).max(0.35)).toVar()
              lightStep.assign(ls)
              lightK.assign(ls.mul(SUN_EXTINCTION))
            })
            lightVec.assign(deckDir.mul(lightStep))
            for (let ti = 0; ti < taps.length; ti++) {
              lightTapVecs[ti][0].assign(lightVec.mul(taps[ti][0]))
            }
            lightKMarch.assign(atlasLook ? lightK.mul(SHADOW_GAIN) : lightK)
            if (!atlasLook) {
              lowSunForward.assign(deckSun.mul(min(PHASE_CAP, hgNode(cos, PHASE_FORWARD).mul(1 - PHASE_BACK_SHARE)).mul(0.09).add(min(SILVER_CAP, hgNode(cos, PHASE_SILVER)).mul(silver).mul(0.004))))
              lowSunDiffuse.assign(deckSun.mul(hgNode(cos, PHASE_BACK).mul(PHASE_BACK_SHARE * 0.09).add(0.05)))
            } else {
              // Look 2: the later octaves' phases, each lobe MS_ECCENTRICITY times as narrow as the
              // one before and so more even; their shares are a uniform (post.cloudMultiScatter).
              const octavePhaseNode = (spread: number): N => min(PHASE_CAP, hgNode(cos, PHASE_FORWARD * spread).mul(1 - PHASE_BACK_SHARE).add(hgNode(cos, PHASE_BACK * spread).mul(PHASE_BACK_SHARE))).mul(0.09 * SUN_GAIN)
              lowSunOctave1.assign(deckSun.mul(octavePhaseNode(MS_ECCENTRICITY)).mul(octave))
              lowSunOctave2.assign(deckSun.mul(octavePhaseNode(MS_ECCENTRICITY * MS_ECCENTRICITY)).mul(octave).mul(octave))
              lowSunFloor.assign(deckSun.mul(0.03 * SUN_GAIN))
              lowSunSingle.assign(deckSun.mul(min(PHASE_CAP, hgNode(cos, PHASE_FORWARD).mul(1 - PHASE_BACK_SHARE).add(hgNode(cos, PHASE_BACK).mul(PHASE_BACK_SHARE))).mul(0.09 * SUN_GAIN).add(min(SILVER_CAP, hgNode(cos, PHASE_SILVER)).mul(silver).mul(0.004))))
              bleed.assign(deckSun.mul(BASE_BLEED * SUN_GAIN))
            }
          })
          const negStepK = step.mul(-EXTINCTION).toVar()
          const ambientBoost = fill.mul(deck.ambient).toVar()
          const zenithTerm = zenith.mul(atlasLook ? 0.18 * FILL_GAIN : 0.18).mul(ambientBoost).toVar()
          const horizonTerm = horizon.mul(atlasLook ? 0.1 * FILL_GAIN : 0.1).mul(ambientBoost).toVar()
          const underTerm: N = !atlasLook ? under.mul(0.14).mul(ambientBoost).toVar() : null
          const underTerm2: N = atlasLook ? under2.mul(0.2).mul(ambientBoost).toVar() : null
          const invEnd = float(1).div(end.max(1)).toVar()
          // Steps longer than the cloud's finest detail (about 30 m) soften its edge to match.
          const stepBlur = clamp(step.sub(30).mul(1 / 400), 0, 0.2).toVar()
          // The horizon's haze lies under the deck: none of it is in the way from above.
          const underDeck = float(1).toVar()
          If(origin.y.greaterThan(base), () => {
            If(origin.y.lessThan(base.add(thickness)), () => { underDeck.assign(invHermite(origin.y, base, invThickness)) })
              .Else(() => { underDeck.assign(0) })
          })
          const deckHazeWeight = band.mul(underDeck).toVar()
          const hasDeckHaze = (air ? deckHazeWeight.greaterThan(0.001).and(air.strength.greaterThan(0)) : deckHazeWeight.greaterThan(0.001)).toVar()
          const along = start.add(jitter.mul(step)).toVar()
          Loop(marchSteps, () => {
            If(transmission.lessThan(0.01), () => { Break() })
            const distance = along.add(select(along.greaterThan(gapStart), gap, float(0))).toVar()
            const point = origin.add(direction.mul(distance)).toVar()
            const sample = sampleDensity(point, float(0), stepBlur).toVar()
            const rho = sample.x
            If(rho.greaterThan(0.001), () => {
              const h = sample.y
              // Tops open to the zenith, bases to the horizon's glow and the ground.
              const lower = float(1).sub(h).toVar()
              // Look 2: a base under thin cloud is open to the ground's light and the horizon's;
              // under a thick body it takes less, so undersides are shaded but never flat.
              const ambient = atlasLook
                ? zenithTerm.mul(h.mul(0.75).add(0.25)).add(horizonTerm.mul(h.mul(0.3).add(0.7))).add(underTerm2.mul(lower.mul(lower)).mul(float(1).sub(rho.min(1).mul(0.3)))).toVar()
                : zenithTerm.mul(h.mul(0.7).add(0.3)).add(horizonTerm).add(underTerm.mul(lower.mul(lower)))
              const directLight = vec3(0).toVar()
              // Skip shadow-march taps and beer/powder exp() when deck light is zero (dusk handover / dark night).
              If(hasLowSun, () => {
                let depthToSun: N = null
                for (const [tapVec, share] of lightTapVecs) {
                  const tap = sampleDensity(point.add(tapVec), float(1), float(0)).x.mul(share)
                  depthToSun = depthToSun ? depthToSun.add(tap) : tap
                }
                const tau = depthToSun.mul(lightKMarch).toVar()
                if (atlasLook) {
                  // Octaves: each reaches MS_ATTENUATION (a half) times as deep as the one before,
                  // so exp(-tau/2) and exp(-tau/4) are square roots of the first.
                  const e0 = float(1).toVar(), e1 = float(1).toVar(), e2 = float(1).toVar()
                  If(tau.greaterThan(0.0001), () => {
                    const e = exp(tau.negate()).toVar()
                    const half = (MS_ATTENUATION === 0.5 ? sqrt(e) : exp(tau.mul(-MS_ATTENUATION))).toVar()
                    e0.assign(e); e1.assign(half)
                    e2.assign(MS_ATTENUATION === 0.5 ? sqrt(half) : exp(tau.mul(-MS_ATTENUATION * MS_ATTENUATION)))
                  })
                  // Light that has scattered often: the later octaves and the even floor. The
                  // powder term darkens it on thin sunward edges, as in look 1.
                  const many = lowSunOctave1.mul(e1).add(lowSunOctave2.mul(e2)).add(lowSunFloor.mul(max(e0, e2.mul(DEEP_SHARE)))).toVar()
                  If(hasPowder, () => {
                    const sugar = float(1).sub(exp(tau.add(rho.mul(0.5)).mul(-2)))
                    many.mulAssign(float(1).add(sugar.mul(1.7).sub(1).mul(powderShare)))
                  })
                  // Under a thick body the base is shaded: less of the scattered light and of the sky's.
                  const shaded = lower.mul(float(1).sub(e1)).toVar()
                  many.mulAssign(float(1).sub(shaded.mul(BASE_SHADE)))
                  ambient.mulAssign(float(1).sub(shaded.mul(BASE_SHADE * 0.6)))
                  // And what the lit body above sends down into its own base.
                  directLight.assign(lowSunSingle.mul(e0).add(many).add(bleed.mul(lower).mul(float(1).sub(e2))))
                } else {
                  // Look 1, as it was.
                  const expNegTau = float(1).toVar()
                  const beer = float(Math.max(1, DEEP_SHARE)).toVar()
                  // Sunlit cloud tops/edges with zero shadow depth skip exp() and 2x sqrt().
                  If(tau.greaterThan(0.0001), () => {
                    const e = exp(tau.negate()).toVar()
                    expNegTau.assign(e)
                    // DEEP_REACH = 0.25 -> exp(-0.25 * tau) === sqrt(sqrt(exp(-tau))) (saves 1 exp per lit step).
                    const deepExp = DEEP_REACH === 0.25 ? sqrt(sqrt(e)) : exp(tau.mul(-DEEP_REACH))
                    beer.assign(max(e, deepExp.mul(DEEP_SHARE)))
                  })
                  const energy = beer.toVar()
                  If(hasPowder, () => {
                    const sugar = float(1).sub(exp(tau.add(rho.mul(0.5)).mul(-2)))
                    energy.assign(beer.mul(float(1).add(sugar.mul(1.7).sub(1).mul(powderShare))))
                  })
                  directLight.assign(lowSunForward.mul(expNegTau).add(lowSunDiffuse.mul(energy)))
                }
              })
              const illumination = ambient.add(directLight).mul(albedo).toVar()
              const alpha = float(1).sub(exp(rho.mul(negStepK))).toVar()
              const shaded = illumination.toVar()
              if (air) {
                If(hasDeckHaze, () => {
                  const haze = skyHazeAmount(column, distance.mul(invEnd)).mul(deckHazeWeight)
                  shaded.assign(mix(illumination, hazeColour, haze))
                })
              }
              radiance.addAssign(shaded.mul(alpha).mul(transmission))
              transmission.mulAssign(float(1).sub(alpha))
            })
            along.addAssign(step)
          })
        })

        // Layers beyond the deck, where any light still gets through it.
        if (!options.skipHighLayers) If(transmission.greaterThan(0.02), () => { drawHigh(false) })
        // The deck and both shells now form one column. Scale their premultiplied
        // light and opacity together so thin clouds still transmit the aurora.
        if (options.skipHighLayers) {
          // The full-resolution shell pass still needs the original deck transmission.
          out.assign(vec4(radiance, float(1).sub(transmission)))
        } else {
          const opacity = float(1).sub(transmission).toVar()
          If(night.greaterThan(0.001), () => {
            const deepGain = nightColumnGain<N>(transmission, x => x.add(1), (a, b) => a.mul(b))
            const gain = mix(float(1), deepGain, night).toVar()
            out.assign(vec4(radiance.mul(gain), opacity.mul(gain).min(1)))
          }).Else(() => {
            out.assign(vec4(radiance, opacity))
          })
        }
      })
    })
    return out
  })
  if (inlineDeck) return volume()
  const target = rtt(volume()).setResolutionScale(options.scale)
  target.renderTarget!.texture.name = 'Cloud radiance and opacity'
  return target
}
