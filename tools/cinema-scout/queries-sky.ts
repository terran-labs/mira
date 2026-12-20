/**
 * Queries for the remaining shots: a hilltop or ridge to stop on with a grand backdrop, a jet's
 * sunrise dive toward a landmark, and an orbit pull-away above a beach with the sun and the
 * neighbouring planets in frame. Each result lists, in `settings`, the registry values and scene
 * fields that change it.
 */
import { activate, dirOf, type World } from './world'
import { structures, type Structure } from './structures'
import { timeOfDayFor } from './scenery'
import { skyAt, type SkyBody } from './sky'
import { backdrop, lineOfSight, structuresInView, viewDistance, horizontalFov } from './view'
import type { Candidate, QueryOptions } from './queries'

const R2D = 180 / Math.PI
const r1 = (v: number) => Math.round(v * 10) / 10
const bearing = (h: number) => ((h * R2D) % 360 + 360) % 360
/** Heading (radians, game convention) from a compass azimuth in degrees (0 north = -Z, 90 east = +X). */
const headingFromAzimuth = (azDeg: number) => Math.atan2(-Math.sin(azDeg / R2D), Math.cos(azDeg / R2D))
const angleDiff = (a: number, b: number) => Math.abs(((a - b) % 360 + 540) % 360 - 180)

function keep(w: World, list: Omit<Candidate, 'rank'>[], spacing: number, top: number): Candidate[] {
  list.sort((a, b) => b.score - a.score)
  const out: Candidate[] = []
  for (const c of list) {
    if (out.some(k => Math.hypot(w.delta(k.place.x, c.place.x), w.delta(k.place.z, c.place.z)) < spacing)) continue
    out.push({ ...c, rank: out.length + 1 })
    if (out.length >= top) break
  }
  return out
}

const SUN_SETTINGS = ['sun.timeOfDay', 'sun.spatialScale', 'sun.tilt', 'sun.azimuth', 'scene epoch']

