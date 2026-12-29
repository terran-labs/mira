import * as THREE from 'three/webgpu'
import { attribute, cameraPosition, min, mix, modelViewMatrix, normalViewGeometry, positionWorld, smoothstep, storage, uint, uv, vec2, vec3, vec4 } from 'three/tsl'
import { params } from '../../../shared/params'
import { drain, type SliceStep } from '../../core/sliced'
import { sunDayLength, sunNightShare } from '../sky/dayParams'
import { dayNow } from '../sky/dayCycle'
import { wrapDelta } from '../../../shared/wrap'
import type { YetiGathering } from '../creatures/glacialFauna/yetiLife'
import type { Hall } from '../creatures/glacialFauna/yetiHallWalk'
import type { ResidentPlans } from '../creatures/glacialFauna/residents'
import type { CreatureMember, CreaturePath } from '../creatures/plan'
import { newCreaturePose, pathSeat, walkPose } from '../creatures/pose'
import { coatRadius } from '../creatures/glacialFauna/yetiCrowd'
import { YETI_MAX_SLOPE } from '../creatures/glacialFauna/yetiSpecies'
import { FarGroup } from '../../core/farGroup'
import { keepsakeSteps } from '../creatures/keepsakes'
import type { WorldFaunaContext } from '../creatures/worldFauna'
import { applyCurve } from '../curve'
import type { GroundPatch } from '../terrain/groundPatch'
import { sameValue } from '../terrain/groundTiles'
import { glacialFissure } from '../flora/glacialFissure'
import { glacialFieldPhases, LOOK_GLACIAL, sampleGlacialField } from '../terrain/glacialFields'
import { registerSnowFootprints, SNOW_INDENT_KIND_PRINT, unregisterSnowFootprints, type SnowIndentInput } from '../terrain/snowIndents'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { rng, smoothstep as ease } from '../terrain/noise'
import { shelterBack, shelterFront, sleds } from './layout'

type Site = Pick<YetiGathering, 'hearth' | 'approach' | 'seed' | 'seats'>
type Snow = Pick<WorldFaunaContext, 'data' | 'sampler' | 'drawnGround' | 'liquidHeightAt'>
type Step = { x: number; z: number; heading: number; side: number; scale: number; depth: number; drag: number }
type Trail = { steps: Step[]; member: CreatureMember; path: CreaturePath; end: number }
const fadeEnd = 44
const printBudget = 245 // 2,940 triangles, the original public meadow mesh.

/** Trace the same planted feet as creaturePose, once at camp construction.
 * Repeated daytime visits share a path. The return has its own gait phase. */
export function foragingTrails(ctx: Snow, site: Site, members: readonly CreatureMember[]): Trail[] {
  if (!members.length || ctx.data.settings.look !== LOOK_GLACIAL || !ctx.liquidHeightAt) return []
  const { hearth: h, approach: a } = site
  const wear = rng(site.seed ^ 0x1286)
  const trails: Trail[] = []
  const local = (x: number, z: number) => {
    const dx = wrapDelta(h.x, x, ctx.data.size), dz = wrapDelta(h.z, z, ctx.data.size)
    return new THREE.Vector3(dx * a.z - dz * a.x, 0, dx * a.x + dz * a.z)
  }
  const pose = newCreaturePose(2)
  const flat = () => 0 // Height never affects a planted foot's horizontal position.
  for (const member of members) {
    const { legs, spec: { species, scale } } = member
    const seen = new Set<CreaturePath>()
    function print(x: number, z: number, heading: number, side: number): Step {
      const depth = (.84 + .16 * wear()) * (1 - .43 * ease(16, 62, Math.hypot(x, z)))
      return { x, z, heading, side, scale, depth, drag: wear() < .065 ? .072 : 0 }
    }
    for (const [i, leg] of legs.entries()) {
      const { path, gait } = leg
      if (leg.still || seen.has(path)) continue
      seen.add(path)
      const previous = legs[(i + legs.length - 1) % legs.length]
      const start = pathSeat(leg.turn ? path : previous.path, !leg.turn, { x: 0, z: 0, hx: 0, hz: 0 })
      const steps: Step[] = []
      // Resolve each stance even at full speed, ignoring feet in the air.
      const count = Math.ceil(leg.move * leg.speed * 5 / (gait.stride * scale))
      const last: Step[] = []
      for (let k = 0; k <= count; k++) {
        const t = leg.pre + (k === count ? leg.move + leg.post : leg.move * k / count)
        walkPose(member, leg, t, start, flat, pose)
        for (const [j, foot] of pose.feet.entries()) {
          if (!foot.stance) continue
          const { x, z } = local(foot.x, foot.z)
          if (last[j]?.x === x && last[j].z === z) continue
          const heading = Math.atan2(foot.hx * a.x + foot.hz * a.z, foot.hx * a.z - foot.hz * a.x)
          last[j] = print(x, z, heading, Math.sign(species.legs[j].footZ))
          steps.push(last[j])
        }
      }
      // The shared route already bends around the leaves and ends at the
      // picking spot. A separate circle here would invent a second outing.
      trails.push({ member, path, steps, end: leg.start + leg.pre + leg.move + leg.post })
    }
  }
  return trails
}

