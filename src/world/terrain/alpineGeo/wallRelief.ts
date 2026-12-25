import { hash2, pperlin, smoothstep } from '../noise'

// tan(14 degrees). The toe allowance affects the shared height field, so
// use the same literal on every engine.
const BUGGY_GRADE = 0.24932800284318068

interface WallTuning {
  hornBeds: number
  hornRibs: number
  hornFoot: number
  summit: number
  bandHeight: number
  strataWarp: number
  strataCells: number
  troughGrade: number
  troughSpur: number
  troughPitch: number
  troughLedge: number
  troughBed: number
  troughReport: number
  troughProbeX: number
  troughProbeZ: number
}

// Read the unmodified surface, even where a buttress crosses the wrap seam.
function sample(field: Float64Array, n: number, x: number, z: number) {
  const i = Math.floor(x), j = Math.floor(z)
  const l = (i % n + n) % n, r = (l + 1) % n
  const a = (j % n + n) % n, b = (a + 1) % n
  const u = x - i, v = z - j
  return (1 - v) * ((1 - u) * field[a * n + l] + u * field[a * n + r])
    + v * ((1 - u) * field[b * n + l] + u * field[b * n + r])
}

// Match the rise used by the landform reach flood on a periodic grid.
function grade2(field: Float64Array | Float32Array, k: number, span: number) {
  const x = k % span
  const dx = field[x === span - 1 ? k + 1 - span : k + 1] - field[x ? k - 1 : k - 1 + span]
  const n = span * span
  const dz = field[k + span < n ? k + span : k + span - n] - field[k >= span ? k - span : k - span + n]
  return dx * dx + dz * dz
}

// A changed sample also affects the grade of its four neighbours.
function leastGrade2(field: Float64Array, k: number, span: number, g: number) {
  const x = k % span, n = span * span
  return Math.min(g,
    grade2(field, x === span - 1 ? k + 1 - span : k + 1, span),
    grade2(field, x ? k - 1 : k - 1 + span, span),
    grade2(field, k + span < n ? k + span : k + span - n, span),
    grade2(field, k >= span ? k - span : k - span + n, span))
}

/** Find the mouths of the strongest chutes on the eroded wall. Several
 * adjacent stations can describe one mouth. Keep the deepest, and merge
 * neighbouring deposits by their upper surface, never by addition. */
function screeFans(mouths: number[], channels: Float32Array, walls: Float32Array, relief: Float64Array,
  span: number, cell: number, seed: number) {
  const n = span / 2
  const fans = new Float32Array(span * span)
  const cones: number[] = []
  const sep = 34 / cell
  const grain = Math.max(1, Math.round(span * cell / 11))
  const outlets: { p: number; score: number }[] = []
  // Choose a station part way up each chute. The strongest noise sample
  // can be right on the floor, leaving almost no drop to build a fan.
  for (const k of mouths) {
    const p = 2 * (k % n) + 2 * Math.floor(k / n) * span
    const head = Math.min(26, 6 + 0.21 * walls[k])
    const h = relief[p]
    if (h < 5 || h > head + 7 || grade2(relief, p, span) < cell * cell) continue
    outlets.push({ p, score: channels[k] / (1 + Math.abs(h - head) / 8) })
  }
  outlets.sort((a, b) => b.score - a.score)
  for (const { p } of outlets) {
    const x = p % span, z = Math.floor(p / span)
    const h = relief[p]
    if (cones.some(other => {
      const dx = Math.abs(x - other % span), dz = Math.abs(z - Math.floor(other / span))
      return Math.min(dx, span - dx) ** 2 + Math.min(dz, span - dz) ** 2 < sep * sep
    })) continue
    cones.push(p)
    // A 32 degree upper cone runs into a shallow toe (about 10 degrees).
    // Both cover half the radius. Grass follows the existing slope mask.
    const radius = h / 0.4
    const extent = Math.ceil(radius / cell)
    for (let j = -extent; j <= extent; j++) {
      const row = ((z + span + j) % span) * span
      for (let i = -extent; i <= extent; i++) {
        const d = Math.sqrt(i * i + j * j) * cell
        if (d >= radius) continue
        const t = row + (x + span + i) % span
        let y = d < radius * 0.5 ? h - 0.62 * d : 0.18 * (radius - d)
        if (d > radius * 0.42) {
          // Broken blocks at the change of slope, fading into grass.
          const blocks = pperlin((x + i) * grain / span, (z + j) * grain / span, seed + 41, grain, grain)
          y += 1.25 * blocks * smoothstep(0.42, 0.65, d / radius) * smoothstep(0, 2, y)
        }
        if (y > fans[t]) fans[t] = y
      }
    }
  }
  return fans
}

