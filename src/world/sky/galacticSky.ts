import type { Node } from 'three/webgpu'
import { Fn, If, abs, clamp, dot, exp, float, floor, fract, max, min, mix, sin, smoothstep, time, vec3, vec4 } from 'three/tsl'

/** Direction and pixel footprint in the rotating celestial frame. Gain includes sky visibility. */
export interface GalacticSkyInputs {
  skyDir: Node<'vec3'>
  pixelAngle: Node<'float'>
  starSize: Node<'float'>
  radius: Node<'float'>
  twinkle: Node<'float'>
  clarity: Node<'float'>
  gain: Node<'float'>
  orbitalStars: Node<'float'>
  milkyWay: Node<'float'>
  boost: Node<'float'>
  exposure: Node<'float'>
}

type RGB = readonly [number, number, number]
type N = Node<'float'>
type V = Node<'vec3'>
const TILT = 55 * Math.PI / 180
const NORMAL: RGB = [0, Math.cos(TILT), Math.sin(TILT)]
const BAND_LIMIT = .35
const COOL: RGB = [.14, .22, .44], WARM: RGB = [.55, .38, .23], ROSE: RGB = [.36, .13, .23]
const AMBER: RGB = [1, .57, .32], BLUE: RGB = [.52, .70, 1], GOLD: RGB = [1, .88, .68], WHITE: RGB = [.89, .94, 1]
const LUMA: RGB = [.2126, .7152, .0722]
const CELLS = [135, 260, 460] as const
type Tier = 0 | 1 | 2
const RADIUS = [1.16, .72, .43] as const
// A centre moves at most .08 cells on any axis. Clip its whole filter to this cell.
const MAX_RADIUS = .415
const HERO_CUTOFF = 3
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
const lerp = (a: number, b: number, f: number) => a + (b - a) * f
const fraction = (x: number) => x - Math.floor(x)

// Eight lattice values with smooth trilinear interpolation. Hash four XY corners at once.
function lattice4(n: Node<'vec4'>) {
  const p = fract(n.mul(.1031)).toVar()
  const q = p.mul(p.add(33.33)).toVar()
  return fract(q.mul(q.add(q)))
}
function noise3(p: V): N {
  const i = floor(p).toVar(), f = fract(p).toVar()
  const u = f.mul(f).mul(vec3(3).sub(f.mul(2))).toVar()
  const key = vec4(0, 1, 57, 58).add(dot(i, vec3(1, 57, 113))).toVar()
  const z = mix(lattice4(key), lattice4(key.add(113)), u.z).toVar()
  return mix(mix(z.x, z.y, u.x), mix(z.z, z.w, u.x), u.y)
}

function noiseCpu(x: number, y: number, z: number): number {
  const key = Math.floor(x) + 57 * Math.floor(y) + 113 * Math.floor(z)
  const u = smooth(0, 1, fraction(x)), v = smooth(0, 1, fraction(y)), w = smooth(0, 1, fraction(z))
  const hash = (n: number) => {
    const p = fraction(n * .1031), q = p * (p + 33.33)
    return fraction(q * (q + q))
  }
  const plane = (k: number) => lerp(lerp(hash(k), hash(k + 1), u), lerp(hash(k + 57), hash(k + 58), u), v)
  return lerp(plane(key), plane(key + 113), w)
}

/** CPU reference for sampling dust structure on unit sky directions, without a longitude seam. */
export function galacticBandSample([x, y, z]: RGB) {
  const lat = y * NORMAL[1] + z * NORMAL[2], width = Math.abs(lat)
  const halo = .35 * Math.exp(-4.5 * lat * lat)
  const envelope = Math.exp(-30 * lat * lat) * (1 - smooth(.28, BAND_LIMIT, width))
  if (!envelope) return { envelope, halo, bandMask: 0, rift: 0, bulge: 0, cloud: 0 }
  const n = (scale: number, phase: number) => noiseCpu(x * scale + phase, y * scale - phase, z * scale + 2 * phase)
  const warp = n(3, 7), mid = n(8, 13), grain = n(21, 23)
  const cloud = .52 * warp + .32 * mid + .16 * grain
  const lane = lat + (warp - .5) * .19 + (mid - .5) * .075
  const rift = (1 - smooth(.009, .060, Math.abs(lane))) * (.55 + .45 * grain)
  const bulge = smooth(.38, 1, x) * Math.exp(-32 * lat * lat)
  return { envelope, halo, bandMask: Math.min(1, envelope * (.3 + cloud) * (1 - .78 * rift)), rift, bulge, cloud }
}