// One sole in metres, mirrored and scaled per step. A world-sized field
// would need millions of empty cells to resolve the smallest toe.
// Match the model's heel, broad ball and five tapering toes (yeti.ts).
const pads = [[.006, .034, .119, .119], [.022, .122, .107, .142], [0, .212, .154, .116]]
for (let k = 0; k < 5; k++) {
  const w = (.037 - .0031 * k) * 1.08
  pads.push([-.109 + k * (.067 - .0027 * k), .341 - .0036 * k * k, w, w])
}

function* soleRelief() {
  const width = 64, rows = 96, pitch = .007
  const buffer = new THREE.StorageBufferAttribute(width * rows, 4)
  const field = buffer.array
  function rowOfPads(j: number) {
    for (let i = 0; i < width; i++) {
      const u = (i - width / 2) * pitch, v = (j - rows / 2) * pitch + .105
      let d = Infinity
      for (let n = 0; n < pads.length; n++) {
        const [x, y, w, l] = pads[n]
        const pad = Math.hypot((u - x) / w, (v - y) / l)
        // Round the joins across the arch, leaving the toe tips distinct.
        const blend = n < 3 ? .45 : .14
        const overlap = Math.max(0, blend - Math.abs(d - pad))
        d = Math.min(d, pad) - overlap * overlap / (4 * blend)
      }
      const k = 4 * (j * width + i)
      const rim = .002 * ease(.9, 1.04, d) * (1 - ease(1.04, 1.22, d))
      field[k] = rim - .037 * (1 - ease(.34, 1.04, d))
      field[k + 3] = 1 - ease(.68, 1.14, d)
    }
  }
  for (let j = 0; j < rows; j++) {
    if (j % 16 === 0) yield
    rowOfPads(j)
  }
  // Central differences are fixed in sole space. Store them alongside the
  // depth so all three channels share four bilinear reads per fragment.
  for (let k = width * 4; k < field.length - width * 4; k += 4) {
    field[k + 1] = (field[k + 4] - field[k - 4]) / (2 * pitch)
    field[k + 2] = (field[k + width * 4] - field[k - width * 4]) / (2 * pitch)
  }
  const samples = storage(buffer, 'vec4').toReadOnly()
  const q = uv().sub(vec2(0, .105)).div(pitch).add(vec2(width / 2, rows / 2))
  const cell = q.floor(), w = q.sub(cell)
  const k = uint(cell.y).mul(width).add(uint(cell.x))
  const row = (off: number) => mix(samples.element(k.add(off)), samples.element(k.add(off + 1)), w.x)
  return mix(row(0), row(width), w.y)
}