// Carry the thin edge of the fan onto gentle ground without using more
// than the spare climb on the underlying relief. Deposits only add height,
// so the larger of two allowances bounds the change between neighbours.
function toeRoom(field: Float64Array, span: number, x: number, z: number, cell: number) {
  const step = cell * BUGGY_GRADE
  const h = field[z * span + x]
  let room = 0.8 * step
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    if (!i && !j) continue
    const k = ((z + j + span) % span) * span + (x + i + span) % span
    const rise = Math.abs(h - field[k])
    const limit = i && j ? step * Math.SQRT2 : step
    if (rise <= limit) room = Math.min(room, limit - rise)
    if (!i || !j) {
      // Two central differences may change at once.
      const slope = Math.sqrt(grade2(field, k, span))
      if (slope <= 2 * step) room = Math.min(room, (2 * step - slope) * Math.SQRT1_2)
    }
  }
  return room
}

// A joint is a shared end of two straight panels. Jittering each end by
// up to 4 m gives runs of about 20 to 36 m. The even count closes the
// alternating folds at the seam. A typical fold turns through 20 degrees.
function panelOffset(t: number, count: number, seed: number) {
  const joint = (i: number) => i + 0.28 * (hash2((i + count) % count, 0, seed) / 4294967296 - 0.5)
  const k = Math.floor(t + 0.5)
  const centre = joint(k)
  const end = joint(t < centre ? k - 1 : k + 1)
  const fraction = (t - centre) / (end - centre)
  return (k & 1 ? -1 : 1) * (1 - 2 * fraction)
}

/** The 8 m stations tell us which face we are on. Move that face sideways
 * and expose its beds on the final 4 m surface, after talus has settled. */