/** Exposed diffuse RGB at full sky visibility, before line-of-sight extinction. */
export function galacticBandRGB(direction: RGB, clarity: number, intensity: number): RGB {
  const { bandMask, halo, bulge, cloud } = galacticBandSample(direction)
  const rgb = (i: number) => {
    const colour = lerp(COOL[i], WARM[i], bulge) + ROSE[i] * smooth(.52, .78, cloud) * .38
    return intensity * (COOL[i] * halo * lerp(.10, .26, clarity)
      + colour * bandMask * (.38 + cloud) * lerp(.17, .85, smooth(.15, 1, clarity)))
  }
  return [rgb(0), rgb(1), rgb(2)]
}

/** Peak luminance before filtering in exposed linear units, at full visibility. */
export function heroPeak(magnitude: number, clarity: number, boost: number) {
  const m3 = magnitude ** 3
  return lerp(.10 + .54 * m3 + 1.90 * smooth(.9, .98, magnitude), (.12 + 1.3 * m3 + 2.9 * smooth(.9, .98, magnitude)) * boost / 2.2, clarity)
}

/** Radial reference in star-cell units. Filtering broadens the core and conserves its energy. */
export function heroProfile(distance: number, radius: number, pixelAngle: number, size: number, exposedPeak: number, clarity: number, magnitude: number) {
  const intrinsic = radius * RADIUS[0] * (1 + .55 * (1 - clarity) * smooth(.90, .98, magnitude))
  const wanted = Math.max(intrinsic, pixelAngle * CELLS[0] * size * .5)
  const width = Math.min(wanted, MAX_RADIUS)
  const core = 1 - smooth(0, width, distance)
  const halo = (1 - smooth(0, Math.min(MAX_RADIUS, width * 1.55), distance)) ** 2
  return (intrinsic / wanted) ** 2 * (core + .045 * smooth(.65, 1, clarity) * smooth(HERO_CUTOFF, 4.2, exposedPeak) * halo * (1 - core))
}

/** The single-cell hero sample, for reporting brightness across a camera footprint.
 * Magnitude is independent of the distance from the projected disc centre. */
export function sampleHero(direction: RGB, radius: number, pixelAngle: number, size: number,
  clarity: number, boost: number, gain: number, exposure: number) {
  const sp = direction.map(c => c * CELLS[0])
  const p = sp.map((c, i) => fraction(Math.floor(c) * [.1031, .1030, .0973][i]))
  const d = p[0] * (p[1] + 33.33) + p[1] * (p[0] + 33.33) + p[2] * (p[2] + 33.33)
  const [x, y, z] = p.map(n => n + d)
  const h = [fraction((x + y) * z), fraction((x + x) * y), fraction((y + x) * x)]
  if (h[0] <= .96) return 0
  const distance = Math.hypot(...sp.map((n, i) => fraction(n) - .5 - (h[i] - .5) * .16))
  const peak = heroPeak(h[1], clarity, boost)
  return gain * peak * heroProfile(distance, radius, pixelAngle, size, peak * gain, clarity, h[1]) / Math.max(.001, exposure)
}

