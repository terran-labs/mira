import { CatmullRomCurve3, type Vector3 } from 'three/webgpu'
import { type Tissue, v, voice, type Floor, type Surface } from './tidalShapes'
import { bank, basin, springMouth, type Section } from './tidalTravertine'

const { sin, cos, PI, max, min } = Math

/** Depth of the secondary Crystal Lounge spring runnel hugging the low sculpted back-right
 * travertine terraces before feeding into the tidal water. Monotonically descending and capped
 * strictly low so it never lifts into a wall or obstructs the DJ booth. */
export function springCourse(ground: Floor, sea: number) {
  const path = [
    [9.8, -11.6, 1.34],
    [8.2, -9.8, 1.10],
    [6.4, -8.2, 0.86],
    [4.4, -6.8, 0.62],
    [2.2, -5.6, 0.42],
    [0.2, -3.4, 0.24],
    [-1.4, 0.4, 0.11],
    [-2.2, 4.4, sea],
  ]
  const cap = (h: number, gx: number, gz: number) => min(sea + 1.55, max(sea + h, min(sea + 1.45, ground(gx, gz) + 0.065)))
  const points = path.map(([x, z, height], i) => v(x, i === path.length - 1 ? sea : cap(height, x, z), z))
  for (let i = points.length - 2; i >= 0; i--) {
    points[i].y = max(points[i].y, points[i + 1].y + 0.035)
  }
  return points
}

/** Primary braided outflow stream from the Waterfall Grotto plunge pool (-10.6, -8.0)
 * winding gracefully down stepped travertine ledges into the incoming ocean channel. */
export function waterfallStreamCourse(ground: Floor, sea: number) {
  const raw: readonly [number, number, number][] = [
    [-10.4, -7.8, sea + 0.68],
    [-9.2, -5.0, sea + 0.52],
    [-8.4, -1.8, sea + 0.38],
    [-7.6, 1.4, sea + 0.24],
    [-5.8, 4.6, sea + 0.14],
    [-3.4, 7.6, sea + 0.06],
    [-1.4, 9.8, sea],
  ]
  const pts = raw.map(([x, z, h], i) => v(x, i === raw.length - 1 ? sea : max(h, ground(x, z) + 0.075), z))
  for (let i = pts.length - 2; i >= 0; i--) pts[i].y = max(pts[i].y, pts[i + 1].y + 0.032)
  return pts
}

/** One skin per reach. Smooth welded ribs carry normals cleanly through every bend. */
function sheet(glass: Tissue, rows: Section[], sea: number, falling: boolean) {
  glass.rings(2 * glass.sample(7, 4), rows.length, (j, a) => {
    const { p, across, width } = rows[j]
    const q = p.clone().addScaledVector(across, -width * cos(a))
    const depth = falling ? 0.048 : 0.095
    const ripple = 0.009 * sin(q.z * 4 + q.x * 13) + 0.007 * cos(q.x * 8 - q.y * 9)
    q.y = max(sea + 0.012, q.y + depth * (sin(a) - 1) + ripple)
    const edge = cos(a) ** 4
    const tint = falling ? 0x9cf7ff : 0x2ec7cb
    const alpha = falling ? min(1, j * 0.45) : min(1, j * 0.5, (rows.length - 1 - j) * 0.34)
    glass.vertex(q, tint, (falling ? 0.32 : 0.20) + 0.18 * edge + 0.06 * sin(q.z * 2.7 + q.x * 5), voice.water, 0, (falling ? 0.78 : 0.72) * alpha)
  })
}

/** Broken curls of aerated water spreading away from the foot of a cascade. */
function foam(glass: Tissue, p: Vector3, sea: number, scale = 1) {
  const n = glass.sample(6, 4)
  for (let k = 0; k < glass.sample(6, 3); k++) {
    const path = []
    const a = k * 2.4 + p.z, r = (0.14 + 0.085 * k) * scale
    for (let j = 0; j <= n; j++) {
      const u = j / n, angle = a + u * (1.7 + 0.65 * cos(k))
      path.push(v(p.x + 1.22 * r * cos(angle), max(sea + 0.075, p.y + 0.025 + 0.028 * sin(5 * u + k)), p.z + 0.85 * r * sin(angle)))
    }
    glass.stem(path, (0.036 - 0.002 * k) * scale, 0x8ef0e8, 0xf2fffc, 0.98, voice.water, 0.052, 0.88)
  }
}