function* snowIndent(webgpu: boolean, warmth?: THREE.Node<'vec3'>) {
  const stamp = webgpu ? yield* soleRelief() : undefined
  // Lambert lights the relief without the standard material’s BRDF lookup texture.
  const material = new THREE.MeshLambertNodeMaterial({ name: 'Yeti tracks', transparent: true,
    depthWrite: false, flatShading: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })
  material.setupEnvironment = () => null
  const distance = positionWorld.distance(cameraPosition)
  const fade = smoothstep(16, fadeEnd, distance).oneMinus()
  // The smaller pads disappear before they can alias into bright streaks.
  const toes = smoothstep(.265, .32, uv().y).mul(smoothstep(5, 13, distance))
  const axis = attribute('soleAxis', 'vec4')
  const opacity = fade.mul(axis.w).mul(.77).mul(toes.oneMinus())
  if (stamp) {
    const tx = stamp.y.mul(axis.z), tz = stamp.z
    const slope = vec3(axis.x.mul(tz).sub(axis.y.mul(tx)), 0, axis.y.mul(tz).add(axis.x.mul(tx)))
    material.normalNode = normalViewGeometry.sub(modelViewMatrix.mul(vec4(slope.mul(axis.w), 0)).xyz).normalize()
    const sunk = stamp.x.negate()
    material.colorNode = mix(vec3(.48, .6, .72), vec3(.19, .31, .48), smoothstep(0, .032, sunk))
    material.opacityNode = stamp.w.mul(opacity)
  } else {
    // WebGL 2 has no storage buffers. Keep the same five toes and heel.
    const [first, ...rest] = pads.map(([x, y, w, l]) => uv().sub(vec2(x, y)).div(vec2(w, l)).length())
    const shape = rest.reduce((d, pad) => min(d, pad), first)
    material.colorNode = mix(vec3(.19, .31, .48), vec3(.48, .6, .72), smoothstep(.45, 1.11, shape))
    material.opacityNode = smoothstep(.68, 1.14, shape).oneMinus().mul(opacity)
  }
  if (warmth) material.emissiveNode = warmth
  applyCurve(material)
  return material
}

function snowAt(ctx: Snow) {
  const { size, seed } = ctx.data
  const phases = glacialFieldPhases(seed)
  const normal = new THREE.Vector3()
  const minY = 1 / Math.hypot(1, YETI_MAX_SLOPE)
  return (x: number, z: number, access?: Hall) => {
    // Only visiting walkers use the cut apron. The outdoor heightfield
    // continues over the aisle, where their soles are on the floor below.
    if (access?.inside(x, z)) return false
    const y = ctx.sampler.heightAt(x, z)
    if (access && access.floorAt(x, z) < y) return false
    if (y <= ctx.liquidHeightAt(x, z) || ctx.sampler.normalAt(x, z, normal).y < minY) return false
    // Ground this gentle holds snow wherever the glacier does not run (glacialGround.ts), and only its ice cracks.
    return sampleGlacialField(x, z, size, phases) < .5 || !glacialFissure(x, z, size, phases)
  }
}

