/** Procedural cloud density integrated through a layer in the rendered world's space.
 * With post.cloudLook on, cloudStrata.ts draws the volume instead (strata and sunlit scattering).
 * A curved world uses a spherical shell around the camera's tangent anchor; flat worlds
 * use a horizontal slab. Scene depth clips the march, including when flying inside it.
 * This adds cloud self-shadowing, not cloud shadows on terrain. No textures are downloaded.
 */
import { Vector2, Vector3, type Node } from 'three/webgpu'
import {
  Fn, If, Loop, Break, abs, acos, clamp, dot, exp, float, floor, fract, getViewPosition,
  interleavedGradientNoise, inverseSqrt, length, max, min, mix, renderGroup, rtt,
  screenCoordinate, select, smoothstep, sqrt, time, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { curveFactor } from '../../world/curve'
import { SKY_HAZE_TOP, hazeDirectionalColour, hazeTinted, skyHazeAmount, skyHazeDepth } from '../../world/weather/haze'
import { nightAmount } from '../../world/sky/skyMath'
import { nightClouds } from '../../world/weather/params'
import { drawnSunHeight, placeLight, terminatorOn } from '../../world/sky/terminatorNodes'
import type { CloudInputs } from '../../world/Environment'
import type { SunSource } from './PostChain'
import { postCloudBase, postCloudDepth, postClouds, postCloudUpsample } from './params'
import { marchSetting } from './cloudHandover'
import { cloudDepthUV, cloudVolumeStrata, type CloudSharedView } from './cloudStrata'
import { cloudDeckRayLimit, cloudLimbVisibility, cloudOrbitBlend, cloudPlanetRayLimitNode } from './cloudOrbit'
import { cloudCompositeHdr } from './sunGlare'
import { fastPeriodicNoise3 } from '../../core/shaderF16'

type N = any
export const CLOUD_STEPS = 24

const hermite = (x: N, e0: N | number, invSpan: number): Node<'float'> => {
  if (typeof e0 === 'number' && invSpan > 0) return smoothstep(e0, e0 + 1 / invSpan, x)
  const shifted = e0 === 0 ? x : x.sub(e0)
  return smoothstep(0, 1, invSpan === 1 ? shifted : shifted.mul(invSpan))
}
const invHermite = (x: N, e1: number, invSpan: number): Node<'float'> =>
  float(1).sub(smoothstep(e1 - 1 / invSpan, e1, x))

// Pair the four positive cubic B-spline weights on each axis. Hardware bilinear
// interpolation then covers the whole 4 by 4 footprint in four cloud reads.
function smoothSkyCloud(volume: N, cell: N, f: N, invSize: N): N {
  const one = vec2(1).sub(f).toVar()
  const left = one.mul(one).mul(one).mul(1 / 6).toVar()
  const right = f.mul(f).mul(f).mul(1 / 6).toVar()
  const low = left.add(f.mul(3).sub(6).mul(f).mul(f).add(4).mul(1 / 6)).toVar()
  const high = vec2(1).sub(low).toVar()
  const lo = cell.add(0.5).sub(left.div(low)).mul(invSize).toVar()
  const hi = cell.add(1.5).add(right.div(high)).mul(invSize).toVar()
  const row = (y: N) => mix(volume.sample(vec2(lo.x, y)).level(0), volume.sample(vec2(hi.x, y)).level(0), high.x)
  return mix(row(lo.y), row(hi.y), high.y)
}

/**
 * Depth-aware bilateral upsample of the sub-resolution cloud volume (premultiplied rgba).
 * `rounded` draws cloud over open sky with the cubic above whatever post.cloudUpsample says: the solid clouds of
 * post.cloudShape have an edge hard enough for the straight lines of a bilinear upscale to show as small stair steps (#859).
 */
export function sampleCompositeCloud(
  volume: N,
  depth: N,
  projInv: N,
  visibility: N = float(1),
  centerDepth?: N,
  sharedView?: CloudSharedView,
  reduced = false,
  rounded = false,
): N {
  const smoothing = reduced ? uniform(0).onRenderUpdate(() => marchSetting(postCloudUpsample)) : null
  const build = () => {
    const p = uv()
    // Hardware bilinear sample of the premultiplied non-negative cloud target: because bilinear
    // weights are strictly positive on the exact same 2x2 texels, a near-zero sample guarantees
    // all contributing texels are empty (~75-85% of screen: all foreground terrain/vehicles and
    // clear sky), skipping 5 depth reads, 5 getViewPosition mat4 multiplies, and 4 volume reads.
    const quick = volume.sample(p).level(float(0)).toVar()
    const out = vec4(0).toVar()
    If(quick.a.greaterThan(0.0005).or(max(quick.r, max(quick.g, quick.b)).greaterThan(0.0005)), () => {
      sharedView?.ensureDepth?.()
      const rawDepth = (at: N) => sharedView?.sampleDepth ? sharedView.sampleDepth(at) : depth.sample(at).level(float(0)).r
      const size = vec2(volume.size()).toVar()
      const invSize = vec2(1).div(size).toVar()
      const pixel = p.mul(size).sub(0.5).toVar(), cell = floor(pixel).toVar(), fraction = pixel.sub(cell).toVar()
      const d0 = (centerDepth ?? rawDepth(p)).toVar()
      const readDepth = (at: N) => rawDepth(cloudDepthUV(at, size, depth, smoothing))
      const u0 = cell.x.add(0.5).mul(invSize.x).toVar(), u1 = u0.add(invSize.x).toVar()
      const v0 = cell.y.add(0.5).mul(invSize.y).toVar(), v1 = v0.add(invSize.y).toVar()
      const tap00 = vec2(u0, v0), tap10 = vec2(u1, v0), tap01 = vec2(u0, v1), tap11 = vec2(u1, v1)
      const d00 = readDepth(tap00).toVar()
      const d10 = readDepth(tap10).toVar()
      const d01 = readDepth(tap01).toVar()
      const d11 = readDepth(tap11).toVar()
      // Interior cloud pixels entirely over open sky have identical depth across all 5 samples:
      // all bilateral compatibility weights are 1, so the hardware bilinear sample is exact.
      const sky0 = d0.greaterThanEqual(0.99995).toVar()
      const allSky = sky0.and(min(min(d00, d10), min(d01, d11)).greaterThanEqual(0.99995))
      If(allSky, () => {
        out.assign(quick.mul(visibility))
        const smooth = (): void => {
          // The inner four passed above. Check the outer ring as well, since
          // even one land tap would darken a cloud along the skyline (#509).
          const sky = float(1).toVar()
          Loop(4, ({ i }) => {
            const t = float(i).sub(1).toVar()
            const at = (x: N, y: N) => readDepth(cell.add(0.5).add(vec2(x, y)).mul(invSize))
            sky.assign(min(sky, min(at(t, -1), at(t, 2))))
            If(i.equal(1).or(i.equal(2)), () => {
              sky.assign(min(sky, min(at(-1, t), at(2, t))))
            })
          })
          If(sky.greaterThanEqual(0.99995), () => {
            const cubic = smoothSkyCloud(volume, cell, fraction, invSize)
            out.assign((rounded ? cubic : mix(quick, cubic, smoothing!)).mul(visibility))
          })
        }
        if (rounded) smooth()
        else if (smoothing) If(smoothing.greaterThan(0), smooth)
      }).Else(() => {
        let invDistance: N
        let distance: N
        if (sharedView) {
          sharedView.ensureView()
          distance = max(sharedView.dist, 1).toVar()
          invDistance = min(sharedView.invDist, 1).toVar()
        } else {
          const v0Pos = getViewPosition(p, d0, projInv).toVar()
          const v0Sq = max(dot(v0Pos, v0Pos), 1).toVar()
          invDistance = inverseSqrt(v0Sq).toVar()
          distance = v0Sq.mul(invDistance).toVar()
        }
        const fx1 = float(1).sub(fraction.x).toVar(), fy1 = float(1).sub(fraction.y).toVar()
        const sum = vec4(0).toVar(), weights = float(0).toVar()
        // Evaluate all 4 bilateral taps through one Loop body instead of unrolling 4 full copies
        // of getViewPosition + length + smoothstep into the full-res RenderPipeline fragment shader.
        Loop(4, ({ i }) => {
          const i0 = i.equal(0)
          const i1 = i.equal(1)
          const i2 = i.equal(2)
          const tap = select(i0, tap00, select(i1, tap10, select(i2, tap01, tap11))).toVar()
          const td = select(i0, d00, select(i1, d10, select(i2, d01, d11))).toVar()
          const wx = select(i0.or(i2), fx1, fraction.x)
          const wy = select(i0.or(i1), fy1, fraction.y)
          const compatible = float(0).toVar()
          const tapSky = td.greaterThanEqual(0.99995).toVar()
          // Never blend open-sky cloud taps onto foreground terrain pixels or vice versa (#509).
          If(sky0.and(tapSky), () => {
            compatible.assign(1)
          }).ElseIf(sky0.not().and(tapSky.not()), () => {
            const tapDistance = getViewPosition(tap, td, projInv).length()
            const relDiff = abs(tapDistance.sub(distance)).mul(invDistance).toVar()
            // Smooth terrain-to-terrain bilateral window (0.05..0.18) preserves grazing slopes while
            // rejecting sharp ridge-vs-ridge discontinuities (#509).
            If(relDiff.lessThan(0.18), () => {
              If(relDiff.greaterThan(0.05), () => { compatible.assign(invHermite(relDiff, 0.18, 1 / 0.13)) })
                .Else(() => { compatible.assign(1) })
            })
          })
          If(compatible.greaterThan(0), () => {
            const weight = wx.mul(wy).mul(compatible).toVar()
            sum.addAssign(volume.sample(tap).level(float(0)).mul(weight)); weights.addAssign(weight)
          })
        })
        // The volume is premultiplied: fade its colour and opacity together so submersion
        // cannot leave a bright cloud painted over the water fog. Guard zero-weight edge notches
        // on sky silhouette pixels while keeping zero bleed on foreground terrain (#509).
        If(weights.greaterThan(1e-4), () => {
          out.assign(sum.mul(float(1).div(weights)).mul(visibility))
        }).ElseIf(sky0, () => {
          out.assign(quick.mul(visibility))
        })
      })
    })
    return out
  }
  return sharedView ? build() : Fn(build)()
}

/** Reconstruct the sub-resolution layer into a render target (for passes that sample multi-tap neighbours). */
export function compositeClouds(surface: N, volume: N, depth: N, projInv: N, visibility: N = float(1)): N {
  return rtt(Fn(() => {
    const cloud = sampleCompositeCloud(volume, depth, projInv, visibility).toVar()
    return vec4(cloudCompositeHdr(surface.sample(uv()).rgb, cloud), 1)
  })(), null, null, { depthBuffer: false })
}

export function cloudVolume(
  depth: N,
  camera: { projInv: N; camWorld: N; camPos: N },
  source: SunSource & { clouds: CloudInputs },
  options: { scale?: number; steps?: number; look?: number; lightTaps?: number; skipHighLayers?: boolean; temporalJitter?: boolean; reduced?: boolean; adaptive?: boolean; shape?: number; softEdge?: boolean; airFloor?: boolean; skySun?: boolean; groundLight?: boolean } = {},
  surfaceView?: N,
): N {
  const marchSteps = Math.max(8, Math.min(32, Math.round(options.steps ?? CLOUD_STEPS)))
  const resScale = Math.max(0.25, Math.min(0.5, options.scale ?? 0.5))
  // The strata preview (post.cloudLook, issue 327) is its own graph; below is the layer as shipped.
  // Look 2 (issue 384) is the same graph with its low deck from baked noise and the weather map.
  if (options.look) return cloudVolumeStrata(depth, camera, source, { ...options, scale: resScale, steps: marchSteps, lightTaps: options.lightTaps ?? 3 }, undefined, undefined, surfaceView)
  const marchStepsU = uniform(marchSteps, 'int').setGroup(renderGroup)
  const invMarchStepsU = uniform(1 / marchSteps).setGroup(renderGroup)
  // Fit whole lattice cells to the wrapping tile. At scale .0002 a cell is about 120 m;
  // each octave repeats at the tile boundary, including while wind moves the field.
  const INV_CLOUD_CELL = 1 / 0.024
  const state = {
    id: -1 as number | undefined, cover: 0, density: 0, base: 0, thickness: 1, invThickness: 1,
    threshold: 0.85, cells: 1, invCells: 1, frequency: 1, speed: 0, invR: 0, radius: 1e6, night: 0,
  }
  const refresh = (frame?: { renderId?: number }): typeof state => {
    const id = frame?.renderId
    if (id !== undefined && id === state.id) return state
    state.id = id
    const c = source.clouds
    state.cover = c.coverage
    state.density = c.density * c.atmosphere * marchSetting(postClouds)
    state.base = postCloudBase.value * (0.5 + c.elevation)
    state.thickness = postCloudDepth.value
    state.invThickness = 1 / Math.max(1e-6, state.thickness)
    state.threshold = 0.85 - c.coverage * 0.65
    const nCells = Math.max(1, Math.round(c.worldSize * c.scale * INV_CLOUD_CELL))
    state.cells = nCells
    state.invCells = 1 / nCells
    state.frequency = nCells / Math.max(1, c.worldSize)
    state.speed = c.speed
    const cf = curveFactor()
    state.invR = cf
    state.radius = 1 / Math.max(cf, 1e-6)
    state.night = nightClouds.value > 0 ? nightAmount(source.sunDirection?.y ?? 1) * nightClouds.value : 0
    return state
  }
  const live = (read: (s: typeof state) => number) => uniform(0).setGroup(renderGroup).onRenderUpdate((frame: { renderId?: number }) => read(refresh(frame)))
  const cover = live(s => s.cover)
  const density = live(s => s.density)
  // Existing elevation is dimensionless: 0..1 maps to half..one-and-a-half base height.
  const base = live(s => s.base)
  const thickness = live(s => s.thickness)
  const invThickness = live(s => s.invThickness)
  const threshold = live(s => s.threshold)
  const cells = live(s => s.cells)
  const invCells = live(s => s.invCells)
  const frequency = live(s => s.frequency)
  const speed = live(s => s.speed)
  const invR = live(s => s.invR)
  const drift = uniform(new Vector2()).setGroup(renderGroup).onRenderUpdate((_frame, self) => {
    self.value.set(source.clouds.offset.x * 1000, source.clouds.offset.y * 1000)
  })
  const towardLight = uniform(new Vector3()).setGroup(renderGroup).onRenderUpdate((_frame, self) => {
    self.value.copy(source.lightDirection ?? source.sunDirection)
  })
  const sunlight = uniform(new Vector3()).setGroup(renderGroup).onRenderUpdate((_frame, self) => {
    const c = source.sunColor; self.value.set(c?.r ?? 0, c?.g ?? 0, c?.b ?? 0)
  })
  const ambient = uniform(new Vector3()).setGroup(renderGroup).onRenderUpdate((_frame, self) => {
    const c = source.horizonColor; self.value.set(c?.r ?? 0, c?.g ?? 0, c?.b ?? 0)
  })
  const night = live(s => s.night)
  const nightGlow = live(() => nightClouds.value)
  const radius = live(s => s.radius)
  const centre: N = vec3(camera.camPos.x, radius.negate(), camera.camPos.z)

  // Pre-wrapped lattice corner hash: factor per-axis fract() and XY sums across all 8 corners.
  const cornerHash = (cXY: N, sXY: N, py: N, px19: N, pz: N, pz19: N) => {
    const d = cXY.add(py.mul(pz19)).add(pz.mul(px19)).toVar()
    return fract(sXY.add(d.mul(2)).mul(pz.add(d)))
  }
  const noiseFp32 = Fn(([point, period, invPeriod]: [N, N, N]) => {
    const cell = floor(vec3(point)).toVar(), f = fract(vec3(point)).toVar()
    const t = f.mul(f).mul(float(3).sub(f.mul(2))).toVar()
    const xz0: N = cell.xz.sub(floor(cell.xz.mul(invPeriod)).mul(period)).toVar()
    const xz1Next: N = xz0.add(1).toVar()
    const xz1: N = select(xz1Next.greaterThanEqual(period), vec2(0, 0), xz1Next).toVar()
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
  }, { point: 'vec3', period: 'float', invPeriod: 'float', return: 'float' })
  const noise = (point: N, period: N, invPeriod: N) =>
    fastPeriodicNoise3(point, vec2(period, period), vec2(invPeriod, invPeriod), (p) => noiseFp32(p, period, invPeriod))

  const evolve = time.mul(speed).mul(300)
  const cells2 = cells.mul(2), invCells2 = invCells.mul(0.5)
  const cells4 = cells.mul(4), invCells4 = invCells.mul(0.25)

  const sampleDensity = Fn(([point, coarse]: N[]) => {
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
    const h = altitude.sub(base).mul(invThickness).toVar()
    const result = float(0).toVar()
    If(h.greaterThan(0).and(h.lessThan(1)).and(threshold.lessThan(select(coarse.greaterThan(0.5), float(0.75), float(1.0)))), () => {
      // Defer spherical arc-length acos + sqrt until the sample is inside the cloud layer.
      const horizontal = point.xz.toVar()
      If(invR.greaterThan(0), () => {
        const angle = acos(clamp(radial.y.mul(invDist), -1, 1))
        horizontal.assign(camera.camPos.xz.add(radial.xz.mul(inverseSqrt(xz2.max(1e-8))).mul(angle).mul(radius)))
      })
      const p = vec3(horizontal.x.mul(frequency).add(drift.x), h.mul(1.2), horizontal.y.mul(frequency).add(drift.y)).toVar()
      const oct1 = noise(p, cells, invCells).mul(0.5).toVar()
      const layerAt = () => {
        // Rise [0, 0.15] and fall [0.65, 1.0] never overlap: skip both Hermites across the middle 50% of cloud height.
        const l = float(1).toVar()
        If(h.lessThan(0.15), () => { l.assign(hermite(h, 0, 1 / 0.15)) })
          .ElseIf(h.greaterThan(0.65), () => { l.assign(invHermite(h, 1, 1 / 0.35)) })
        return l
      }
      If(coarse.greaterThan(0.5), () => {
        // Light-march shadow taps only need low-frequency base density (3x fewer hashes);
        // defer vertical envelope smoothsteps until the coarse field clears the threshold.
        const approx = oct1.add(0.25).toVar()
        If(approx.greaterThan(threshold), () => {
          const layer = layerAt()
          const da = approx.sub(threshold).toVar()
          const ah = float(1).toVar()
          If(da.lessThan(0.08), () => { ah.assign(hermite(da, 0, 12.5)) })
          result.assign(ah.mul(layer).mul(density))
        })
      }).Else(() => {
        // Exact early-out: octaves 2 + 3 sum to at most 0.5, so empty air skips both octaves.
        If(oct1.add(0.5).greaterThan(threshold), () => {
          const ev = evolve.toVar()
          const oct12 = oct1.add(noise(p.mul(2).add(vec3(11.1, ev, 4.7)), cells2, invCells2).mul(0.3)).toVar()
          // Exact early-out: octave 3 contributes at most 0.2.
          If(oct12.add(0.2).greaterThan(threshold), () => {
            const field = oct12.add(noise(p.mul(4).add(vec3(ev, 7.3, 19.1)), cells4, invCells4).mul(0.2)).toVar()
            If(field.greaterThan(threshold), () => {
              const layer = layerAt()
              // Sparse coverage must survive integration along a long, grazing ray: a low
              // threshold can fill most of the sky even when each individual sample is sparse.
              const df = field.sub(threshold).toVar()
              const fh = float(1).toVar()
              If(df.lessThan(0.08), () => { fh.assign(hermite(df, 0, 12.5)) })
              result.assign(fh.mul(layer).mul(density))
            })
          })
        })
      })
    })
    return result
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

  const volume = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    If(cover.greaterThan(0.001).and(density.greaterThan(0.001)), () => {
      const p = uv()
      const view = surfaceView ?? getViewPosition(p, depth.sample(p).level(float(0)).r, camera.projInv).toVar()
      const viewLenSq = dot(view, view).max(1e-10).toVar()
      const invViewLen = inverseSqrt(viewLenSq).toVar()
      const viewLen = viewLenSq.mul(invViewLen)
      // camera.camWorld is an orthonormal rigid transform, so rotating a unit vector preserves unit length.
      const direction = camera.camWorld.mul(vec4(view.mul(invViewLen), 0)).xyz.toVar()
      const origin = camera.camPos
      const deckTop = base.add(thickness).toVar()
      const orbitBlend = cloudOrbitBlend(origin.y, deckTop, invR).toVar()
      const stop = cloudDeckRayLimit(viewLen, origin.y, deckTop, invR).toVar()
      const deckVisibility = float(1).toVar()
      const start = float(0).toVar(), end = float(0).toVar()
      If(invR.greaterThan(0), () => {
        const relY = origin.y.add(radius).toVar()
        const relSq = relY.mul(relY).toVar()
        const b = relY.mul(direction.y).toVar()
        const outer = sphereHitsFrom(b, relSq, radius.add(deckTop)).toVar()
        const s0 = max(0, outer.x).toVar(), e0 = min(stop, outer.y).toVar()
        start.assign(s0); end.assign(e0)
        // Starting below the layer: skip the empty distance to its inner boundary.
        If(origin.y.lessThan(base), () => {
          start.assign(max(s0, sphereHitsFrom(b, relSq, radius.add(base)).y))
        })
        // Clouds on the far side must not shine through the opaque planet body (only downward rays can hit it).
        If(direction.y.lessThan(0), () => {
          end.assign(cloudPlanetRayLimitNode(e0, origin.y, b, radius))
          If(orbitBlend.greaterThan(0), () => {
            deckVisibility.assign(cloudLimbVisibility(orbitBlend, relY.mul(invR), length(direction.xz)))
          })
        })
      }).Else(() => {
        If(abs(direction.y).greaterThan(1e-5), () => {
          const invDirY = float(1).div(direction.y).toVar()
          const a = base.sub(origin.y).mul(invDirY).toVar()
          const b = base.add(thickness).sub(origin.y).mul(invDirY).toVar()
          start.assign(max(0, min(a, b))); end.assign(min(stop, max(a, b)))
        }).Else(() => {
          If(origin.y.greaterThanEqual(base).and(origin.y.lessThanEqual(base.add(thickness))), () => { end.assign(stop) })
        })
      })
      const transmission = float(1).toVar(), radiance = vec3(0).toVar()
      If(end.greaterThan(start).and(deckVisibility.greaterThan(0)), () => {
        const step = end.sub(start).mul(invMarchStepsU).toVar()
        // Static spatial jitter avoids moving grain while temporal history is unavailable.
        const jitter = interleavedGradientNoise(screenCoordinate)
        // The light of the place the ray enters the layer (sky.orbitalTerminator): the sun's height
        // over it, not over the camera. Off, the camera's light as it was.
        const sunHere = float(0).toVar()
        If(terminatorOn, () => { sunHere.assign(drawnSunHeight(origin.add(direction.mul(start)).sub(centre).normalize())) })
        const here = placeLight(sunHere, sunlight, towardLight)
        const lightHere = here.sunlight.toVar(), towardHere = here.toward.toVar()
        const gDen = float(1.3025).sub(dot(direction, towardHere).mul(1.1)).max(0.05)
        const invSqrtG = inverseSqrt(gDen).toVar()
        const phase = float(0.6975).mul(invSqrtG).mul(invSqrtG).mul(invSqrtG).min(8)
        const air = source.clouds.haze
        const band = float(0).toVar()
        If(direction.y.lessThan(SKY_HAZE_TOP), () => {
          If(direction.y.greaterThan(SKY_HAZE_TOP * 0.35), () => {
            band.assign(invHermite(direction.y, SKY_HAZE_TOP, 1 / (SKY_HAZE_TOP * 0.65)))
          }).Else(() => {
            band.assign(1)
          })
        })
        const hasHaze = (air ? band.greaterThan(0.001).and(air.strength.greaterThan(0)) : band.greaterThan(0.001)).toVar()
        // Skip horizon haze colour, optical depth, and per-step exp() across the upper sky dome and airless worlds.
        const hazeColour = vec3(ambient).toVar()
        const column = float(0).toVar()
        if (air) {
          If(hasHaze, () => {
            hazeColour.assign(hazeTinted(hazeDirectionalColour(direction, air), air.tint, air.tintAmount, air.tintNorm))
            column.assign(skyHazeDepth(direction, air).mul(air.strength))
          })
        }
        const lightStep = thickness.mul(0.25).toVar()
        const lightVec = towardHere.mul(lightStep).toVar()
        const lightOff0 = lightVec.mul(0.5).toVar()
        const lightOff1 = lightVec.mul(1.5).toVar()
        const lightOff2 = lightVec.mul(2.5).toVar()
        const negLightK = lightStep.mul(-0.025).toVar()
        const negStepK = step.mul(-0.025).toVar()
        const nightBlend = select(terminatorOn, here.night.mul(nightGlow), night).min(1.5).toVar()
        const ambWeight = mix(float(0.08), float(0.75), nightBlend)
        const phaseWeight = mix(float(0.04), float(0.11), nightBlend)
        const baseWeight = mix(float(0.03), float(0.06), nightBlend)
        const directScale = phase.mul(phaseWeight).add(baseWeight)
        const sunDirect = lightHere.mul(directScale).toVar()
        const ambTerm = ambient.mul(ambWeight).mul(here.ambient).toVar()
        const hasSun = max(lightHere.r, max(lightHere.g, lightHere.b)).greaterThan(0.001).toVar()
        const invEnd = air ? float(1).div(end.max(1)).toVar() : null
        const stepVec = direction.mul(step).toVar()
        const distance = start.add(jitter.mul(step)).toVar()
        const tFrac = air && invEnd ? distance.mul(invEnd).toVar() : null
        const tStep = air && invEnd ? step.mul(invEnd).toVar() : null
        const point = origin.add(direction.mul(distance)).toVar()
        Loop(marchStepsU, () => {
          If(transmission.lessThan(0.01), () => { Break() })
          const rho = sampleDensity(point, float(0)).toVar()
          If(rho.greaterThan(0.001), () => {
            const illumination = ambTerm.toVar()
            // Skip all 3 light-march density samples (24 3D hashes) when sunlight is dark (night).
            If(hasSun, () => {
              const opticalDepth = sampleDensity(point.add(lightOff0), float(1))
                .add(sampleDensity(point.add(lightOff1), float(1)))
                .add(sampleDensity(point.add(lightOff2), float(1))).toVar()
              const lit = float(1).toVar()
              If(opticalDepth.greaterThan(0.0001), () => {
                lit.assign(exp(opticalDepth.mul(negLightK)))
              })
              illumination.addAssign(sunDirect.mul(lit))
            })
            const alpha = float(1).sub(exp(rho.mul(negStepK))).toVar()
            const shaded = illumination.toVar()
            if (air && tFrac) {
              If(hasHaze.and(column.greaterThan(1e-6)), () => {
                const haze = skyHazeAmount(column, tFrac).mul(band)
                shaded.assign(mix(illumination, hazeColour, haze))
              })
            }
            radiance.addAssign(shaded.mul(alpha).mul(transmission))
            transmission.mulAssign(float(1).sub(alpha))
          })
          if (tFrac && tStep) tFrac.addAssign(tStep)
          point.addAssign(stepVec)
        })
        If(transmission.lessThan(0.025), () => {
          transmission.mulAssign(smoothstep(0.009, 0.025, transmission))
        })
      })
      out.assign(vec4(radiance, float(1).sub(transmission)).mul(deckVisibility))
    })
    return out
  })
  if (surfaceView) return volume()
  const target = rtt(volume(), null, null, { depthBuffer: false }).setResolutionScale(resScale)
  target.renderTarget!.texture.name = 'Cloud radiance and opacity'
  return target
}

/**
 * Pass through the reconstructed 3D volumetric cloud deck directly (#800).
 * Zero-thickness 2D mid/cirrus spherical shells are retired in the volumetric path so clouds
 * remain true 3D raymarched volumes at every altitude without extra full-res shell shaders.
 */
export function compositeHighLayers(
  deck: N,
  _depth: N,
  _camera: { projInv: N; camWorld: N; camPos: N },
  _source: SunSource & { clouds: CloudInputs },
  _sharedView?: CloudSharedView,
): N {
  return deck
}
