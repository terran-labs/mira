import * as THREE from 'three/webgpu'
import { attribute, cameraPosition, min, mix, modelViewMatrix, normalViewGeometry, positionWorld, smoothstep, storage, uint, uv, vec2, vec3, vec4 } from 'three/tsl'
import { params } from '../../../shared/params'
import { sunDayLength, sunNightShare } from '../sky/dayParams'
import { wrapDelta } from '../../../shared/wrap'
import type { YetiGathering } from '../creatures/glacialFauna/yetiLife'
import type { CreatureMember, CreaturePath } from '../creatures/plan'
import { newCreaturePose, pathSeat, walkPose } from '../creatures/pose'
import { coatRadius } from '../creatures/glacialFauna/yetiCrowd'
import { YETI_MAX_SLOPE } from '../creatures/glacialFauna/yetiSpecies'
import type { WorldFaunaContext } from '../creatures/worldFauna'
import { applyCurve } from '../curve'
import type { GroundPatch } from '../terrain/groundPatch'
import { glacialFissure } from '../flora/glacialFissure'
import { glacialFieldPhases, LOOK_GLACIAL, sampleGlacialField } from '../terrain/glacialFields'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { rng, smoothstep as ease } from '../terrain/noise'
import { shelterBack, shelterFront, sleds } from './layout'

type Site = Pick<YetiGathering, 'hearth' | 'approach' | 'seed' | 'seats'>
type Snow = Pick<WorldFaunaContext, 'data' | 'plants' | 'sampler' | 'drawnGround' | 'liquidHeightAt'>
type Step = { x: number; z: number; heading: number; side: number; scale: number; depth: number; drag: number }
type Trail = { steps: Step[]; member: CreatureMember; path: CreaturePath; target?: THREE.Vector3 }
const fadeEnd = 44
const printBudget = 245 // 2,940 triangles, the original public meadow mesh.

/** Trace the same planted feet as creaturePose, once at camp construction.
 * Repeated daytime visits share a path. The return has its own gait phase. */