/** Broad plunging waterfall veil with side spray ribbons and splash foam (#1690 Wave 2). */
function* waterfall(glass: Tissue, start: Vector3, end: Vector3, lip: number, sea: number, baseWidth = 0.38) {
  const across = v(end.z - start.z, 0, start.x - end.x)
  const distance = max(0.25, across.length())
  across.normalize()
  const rows: Section[] = []
  const n = glass.sample(16, 10)
  const at = (u: number) => {
    const q = start.clone().lerp(end, u)
    const t = max(0, (distance * u - lip) / max(0.01, distance - lip))
    q.y = max(sea + 0.04, start.y + (end.y - start.y - 0.06) * t * t)
    return q
  }
  for (let j = 0; j <= n; j++) {
    const u = j / n
    const swell = 1 + 0.22 * u - 0.14 * sin(u * PI) + 0.07 * sin(u * 9 + start.z)
    rows.push({ p: at(u), across, width: baseWidth * swell })
  }
  sheet(glass, rows, sea, true)
  yield
  const jets = glass.sample(baseWidth > 0.7 ? 5 : 3, 2)
  for (let k = 0; k < jets; k++) {
    const path = []
    const fringe = k < 2
    const offset = fringe ? (k ? 0.90 : -0.92) : 0.62 * sin(k * 3.7)
    for (let j = 0; j <= n; j++) {
      const u = j / n
      const { p, width } = rows[j]
      const q = p.clone().addScaledVector(across, width * offset + 0.022 * sin(k + u * 8))
      q.y = max(sea + 0.055, p.y + (fringe ? 0.028 : 0.015) * sin(PI * u))
      path.push(q)
    }
    glass.stem(path, fringe ? 0.036 : 0.018, 0x86f0ee, 0xf0fffc, 0.88, voice.water, 0.024, 0.82, 0.52)
  }
  foam(glass, end, sea, baseWidth > 0.7 ? 1.85 : 1)
  yield
}

/** Billowing soft waterfall mist cloud hovering above the plunge pool (all vertices >= sea). */
function waterfallMist(glass: Tissue, centre: Vector3, sea: number) {
  const n = glass.sample(18, 10)
  for (let k = 0; k < 4; k++) {
    const r = 1.65 + k * 0.62
    const baseY = max(sea + 0.16, centre.y + 0.08 + k * 0.18)
    glass.rings(n, 4, (j, a) => {
      const wobble = 0.28 * sin(3 * a + k * 1.7) + 0.14 * cos(5 * a - k)
      const rad = r + wobble + j * 0.24
      const y = baseY + j * (0.48 + 0.14 * sin(2 * a + k))
      const edge = sin((j / 3) * PI)
      glass.vertex(
        v(centre.x + rad * cos(a), max(sea + 0.14, y), centre.z + rad * sin(a)),
        k % 2 ? 0x7ef5ff : 0xc6fff8,
        0.92,
        voice.mist,
        0.24,
        edge * (0.34 - k * 0.05),
      )
    })
  }
}

/** Sculpted wet basalt splash ledge jutting out beneath the tall waterfall veil. */
function splashShelf(out: Tissue, centre: Vector3, radius: number, sea: number) {
  const sides = out.sample(22, 12)
  const rows = 5
  out.rings(sides, rows, (j, a) => {
    const u = j / (rows - 1)
    const r = radius * [0.35, 0.85, 1.0, 0.74, 0.04][j] * (1 + 0.14 * sin(3 * a + centre.y) + 0.07 * cos(5 * a))
    const dy = [-0.55, -0.26, -0.02, 0.12, 0.16][j] + 0.04 * sin(4 * a)
    const tint = j >= 3 ? 0x4b7454 : j === 2 ? 0x6f7c6b : 0x2e3b38
    out.vertex(
      v(centre.x + r * cos(a), max(sea + 0.08, centre.y + dy), centre.z + r * sin(a)),
      tint,
      j >= 2 ? 0.18 : 0.07,
      voice.moss,
    )
  })
}

function* runnel(out: Tissue, glass: Tissue, ground: Floor, sea: number, path: Vector3[], widthScale = 1) {
  const curve = new CatmullRomCurve3(path)
  const n = out.sample(48, 24)
  const rows: Section[] = []
  for (let j = 0; j <= n; j++) {
    const u = j / n, f = u * (path.length - 1), i = min(path.length - 2, Math.floor(f)), t = f - i
    const p = curve.getPoint(u)
    p.y = path[i].y + (path[i + 1].y - path[i].y) * t * t * (3 - 2 * t)
    const axis = curve.getTangent(u)
    const across = v(axis.z, 0, -axis.x).normalize()
    const width = (0.58 + 0.11 * sin(p.z * 1.4) + 0.045 * cos(3.0 * p.z) + 0.18 * max(0, p.z - 6)) * widthScale
    rows.push({ p, across, width: width * min(1, 0.56 + j * 0.24) })
  }
  sheet(glass, rows, sea, false)
  yield
  for (const side of [-1, 1]) {
    bank(out, ground, rows, side, sea)
    yield
  }
  for (let k = 0; k < glass.sample(10, 4); k++) {
    const start = Math.floor(((k * 0.618) % 1) * (n - 9))
    const thread = []
    for (let j = start; j <= start + glass.sample(7, 5); j++) {
      const { p, across, width } = rows[j]
      const d = 0.61 * sin(k * 9) + 0.15 * sin(2 * p.z + k)
      const q = p.clone().addScaledVector(across, d * width)
      q.y = max(sea + 0.035, p.y + 0.015 - 0.046 * d * d)
      thread.push(q)
    }
    glass.stem(thread, 0.011 + 0.004 * cos(4 * k), 0x55deda, 0xb8fff4, 0.72, voice.water, 0.025, 0.70)
  }
  yield
}