function* trackSteps(ctx: Snow, site: Site, members: readonly CreatureMember[], hall?: ResidentPlans['hall'], keepEmpty = false, timed = false) {
  const trails = foragingTrails(ctx, site, members)
  yield
  if (!trails.length && !keepEmpty) return
  const { approach: a, hearth: h } = site
  const snow = snowAt(ctx)
  const pos: number[] = [], coords: number[] = [], axes: number[] = [], indices: number[] = []
  const snowIndents: SnowIndentInput[] = []
  const seats = site.seats.map(s => {
    const dx = wrapDelta(h.x, s.x, ctx.data.size), dz = wrapDelta(h.z, s.z, ctx.data.size)
    return { x: dx * a.z - dz * a.x, z: dx * a.x + dz * a.z }
  })
  // Several walkers share the approaches. Give each direction a chance to
  // leave a mark before an earlier walker covers the whole stretch.
  const ring = Math.max(0, ...seats.map(s => Math.hypot(s.x, s.z))) + 2.5
  const stamped: { x: number; z: number; scale: number }[] = []
  const kept = new Set<Step>()
  function stamp(step: Step, access?: Hall) {
    const r = Math.hypot(step.x, step.z)
    // Beside a parked car the outermost seats shift away from the lane.
    if (r < 1.72 || (r < ring && (step.z < 0 || Math.abs(step.x) > 1.35))) return false
    if (seats.some((seat, i) => Math.hypot(step.x - seat.x, step.z - seat.z) < coatRadius(i) + .47 * step.scale)) return false
    if (Math.abs(step.x) < 4 && step.z <= shelterFront + .4 && step.z >= shelterBack - .4) return false
    if (sleds.some(s => Math.hypot(step.x - s.across, step.z - s.along) < 1.4 * s.size)) return false
    const dx = Math.cos(step.heading) * step.scale, dz = Math.sin(step.heading) * step.scale
    // Check the full quad at the entrance so even a corner stays off the sill.
    const onSnow = (u: number, v: number) => {
      const x = step.x + v * dx - u * dz, z = step.z + v * dz + u * dx
      return snow(h.x + x * a.z + z * a.x, h.z - x * a.x + z * a.z, access)
    }
    const edge = access ? .2 : .15, heel = (access ? -.21 : -.09) - step.drag, toe = access ? .42 : .39
    if (!onSnow(0, .15) || !onSnow(-edge, heel) || !onSnow(edge, heel) ||
      !onSnow(-edge, toe) || !onSnow(edge, toe)) return false
    const x = step.x + .15 * dx, z = step.z + .15 * dz
    if (stamped.some(p => (p.x - x) ** 2 + (p.z - z) ** 2 < (.29 * (step.scale + p.scale)) ** 2)) return false
    stamped.push({ x, z, scale: step.scale })
    kept.add(step)
    return true
  }
  // Advance to the next clear print on each leg in turn. Never revisit
  // a rejected step or spend the budget twice on a shared footprint.
  const walks = trails.map(({ steps, member }) => ({
    steps: steps.values(),
    access: hall?.trip.active && hall.trip.includes(members.indexOf(member)) ? hall.access : undefined,
  }))
  while (walks.length && kept.size < printBudget) {
    for (let i = walks.length - 1; i >= 0 && kept.size < printBudget; i--) {
      const { steps, access } = walks[i]
      let next = steps.next()
      while (!next.done && !stamp(next.value, access)) next = steps.next()
      if (next.done) walks.splice(i, 1)
    }
  }
  yield
  // Keep neighbours in the same clipmap run even though the walks took turns.
  const reveals: { end: number; indices: number; prints: number }[] = []
  if (timed) trails.sort((a, b) => a.end - b.end)
  function draw(step: Step) {
    const dx = Math.cos(step.heading) * step.scale, dz = Math.sin(step.heading) * step.scale
    const heelL = .04 - step.drag * .6, toeL = .24
    const hx = step.x + heelL * dx, hz = step.z + heelL * dz
    const tx = step.x + toeL * dx, tz = step.z + toeL * dz
    snowIndents.push({
      ax: h.x + hx * a.z + hz * a.x,
      az: h.z - hx * a.x + hz * a.z,
      bx: h.x + tx * a.z + tz * a.x,
      bz: h.z - tx * a.x + tz * a.z,
      halfWidth: .132 * step.scale,
      depth: step.depth * .65,
      rim: .95,
      kind: SNOW_INDENT_KIND_PRINT,
    })
    for (let j = 0; j <= 3; j++) for (let i = 0; i <= 2; i++) {
      const u = (i - 1) * .2, v = (j - 1) * .21
      const k = pos.length / 3
      const along = v < 0 ? v - step.drag : v
      pos.push(step.x + along * dx - u * dz, 0, step.z + along * dz + u * dx)
      coords.push(step.side * u, v)
      axes.push(dx / step.scale, dz / step.scale, step.side, step.depth)
      if (i && j) indices.push(k - 4, k - 3, k, k - 4, k, k - 1)
    }
  }
  for (const { steps, end } of trails) {
    const start = indices.length
    for (const step of steps) if (kept.has(step)) draw(step)
    if (timed && indices.length > start) reveals.push({ end, indices: indices.length, prints: snowIndents.length })
  }
  if (!pos.length && !keepEmpty) return
  const geometry = new THREE.BufferGeometry()
  const positions = new THREE.Float32BufferAttribute(pos, 3)
  geometry.setAttribute('position', positions)
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(coords, 2))
  geometry.setAttribute('soleAxis', new THREE.Float32BufferAttribute(axes, 4))
  geometry.setIndex(indices)
  const surface = ctx.drawnGround
  // Only moving clipmap strips need continuous re-seating. Keep distant
  // stretches out of that work even while the nearest step is under the lens.
  const runs: { start: number; end: number; radius: number; dx: number; dz: number; patch: GroundPatch }[] = []
  const stride = 12 * 12 // twelve vertices per print, twelve prints per run
  for (let start = 0; start < positions.count; start += stride) {
    const end = Math.min(start + stride, positions.count)
    const px = positions.getX(start), pz = positions.getZ(start)
    let radius = 0
    for (let i = start; i < end; i++) radius = Math.max(radius, Math.hypot(positions.getX(i) - px, positions.getZ(i) - pz))
    runs.push({ start, end, radius, dx: px * a.z + pz * a.x, dz: pz * a.z - px * a.x,
      patch: { spacing: 0, relief: 0, morph: 0 } })
  }
  function seat(x: number, z: number, start: number, end: number) {
    for (let i = start; i < end; i++) {
      const px = positions.getX(i), pz = positions.getZ(i)
      const wx = x + px * a.z + pz * a.x, wz = z - px * a.x + pz * a.z
      const y = surface ? surface.heightAt(wx, wz) : ctx.sampler.heightAt(wx, wz)
      positions.setY(i, y - h.y + .004)
    }
    positions.needsUpdate = true
  }
  seat(h.x, h.z, 0, positions.count)
  geometry.computeBoundingSphere()
  const reach = geometry.boundingSphere!.center.length() + geometry.boundingSphere!.radius
  return { geometry, reach, runs, seat, snowIndents, reveals }
}