// ---------------------------------------------------------------------------------------------
// Ridge or hilltop: a drivable top that stands clear of its surroundings, a camera on the sun's
// side looking across the vehicle to a tall, distant backdrop with depth between.
// ---------------------------------------------------------------------------------------------
export function ridge(w: World, o: QueryOptions = {}): Candidate[] {
  activate(w)
  const hour = o.hour ?? 16, fov = o.fov ?? 40, top = o.top ?? 5, aspect = Number(o.aspect ?? 16 / 9)
  const list = structures(w), out: Omit<Candidate, 'rank'>[] = []
  for (let z = -w.half; z < w.half; z += 12) for (let x = -w.half; x < w.half; x += 12) {
    if (w.depth(x, z) > 0 || w.slope(x, z) > 9) continue
    const g = w.ground(x, z)
    // Prominence: ground 30 m out at least 2.5 m lower in most directions, and 80 m out lower still.
    let lower30 = 0, lower80 = 0
    for (let a = 0; a < 360; a += 30) { const u = dirOf(a / R2D); if (w.ground(x + u.x * 30, z + u.z * 30) < g - 2.5) lower30++; if (w.ground(x + u.x * 80, z + u.z * 80) < g - 6) lower80++ }
    if (lower30 < 6 || lower80 < 6) continue
    // A way up: some bearing with a dry run-in under 16 deg over 50 m.
    let way = -1
    for (let a = 0; a < 360 && way < 0; a += 30) {
      const u = dirOf(a / R2D); let ok = true
      for (let s = 6; s <= 50 && ok; s += 4) { const px = x - u.x * s, pz = z - u.z * s; if (w.depth(px, pz) > 0 || w.slope(px, pz) > 16) ok = false }
      if (ok) way = a
    }
    if (way < 0) continue
    const tod = timeOfDayFor(w, x, hour), sky = skyAt(w, x, z, tod), sun = sky.sun
    if (sun.elevationDeg < 5) continue
    let best: Omit<Candidate, 'rank'> | null = null
    for (let a = 0; a < 360; a += 15) {
      // Camera 28 m from the vehicle looking along bearing a, over it, toward the backdrop.
      const u = dirOf(a / R2D)
      const cx = x - u.x * 28, cz = z - u.z * 28
      if (w.depth(cx, cz) > 0) continue
      const cy = w.ground(cx, cz) + 1.6
      if (Math.abs(cy - (g + 1.6)) > Number(o.cameraRise ?? 6)) continue
      // Sun on the camera's side: the subject is front-lit.
      const light = -(u.x * sun.dir[0] + u.z * sun.dir[2]) / Math.max(1e-6, Math.hypot(sun.dir[0], sun.dir[2]))
      if (light < 0.2) continue
      const cam = { x: cx, y: cy, z: cz, tx: x, ty: g + 1, tz: z, fov, aspect }
      if (!lineOfSight(w, cx, cy, cz, x, g + 1, z, 0.1)) continue
      const back = backdrop(w, cam, 2000)
      const seen = structuresInView(w, cam, list, 1200)
      if (seen.length && !o.allowStructures) continue
      // Depth: how far beyond the vehicle the ground stays below its eye line before the backdrop.
      const depth = viewDistance(w, x, g + 1.5, z, u.x, u.z, 2000)
      const rise = back.height - g
      const score = Math.max(0, rise) / 25 + Math.min(back.distance, 2000) / 250 + Math.min(depth, 1500) / 300 + light * 2 + (lower80 - 6) * 0.5
      if (!best || score > best.score) best = {
        score, place: { x: r1(x), y: r1(g), z: r1(z) }, heading: a / R2D, bearingDeg: a,
        camera: { position: [r1(cx), r1(cy), r1(cz)], aim: [r1(x), r1(g + 1), r1(z)], fov },
        hour: r1(sky.localHour), timeOfDay: Math.round(tod * 100) / 100, sun: { elevationDeg: r1(sun.elevationDeg), azimuthDeg: r1(sun.azimuthDeg) },
        why: [
          `top ${r1(g)} m: ground 30 m out is 2.5 m lower in ${lower30} of 12 directions, 80 m out 6 m lower in ${lower80}; slope ${r1(w.slope(x, z))} deg`,
          `drivable way up from bearing ${way} (dry, under 16 deg for 50 m)`,
          `backdrop ground ${r1(back.height)} m (${r1(rise)} m above the top) ${Math.round(back.distance)} m beyond; open depth ${Math.round(depth)} m`,
          `camera 28 m out on the sun's side (light ${light.toFixed(2)}); sun ${r1(sun.elevationDeg)} deg up at azimuth ${r1(sun.azimuthDeg)}`,
          seen.length ? `in frame: ${seen.map(s => s.kind).join(', ')}` : 'no structure in frame within 1.2 km',
        ],
        metrics: { backdropRise: r1(rise), backdropDistance: Math.round(back.distance), depth: Math.round(depth), light: +light.toFixed(2), wayUpBearing: way, structuresInView: seen.length,
          settings: ['world.spaceBases', 'world.architecture', ...SUN_SETTINGS].join(', ') },
      }
    }
    if (best) out.push(best)
  }
  return keep(w, out, Number(o.spacing ?? 150), top)
}

