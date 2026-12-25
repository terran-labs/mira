/**
 * Which way does an arrival face, and is that way closed (#1104)?
 *
 * For every planet and each seed: generate the world, read the ring of bearings round its
 * arrival pad (src/world/terrain/arrivalView.ts) and print one line, then a table per planet:
 * how many designed bearings are closed, how many meet water at the bumper, how many the welcome
 * step turns, and how many pads are closed on every side. Measures only; changes nothing.
 *
 *   npx tsx tools/terrainlab/arrival-survey.ts [seed,seed,...]
 *
 * LANDMARK, a count only and no rule (the coordinator, 24 December 2026, after Mars seed 4 arrived
 * facing bare dunes): is anything worth looking at in view on the arrival bearing?
 *   A landmark is one of: the monument, an architecture, an arch, a space base, each at its top, and
 *   the primary inland lake at nine places on its surface (seen when any one is).
 *   In view means both: it lies within LANDMARK_FIELD degrees of the arrival bearing, and a
 *   straight line from the eye to that point clears the ground all the way, in the space the
 *   game draws: every place is moved by world/curve.ts `curveOffsetAt`, the same round-planet
 *   mapping the terrain's vertices get, at the world's own `world.curve`. Trees, rocks and haze are not read, and
 *   nothing asks how large it looks: the line prints its distance and how high it stands so a
 *   speck 1.5 km off can be argued with.
 *   It is counted from two eyes, side by side:
 *     driver: arrival.eyeHeight (3 m) over the middle of the pad, the eye the wall check uses.
 *     camera: where the chase camera stands on a fresh Buggy arrival, CAMERA_BACK behind the pad
 *       along the bearing and CAMERA_UP over the pad's ground. Back is camera.distance 6.25 +
 *       camera.offset 3 (ChaseCamera.ts defaults). Up is camera.height 0.15 of that arm over a
 *       vehicle riding 0.6 m, the figure the `?meet=` start code took from a game trace
 *       (creatures/meet.ts on the #1065 branch, MEET_CAMERA_UP). Not measured by this script.
 *   Both undercount water below the pad: the pad is a flat shelf, and on this small planet ground
 *   70 m off is drawn about 4 m lower, so a pond 3 m below the pad and 68 m away (Alpine 373048,
 *   the arrival the owner described) is behind the pad's own lip from either eye. The frames are
 *   the judge of what an arrival looks like; this count only says where to look.
 *
 *   The central mountain is NOT counted, on purpose. Three definitions were tried on 24 December
 *   2026 (its highest point; any of its top third; any of its body over a third of the way up) and
 *   each called a mountain that fills the view "hidden" on some planet. On a round planet about
 *   770 m in radius, a mountain 600 m off always shows its near flank and hides the rest behind
 *   it, so "is the mountain in view" is a question for a frame, not for a line of sight.
 *
 * Each planet's lobby seed is always included, and Alpine 894493 (the coordinator's lead for
 * the arrival the owner described). ONLY=alpine surveys one planet and only the seeds given.
 */
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDelta } from '../../shared/wrap'
import { Vector3 } from 'three/webgpu'
import { curveOffsetAt, curveRadius } from '../../src/world/curve'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { arrivalEyeHeight, readArrivalView } from '../../src/world/terrain/arrivalView'
import { ARCHETYPE_MAX_HEIGHT } from '../../src/world/terrain/monumentLayout'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { designedArrival, materializationPointOf } from '../../src/world/terrain/spawn'

const asked = (process.argv[2] ?? '1,7,42,1104,4242,90210,373048,555555').split(',').map(Number).filter(Number.isFinite)
const deg = (h: number) => ((h * 180 / Math.PI) % 360 + 360) % 360
const nearest = (ring: { heading: number }[], h: number) => ring[((Math.round(h / (Math.PI * 2 / ring.length)) % ring.length) + ring.length) % ring.length]
const times: number[] = []
/** Half the width of the view a landmark must lie in, degrees each side of the arrival bearing. */
const LANDMARK_FIELD = 30
const CAMERA_BACK = 9.25, CAMERA_UP = 2

/** The landmarks of a world: a name and the point the eye would look at. */
function landmarksOf(sampler: HeightSampler): { name: string; x: number; y: number; z: number }[] {
  const data = sampler.data, out: { name: string; x: number; y: number; z: number }[] = []
  const m = data.monument
  if (m) out.push({ name: 'monument', x: m.x, z: m.z, y: m.y + (ARCHETYPE_MAX_HEIGHT[m.kind] ?? 45) * m.scale })
  for (const a of data.architectures ?? []) out.push({ name: 'architecture', x: a.x, z: a.z, y: a.y + 22 })
  for (const a of data.arches ?? []) out.push({ name: 'arch', x: a.x, z: a.z, y: a.y + a.archHeight + a.crownThick })
  for (const b of data.spaceBases ?? []) out.push({ name: 'base', x: b.x, z: b.z, y: b.y + 42 })
  // A lake is seen when any of nine places on its surface is: its middle and eight at 0.7 of its radius.
  for (const l of data.inlandLakes ?? []) if (l.primary) {
    out.push({ name: 'lake', x: l.x, z: l.z, y: l.surface })
    for (let k = 0; k < 8; k++) out.push({ name: 'lake', x: l.x + 0.7 * l.radius * Math.cos(k * Math.PI / 4), z: l.z + 0.7 * l.radius * Math.sin(k * Math.PI / 4), y: l.surface })
  }
  return out
}

