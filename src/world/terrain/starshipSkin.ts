import { hash2 } from './noise'
import { add, dot, frameFor, lerp3, mixc, mul, rgb, sub, type Ring, type SolidBuilder, type V3 } from './reefShapes'

const ALLOY = rgb(0x84929b)
const CERAMIC = rgb(0xafbabb)
const SILT = rgb(0x626a66)
const SCORCH = rgb(0x38302e)
const INNER = rgb(0x414b50)
const OXIDE = rgb(0xa65937)
const CYAN = rgb(0x4ef2ff)
const AMBER = rgb(0xffb84d)
const TAU = 2 * Math.PI

interface Station {
  ring: Ring
  section: number
  inner: boolean
  seam: boolean
  tear: number
  rim: boolean
}

function between(a: Ring, b: Ring, t: number): Ring {
  return { ...a, o: lerp3(a.o, b.o, t), u: lerp3(a.u, b.u, t), v: lerp3(a.v, b.v, t), r: a.r + (b.r - a.r) * t }
}

/** Skin stations stay on the original radial envelope. Seams end along selected arcs, and the fracture steps inward. */
export function starshipHull(
  b: SolidBuilder, base: readonly Ring[], axis: V3, bow: boolean, salt: number, near: boolean,
): void {
  const seg = near ? 32 : 16
  const last = base.length - 1
  const stations: Station[] = []
  const put = (ring: Ring, section: number, inner = false, seam = false, tear = 0, rim = false): void => {
    stations.push({ ring, section, inner, seam, tear, rim })
  }
  put(base[0], 0)
  for (let i = 1; i <= last; i++) {
    const a = base[i - 1], end = base[i]
    const joint = near && i < last && i % 2 === 0
    if (joint) {
      put(between(a, end, 0.966), i - 0.034)
      put(between(a, end, 0.984), i - 0.016, false, true)
    }
    if (i === last) {
      // Spread the displacement over the whole last span. At the sheared side of
      // the rim the bevel is too short to absorb a step in the axial displacement.
      put(between(a, end, 0.87), i - 0.13, false, false, 0.87)
      if (near) put(between(a, end, 0.975), i - 0.025, false, false, 0.975)
    }
    put(i === last ? { ...end, r: end.r - 0.08 } : end, i, false, false, i === last ? 1 : 0, i === last)
  }
  const outerLip = stations.length - 1
  put({ ...base[last], r: base[last].r - 0.70 }, last, true, false, 1, true)
  const innerLip = stations.length - 1
  if (near) {
    // Shearing shortens one side of the opening. Give the inner return enough
    // axial run for its normals to blend into the tunnel wall at any shear angle.
    const shoulder = 0.9
    const bevel = between(base[last - 1], base[last], shoulder)
    put({ ...bevel, r: bevel.r - 0.8 }, last - 1 + shoulder, true, false, shoulder)
  }
  for (let i = last - 1; i >= (bow ? last - 2 : 0); i--) {
    const g = base[i]
    // Recessed ribs sit just inside the inner skin. Keep the drive-through bay open.
    if (near && i !== 0 && i < last - 1) {
      const a = between(g, base[i + 1], 0.12)
      const v = between(g, base[i + 1], 0.08)
      put({ ...a, r: a.r - 0.8 }, i + 0.12, true)
      put({ ...v, r: v.r - 0.89 }, i + 0.08, true, true)
    }
    put({ ...g, r: g.r - 0.8 }, i, true)
  }

  const phase = (salt >>> 0) / 4294967296 * TAU
  const jointMask = (a: number, i: number): number =>
    Math.max(0, Math.min(1, 2.2 * Math.cos(2 * a + (i % 3) * 1.4 + phase) + 0.35))

  b.loft(stations.map(s => s.ring), seg, {
    loop: !bow,
    creases: bow ? [outerLip, innerLip] : [0, outerLip, innerLip, stations.length - 1],
    radial: (a, i) => {
      const s = stations[i]
      return s.seam && !s.inner ? 1 - (0.034 / s.ring.r) * jointMask(a, i) : 1
    },
    warp: (p, i) => {
      const s = stations[i]
      if (s.tear === 0) return p
      const rel = sub(p, s.ring.o)
      // u is perpendicular to the lean in v, so projection onto v recovers the local arc.
      const a = Math.atan2(dot(rel, s.ring.v) / dot(s.ring.v, s.ring.v), dot(rel, s.ring.u))
      const bites = 0.12 + 0.26 * (0.5 + 0.5 * Math.cos(3 * a + phase)) ** 3
      const teeth = near ? 0.12 * (0.5 + 0.5 * Math.cos(7 * a - phase)) : 0
      return add(p, mul(axis, -(bites + teeth) * s.tear))
    },
    paint: (i, k) => {
      const s = stations[i]
      const a = k / seg * TAU
      const grain = (hash2(Math.round(s.section * 29), Math.round(k / seg * 32) % 32, salt) >>> 0) / 4294967296
      if (s.rim) return { c: mixc(ALLOY, SCORCH, 0.26 + 0.34 * grain), gloss: 0.65 - 0.24 * grain }
      if (s.inner) {
        const crown = Math.min(k, seg - k)
        // Small fixtures between ribs illuminate the bay; the bottom and the breach stay dark.
        if (s.tear === 0 && crown === 0 && !s.seam) return { c: CYAN, glow: bow ? 0.35 : 0.62, gloss: 0.55 }
        if (!bow && s.seam && Math.abs(crown / seg - 0.15) < 0.019) return { c: AMBER, glow: 0.36 }
        return { c: mixc(INNER, ALLOY, s.seam ? 0.23 : 0.04 + 0.12 * grain), gloss: s.seam ? 0.42 : 0.2 }
      }
      const top = (1 + Math.cos(a)) * 0.5
      let c = mixc(ALLOY, CERAMIC, 0.38 + 0.38 * top)
      const deposits = 0.08 + (1 - top) * 0.22 + grain * 0.14
      c = mixc(c, SILT, deposits)
      if (!bow && s.section >= 2 && s.section <= 3 && Math.abs(Math.cos(a)) < 0.30) c = mixc(c, OXIDE, 0.60)
      if (bow && s.section >= 2 && s.section <= 3 && Math.abs(Math.cos(a) - 0.56) < 0.15) return { c: CYAN, glow: 0.38, gloss: 0.66 }
      const seam = s.seam ? jointMask(a, i) : 0
      return { c: mixc(c, SCORCH, s.tear * 0.76 + seam * 0.27), gloss: 0.61 - deposits * 0.55 - seam * 0.15 - s.tear * 0.26 }
    },
  })
}