type Tracks = ReturnType<typeof trackSteps> extends Generator<unknown, infer T> ? T : never
type Outings = Pick<ResidentPlans, 'syncCamp' | 'hall' | 'campRest'>
/** The tracks of the walks the family goes on as its round stands, and what they were made from. */
export interface MadeTracks { of: readonly unknown[]; tracks: Tracks }

const walked = (ctx: Snow, members: readonly CreatureMember[]) => members.length > 0 && ctx.data.settings.look === LOOK_GLACIAL && !!ctx.liquidHeightAt
const eveningOf = ({ campRest }: Outings) => sunDayLength.value === 0 ? campRest?.leave ?? 0 : 0
/** The day's clock gives the walkers other legs. */
const outingsOf = (members: readonly CreatureMember[], plans: Outings) => [eveningOf(plans), ...members.flatMap(m => m.legs)]

/** The tracks `addFootprints` lays, made beforehand. */
export function* prepareFootprints(ctx: Snow, site: Site, members: readonly CreatureMember[], plans: Outings): Generator<SliceStep, MadeTracks | undefined> {
  if (!walked(ctx, members)) return
  const of = outingsOf(members, plans)
  return { of, tracks: yield* trackSteps(ctx, site, members, plans.hall, !!plans.syncCamp, eveningOf(plans) > 0) }
}

/** Reuse the tracks from prepareFootprints if the family still takes the same walks. */
export function addFootprints(...args: Parameters<typeof footprintSteps>) {
  return drain(footprintSteps(...args))
}