// ---------------------------------------------------------------------------------------------
// Jet sunrise dive. The game draws the sun as seen from the camera (Environment.ts reads the
// camera's x for the local hour, 24 h per tile width), so a camera chasing a jet 300 m east would
// watch the sun climb about 45 deg. The shot therefore holds the camera behind and above the
// jet's start, looking along the dive past the jet to the landmark with the low sun ahead. The
// result also says how far the sun would swing if the camera followed the jet instead.
// ---------------------------------------------------------------------------------------------
export function sunriseDive(w: World, o: QueryOptions = {}): Candidate[] {
  activate(w)
  const top = o.top ?? 5, fov = o.fov ?? 45, aspect = Number(o.aspect ?? 16 / 9)
  const distances = (o.distances as number[] | undefined) ?? (o.distance !== undefined ? [Number(o.distance)] : [300, 500, 800])
  const dive = Number(o.dive ?? 8), clearance = Number(o.clearance ?? 20), back = Number(o.cameraBack ?? 60)
  const elevMin = Number(o.sunMin ?? 1), elevMax = Number(o.sunMax ?? 8), aheadMax = Number(o.ahead ?? 12)
  const morning = o.evening ? false : true
  const want = o.landmark !== undefined ? String(o.landmark) : null
  const marks: (Structure & { name: string })[] = structures(w).map((s, i) => ({ ...s, name: s.kind === 'monument' ? 'monument' : `${s.kind}#${i}` }))
  const summit = w.data.layout.volcano
  if (summit) marks.push({ kind: 'summit', name: 'summit', x: summit.x, y: w.ground(summit.x, summit.z), z: summit.z, radius: 30 })
  if (want && /^-?[\d.]+,-?[\d.]+$/.test(want)) { const [x, z] = want.split(',').map(Number); marks.push({ kind: 'point', name: want, x, y: w.ground(x, z), z, radius: 5 }) }
  const targets = want ? marks.filter(m => m.name === want || m.kind === want || m.kind === 'point') : marks.filter(m => m.kind !== 'spawn-pad')
  const list = structures(w), out: Omit<Candidate, 'rank'>[] = []
  for (const L of targets) {
    const ly = Math.max(L.y + (L.height ?? 20), w.ground(L.x, L.z)) + clearance
    for (const D of distances) for (let tod = 0; tod < 24; tod += 0.05) {
      // The heading that points at the sun as seen from near the start (two passes settle it).
      let a = skyAt(w, L.x, L.z, tod).sun.azimuthDeg
      let cx = 0, cz = 0, sun = skyAt(w, L.x, L.z, tod).sun
      for (let pass = 0; pass < 2; pass++) {
        const u0 = dirOf(headingFromAzimuth(a))
        cx = L.x - u0.x * (D + back); cz = L.z - u0.z * (D + back)
        sun = skyAt(w, cx, cz, tod).sun
        a = sun.azimuthDeg
      }
      if (sun.elevationDeg < elevMin || sun.elevationDeg > elevMax) continue
      // Morning (rising) or evening (setting): compare with the sun a few minutes later.
      const later = skyAt(w, cx, cz, tod + 0.1).sun.elevationDeg
      if ((later > sun.elevationDeg) !== morning) continue
      const h = headingFromAzimuth(a), u = dirOf(h)
      // The sun must also sit near the line to the landmark: compare with the landmark's bearing.
      const toL = (Math.atan2(L.x - cx, -(L.z - cz)) * R2D + 360) % 360
      if (angleDiff(toL, a) > aheadMax) continue
      const sx = L.x - u.x * D, sz = L.z - u.z * D, sy = ly + D * Math.tan(dive / R2D)
      let clear = true
      for (let s = 0; s <= D && clear; s += 10) { const t = s / D; if (w.ground(sx + u.x * s, sz + u.z * s) > sy + (ly - sy) * t - clearance) clear = false }
      if (!clear) continue
      const cy = sy + 8
      if (w.ground(cx, cz) > cy - 5) continue
      const cam = { x: cx, y: cy, z: cz, tx: L.x, ty: ly - clearance, tz: L.z, fov, aspect }
      if (!lineOfSight(w, cx, cy, cz, L.x, ly - clearance + 5, L.z, 0)) continue
      const seen = structuresInView(w, cam, list, 1500).filter(s => Math.hypot(s.x - L.x, s.z - L.z) > 1)
      if (seen.length && !o.allowStructures) continue
      const chase = skyAt(w, L.x - u.x * back, L.z - u.z * back, tod).sun
      const startSky = skyAt(w, cx, cz, tod)
      out.push({
        score: 10 - angleDiff(toL, a) / 3 - Math.abs(sun.elevationDeg - (elevMin + elevMax) / 2) * 0.4 + (L.kind === 'monument' ? 2 : 0),
        place: { x: r1(sx), y: r1(sy), z: r1(sz) }, heading: h, bearingDeg: r1(bearing(h)),
        camera: { position: [r1(cx), r1(cy), r1(cz)], aim: [r1(L.x), r1(ly - clearance), r1(L.z)], fov },
        hour: r1(startSky.localHour), timeOfDay: Math.round(tod * 100) / 100, sun: { elevationDeg: r1(sun.elevationDeg), azimuthDeg: r1(sun.azimuthDeg) },
        why: [
          `jet from (${Math.round(sx)}, ${Math.round(sy)}, ${Math.round(sz)}) toward ${L.name} at (${Math.round(L.x)}, ${Math.round(L.z)}), ${D} m, a ${dive} deg dive ending ${clearance} m over it at ${Math.round(ly)} m`,
          `fixed camera ${back} m behind the start, 8 m above it: sun ${r1(sun.elevationDeg)} deg up, ${morning ? 'rising' : 'setting'}, azimuth ${r1(sun.azimuthDeg)}, ${r1(angleDiff(toL, a))} deg off the line to the landmark`,
          `if the camera chased the jet to the landmark the sun would be ${r1(chase.elevationDeg)} deg up instead (local hour moves ${r1(24 * u.x * D / w.size)} h over the dive)`,
          seen.length ? `in frame: ${seen.map(s => s.kind).join(', ')}` : 'no other structure in frame within 1.5 km',
        ],
        metrics: { landmark: L.name, landmarkX: r1(L.x), landmarkZ: r1(L.z), distance: D, startAltitude: Math.round(sy), endAltitude: Math.round(ly), compassDeg: r1(a),
          sunAtCamera: r1(sun.elevationDeg), sunIfChasing: r1(chase.elevationDeg), settings: [...SUN_SETTINGS, 'world.spaceBases (if a base is the landmark or in frame)'].join(', ') },
        path: [[r1(cx), r1(cz)], [r1(sx), r1(sz)], [r1(L.x), r1(L.z)]],
      })
    }
  }
  return keep(w, out, Number(o.spacing ?? 40), top)
}