/** What is in view on a bearing from the pad: the nearest landmark seen, or the nearest one at all and why not. */
function landmarkInView(sampler: HeightSampler, padX: number, padZ: number, heading: number, up: number, back: number): { seen: boolean; text: string } {
  const size = sampler.data.size, curve = Number(params.get('world.curve')?.value ?? 0)
  const x = padX + Math.sin(heading) * back, z = padZ + Math.cos(heading) * back
  const eye = sampler.heightAt(padX, padZ) + up
  // The game's own bend, seen from this eye's ground point: world/curve.ts curveOffsetAt, the CPU twin of what the
  // terrain's vertices get. A place is where the game draws it, and the test is a straight line in that drawn space.
  const radius = curveRadius(size, curve), bendState = new Vector3(x, z, Number.isFinite(radius) ? 1 / radius : 0), o = { x: 0, y: 0, z: 0 }
  /** How high above the eye's level a place is drawn, as an angle in radians, from where the game draws it. */
  const drawnAngle = (px: number, py: number, pz: number): number => {
    curveOffsetAt(bendState, px, py, pz, o)
    return Math.atan2(py + o.y - eye, Math.hypot(px + o.x - x, pz + o.z - z))
  }
  let seen: { name: string; d: number; up: number } | null = null, missed: { name: string; d: number; why: string } | null = null
  for (const mark of landmarksOf(sampler)) {
    const ox = wrapDelta(x, mark.x, size), oz = wrapDelta(z, mark.z, size), d = Math.hypot(ox, oz)
    if (d < 1) continue
    const off = Math.abs(Math.atan2(Math.sin(Math.atan2(-ox, -oz) - heading), Math.cos(Math.atan2(-ox, -oz) - heading))) * 180 / Math.PI
    // Seen when no ground nearer along the way is drawn higher in the view than it is (a tenth of a degree of grace).
    const sight = drawnAngle(x + ox, mark.y, z + oz)
    let clear = true
    for (let t = 6; t < d - 4 && clear; t += Math.max(3, t * 0.03)) {
      const gx = x + ox * t / d, gz = z + oz * t / d
      clear = drawnAngle(gx, sampler.heightAt(gx, gz), gz) <= sight + 0.1 * Math.PI / 180
    }
    const up = sight * 180 / Math.PI
    if (off <= LANDMARK_FIELD && clear) { if (!seen || d < seen.d) seen = { name: mark.name, d, up } }
    else if (!missed || d < missed.d) missed = { name: mark.name, d, why: off > LANDMARK_FIELD ? `${off.toFixed(0)} deg aside` : 'behind ground' }
  }
  const s = seen as { name: string; d: number; up: number } | null, n = missed as { name: string; d: number; why: string } | null
  return s ? { seen: true, text: `landmark ${s.name} ${s.d.toFixed(0)} m, ${s.up.toFixed(1)} deg` }
    : { seen: false, text: `NO-LANDMARK in view${n ? ` (nearest ${n.name} ${n.d.toFixed(0)} m, ${n.why})` : ''}` }
}