export function foragingTrails(ctx: Snow, site: Site, members: readonly CreatureMember[]): Trail[] {
  if (!members.length || ctx.data.settings.look !== LOOK_GLACIAL || !ctx.liquidHeightAt) return []
  const { hearth: h, approach: a } = site
  const wear = rng(site.seed ^ 0x1286)
  const trails: Trail[] = []
  const visited: THREE.Vector3[] = []
  const local = (x: number, z: number) => {
    const dx = wrapDelta(h.x, x, ctx.data.size), dz = wrapDelta(h.z, z, ctx.data.size)
    return new THREE.Vector3(dx * a.z - dz * a.x, 0, dx * a.x + dz * a.z)
  }
  const blooms = []
  for (const p of ctx.plants ?? []) {
    if (p.trunkRadius) continue
    const centre = local(p.x, p.z)
    if (centre.lengthSq() < 70 ** 2) blooms.push({ centre, reach: p.reach })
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
      trails.push({ member, path, steps })

      // Only extend an outward stop within picking distance. Keep the
      // smaller walkers strictly on their own routes.
      const end = local(path.x[path.n - 1], path.z[path.n - 1])
      if (scale < .8 || end.lengthSq() <= local(path.x[0], path.z[0]).lengthSq()) continue
      const bloom = blooms.filter(b => end.distanceTo(b.centre) <= b.reach + 1.5)
        .sort((p, q) => end.distanceToSquared(p.centre) - end.distanceToSquared(q.centre))[0]
      if (!bloom || visited.some(p => p.distanceTo(bloom.centre) < 7)) continue
      const target = bloom.centre
      visited.push(target)
      const radius = Math.max(1.55, Math.min(bloom.reach + .18, end.distanceTo(target)))
      const angle = Math.atan2(end.z - target.z, end.x - target.x)
      const turn = Math.sin(steps[steps.length - 1].heading - angle) > 0 ? 1 : -1
      const loop: Step[] = []
      const stepLength = .5 * path.length / path.u[path.n - 1]
      for (let d = 0; d < 2 * Math.PI * radius; d += stepLength) {
        const theta = angle + turn * d / radius
        const foot = species.legs[loop.length % 2]
        const r = radius - turn * foot.footZ * scale + .12 * Math.sin(3 * theta)
        loop.push(print(target.x + r * Math.cos(theta), target.z + r * Math.sin(theta),
          theta + turn * Math.PI / 2, Math.sign(foot.footZ)))
      }
      trails.push({ member, path, steps: loop, target })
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

function soleRelief() {
  const width = 64, rows = 96, pitch = .007
  const buffer = new THREE.StorageBufferAttribute(width * rows, 4)
  const field = buffer.array
  for (let j = 0; j < rows; j++) for (let i = 0; i < width; i++) {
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
  // Central differences are fixed in sole space. Store them alongside the
  // depth so all three channels share four bilinear reads per fragment.
  for (let k = width * 4; k < field.length - width * 4; k += 4) {
    field[k + 1] = (field[k + 4] - field[k - 4]) / (2 * pitch)
    field[k + 2] = (field[k + width * 4] - field[k - width * 4]) / (2 * pitch)
  }
  const samples = storage(buffer, 'vec4', buffer.count).toReadOnly()
  const q = uv().sub(vec2(0, .105)).div(pitch).add(vec2(width / 2, rows / 2))
  const cell = q.floor(), w = q.sub(cell)
  const k = uint(cell.y).mul(width).add(uint(cell.x))
  const row = (off: number) => mix(samples.element(k.add(off)), samples.element(k.add(off + 1)), w.x)
  return mix(row(0), row(width), w.y)
}

function snowIndent(webgpu: boolean, warmth?: THREE.Node<'vec3'>) {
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
  if (webgpu) {
    const stamp = soleRelief()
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
  return (x: number, z: number) => {
    if (ctx.sampler.heightAt(x, z) <= ctx.liquidHeightAt(x, z) || ctx.sampler.normalAt(x, z, normal).y < minY) return false
    if (sampleGlacialField(x, z, size, phases) < .5) return false
    return !glacialFissure(x, z, size, phases)
  }
}

function trackGeometry(ctx: Snow, site: Site, members: readonly CreatureMember[]) {
  const trails = foragingTrails(ctx, site, members)
  if (!trails.length) return
  const { approach: a, hearth: h } = site
  const snow = snowAt(ctx)
  const pos: number[] = [], coords: number[] = [], axes: number[] = [], indices: number[] = []
  const seats = site.seats.map(s => {
    const dx = wrapDelta(h.x, s.x, ctx.data.size), dz = wrapDelta(h.z, s.z, ctx.data.size)
    return { x: dx * a.z - dz * a.x, z: dx * a.x + dz * a.z }
  })
  // Walkers retrace the same snow. Let a clear stretch of each direction
  // survive where their soles overlap. Keep a run together for clipmap updates.
  const first: Step[][] = [], loops: Step[][] = [], rest: Step[][] = []
  const ring = Math.max(0, ...seats.map(s => Math.hypot(s.x, s.z))) + 2.5
  for (const trail of trails) {
    const steps = trail.steps.filter(s => {
      const r = Math.hypot(s.x, s.z)
      // Beside a parked car the outermost seats shift away from the lane.
      if (r < 1.72 || (r < ring && (s.z < 0 || Math.abs(s.x) > 1.35))) return false
      return !seats.some((seat, i) => Math.hypot(s.x - seat.x, s.z - seat.z) < coatRadius(i) + .47 * s.scale)
    })
    if (trail.target) loops.push(steps)
    else {
      const split = Math.ceil(steps.length / 2)
      first.push(steps.slice(0, split))
      rest.push(steps.slice(split))
    }
  }
  const stamped: { x: number; z: number; scale: number }[] = []
  // Fill any gaps only after both directions and the flower visits have a turn.
  for (const step of [...first, ...loops, ...rest].flat()) {
    if (stamped.length >= printBudget) break
    if (Math.abs(step.x) < 4 && step.z <= shelterFront + .4 && step.z >= shelterBack - .4) continue
    if (sleds.some(s => Math.hypot(step.x - s.across, step.z - s.along) < 1.4 * s.size)) continue
    const dx = Math.cos(step.heading) * step.scale, dz = Math.sin(step.heading) * step.scale
    // Sample both sides from the heel to the toes before committing a print.
    const onSnow = (u: number, v: number) => {
      const x = step.x + v * dx - u * dz, z = step.z + v * dz + u * dx
      return snow(h.x + x * a.z + z * a.x, h.z - x * a.x + z * a.z)
    }
    if (!onSnow(0, .15) || !onSnow(-.15, -.09 - step.drag) || !onSnow(.15, -.09 - step.drag) ||
      !onSnow(-.15, .39) || !onSnow(.15, .39)) continue
    const x = step.x + .15 * dx, z = step.z + .15 * dz
    if (stamped.some(p => (p.x - x) ** 2 + (p.z - z) ** 2 < (.29 * (step.scale + p.scale)) ** 2)) continue
    stamped.push({ x, z, scale: step.scale })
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
  if (!pos.length) return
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
  return { geometry, reach, runs, seat }
}

export function addFootprints(camp: THREE.Group, ctx: Snow, site: Site, members: readonly CreatureMember[],
  webgpu: boolean, warmth?: THREE.Node<'vec3'>, syncCamp?: () => void) {
  let tracks = trackGeometry(ctx, site, members)
  if (!tracks) return
  const mesh = new THREE.Mesh(tracks.geometry, snowIndent(webgpu, warmth))
  mesh.name = 'Yeti foraging trails'
  camp.add(mesh)
  registerAcrossWater(mesh, 'above')

  // The room can shorten the provisional day after camp construction and
  // cancel an outing. Keep the warmed material and replace only the snow.
  // Pausing the sun for a picture should leave the day's tracks intact.
  const unsubscribe = syncCamp && params.onChange(id => {
    if (id !== sunDayLength.def.id && id !== sunNightShare.def.id) return
    if (sunDayLength.value === 0) return
    syncCamp()
    tracks = trackGeometry(ctx, site, members)
    if (!tracks) {
      mesh.visible = false
      return
    }
    mesh.geometry.dispose()
    mesh.geometry = tracks.geometry
  })

  const surface = ctx.drawnGround
  return {
    update(distance: number, eye: THREE.Vector3) {
      if (!tracks) return
      const { reach, runs, seat } = tracks
      mesh.visible = distance < reach + fadeEnd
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
      unregisterAcrossWater(mesh)
      mesh.geometry.dispose()
      mesh.material.dispose()
    },
  }
}