/** Sculpted mossy dark basalt cliff buttress rising smoothly behind the 7 m interior waterfall
 * so the upper fissure, mid splash ledges, and plunging curtains sit embedded in solid organic rock. */
function waterfallCliffBackdrop(out: Tissue, spoutPos: Vector3, spoutNormal: Vector3, sea: number) {
  const across = v(spoutNormal.z, 0, -spoutNormal.x).normalize()
  const back = spoutNormal.clone().setY(0).normalize()
  const base = v(spoutPos.x, sea - 0.65, spoutPos.z).addScaledVector(back, -1.55)
  const totalH = spoutPos.y - (sea - 0.65) + 1.15
  const sides = out.sample(24, 14)
  const rows = out.sample(16, 10)
  out.rings(sides, rows, (j, a) => {
    const u = j / (rows - 1)
    const taper = 1.0 - 0.34 * u * u
    const ledge = 0.24 * sin(u * PI * 4.0) ** 2
    const rx = (2.65 * taper + ledge) * (1 + 0.13 * sin(3 * a + u * 4) + 0.07 * cos(5 * a))
    const rz = (1.85 * taper + ledge * 0.8) * (1 + 0.12 * cos(3 * a - u * 3))
    const p = base.clone()
      .addScaledVector(across, rx * cos(a))
      .addScaledVector(back, rz * sin(a))
    p.y = base.y + u * totalH + 0.12 * sin(4 * a + u * 5)
    const wet = sin(a) > 0.2 && Math.abs(cos(a)) < 0.65
    const moss = !wet && u > 0.28 && sin(3 * a + u * 6) > 0.35
    const tint = moss ? 0x3f6b43 : wet ? 0x26383a : j % 3 === 0 ? 0x4c4c45 : 0x343b38
    out.vertex(p, tint, wet ? 0.18 : moss ? 0.16 : 0.09, voice.moss)
  })
}

/** Dramatic multi-tiered interior waterfall in the Waterfall Grotto Alcove (-11.4, -8.6),
 * plunging down over wet basalt shelves into a glowing plunge pool and braided ocean stream. */
function* heroWaterfall(out: Tissue, glass: Tissue, ground: Floor, sea: number, hit?: Surface) {
  const plunge = v(-10.6, max(sea + 0.68, ground(-10.6, -8.0) + 0.08), -8.0)
  // Upper cliff spout (anchor to real rock hit when available, otherwise high in the Waterfall Grotto).
  const spoutPos = hit && hit.point.y > sea + 3.8
    ? hit.point.clone()
    : v(-13.6, sea + 6.95, -12.2)
  const spoutNormal = hit && hit.point.y > sea + 3.8
    ? hit.normal.clone()
    : v(0.55, -0.05, 0.83).normalize()
  waterfallCliffBackdrop(out, spoutPos, spoutNormal, sea)
  springMouth(out, { point: spoutPos, normal: spoutNormal })
  yield

  // Mid-height sculpted wet splash ledge splitting the 6.5 m plunge into dramatic terraced curtains.
  const midLedge = spoutPos.clone().lerp(plunge, 0.48)
  midLedge.y = max(sea + 2.9, spoutPos.y * 0.52 + plunge.y * 0.48)
  splashShelf(out, midLedge, 1.85, sea)
  const lowerLedge = spoutPos.clone().lerp(plunge, 0.76)
  lowerLedge.y = max(sea + 1.55, plunge.y + 0.95)
  lowerLedge.x -= 0.75
  splashShelf(out, lowerLedge, 1.35, sea)
  yield

  // Main upper plunging curtain (broad 1.25 m half-width = 2.5 m wide luminous sheet!).
  const topStart = spoutPos.clone().addScaledVector(spoutNormal, -0.18)
  yield* waterfall(glass, topStart, midLedge.clone().add(v(0, 0.14, 0)), 0.35, sea, 1.05)
  // Primary lower plunge directly into the glowing plunge pool.
  yield* waterfall(glass, midLedge.clone().add(v(0.28, 0.06, 0.25)), plunge.clone().add(v(0.2, 0, 0.15)), 0.45, sea, 1.22)
  // Secondary side cascade spilling over the lower splash shelf for rich organic motion.
  yield* waterfall(glass, midLedge.clone().add(v(-0.55, 0.04, 0.15)), lowerLedge.clone().add(v(0, 0.08, 0)), 0.25, sea, 0.62)
  yield* waterfall(glass, lowerLedge.clone().add(v(0.1, 0.06, 0.35)), plunge.clone().add(v(-0.9, 0, -0.2)), 0.3, sea, 0.68)

  // Glowing turquoise plunge pool travertine basin & soft rising waterfall mist plumes.
  const outAxis = v(0.42, 0, 0.91).normalize()
  yield* basin(out, glass, ground, plunge, outAxis, 1, 2.35)
  waterfallMist(glass, plunge, sea)
  yield

  // Braided outflow stream winding down stepped pools into the incoming ocean channel.
  const streamPts = waterfallStreamCourse(ground, sea)
  yield* basin(out, glass, ground, streamPts[1], v(0.32, 0, 0.95).normalize(), 0, 1.42)
  yield* waterfall(glass, streamPts[1].clone().add(v(0.2, 0, 0.85)), streamPts[2].clone().add(v(0, 0, -0.2)), 0.35, sea, 0.62)
  yield* runnel(out, glass, ground, sea, streamPts.slice(1), 1.38)
}