const only = process.env.ONLY
console.log(`LANDMARK COUNT: the frames are the judge; this only says where to look. Landmarks counted: monument, architecture, arch, space base, primary lake. The central mountain is not counted (no line-of-sight test of it held up). Driver's eye ${arrivalEyeHeight.value} m over the pad. Camera's eye ${CAMERA_UP} m up and ${CAMERA_BACK} m behind the pad (from the camera's default settings and a traced ride height, not measured here). In view: within ${LANDMARK_FIELD} degrees of the bearing with a line that clears the ground as the game draws it (world/curve.ts curveOffsetAt). Compared with a frame: not yet, at any range.`)
for (const planet of PLANETS) {
  if (only && planet.id !== only) continue
  const seeds = [...new Set(only ? asked : [canonicalSeed(planet.id), ...(planet.id === 'alpine' ? [894493] : []), ...asked])].filter(s => Number.isFinite(s) && s > 0)
  const tally = { worlds: 0, designedClosed: 0, designedWet: 0, turned: 0, lane: 0, laneClosed: 0, hemmed: 0, facesClosed: 0, widened: 0, noLandmark: 0, noLandmarkBefore: 0, noLandmarkCam: 0, noLandmarkCamBefore: 0 }
  for (const seed of seeds) {
    applyPlanet(planet.id, seed, { fresh: true, resetWorld: true, nameSeed: 0, source: 'preset' })
    const data = generateTerrain(seed, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const d = designedArrival(sampler)
    readArrivalView(sampler, d.x, d.z, d.heading)
    const t = performance.now()
    const view = readArrivalView(sampler, d.x, d.z, d.heading)
    times.push(performance.now() - t)
    const actual = materializationPointOf(sampler).heading
    const was = nearest(view.ring, d.heading), now = nearest(view.ring, actual)
    const lane = d.rule === 'route' || d.rule === 'base'
    tally.worlds++
    if (was.closed) tally.designedClosed++
    if (was.waterNear) tally.designedWet++
    if (lane) { tally.lane++; if (was.closed) tally.laneClosed++ }
    if (actual !== d.heading) tally.turned++
    if (view.hemmed) tally.hemmed++
    if (now.closed) tally.facesClosed++
    const open = view.ring.filter(b => !b.closed).length
    const mark = landmarkInView(sampler, d.x, d.z, actual, arrivalEyeHeight.value, 0), markBefore = landmarkInView(sampler, d.x, d.z, d.heading, arrivalEyeHeight.value, 0)
    const cam = landmarkInView(sampler, d.x, d.z, actual, CAMERA_UP, CAMERA_BACK), camBefore = landmarkInView(sampler, d.x, d.z, d.heading, CAMERA_UP, CAMERA_BACK)
    if (!mark.seen) tally.noLandmark++
    if (!markBefore.seen) tally.noLandmarkBefore++
    if (!cam.seen) tally.noLandmarkCam++
    if (!camBefore.seen) tally.noLandmarkCamBefore++
    // What the score alone picked before the widest open run came first: how far that ruling moves this arrival.
    let scored = -1
    if (!lane && !view.kept && view.tier === 1) {
      view.ring.forEach((b, i) => { if (b.coneOpen && !b.waterNear && (scored < 0 || b.score > view.ring[scored].score + 1e-9)) scored = i })
      const moved = Math.abs(Math.atan2(Math.sin(view.ring[scored].heading - actual), Math.cos(view.ring[scored].heading - actual))) * 180 / Math.PI
      if (moved > 0.01) { tally.widened++; console.log(`  WIDER ${planet.id} ${seed}: score alone picked ${deg(view.ring[scored].heading).toFixed(0)} deg in a run ${view.ring[scored].openRun.toFixed(0)} deg wide; arrives ${deg(actual).toFixed(0)} deg in a run ${now.openRun.toFixed(0)} deg wide; moved ${moved.toFixed(1)} deg`) }
    }
    // RING=1: every bearing's skyline in degrees, `~` where water is near, `#` where closed.
    if (process.env.RING) console.log('  ring ' + view.ring.map(b => `${b.wall.toFixed(0)}${b.closed ? '#' : ''}${b.waterNear ? '~' : ''}`).join(' ') + `\n  pad ${d.x.toFixed(0)},${d.z.toFixed(0)} at ${sampler.heightAt(d.x, d.z).toFixed(1)} m; lakes ${(data.inlandLakes ?? []).map(l => `${l.primary ? 'P' : ''}(${l.x.toFixed(0)},${l.z.toFixed(0)} r${l.radius.toFixed(0)})`).join(' ')}; scores ${view.ring.map(b => b.score.toFixed(1)).join(' ')}`)
    console.log(`${planet.id.padEnd(11)} seed ${String(seed).padStart(6)} size ${data.size} rule ${d.rule.padEnd(8)} `
      + `designed ${deg(d.heading).toFixed(0).padStart(3)} deg, skyline ${was.wall.toFixed(1).padStart(5)} deg${was.closed ? ' CLOSED' : ''}${was.waterNear ? ' WATER-NEAR' : ''}; `
      + `arrives ${deg(actual).toFixed(0).padStart(3)} deg, skyline ${now.wall.toFixed(1).padStart(5)} deg${now.closed ? ' CLOSED' : ''}${now.waterNear ? ' WATER-NEAR' : ''}; `
      + `welcome would pick ${deg(view.heading).toFixed(0).padStart(3)} deg tier ${view.tier}; open bearings ${open}/${view.ring.length}, run ${now.openRun.toFixed(0)} deg; driver ${mark.text}; camera ${cam.text}${view.hemmed ? ' HEMMED' : ''}`)
  }
  console.log(`TABLE ${planet.id}: worlds ${tally.worlds}, designed closed ${tally.designedClosed}, designed water-near ${tally.designedWet}, `
    + `on a lane ${tally.lane} (closed ${tally.laneClosed}), turned by welcome ${tally.turned}, moved by the widest-run rule ${tally.widened}, arrives closed ${tally.facesClosed}, hemmed ${tally.hemmed}, no landmark in view from the driver's eye ${tally.noLandmark} (on the designed bearing ${tally.noLandmarkBefore}), from the camera's eye ${tally.noLandmarkCam} (on the designed bearing ${tally.noLandmarkCamBefore})`)
}
times.sort((a, b) => a - b)
console.log(`TIME one ring read, second call per world, Node ${process.version}: median ${times[times.length >> 1].toFixed(3)} ms, worst ${times[times.length - 1].toFixed(3)} ms over ${times.length} worlds`)