export function troughLedges(n: number, cell: number, seed: number, T: WallTuning, bedSeed: number) {
  const trough = T.troughGrade > 0 && (T.troughLedge > 0 || T.troughSpur > 0)
  const count = trough ? n * n : 0
  const walls = new Float32Array(count)
  const shiftX = new Float32Array(count), shiftZ = new Float32Array(count)
  const channels = new Float32Array(count)
  const rim = new Float32Array(count)
  const horns = T.hornBeds > 0 ? new Float32Array(n * n) : null
  const ribs = T.hornRibs > 0 ? new Float32Array(n * n) : null
  const aprons = T.hornFoot > 0 ? new Float32Array(n * n) : null
  const mouths: number[] = []
  let fans: Float32Array | undefined
  const span = n * 2
  const size = span * cell
  const inv = 1 / span
  const periods = Math.max(1, Math.round(size / 74))
  const shoulders = Math.max(1, Math.round(size / 86))
  const gullies = Math.max(1, Math.round(size / 43))
  const rubble = Math.max(1, Math.round(size / 14))
  const panels = 2 * Math.max(1, Math.round(size / 56))
  // Resolve one riser and its softer apron over at least three cells.
  // At grade 1.6 this is 19.2 m of rise over 12 m of run, split into
  // 12 m of hard rock and a 7.2 m rise on a 9 m apron (39 degrees).
  const pitch = Math.max(T.troughPitch, 3 * cell * T.troughGrade)
  const apronGrade = Math.min(0.8 / T.troughGrade, 1)
  const stepStrength = Math.min(1, T.troughLedge / (2 * cell))
  const audit = T.troughReport ? coverage(T, cell, span) : null

  // The front and the massif can trade places as the higher face. Use the
  // height that won the blend, with the stamp's own radius to spare its crest.
  function markHorn(k: number, horn: number, u: Float64Array, face: number) {
    const inward = u[k]
    if (horns) horns[k] = Math.min(1, T.hornBeds) * smoothstep(0.2, 0.95, horn)
      * smoothstep(16, 42, face) * (1 - smoothstep(0.78, 0.96, inward))
      * (1 - smoothstep(0.81, 0.96, face / T.summit))
    const hasRib = ribs && inward > 0.1 && inward < 0.94 && horn > 0.2
    const height = face / T.summit
    const foot = aprons && horn > 0.03 && inward < 0.64 && height < 0.64
    if (!hasRib && !foot) return

    // The inward coordinate is the maximum of the overlapping stamps.
    // At their join the gradients can point up two different mountains.
    // Let the ribs die there, and where the gradient has no clear bearing.
    const i = k % n, j = Math.floor(k / n)
    const l = u[j * n + (i + n - 2) % n], r = u[j * n + (i + 2) % n]
    const a = u[((j + n - 2) % n) * n + i], b = u[((j + 2) % n) * n + i]
    const dx = r - l, dz = b - a
    const g = dx * dx + dz * dz
    const join = Math.max(l + r, a + b) - 2 * inward
    const coherent = smoothstep(0.0025, 0.018, g) * (1 - smoothstep(0.015, 0.09, join))
    if (!foot && coherent === 0) return

    // Trace most of the way to mid-slope along the fall line. The
    // differences span four stations. Only the noise coordinates move:
    // the ground sample stays put. Neighbouring gullies converge uphill.
    const length = Math.max(0.001, Math.sqrt(g))
    const trace = Math.max(-8, Math.min(8, (0.48 - inward) * 4 * 0.88 / length))
    const scale = trace / length
    const x = (i + dx * scale) / n, z = (j + dz * scale) / n
    const broad = pperlin(x * shoulders, z * shoulders, seed + 61, shoulders, shoulders)
    const cut = pperlin(x * gullies, z * gullies, seed + 62, gullies, gullies)
    if (foot && aprons) {
      // Widen the same drainage lines downhill. Where stamps overlap or
      // the outline ends, a second, local source still breaks up the toe.
      const raw = pperlin(i / n * periods, j / n * periods, seed + 63, periods, periods)
      const mouth = smoothstep(-0.25, 0.32, -cut - 0.34 * broad - inward * 0.75)
      const fan = Math.max(coherent * mouth, 0.88 * smoothstep(-0.08, 0.52, raw))
      const taper = smoothstep(0.03, 0.65, horn) * (1 - smoothstep(0.3, 0.64, Math.max(inward, height)))
      aprons[k] = taper * (1.5 + 8 * fan)
    }
    if (!hasRib || !ribs || coherent === 0) return
    const rib = smoothstep(-0.5, 0.5, broad + 0.25 * cut)
    const chute = smoothstep(0.05, 0.57, -cut - 0.34 * broad)
    const rise = 20 * rib - 8 - 7 * chute

    // A strong shoulder can stand against the sky past the heads of the
    // couloirs. Fade it below the summit of its own horn, even on a low peak.
    const shoulder = smoothstep(6, 12, rise)
    const top = 0.78 + 0.16 * shoulder
    const envelope = smoothstep(0.2, 0.95, horn) * smoothstep(0.1, 0.4, inward)
      * smoothstep(0.1, 0.38, height) * (1 - smoothstep(top - 0.19, top, inward))
      * (1 - smoothstep(0.77, 0.94, height))
    ribs[k] = Math.min(1, T.hornRibs) * rise * coherent * envelope
  }

  // Use local height alone. Sampling the far end of a horizontal offset
  // on a tall face can pull the valley floor up through a whole buttress.
  function hornCut(i: number, j: number, y: number, relief: Float64Array, strength: number, rib: number, apron: number) {
    const row = j * span
    const left = row + (i + span - 1) % span, right = row + (i + 1) % span
    const up = ((j + span - 1) % span) * span + i, down = ((j + 1) % span) * span + i
    const dx = relief[right] - relief[left], dz = relief[down] - relief[up]
    const g = dx * dx + dz * dz
    // Leave the entire central difference stencil of a climbable cell alone.
    const least = leastGrade2(relief, row + i, span, g)
    const steep = smoothstep(0.36, 0.8, Math.sqrt(least) / (2 * cell))
    if (!(steep > 0)) return 0
    const shift = steep * rib
    const x = i * inv, z = j * inv
    const rock = strength ? shift + strength * steep * bedStep(x, z, y + shift, dx, dz, g) : shift
    if (!(apron > 0)) return rock

    // Leave an uphill outlet. Cap the deposit against the original bank
    // and add it after the beds so it can never lower an existing ledge.
    const rise = Math.max(relief[left], relief[right], relief[up], relief[down]) - relief[row + i]
    const room = Math.max(0, 0.85 * rise - Math.max(0, rock))
    if (!room) return rock
    // A broken step survives between the fans. Scatter its level by
    // several metres so it cannot trace a continuous line round the hill.
    const grain = pperlin(x * rubble, z * rubble, seed + 64, rubble, rubble)
    const layer = (y + rock) / 11 + grain * 0.6
    const ledge = 1 - smoothstep(0.03, 0.38, Math.abs(layer - Math.round(layer)))
    const fill = apron + Math.min(1, apron / 1.5) * (1.8 * grain + 1.6 * ledge)
    return rock + Math.min(1, T.hornFoot) * steep * Math.min(room, Math.max(0, fill))
  }

  function bedStep(x: number, z: number, y: number, dx: number, dz: number, g: number) {
    // Facets run up the slope. Bend their joints along the strike and let
    // the steeper axis decide which panel family catches the light.
    const bend = pperlin(x * periods, z * periods, seed + 31, periods, periods)
    const fold = (panelOffset(x * panels + 0.45 * bend, panels, seed + 32) * dz * dz
      + panelOffset(z * panels - 0.45 * bend, panels, seed + 33) * dx * dx) / g

    // One main bed and a weaker parting follow the range's existing dip.
    // Each ends independently. Fade the step to zero before changing bed
    // index so adjacent patches never meet at a height discontinuity.
    const sc = T.strataCells
    const dip = T.strataWarp * pperlin(x * sc, z * sc, bedSeed, sc, sc)
    const phase = 2 * (y / T.bandHeight + dip)
    const layer = Math.round(phase), t = phase - layer
    const lens = pperlin(x * periods, z * periods, seed + 41 + layer, periods, periods)
    const width = 0.14 + 0.05 * bend
    const tread = Math.max(-width, Math.min(width, t + 0.1 * fold))
    const hard = smoothstep(-0.32, 0.14, lens) * (layer & 1 ? 0.6 : 1)
    const step = tread * (1 - smoothstep(width, 0.5, Math.abs(t))) * hard
    const delta = 0.5 * cell * fold - 0.42 * T.bandHeight * step
    return Math.max(-cell, Math.min(cell, delta))
  }

  function mark(k: number, i: number, j: number, high: number, dist: Float64Array) {
    if (!trough) return
    walls[k] = high
    if (!(T.troughSpur > 0)) return
    // Follow the valley normal across three lattice intervals either way.
    // Read the same rib at the lip and the foot by projecting both onto
    // a common contour. A raw 2D offset instead makes dimples in the face.
    const row = j * n
    const dx = dist[row + (i + 3) % n] - dist[row + (i + n - 3) % n]
    const dz = dist[((j + 3) % n) * n + i] - dist[((j + n - 3) % n) * n + i]
    const scale = 1 / Math.max(cell * 4, Math.sqrt(dx * dx + dz * dz))
    const across = Math.min(90, Math.max(-48, dist[k] - 32)) * scale
    const x = (i * 2 * cell - dx * across) * periods / size
    const z = (j * 2 * cell - dz * across) * periods / size
    const rib = pperlin(x, z, seed + 1, periods, periods)
    const relief = smoothstep(20, 105, high)
    // Deepen a few of the most recessed bays into chutes. The projected
    // field carries the same drainage line from the lip to the scree.
    const chute = smoothstep(0.28 - 0.06 * relief, 0.58, -rib)
    channels[k] = chute
    if (chute > 0.38) mouths.push(k)
    const shoulder = smoothstep(-0.43, 0.43, rib)
    // Use the same projected contour at the foot and the lip. Weight each
    // family by how nearly it runs along the wall to avoid a grid of cuts.
    const alongX = panelOffset(x * panels / periods, panels, seed + 3)
    const alongZ = panelOffset(z * panels / periods, panels, seed + 4)
    const fold = (alongX * dz * dz + alongZ * dx * dx) / Math.max(1, dx * dx + dz * dz)
    const offset = T.troughSpur * ((0.62 + 0.78 * relief) * (shoulder - 0.5)
      - chute * (0.14 + 0.54 * relief) + 0.096 * fold * (1 - chute)) * scale / cell
    // The same drainage line cuts through the skyline. Resistant rock
    // between cuts survives as smaller towers on the forward shoulders.
    const joint = pperlin(x * 2, z * 2, seed + 2, periods * 2, periods * 2)
    const tower = shoulder * smoothstep(-0.14, 0.44, joint)
    rim[k] = Math.min(0.13 * high, 0.42 * T.troughSpur) * (0.72 * tower - chute)
    shiftX[k] = dx * offset
    shiftZ[k] = dz * offset
  }

  function shape(i: number, j: number, floor: number, y: number, relief: Float64Array,
    original: number, weight: number) {
    const x = i >> 1, z = j >> 1
    const a = z * n, b = (j & 1) ? ((z + 1) % n) * n : a
    const r = (i & 1) ? (x + 1) % n : x
    const p = a + x, q = a + r, u = b + x, v = b + r
    const high = trough ? (walls[p] + walls[q] + walls[u] + walls[v]) * 0.25 : 0
    const k = j * span + i
    if ((horns || ribs || aprons) && y > floor + (aprons ? 1 : 16)) {
      const strength = horns && y > floor + 16 ? (horns[p] + horns[q] + horns[u] + horns[v]) * 0.25 : 0
      const rib = ribs && y > floor + 16 ? (ribs[p] + ribs[q] + ribs[u] + ribs[v]) * 0.25 : 0
      const apron = aprons ? (aprons[p] + aprons[q] + aprons[u] + aprons[v]) * 0.25 : 0
      if (strength > 0 || rib !== 0 || apron > 0) {
        const foot = smoothstep(16, 36, y - floor)
        const delta = hornCut(i, j, y, relief, strength * foot, rib * foot, apron * smoothstep(1, 14, y - floor))
        audit?.record(i, j, y, y, y + delta, original, weight, strength, false, false, false)
        return y + delta
      }
    }
    if (!fans && mouths.length) fans = screeFans(mouths, channels, walls, relief, span, cell, seed)
    let deposit = fans ? fans[k] : 0
    if (high < 20 && !deposit) {
      audit?.record(i, j, y, y, y, original, weight, high, false, false, false)
      return y
    }

    // A cell can stand on a ramp yet lose its route when the next sample
    // moves, because the grade spans both neighbours. Keep the wall out
    // of that stencil. Only the thin toe can spread onto gentle crossings.
    const g = grade2(relief, k, span)
    const gentle = leastGrade2(relief, k, span, g)
    if (deposit > 0 && floor + deposit > y) {
      // A deep cone can fill the carved chute. Above the original ground
      // taper its extra fill to the toe, or the last steep cell forms a dam.
      const toe = toeRoom(relief, span, i, j, cell)
      const fill = toe + 0.62 * cell * smoothstep(0.28, 0.62, Math.sqrt(gentle) / (2 * cell))
      deposit = Math.min(deposit, Math.max(0, y - floor + fill))
    }
    if (gentle <= (2 * cell * 0.28) ** 2) {
      const toe = deposit > 0 ? Math.max(0, floor + deposit - y) : 0
      audit?.record(i, j, y, y, y + toe, original, weight, high, false, false, toe > 0, 0, toe > 0)
      return y + toe
    }

    const slope = Math.sqrt(g) / (2 * cell)
    const support = Number(walls[p] > 0) + Number(walls[q] > 0) + Number(walls[u] > 0) + Number(walls[v] > 0)
    const chute = (channels[p] + channels[q] + channels[u] + channels[v]) * 0.25
    const envelope = high < 20 ? 0 : smoothstep(0.3, 0.68, slope) * smoothstep(1, 4, support)
      * smoothstep(0, 6, y - floor) * smoothstep(-4 - 9 * chute, 5 - 4 * chute, high - (y - floor))
    let moved = y
    let lip = 0
    if (envelope > 0 && T.troughSpur > 0) {
      const sx = (shiftX[p] + shiftX[q] + shiftX[u] + shiftX[v]) * 0.25
      const sz = (shiftZ[p] + shiftZ[q] + shiftZ[u] + shiftZ[v]) * 0.25
      // At a tall chute the old offset reached the valley floor, dropping
      // every sample but a protected ramp cell. Stay within one grid cell.
      const scale = 1 / Math.max(1, Math.sqrt(sx * sx + sz * sz))
      const delta = sample(relief, span, i + sx * scale, j + sz * scale) - relief[k]
      moved += envelope * Math.max(floor - y, Math.min(Math.max(0, floor + high - y), delta))
      const crown = (rim[p] + rim[q] + rim[u] + rim[v]) * 0.25
      const depth = floor + high - y
      lip = envelope * crown * (1 - smoothstep(2, Math.min(26, 0.46 * high), Math.abs(depth)))
      moved = Math.max(floor, moved + lip)
    }

    // The steep face breaks at two changes of grade per bed. On gentler
    // shoulders the aprons widen into traversable treads instead.
    let shaped = moved
    let onTread = false
    if (envelope > 0 && T.troughPitch > 0 && T.troughLedge > 0) {
      const bed = T.troughBed + 9 * pperlin(i * inv * 4, j * inv * 4, seed, 4, 4)
      const face = smoothstep(0.88, 1.35, slope)
      const exposure = envelope * (1 - smoothstep(0.22, 0.78, chute))
        * smoothstep(0, 5, Math.min(moved - floor, floor + high - moved))
      if (face > 0) {
        // The middle three quarters of the interval are the soft bed.
        // The two half risers meet at the next bed without a height jump.
        const phase = (moved - bed) / pitch
        const t = phase - Math.round(phase)
        const offset = Math.min(Math.abs(t), 3 * (0.5 - Math.abs(t)))
        shaped -= Math.sign(t) * offset * (1 - apronGrade) * pitch * exposure * face * stepStrength
      }
      if (face < 1) {
        const layer = 2 * Math.round((moved - bed) / (2 * pitch))
        const level = bed + layer * pitch
        const sign = moved < level ? -1 : 1
        const next = level + sign * pitch
        const h = Math.abs(moved - level)
        const mainEdge = Math.min(level - floor, floor + high - level)
        const nextEdge = Math.min(next - floor, floor + high - next)
        const run = T.troughLedge * slope * 0.5
        const band = pperlin(i * inv * 10, j * inv * 10, seed + 7 + layer, 10, 10)
        let major = run * smoothstep(-0.58, -0.23, band) * smoothstep(3, 7, mainEdge)
        let minor = 0
        if (nextEdge > 3) {
          // A low wall may fall entirely between two main beds. In that
          // case keep the intervening ledge and let it take the full run.
          const lone = 1 - smoothstep(3, 7, high - nextEdge - pitch)
          const lens = pperlin(i * inv * 10, j * inv * 10, seed + 7 + layer + sign, 10, 10)
          const thin = smoothstep(-0.23, 0.15, lens) * smoothstep(32, 65, high)
          minor = run * smoothstep(3, 7, nextEdge) * (lone + 0.65 * (1 - lone) * thin)
        }
        const budget = pitch * Math.min(0.68, Math.max(0.34, 1 - slope / 3.4))
        if (major + minor > budget) {
          const scale = budget / (major + minor)
          major *= scale
          minor *= scale
        }
        const rise = Math.min(1, Math.max(0, (h - major) / (pitch - major - minor)))
        shaped += exposure * (1 - face) * sign * (pitch * rise - h)
        onTread = (major > 0 && h <= major || minor > 0 && h >= pitch - minor) && exposure > 0
      }
    }
    const fan = deposit > 0 && floor + deposit > shaped
    if (fan) shaped = floor + deposit
    // The spur, rim and tread share one displacement allowance. Two
    // opposed changes on a unit slope can flatten at most two cells.
    const limit = cell * Math.min(1, slope)
    shaped = y + Math.max(-limit, Math.min(limit, shaped - y))
    audit?.record(i, j, y, moved, shaped, original, weight, high, onTread && !fan, chute > 0.38, fan, lip)
    return shaped
  }
  return { mark, markHorn, shape, audit }
}