// ---------------------------------------------------------------------------------------------
// Orbit pull-away: from a climb above a beach, the camera heading and pitch that frame the sun
// and the most neighbouring planets and moons, with the beach below.
// ---------------------------------------------------------------------------------------------
function inFrame(b: SkyBody, yawDeg: number, pitchDeg: number, fov: number, aspect: number): boolean {
  // Body direction in the camera's frame: yaw about Y (compass), then pitch.
  const yaw = yawDeg / R2D, pitch = pitchDeg / R2D
  const fx = Math.sin(yaw) * Math.cos(pitch), fy = Math.sin(pitch), fz = -Math.cos(yaw) * Math.cos(pitch)
  const rx = Math.cos(yaw), rz = Math.sin(yaw)
  const ux = -Math.sin(yaw) * Math.sin(pitch), uy = Math.cos(pitch), uz = Math.cos(yaw) * Math.sin(pitch)
  const [dx, dy, dz] = b.dir
  const f = dx * fx + dy * fy + dz * fz
  if (f <= 0) return false
  const x = (dx * rx + dz * rz) / f, y = (dx * ux + dy * uy + dz * uz) / f
  const th = Math.tan(fov / 2 / R2D)
  return Math.abs(x) <= th * aspect * 0.92 && Math.abs(y) <= th * 0.92
}