// Separate hash components drive occupancy, magnitude and spectral type.
function starHash(cell: V): V {
  const p = fract(cell.mul(vec3(.1031, .1030, .0973))).toVar()
  const q = p.add(dot(p, p.yxz.add(33.33))).toVar()
  return fract(q.xxy.add(q.yxx).mul(q.zyx))
}
function layer(tier: Tier, i: GalacticSkyInputs, mask: N, clarity: N): V {
  const sp = i.skyDir.mul(CELLS[tier]).toVar(), h = starHash(floor(sp)).toVar()
  const light = vec3(0).toVar()
  const chance = tier === 0 ? float(.04) : tier === 1 ? mask.mul(.15).add(.07) : mask.mul(.29)
  If(h.x.greaterThan(float(1).sub(chance)), () => {
    const offset = fract(sp).sub(.5).sub(h.sub(.5).mul(.16)).toVar()
    const dist2 = dot(offset, offset).toVar()
    // Keep the brightest atmospheric pinpoints resolved at normal desktop render scale.
    const baseRadius = i.radius.mul(RADIUS[tier])
    const intrinsic = (tier === 0
      ? baseRadius.mul(float(1).add(float(1).sub(clarity).mul(.55).mul(smoothstep(.90, .98, h.y))))
      : baseRadius).toVar()
    const wanted = max(intrinsic, i.pixelAngle.mul(CELLS[tier] * .5).mul(i.starSize)).toVar()
    const width = min(wanted, MAX_RADIUS).toVar()
    const outer = tier === 0 ? min(MAX_RADIUS, width.mul(1.55)).toVar() : width
    If(dist2.lessThan(outer.mul(outer)), () => {
      const d = dist2.sqrt().toVar(), core = float(1).sub(smoothstep(0, width, d)).toVar()
      const mag = h.y, mag3 = mag.mul(mag).mul(mag)
      const peak = tier === 0
        ? mix(mag3.mul(.54).add(.10).add(smoothstep(.9, .98, mag).mul(1.90)), mag3.mul(1.3).add(.12).add(smoothstep(.9, .98, mag).mul(2.9)).mul(i.boost).div(2.2), clarity).toVar()
        : tier === 1 ? mix(.32, 1.2, clarity).mul(mag3.mul(.8).add(.2)) : float(.46).mul(mask)
      const profile = float(core).toVar()
      if (tier === 0) {
        const halo = float(1).sub(smoothstep(0, outer, d)).toVar()
        profile.addAssign(halo.mul(halo).mul(float(1).sub(core)).mul(.045).mul(smoothstep(.65, 1, clarity)).mul(smoothstep(HERO_CUTOFF, 4.2, peak.mul(i.gain))))
      }
      const warm = mix(vec3(...AMBER), vec3(...GOLD), smoothstep(0, .36, h.z))
      const pale = mix(warm, vec3(...WHITE), smoothstep(.36, .72, h.z))
      const colour = mix(pale, vec3(...BLUE), smoothstep(.72, 1, h.z)).toVar()
      const spectral = mix(vec3(1), colour.div(dot(colour, vec3(...LUMA))), mix(.40, 1, clarity))
      const twinkle = float(1).sub(i.twinkle.mul(sin(time.mul(h.z.mul(1.4).add(.6)).add(h.y.mul(6.2832))).mul(.5).add(.5)))
      const spread = intrinsic.div(wanted).toVar()
      // The ordinary main field survives at zero band strength. Fade the extra plane population.
      const population = tier === 1 ? mix(min(i.milkyWay, 1), 1, h.x.greaterThan(.93).toFloat()) : float(1)
      light.assign(spectral.mul(population).mul(peak).mul(profile).mul(spread.mul(spread)).mul(twinkle))
    })
  })
  return light
}

/** Scene-linear emission. The caller supplies the daytime/occlusion guard and atmospheric extinction. */
export function galacticSkyNode(i: GalacticSkyInputs): V {
  return Fn(() => {
    const light = vec3(0).toVar(), mask = float(0).toVar()
    const clarity = clamp(i.clarity, 0, 1).toVar()
    If(i.milkyWay.greaterThan(0), () => {
      const lat = dot(i.skyDir, vec3(...NORMAL)).toVar(), width = abs(lat).toVar()
      const lat2 = lat.mul(lat).toVar()
      const halo = exp(lat2.mul(-4.5)).mul(.35)
      light.addAssign(vec3(...COOL).mul(halo).mul(mix(.10, .26, clarity)).mul(i.milkyWay))
      If(width.lessThan(BAND_LIMIT), () => {
        const octave = (scale: number, phase: number) => noise3(i.skyDir.mul(scale).add(vec3(phase, -phase, 2 * phase))).toVar()
        const warp = octave(3, 7), mid = octave(8, 13), grain = octave(21, 23)
        const cloud = warp.mul(.52).add(mid.mul(.32)).add(grain.mul(.16)).toVar()
        const lane = lat.add(warp.sub(.5).mul(.19)).add(mid.sub(.5).mul(.075))
        const rift = float(1).sub(smoothstep(.009, .06, abs(lane))).mul(grain.mul(.45).add(.55)).toVar()
        const envelope = exp(lat2.mul(-30)).mul(float(1).sub(smoothstep(.28, BAND_LIMIT, width)))
        mask.assign(envelope.mul(cloud.add(.3)).mul(float(1).sub(rift.mul(.78))).clamp(0,1))
        const bulge = smoothstep(.38, 1, i.skyDir.x).mul(exp(lat.mul(lat).mul(-32))).toVar()
        const colour = mix(vec3(...COOL), vec3(...WARM), bulge).add(vec3(...ROSE).mul(smoothstep(.52,.78,cloud)).mul(.38))
        light.addAssign(colour.mul(mask).mul(cloud.add(.38)).mul(mix(.17, .85, smoothstep(.15, 1, clarity))).mul(i.milkyWay))
        If(mask.greaterThan(.05).and(clarity.greaterThan(.2)), () => {
          light.addAssign(layer(2, i, mask, clarity).mul(smoothstep(.2,.45,clarity)).mul(i.milkyWay))
        })
      })
    })
    If(i.orbitalStars.greaterThan(.5), () => {
      light.addAssign(layer(0, i, mask, clarity))
      light.addAssign(layer(1, i, mask, clarity))
    })
    return light.mul(i.gain).div(max(.001, i.exposure))
  })()
}