export function* footprintSteps(camp: THREE.Group, ctx: Snow, site: Site, members: readonly CreatureMember[],
  webgpu: boolean, warmth?: THREE.Node<'vec3'>, plans: Outings = {}, made?: MadeTracks) {
  if (!walked(ctx, members)) return
  const { syncCamp, hall } = plans
  // The day may have changed since the walks were planned, before the tracks were mounted.
  if (made) syncCamp?.()
  const day = sunDayLength.value, night = sunNightShare.value
  // A camp may open at a stopped dusk with no outings. Keep the same vertex
  // layout ready for warmup and listen for the clock starting again.
  // At a stopped dusk the sun stands still but the harp player keeps room time.
  // Prepare both paths once. Reveal the drawing and the dents together after each walk.
  let evening = eveningOf(plans)
  let tracks = made && sameValue(made.of, outingsOf(members, plans)) ? made.tracks
    : yield* trackSteps(ctx, site, members, hall, !!syncCamp, evening > 0)
  if (!tracks) return
  let material: THREE.MeshLambertNodeMaterial | undefined
  try {
    yield
    material = yield* keepsakeSteps('yeti tracks', () => snowIndent(webgpu, warmth), warmth)
  } finally {
    if (!material) tracks.geometry.dispose()
  }
  const mesh = new THREE.Mesh(tracks.geometry, material)
  mesh.name = 'Yeti foraging trails'
  mesh.visible = tracks.runs.length > 0
  camp.add(mesh)
  registerAcrossWater(mesh, 'above')
  let shown = -1
  function showWalks(room: number) {
    if (!tracks) return
    const clock = room % evening
    let count = 0
    while (count < tracks.reveals.length && tracks.reveals[count].end <= clock) count++
    if (count === shown) return
    shown = count
    const walk = tracks.reveals[count - 1]
    mesh.geometry.setDrawRange(0, walk?.indices ?? 0)
    registerSnowFootprints(mesh, tracks.snowIndents.slice(0, walk?.prints ?? 0))
    mesh.visible = !!walk
  }
  if (evening) showWalks(dayNow())
  else registerSnowFootprints(mesh, tracks.snowIndents)

  // The room can shorten the provisional day after camp construction and
  // cancel an outing. Keep the warmed material and replace only the snow.
  // Pausing the sun for a picture should leave the day's tracks intact.
  const refresh = () => {
    if (!syncCamp || sunDayLength.value === 0) return
    syncCamp()
    evening = 0
    tracks = drain(trackSteps(ctx, site, members, hall))
    if (!tracks) {
      mesh.visible = false
      unregisterSnowFootprints(mesh)
      return
    }
    mesh.geometry.dispose()
    mesh.geometry = tracks.geometry
    registerSnowFootprints(mesh, tracks.snowIndents)
  }
  // The room may have changed the walks while we were making the tracks or their material.
  if (day !== sunDayLength.value || night !== sunNightShare.value) refresh()
  const unsubscribe = syncCamp && params.onChange(id => {
    if (id === sunDayLength.def.id || id === sunNightShare.def.id) refresh()
  })

  const surface = ctx.drawnGround
  /** Metres to the nearest prints. */
  const away = (eye: { x: number; z: number }) => {
    let nearest = Infinity
    for (const run of tracks?.runs ?? []) nearest = Math.min(nearest,
      Math.hypot(wrapDelta(eye.x, site.hearth.x + run.dx, ctx.data.size), wrapDelta(eye.z, site.hearth.z + run.dz, ctx.data.size)) - run.radius)
    return nearest
  }
  const far = new FarGroup('Yeti tracks', () => [mesh], away, eye => away(eye) < fadeEnd, 'hidden', fadeEnd)
  return {
    mesh, far,
    update(distance: number, eye: THREE.Vector3, room = dayNow()) {
      if (!tracks?.runs.length) return
      if (evening) {
        showWalks(room)
        if (!shown) return
      }
      const { reach, runs, seat } = tracks
      mesh.visible = distance < reach + fadeEnd && far.mayDraw(eye)
      if (!mesh.visible || !surface) return
      const { x, z } = camp.position
      for (const run of runs) {
        const wx = x + run.dx, wz = z + run.dz
        if ((wx - eye.x) ** 2 + (wz - eye.z) ** 2 > (fadeEnd + run.radius) ** 2) continue
        if (surface.patchAt(wx, wz, run.radius, run.patch)) seat(x, z, run.start, run.end)
      }
    },
    dispose() {
      unsubscribe?.()
      far.dispose()
      unregisterSnowFootprints(mesh)
      unregisterAcrossWater(mesh)
      mesh.geometry.dispose()
      mesh.material.dispose()
    },
  }
}