// An even angular ellipse undersamples the rounded ends of a thin chord.
function edgeChord(cosine: number): number {
  return Math.sign(cosine) * (1 - (1 - Math.min(1, Math.abs(cosine))) ** 2.5)
}

/** Closed collars are sunk into both of the pieces they join. */
export function starshipFairing(
  b: SolidBuilder, origin: V3, axis: V3, chordAxis: V3,
  profile: readonly (readonly [offset: number, halfChord: number, halfDepth: number])[], near: boolean,
): void {
  const { w, u, v } = frameFor(axis, chordAxis)
  const rings = profile.map(([offset, r, depth], i): Ring => ({
    o: add(origin, mul(w, offset)),
    u,
    v: mul(v, depth / r),
    r,
    c: mixc(ALLOY, INNER, i === 1 ? 0.30 : 0.43),
    gloss: i === 1 ? 0.61 : 0.47,
  }))
  b.loft(rings, near ? 12 : 8, {
    warp: (p, i) => {
      const g = rings[i]
      const cosine = dot(sub(p, g.o), u) / g.r
      return add(p, mul(u, (edgeChord(cosine) - cosine) * g.r))
    },
  })
}

/** The collar is thick at its root, with thin chord edges and an uneven exposed end on the torn wing. */
export function starshipFoil(b: SolidBuilder, base: readonly Ring[], thickness: number, torn: boolean, near: boolean): void {
  const last = base.length - 1
  const rings = [base[0], between(base[0], base[1], 0.28), ...base.slice(1)]
  const axis = sub(base[last].o, base[last - 1].o)
  const end = rings.length - 1
  const foil = rings.map((g, i) => {
    const t = i / end
    const halfWidth = g.r / Math.SQRT2
    const halfDepth = thickness * (i === 1 ? 1.12 : 1 - 0.53 * t)
    return {
      ...g, r: halfWidth, v: mul(g.v, halfDepth / thickness),
      c: i < 2 ? mixc(ALLOY, INNER, 0.35) : mixc(CERAMIC, torn ? SCORCH : OXIDE, torn ? t * 0.7 : t ** 5 * 0.42),
      gloss: i < 2 ? 0.57 : 0.40,
    }
  })
  const seg = near ? 12 : 8
  b.loft(foil, seg, {
    warp: (p, i) => {
      const g = foil[i]
      const relative = sub(p, g.o)
      const cosine = dot(relative, g.u) / g.r
      const chord = edgeChord(cosine)
      const thicknessOffset = sub(relative, mul(g.u, g.r * Math.max(-1, Math.min(1, cosine))))
      const curved = add(add(g.o, mul(g.u, g.r * chord)), mul(thicknessOffset, 0.82 + chord * 0.26))
      if (!torn || i !== end) return curved
      return add(curved, mul(axis, -(0.045 + 0.10 * (0.5 + 0.5 * Math.cos(chord * 8)) ** 2)))
    },
    paint: (i, k) => {
      if (torn && i === end) return { c: mixc(SCORCH, ALLOY, k % 3 === 0 ? 0.57 : 0.18), gloss: 0.46 }
      return undefined
    },
  })
  if (torn && near) {
    const g = foil[end]
    const { u, v } = frameFor(axis, g.u)
    // Exposed stringers sit in the torn pockets and stop short of the original wing end.
    for (const chord of [-0.76, 0, 0.76]) {
      const tip = add(g.o, mul(g.u, chord * g.r))
      const root = add(tip, mul(axis, -0.22))
      b.loft([
        { u, v, o: root, r: 0.105, c: INNER, gloss: 0.42 },
        { u, v, o: add(tip, mul(axis, -0.025)), r: 0.079, c: ALLOY, gloss: 0.66 },
      ], 6)
    }
  }
}