export function orbitPullAway(w: World, o: QueryOptions = {}): Candidate[] {
  activate(w)
  const top = o.top ?? 5, fov = o.fov ?? 60, aspect = Number(o.aspect ?? 16 / 9), climb = Number(o.climb ?? 150)
  const hours = o.hour !== undefined ? [Number(o.hour)] : [5.5, 6, 6.5, 7, 17, 17.5, 18, 18.5, 19, 20, 21, 22]
  const list = structures(w), out: Omit<Candidate, 'rank'>[] = []
  for (let z = -w.half; z < w.half; z += 48) for (let x = -w.half; x < w.half; x += 48) {
    // A beach: dry, 0.3 to 3 m above the water, gentle, with water over 1 m deep within 30 m.
    if (w.depth(x, z) > 0 || w.slope(x, z) > 8) continue
    const g = w.ground(x, z), sea = w.liquid(x, z)
    if (g - sea < 0.3 || g - sea > 3) continue
    let seaward = -1
    for (let a = 0; a < 360; a += 30) { const u = dirOf(a / R2D); if (w.depth(x + u.x * 30, z + u.z * 30) > 1) { seaward = a; break } }
    if (seaward < 0) continue
    for (const hour of hours) {
      const tod = timeOfDayFor(w, x, hour), sky = skyAt(w, x, z, tod)
      const visible = sky.bodies.filter(b => b.elevationDeg > 1)
      let best: { yaw: number; pitch: number; n: number; names: string[]; size: number; sun: boolean } | null = null
      for (let yaw = 0; yaw < 360; yaw += 5) for (let pitch = -10; pitch <= 50; pitch += 5) {
        const sunIn = sky.sun.elevationDeg > -2 && inFrame(sky.sun, yaw, pitch, fov, aspect)
        const inside = visible.filter(b => inFrame(b, yaw, pitch, fov, aspect))
        // The beach must stay in the lower frame while the camera climbs: its depression from
        // `climb` metres up must be inside the vertical field of view.
        const dep = Math.atan2(climb, 60) * R2D
        if (pitch - fov / 2 > -dep * 0.2) continue
        const size = inside.reduce((s, b) => s + b.radiusDeg, 0)
        const value = (sunIn ? 10 : 0) + inside.length * 4 + size * 20
        if (!best || value > (best.sun ? 10 : 0) + best.n * 4 + best.size * 20) best = { yaw, pitch, n: inside.length, names: inside.map(b => `${b.id} (${b.kind}, ${r1(b.elevationDeg)} deg up, ${r1(b.radiusDeg * 2)} deg wide)`), size, sun: sunIn }
      }
      if (!best || !best.sun || best.n === 0) continue
      const h = headingFromAzimuth(best.yaw), u = dirOf(h)
      const cam = { x, y: g + climb, z, tx: x + u.x * 500, ty: g + climb + 500 * Math.tan(best.pitch / R2D), tz: z + u.z * 500, fov, aspect }
      const seen = structuresInView(w, cam, list, Number(o.reach ?? 800))
      if (seen.length && !o.allowStructures) continue
      out.push({
        score: best.n * 4 + best.size * 20 + (sky.sun.elevationDeg < 12 ? 3 : 0),
        place: { x: r1(x), y: r1(g), z: r1(z) }, heading: h, bearingDeg: r1(bearing(h)),
        camera: { position: [r1(x), r1(g + climb), r1(z)], aim: [r1(cam.tx), r1(cam.ty), r1(cam.tz)], fov },
        hour: r1(sky.localHour), timeOfDay: Math.round(tod * 100) / 100, sun: { elevationDeg: r1(sky.sun.elevationDeg), azimuthDeg: r1(sky.sun.azimuthDeg) },
        why: [
          `beach at ${r1(g - sea)} m above the water, sea toward bearing ${seaward}; camera climbs ${climb} m above it`,
          `facing compass ${best.yaw} deg, pitched ${best.pitch} deg up: the sun (${r1(sky.sun.elevationDeg)} deg up) and ${best.n} bodies in frame: ${best.names.join('; ')}`,
          seen.length ? `in frame: ${seen.map(s => s.kind).join(', ')}` : `no structure in frame within ${o.reach ?? 800} m`,
        ],
        metrics: { compassDeg: best.yaw, pitchDeg: best.pitch, bodies: best.n, structuresInView: seen.length,
          settings: ['sky.lobbyCelestial', 'lobby resonant orbits', ...SUN_SETTINGS, 'world.spaceBases'].join(', ') },
      })
    }
  }
  return keep(w, out, Number(o.spacing ?? 150), top)
}

export { horizontalFov }