/** Lab only. Check the actual blended heights at the end of composition.
 * The old firstFullTread counted the blend factor of the single-bed trial.
 * Here a full tread must contain a square at least 6 m wide and all its
 * triangles must stand below the climb angle. Unobserved ground stays out. */
function coverage(T: WallTuning, cell: number, span: number) {
  const after = new Float32Array(span * span).fill(NaN)
  const ramp = new Uint8Array(after.length)
  const treads: number[] = []
  const probeBeds: number[] = []
  const step = BUGGY_GRADE * cell
  let towers = 0, notches = 0, toes = 0
  let shifted = 0, bedded = 0, changed = 0, probe = 0, fans = 0, gullies = 0
  function record(i: number, j: number, y: number, moved: number, shaped: number, original: number,
    weight: number, support: number, tread: boolean, chute: boolean, fan: boolean, lip = 0, toe = false) {
    const k = j * span + i
    const initial = Math.fround(original + (y - original) * weight)
    const warp = Math.fround(original + (moved - original) * weight)
    after[k] = Math.fround(original + (shaped - original) * weight)
    if (support === 0 && initial === after[k]) ramp[k] = 1
    if (tread) treads.push(k)
    if (initial !== warp) shifted++
    if (warp !== after[k] && !fan) bedded++
    if (initial === after[k]) return
    if (fan) fans++
    if (toe) toes++
    if (lip * weight > 1) towers++
    if (lip * weight < -1) notches++
    if (chute) gullies++
    changed++
    if (Math.abs((i - span / 2) * cell - T.troughProbeX) <= 64
      && Math.abs((j - span / 2) * cell - T.troughProbeZ) <= 64) {
      probe++
      if (warp !== after[k] && !fan) probeBeds.push(k)
    }
  }
  function print() {
    const at = (x: number, z: number) => ((z + span) % span) * span + (x + span) % span
    const reachable = new Uint8Array(after.length)
    const queue: number[] = []
    for (let k = 0; k < after.length; k++) {
      if (Number.isFinite(after[k]) && grade2(after, k, span) <= 4 * step * step) {
        reachable[k] = ramp[k] ? 2 : 1
        if (ramp[k]) queue.push(k)
      }
    }
    // Connection to a gentle unmodified approach, distinct from the lab's
    // subsequent flood from the pad after roads and water have been built.
    for (let b = 0; b < queue.length; b++) {
      const k = queue[b], x = k % span, z = Math.floor(k / span)
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const t = at(x + dx, z + dz)
        if (reachable[t] !== 1 || Math.abs(after[k] - after[t]) > step * Math.sqrt(dx * dx + dz * dz)) continue
        reachable[t] = 2
        queue.push(t)
      }
    }
    const radius = Math.ceil(3 / cell)
    let fullTread = 0, joined = 0
    let example: number[] | undefined
    for (const k of treads) {
      const x = k % span, z = Math.floor(k / span)
      let full = true
      for (let j = z - radius; j < z + radius; j++) for (let i = x - radius; i < x + radius; i++) {
        const a = after[at(i, j)], b = after[at(i + 1, j)]
        const c = after[at(i, j + 1)], d = after[at(i + 1, j + 1)]
        // Rapier splits from the upper right corner to the lower left.
        if (!(Math.hypot(a - b, a - c) < step && Math.hypot(d - b, d - c) < step)) full = false
      }
      if (!full) continue
      fullTread++
      if (reachable[k] === 2) {
        joined++
        example ??= [(x - span / 2) * cell, after[k], (z - span / 2) * cell]
      }
    }
    // Use the lab's central differences. These counts describe the
    // composed wall, before roads and other later terrain passes.
    let aprons = 0, risers = 0
    for (const k of probeBeds) {
      const degrees = Math.atan(Math.sqrt(grade2(after, k, span)) / (2 * cell)) * 180 / Math.PI
      if (degrees >= 35 && degrees <= 45) aprons++
      if (degrees >= 65) risers++
    }
    console.log('Trough cells', JSON.stringify({ shifted, bedded, changed, probe, aprons, risers, gullies, fans, toes, towers, notches,
      tread: treads.length, width: 2 * radius * cell, fullTread, joined, example }))
  }
  return { record, print }
}