export function* spring(
  out: Tissue,
  glass: Tissue,
  ground: Floor,
  sea: number,
  source?: Surface,
  waterfallHit?: Surface,
) {
  // 1. Hero multi-tiered interior waterfall + glowing plunge pool + braided outflow stream (#1690 Wave 2).
  yield* heroWaterfall(out, glass, ground, sea, waterfallHit)

  // 2. Secondary back-right travertine spring & terraced cascades feeding from the Crystal Lounge wall.
  const path = springCourse(ground, sea)
  const head = path[0]
  if (source && source.point.y > head.y && source.point.z < head.z) {
    springMouth(out, source)
    const start = source.point.clone().addScaledVector(source.normal, -0.23)
    yield* waterfall(glass, start, head, 0, sea, 0.42)
  } else {
    for (let k = 0; k < glass.sample(5, 3); k++) {
      const jet = [v(head.x, max(sea + 0.1, ground(head.x, head.z) - 0.05), head.z)]
      for (let j = 0; j <= 6; j++) {
        const u = j / 6
        jet.push(v(head.x + 0.31 * u * cos(2.4 * k), head.y + (0.68 + 0.2 * sin(k)) * u * (1 - u), head.z + 0.31 * u * sin(2.4 * k)))
      }
      glass.stem(jet, 0.058, 0x379d98, 0xc1fff0, 0.61, voice.water, 0.023, 0.78, 0.42)
    }
    foam(glass, head, sea)
    yield
  }
  const tail = path.slice(3)
  for (let i = 0; i < 3; i++) {
    const p = path[i], next = path[i + 1]
    const axis = next.clone().sub(p).setY(0).normalize()
    const reach = [1.02, 1.32, 1.44][i]
    yield* basin(out, glass, ground, p, axis, i, reach)
    const start = p.clone().addScaledVector(axis, reach * 0.68)
    const end = next.clone().addScaledVector(axis, i === 2 ? -1.25 : -0.17)
    if (i === 2) tail.unshift(end.clone().addScaledVector(axis, -0.35))
    yield* waterfall(glass, start, end, reach * 0.32, sea, 0.42)
  }
  yield* runnel(out, glass, ground, sea, tail, 1.05)

  // Luminous underwater current ribbons meandering along the real incoming ocean channel
  // (stayed strictly on the sea-channel side x in [-5, +1.2], beneath sea level on solid mesh).
  const n = out.sample(32, 17)
  const count = out.sample(5, 3)
  for (let k = 0; k < count; k++) {
    const thread = []
    for (let j = 0; j <= n; j++) {
      const z = 8 + (j * 26) / n
      const x = -2.2 + (k / (count - 1) - 0.5) * 4.2 + sin(0.58 * z + k * 0.5) * 0.85 + 0.14 * sin(z * 2.4 - k)
      thread.push(v(x, sea - 0.08 - 0.046 * cos(k * 7 + z), z))
    }
    out.stem(thread, 0.018 + 0.012 * (1 + cos(k * 4)), 0x3ce0c8, 0x4ef8f5, 0.86, voice.water, 0, 1, 0.51)
    yield
  }
}
