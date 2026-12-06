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
 * No textures are downloaded. Everything adjustable is on the registry (params.ts).
 */
import { Vector2, Vector3 } from 'three/webgpu'
import {
  Fn, If, Loop, Break, abs, acos, clamp, dot, exp, float, floor, fract, getViewPosition,
  inverseSqrt, max, min, mix, renderGroup, rtt,
  screenCoordinate, select, sin, smoothstep, sqrt, time, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { curveFactor } from '../../world/curve'
import { SKY_HAZE_TOP, hazeDirectionalColour, hazeTinted, skyHazeAmount, skyHazeDepth } from '../../world/weather/haze'
import { nightAmount } from '../../world/sky/skyMath'
import { drawnSunHeight, placeLight, terminatorOn } from '../../world/sky/terminatorNodes'
import { nightClouds } from '../../world/weather/params'
import type { CloudInputs } from '../../world/Environment'
import type { SunSource } from './PostChain'
import {
  DEEP_REACH, DEEP_SHARE, PHASE_BACK, PHASE_BACK_SHARE, PHASE_CAP, PHASE_FORWARD, PHASE_SILVER, SILVER_CAP, SUN_LIFT,
  deckThickness, layerLightShares, layerSunlight, strataAltitudes, strataFor,
} from './cloudLook'
import {
  postCloudBase, postCloudBillow, postCloudCirrus, postCloudCirrusHeight, postCloudDepth, postCloudFill, postCloudMid,
  postCloudMidHeight, postCloudPowder, postCloudSilver, postCloudSunset, postClouds,
} from './params'

type N = any

/** Most a thin layer (mid or cirrus) hides of what is behind it: the sun shows through as a veiled disc. */
export const THIN_LAYER_CAP = 0.45

/** A folded octave averages lower than a plain one; this much is added back so coverage holds. */
const FOLD_LIFT = 0.05

/** Extinction per metre of full-density cloud: along the sight line, and toward the sun (less, so cores keep some light). */
const EXTINCTION = 0.04, SUN_EXTINCTION = 0.025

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
    const neighbours: { tap: N; cloud: N }[] = []
    let peak: N = max(centerCloud.a, max(centerCloud.r, max(centerCloud.g, centerCloud.b)))
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
      if (!x && !y) continue
      if (kernel === 'cross' && x && y) continue
      const tap = p.add(texel.mul(vec2(x, y))).toVar()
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
            weight.assign(float(1).sub(smoothstep(0.3, 0.7, abs(tapDistance.sub(distance)).mul(invDistance))))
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
  options: { scale: number; steps: number; lightTaps: number },
): N {
  const marchSteps = options.steps
  const live = (read: () => number): N => uniform(0).setGroup(renderGroup).onRenderUpdate(read)

  // Everything a frame's light and layout need, worked out once a render and read by the
  // uniforms below.
  const s = {
    id: -1 as number | undefined, strata: strataFor(2, 1), thickness: 0, invThickness: 1, base: 0, altitude: { mid: 0, cirrus: 0 },
    dir: [new Vector3(0, 1, 0), new Vector3(0, 1, 0), new Vector3(0, 1, 0)], sun: [new Vector3(), new Vector3(), new Vector3()],
    zenith: new Vector3(), horizon: new Vector3(), under: new Vector3(), albedo: new Vector3(1, 1, 1), cells: 1, invCells: 1,
    planetCover: 0, cover: 0, density: 0, threshold: 0.85, frequency: 1, invTileSize: 1, speed: 0, invR: 0, radius: 1e6,
    night: 0, drift: new Vector2(), wave3: 0, wave4: 0, lightStep: 0, lightK: 0,
    roundness: 0.3, anvil: 0, midAmount: 0, cirrusAmount: 0, lastCells: -1,
    cirrusPatch: 2, invCirrusPatch: 0.5, warpCells: 2, invWarpCells: 0.5,
    cirrusLong: 3, invCirrusLong: 1 / 3, cirrusAcross: 6, invCirrusAcross: 1 / 6,
    midPatch: 2, invMidPatch: 0.5, midAcross: 4, invMidAcross: 0.25,
    midLong: 2, invMidLong: 0.5, midLumps: 3, invMidLumps: 1 / 3,
    lensLong: 3, invLensLong: 1 / 3, lensAcross: 5, invLensAcross: 0.2,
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
    s.night = nightClouds.value > 0 ? nightAmount(source.sunDirection?.y ?? 1) * nightClouds.value : 0
    s.drift.set(clouds.offset.x * 1000, clouds.offset.y * 1000)
    const sunDirection = source.sunDirection, moonDirection = source.lightDirection ?? sunDirection
    const lamp = source.sunColor, horizon = source.horizonColor
    sunVec[0] = sunDirection.x; sunVec[1] = sunDirection.y; sunVec[2] = sunDirection.z
    for (let i = 0; i < 3; i++) {
      layerLightShares(sunDirection.y, lifts[i], shares)
      if (sky && shares.sun > 0) {
        layerSunlight(sunVec, lifts[i], sky.params, postCloudSunset.value, sky.twilight, rgb)
        const k = sky.intensity * shares.sun
        s.dir[i].copy(sunDirection); s.sun[i].set(rgb[0] * k, rgb[1] * k, rgb[2] * k)
      } else if (sky) {
        s.dir[i].copy(moonDirection); s.sun[i].set((lamp?.r ?? 0) * shares.moon, (lamp?.g ?? 0) * shares.moon, (lamp?.b ?? 0) * shares.moon)
      } else {
        // A source with no sky numbers (a fixture): its one light as it stands.
        s.dir[i].copy(moonDirection); s.sun[i].set(lamp?.r ?? 0, lamp?.g ?? 0, lamp?.b ?? 0)
      }
    }
    s.lightStep = (s.thickness * 0.25) / Math.max(Math.abs(s.dir[0].y), 0.35)
    s.lightK = s.lightStep * SUN_EXTINCTION
    s.horizon.set(horizon?.r ?? 0, horizon?.g ?? 0, horizon?.b ?? 0)
    if (sky) {
      // Tops take the zenith, and a trace of an aurora when one is out.
      s.zenith.set(sky.zenith[0] + sky.aurora[0] * 0.6, sky.zenith[1] + sky.aurora[1] * 0.6, sky.zenith[2] + sky.aurora[2] * 0.6)
      // Bases take the horizon's glow, half of it from under the sun, and the sunlit ground.
      const ground = Math.max(0, sunDirection.y) * 0.035, low = s.sun[0]
      s.under.set(
        0.5 * s.horizon.x + 0.5 * Math.min(sky.toward[0], 40) + low.x * ground,
        0.5 * s.horizon.y + 0.5 * Math.min(sky.toward[1], 40) + low.y * ground * 0.92,
        0.5 * s.horizon.z + 0.5 * Math.min(sky.toward[2], 40) + low.z * ground * 0.8,
      )
    } else { s.zenith.copy(s.horizon); s.under.copy(s.horizon) }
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
  const roundness = frameNumber(f => f.roundness)
  const anvil = frameNumber(f => f.anvil)
  // The shells thin with the planet's coverage, cirrus less than the mid layer.
  const midAmount = frameNumber(f => f.midAmount)
  const cirrusAmount = frameNumber(f => f.cirrusAmount)
  const lens = frameNumber(f => f.strata.lens)
  const midAltitude = frameNumber(f => f.altitude.mid)
  const cirrusAltitude = frameNumber(f => f.altitude.cirrus)
  const lowDir = frameVec(f => f.dir[0]), lowSun = frameVec(f => f.sun[0])
  const midDir = frameVec(f => f.dir[1]), midSun = frameVec(f => f.sun[1])
  const cirrusDir = frameVec(f => f.dir[2]), cirrusSun = frameVec(f => f.sun[2])
  const zenith = frameVec(f => f.zenith), horizon = frameVec(f => f.horizon), under = frameVec(f => f.under)
  const albedo = frameVec(f => f.albedo)
  const silver = live(() => postCloudSilver.value)
  const powder = live(() => Math.max(0, Math.min(1, postCloudPowder.value)))
  const fill = live(() => postCloudFill.value)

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
  const night = frameNumber(f => f.night)
  const nightGlow = live(() => nightClouds.value)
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
    const x0: N = cell.x.sub(floor(cell.x.mul(invPer.x)).mul(per.x)).toVar()
    const x1Next: N = x0.add(1).toVar()
    const x1: N = select(x1Next.greaterThanEqual(per.x), float(0), x1Next)
    const z0: N = cell.z.sub(floor(cell.z.mul(invPer.y)).mul(per.y)).toVar()
    const z1Next: N = z0.add(1).toVar()
    const z1: N = select(z1Next.greaterThanEqual(per.y), float(0), z1Next)
    const y0 = cell.y, y1 = cell.y.add(1)
    const px0 = fract(x0.mul(0.1031)).toVar(), px1 = fract(x1.mul(0.1031)).toVar()
    const py0 = fract(y0.mul(0.11369)).toVar(), py1 = fract(y1.mul(0.11369)).toVar()
    const pz0 = fract(z0.mul(0.13787)).toVar(), pz1 = fract(z1.mul(0.13787)).toVar()
    const px0_19 = px0.add(19.19).toVar(), px1_19 = px1.add(19.19).toVar()
    const py0_19 = py0.add(19.19).toVar(), py1_19 = py1.add(19.19).toVar()
    const pz0_19 = pz0.add(19.19).toVar(), pz1_19 = pz1.add(19.19).toVar()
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
  const sampleDensity = Fn(([point, coarse, blur]: N[]) => {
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
      const need: N = threshold.add(h.mul(h).sub(0.2).mul(roundness)).sub(smoothstep(0.55, 0.9, h).mul(anvil)).sub(blur.mul(0.5)).toVar()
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
        If(coarse.greaterThan(0.5), () => {
          // Light-march shadow taps only need low-frequency base density (3x fewer hashes);
          // defer vertical envelope smoothsteps until the coarse field clears the threshold.
          const approx = oct1.add(0.25).toVar()
          If(approx.greaterThan(need), () => {
            const envelope = smoothstep(0, 0.07, h).mul(float(1).sub(smoothstep(0.88, 1, h))).mul(density)
            result.assign(smoothstep(need, need.add(0.1), approx).mul(envelope))
          })
        }).Else(() => {
          // Exact early-out: octaves 2 + 3 and the lift sum to at most 0.6, so empty air skips both octaves.
          If(oct1.add(0.5 + FOLD_LIFT).greaterThan(need), () => {
            const ev = evolve.toVar()
            // Folded about its middle, an octave is round bulges with creases between: heaped cloud.
            const oct12 = oct1.add(billowed(noise(p.mul(2).add(vec3(11.1, ev, 4.7)), square.mul(2), invSquare.mul(0.5))).mul(0.3)).toVar()
            // Exact early-out: octave 3 and the lift contribute at most 0.3.
            If(oct12.add(0.2 + FOLD_LIFT).greaterThan(need), () => {
              const field = oct12.add(FOLD_LIFT).add(billowed(noise(p.mul(4).add(vec3(ev, 7.3, 19.1)), square.mul(4), invSquare.mul(0.25))).mul(0.2)).toVar()
              If(field.greaterThan(need), () => {
                const envelope = smoothstep(0, 0.07, h).mul(float(1).sub(smoothstep(0.88, 1, h))).mul(density)
                // Edges soften with height into wisps; tops are denser than bases.
                result.assign(smoothstep(need, need.add(h.mul(0.1).add(0.06)).add(blur.mul(1.5)), field).mul(envelope).mul(h.mul(0.6).add(0.7)))
              })
            })
          })
        })
      })
    })
    return vec2(result, h)
  })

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

  /** Distance along a sight line to the shell at `altitude`, or -1: reuses shared relSq/b and planet-clipped stop. */
  const shellHitFrom = Fn(([direction, altitude, relSq, b]: N[]) => {
    const t = float(-1).toVar()
    If(invR.greaterThan(0), () => {
      const hits = sphereHitsFrom(b, relSq, radius.add(altitude)).toVar()
      If(hits.y.greaterThanEqual(hits.x), () => {
        t.assign(select(origin.y.lessThan(altitude), hits.y, hits.x))
      })
    }).Else(() => {
      If(abs(direction.y).greaterThan(1e-5), () => { t.assign(altitude.sub(origin.y).div(direction.y)) })
    })
    return t
  })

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
        const d = smoothstep(0.5, 0.92, streak.mul(0.62).add(fibre.mul(0.38)).mul(patchScale)).toVar()
        out.assign(d.mul(d).mul(0.5).add(d.mul(0.08)))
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
        rippled.assign(smoothstep(0.58, 0.86, rows.mul(0.55).add(lumps.mul(0.45)).mul(ripScale)))
      })
      const lensShape = float(0).toVar()
      If(hasLens, () => {
        // A lens is smooth inside and soft at its rim, drawn out along x, with a trace of the rows in it.
        lensShape.assign(smoothstep(0.62, 0.8, layerNoise(g, lensLong, lensAcross, invLensLong, invLensAcross, 4.4).mul(patch.mul(0.5).add(0.75))).mul(rows.mul(0.2).add(0.8)))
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
  const shellLayer = (field: N, altitude: N, amount: N, lightDir: N, sunlight: N, driftSpeed: number) => Fn(([direction, t, seen, relSq, b, hazeColour, hazeMix, nightBlend]: N[]) => {
    const out = vec4(0).toVar()
    const point = origin.add(direction.mul(t))
    const g = tilePlace(point).add(drift.mul(invCells.mul(driftSpeed))).toVar()
    const tau = field(g).mul(amount).toVar()
    If(tau.greaterThan(0.002), () => {
      // A grazing sight line crosses more of a thin layer, and at the shell's own limb the
      // layer is edge on: it thins out there rather than ending in a hard arc.
      // Algebraic identity on the shell sphere (|point - centre| = radius + altitude):
      // dot(direction, (point - centre) / |point - centre|) = (b + t) / (radius + altitude).
      const across = select(invR.greaterThan(0), abs(b.add(t)).div(radius.add(altitude)), abs(direction.y)).toVar()
      // Seen from above, a thin layer shows over the planet and fades out beyond its
      // edge: a veil against black space reads as a grey smudge.
      const overPlanet = float(1).toVar()
      If(invR.greaterThan(0).and(origin.y.greaterThan(altitude)), () => {
        overPlanet.assign(smoothstep(0, 0.06, planetShareFrom(direction, relSq, b)))
      })
      const alpha = float(1).sub(exp(tau.div(across.max(0.3)).negate())).mul(seen).mul(smoothstep(0.04, 0.22, across)).mul(overPlanet).min(THIN_LAYER_CAP).toVar()
      // Skip Henyey-Greenstein scattering, 2x exp(), ambient, and haze mix on zero-alpha limb/space pixels.
      If(alpha.greaterThan(0.0005), () => {
        // The light of the layer's own place (sky.orbitalTerminator); off, the camera's as it was.
        const sunHere = float(0).toVar()
        If(terminatorOn, () => { sunHere.assign(drawnSunHeight(point.sub(centre).normalize())) })
        const here = placeLight(sunHere, sunlight, lightDir)
        const lightHere = here.sunlight.toVar()
        const nightHere = select(terminatorOn, here.night.mul(nightGlow).min(1.5), nightBlend).toVar()
        const direct = vec3(0).toVar()
        If(max(lightHere.r, max(lightHere.g, lightHere.b)).greaterThan(0.001), () => {
          const cos = dot(direction, here.toward).toVar()
          // Lit from behind, thick parts are dark and thin ones glow; lit from the front, thick parts are bright.
          const shade = mix(exp(tau.mul(-1.3)), float(1).sub(exp(tau.mul(-2))).mul(0.3).add(0.7), cos.mul(-0.5).add(0.5))
          direct.assign(lightHere.mul(shade).mul(directScale(cos)).mul(mix(float(1), float(2.5), nightHere)))
        })
        const ambient = zenith.mul(0.17).add(horizon.mul(0.1)).add(under.mul(0.07)).mul(fill).mul(mix(float(1), float(9), nightHere)).mul(here.ambient)
        // The horizon's haze lies under the layer: none of it is in the way from above.
        const colour: N = mix(direct.add(ambient).mul(albedo), hazeColour, hazeMix.mul(float(1).sub(smoothstep(altitude.mul(0.5), altitude, origin.y))))
        out.assign(vec4(colour.mul(alpha), alpha))
      })
    })
    return out
  })
  const midLayer = shellLayer(midField, midAltitude, midAmount, midDir, midSun, 1.25)
  const cirrusLayer = shellLayer(cirrusField, cirrusAltitude, cirrusAmount, cirrusDir, cirrusSun, 1.7)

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
      If(cover.greaterThan(0.001), () => {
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
      const midSeen = select(origin.y.lessThan(midAltitude), float(1).sub(smoothstep(midAltitude.mul(0.35), midAltitude.mul(0.65), origin.y)), smoothstep(midAltitude.add(12), midAltitude.add(80), origin.y)).toVar()
      const cirrusSeen = select(origin.y.lessThan(cirrusAltitude), float(1).sub(smoothstep(cirrusAltitude.mul(0.35), cirrusAltitude.mul(0.65), origin.y)), smoothstep(cirrusAltitude.add(12), cirrusAltitude.add(80), origin.y)).toVar()
      const tMid = float(-1).toVar()
      If(midAmount.mul(midSeen).greaterThan(0.001), () => {
        tMid.assign(shellHitFrom(direction, midAltitude, relSq, b))
      })
      const tCirrus = float(-1).toVar()
      If(cirrusAmount.mul(cirrusSeen).greaterThan(0.001), () => {
        tCirrus.assign(shellHitFrom(direction, cirrusAltitude, relSq, b))
      })
      const deckHits = end.greaterThan(start).toVar()
      const midHits = tMid.greaterThan(0).and(tMid.lessThan(stop)).toVar()
      const cirrusHits = tCirrus.greaterThan(0).and(tCirrus.lessThan(stop)).toVar()

      If(deckHits.or(midHits).or(cirrusHits), () => {
        // The horizon's haze, which every layer fades into as the sky does.
        const air = source.clouds.haze
        const band = float(1).sub(smoothstep(SKY_HAZE_TOP * 0.35, SKY_HAZE_TOP, direction.y)).toVar()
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
        const nightBlend = night.min(1.5).toVar()

        // Layers between the eye and the deck, nearest first: from above the cirrus, both shells.
        const transmission = float(1).toVar(), radiance = vec3(0).toVar()
        const behind = (layer: N) => {
          const l = layer.toVar()
          radiance.addAssign(l.rgb.mul(transmission))
          transmission.mulAssign(float(1).sub(l.a))
        }
        If(cirrusHits.and(origin.y.greaterThan(cirrusAltitude)), () => { behind(cirrusLayer(direction, tCirrus, cirrusSeen, relSq, b, hazeColour, farHaze, nightBlend)) })
        If(midHits.and(origin.y.greaterThan(midAltitude)), () => { behind(midLayer(direction, tMid, midSeen, relSq, b, hazeColour, farHaze, nightBlend)) })

        If(deckHits, () => {
          const step = end.sub(start).sub(gap).mul(1 / marchSteps).toVar()
          const jitter = marchOffset()
          // The light of the place the ray enters the deck (sky.orbitalTerminator); off, the camera's as it was.
          const sunDeck = float(0).toVar()
          If(terminatorOn, () => { sunDeck.assign(drawnSunHeight(origin.add(direction.mul(start)).sub(centre).normalize())) })
          const deck = placeLight(sunDeck, lowSun, lowDir)
          const deckSun = deck.sunlight.toVar(), deckDir = deck.toward.toVar()
          const deckNight = select(terminatorOn, deck.night.mul(nightGlow).min(1.5), nightBlend).toVar()
          const cos = dot(direction, deckDir).toVar()
          // Light scattered once keeps its direction: the forward lobe and the silver lining
          // reach the eye only through thin cloud (Beer's law alone). Light scattered many times
          // has lost its direction and comes out of deep cloud too: the backward lobe and the
          // even floor take the deep share and the powder term.
          const nightDirect = mix(float(1), float(2.5), deckNight).toVar()
          const forward = min(PHASE_CAP, hgNode(cos, PHASE_FORWARD).mul(1 - PHASE_BACK_SHARE)).mul(0.09).add(min(SILVER_CAP, hgNode(cos, PHASE_SILVER)).mul(silver).mul(0.004)).mul(nightDirect)
          const diffuse = hgNode(cos, PHASE_BACK).mul(PHASE_BACK_SHARE * 0.09).add(0.05).mul(nightDirect)
          // Toward the sun the powder term would dull the silver lining: take it looking away.
          const powderShare = powder.mul(float(1).sub(smoothstep(-0.3, 0.7, cos))).toVar()
          // A low sun's light crosses the deck at a slant: the shadow samples reach further.
          // The step is cached per frame for the camera's own light; a place far round the planet has its own slant.
          const lightStep = select(terminatorOn, thickness.mul(0.25).div(abs(deckDir.y).max(0.35)), lightStepUniform).toVar()
          const lightVec = deckDir.mul(lightStep).toVar()
          const lightTapVecs = taps.map(([at, share]) => [lightVec.mul(at).toVar(), share] as const)
          const lightK = select(terminatorOn, lightStep.mul(SUN_EXTINCTION), lightKUniform).toVar()
          const negStepK = step.mul(-EXTINCTION).toVar()
          const ambientBoost = fill.mul(mix(float(1), float(9), deckNight)).mul(deck.ambient).toVar()
          const zenithTerm = zenith.mul(0.18).mul(ambientBoost).toVar()
          const horizonTerm = horizon.mul(0.1).mul(ambientBoost).toVar()
          const underTerm = under.mul(0.14).mul(ambientBoost).toVar()
          const lowSunForward = deckSun.mul(forward).toVar()
          const lowSunDiffuse = deckSun.mul(diffuse).toVar()
          const hasPowder = powderShare.greaterThan(0.001).toVar()
          const invEnd = float(1).div(end.max(1)).toVar()
          // Steps longer than the cloud's finest detail (about 30 m) soften its edge to match.
          const stepBlur = clamp(step.sub(30).mul(1 / 400), 0, 0.2).toVar()
          // The horizon's haze lies under the deck: none of it is in the way from above.
          const underDeck = float(1).sub(smoothstep(base, base.add(thickness), origin.y))
          const deckHazeWeight = band.mul(underDeck).toVar()
          const hasDeckHaze = (air ? deckHazeWeight.greaterThan(0.001).and(air.strength.greaterThan(0)) : deckHazeWeight.greaterThan(0.001)).toVar()
          const hasLowSun = max(deckSun.r, max(deckSun.g, deckSun.b)).greaterThan(0.001).toVar()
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
              const ambient = zenithTerm.mul(h.mul(0.7).add(0.3)).add(horizonTerm).add(underTerm.mul(lower.mul(lower)))
              const directLight = vec3(0).toVar()
              // Skip shadow-march taps and beer/powder exp() when deck light is zero (dusk handover / dark night).
              If(hasLowSun, () => {
                let depthToSun: N = null
                for (const [tapVec, share] of lightTapVecs) {
                  const tap = sampleDensity(point.add(tapVec), float(1), float(0)).x.mul(share)
                  depthToSun = depthToSun ? depthToSun.add(tap) : tap
                }
                const tau = depthToSun.mul(lightK).toVar()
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
        If(transmission.greaterThan(0.02), () => {
          If(midHits.and(origin.y.lessThanEqual(midAltitude)), () => { behind(midLayer(direction, tMid, midSeen, relSq, b, hazeColour, farHaze, nightBlend)) })
          If(cirrusHits.and(origin.y.lessThanEqual(cirrusAltitude)), () => { behind(cirrusLayer(direction, tCirrus, cirrusSeen, relSq, b, hazeColour, farHaze, nightBlend)) })
        })
        out.assign(vec4(radiance, float(1).sub(transmission)))
      })
    })
    return out
  })
  const target = rtt(volume()).setResolutionScale(options.scale)
  target.renderTarget!.texture.name = 'Cloud radiance and opacity'
  return target
}
