import * as THREE from 'three/webgpu'
import { attribute, cameraPosition, min, mix, modelViewMatrix, normalViewGeometry, positionWorld, smoothstep, storage, uint, uv, vec2, vec3, vec4 } from 'three/tsl'
import { wrapDelta } from '../../../shared/wrap'
import type { YetiGathering } from '../creatures/glacialFauna/yetiLife'
import { YETI, YETI_FAMILY, YETI_MAX_SLOPE } from '../creatures/glacialFauna/yetiSpecies'
import type { WorldFaunaContext } from '../creatures/worldFauna'
import { applyCurve } from '../curve'
import type { GroundPatch } from '../terrain/groundPatch'
import { glacialFissure } from '../flora/glacialFissure'
import { glacialFieldPhases, LOOK_GLACIAL, sampleGlacialField } from '../terrain/glacialFields'
import { registerSnowFootprints, SNOW_INDENT_KIND_PRINT, unregisterSnowFootprints, type SnowIndentInput } from '../terrain/snowIndents'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { rng, smoothstep as ease } from '../terrain/noise'
import { shelterBack, shelterFront, sleds } from './layout'

type Site = Pick<YetiGathering, 'hearth' | 'approach' | 'seed' | 'seats'>
type Snow = Pick<WorldFaunaContext, 'data' | 'plants' | 'sampler' | 'drawnGround' | 'liquidHeightAt'>
type Step = { x: number; z: number; heading: number; side: number; scale: number; depth: number; drag: number }
type Trail = { steps: Step[]; target?: THREE.Vector3 }
const point = (x: number, z: number) => new THREE.Vector3(x, 0, z)
const fadeEnd = 44
const adolescent = YETI_FAMILY.find(m => m.age === 'adolescent')!.spec.scale
const child = YETI_FAMILY.find(m => m.age === 'young')!.spec.scale

/** Metres in the camp frame. Soft plants are the edible ones. Group companions
 * before picking destinations so two routes never visit the same clump. */
export function foragingTrails(ctx: Snow, site: Site): Trail[] {
  if (ctx.data.settings.look !== LOOK_GLACIAL || !ctx.liquidHeightAt) return []
  const { hearth: h, approach: a } = site
  const dice = rng(site.seed), wear = rng(site.seed ^ 0x1286)
  const nearby: THREE.Vector3[] = []
  for (const p of ctx.plants ?? []) {
    const dx = wrapDelta(h.x, p.x, ctx.data.size), dz = wrapDelta(h.z, p.z, ctx.data.size)
    if (dx * dx + dz * dz < 70 ** 2 && !p.trunkRadius) nearby.push(point(dx * a.z - dz * a.x, dx * a.x + dz * a.z))
  }
  nearby.sort((p, q) => p.lengthSq() - q.lengthSq())
  const trails: Trail[] = []
  const visited: THREE.Vector3[] = []

  function walk(path: THREE.CatmullRomCurve3, scale: number, offset = 0) {
    const steps: Step[] = []
    const length = path.getLength()
    let side = dice() < .5 ? -1 : 1
    for (let d = 0; d < length; d += YETI.walk.stride * scale * (.47 + .06 * dice())) {
      const t = d / length, p = path.getPointAt(t), dir = path.getTangentAt(t)
      const across = side * scale * (.2 + .045 * dice()) + offset + (offset ? .28 * Math.sin(.84 * d) : 0)
      const x = p.x - across * dir.z, z = p.z + across * dir.x
      const depth = (.84 + .16 * wear()) * (1 - .43 * ease(16, 62, Math.hypot(x, z)))
      const drag = wear() < .065 ? .072 : 0
      steps.push({ x, z, side, scale, depth, drag, heading: Math.atan2(dir.z, dir.x) + side * (.03 + .18 * dice()) })
      side = -side
    }
    return steps
  }

  function walkable(steps: Step[]) {
    let last = h.y
    for (const step of steps) {
      const x = h.x + step.x * a.z + step.z * a.x, z = h.z - step.x * a.x + step.z * a.z
      const y = ctx.sampler.heightAt(x, z)
      if (!Number.isFinite(y) || y <= ctx.liquidHeightAt(x, z) || Math.abs(y - last) > .48) return false
      last = y
    }
    return true
  }

  for (const target of nearby) {
    if (visited.length === 2) break
    if (visited.some(p => p.distanceTo(target) < 13)) continue
    const group = nearby.filter(p => p.distanceTo(target) < 10)
    const centre = new THREE.Box3().setFromPoints(group).getCenter(new THREE.Vector3())
    const spread = Math.max(...group.map(p => p.distanceTo(centre)))
    const dir = centre.clone().normalize(), across = point(-dir.z, dir.x)
    const turn = dir.x > 0 ? 1 : -1
    // Leave through the gap between the drying rack or sleds and the fire.
    const path = [point(turn * 1.9, .8), point(turn * 4, 2.6), point(turn * 8, 3.3)]
    if (dir.z < -.35) {
      path.push(point(turn * 10, -.5), point(turn * 10, -6))
    } else if (dir.z > .7) {
      path.splice(1, 2, point(turn * 2.4, 5), point(turn * 1.8, 9))
    }
    const radius = 2.25 + spread + dice() * .4
    const bend = (d: number, drift: number) => dir.clone().multiplyScalar(d).addScaledVector(across, drift)
    const distance = centre.length()
    if (distance > 24) path.push(bend(distance * .56, turn * (1.5 + dice() * 2)))
    path.push(bend(distance - 5, -turn * radius))
    // Enter tangentially, then walk almost a full turn around the flower.
    for (let i = 0; i <= 14; i++) {
      const angle = i * Math.PI / 8, r = radius + .16 * Math.sin(3 * angle)
      path.push(bend(distance + Math.sin(angle) * r, -turn * Math.cos(angle) * r))
    }
    const curve = new THREE.CatmullRomCurve3(path)
    const steps = walk(curve, 1)
    if (!walkable(steps)) continue
    visited.push(target)
    trails.push({ target, steps })
    if (trails.length === 1) {
      const young = walk(curve, adolescent, -.96 * turn)
      if (walkable(young)) trails.push({ target, steps: young })
    }
  }
  // The family sits between the shelter and the hearth. Keep the short
  // trips in the front opening and let them diverge beyond the seats.
  for (const side of [-1, 1]) {
    const path = [point(.3 * side, 2.1), point(.32 * side, 4), point(1.35 * side, 6.7)]
    if (side > 0) path.reverse()
    trails.push({ steps: walk(new THREE.CatmullRomCurve3(path), side > 0 ? child : 1) })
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

export function addFootprints(camp: THREE.Group, ctx: Snow, site: Site, webgpu: boolean, warmth?: THREE.Node<'vec3'>) {
  const trails = foragingTrails(ctx, site)
  if (!trails.length) return
  const { approach: a, hearth: h } = site
  const snow = snowAt(ctx)
  const pos: number[] = [], coords: number[] = [], axes: number[] = [], indices: number[] = []
  const snowIndents: SnowIndentInput[] = []
  const seats = site.seats.map(s => {
    const dx = wrapDelta(h.x, s.x, ctx.data.size), dz = wrapDelta(h.z, s.z, ctx.data.size)
    return point(dx * a.z - dz * a.x, dx * a.x + dz * a.z)
  })
  // Start the longer trails outside the ring, including room for the family
  // to step out for a parked car. Leave a coat and a whole sole at each seat.
  const ring = Math.max(0, ...seats.map(s => s.length())) + 2.5
  for (const { steps, target } of trails) for (const step of steps) {
    const r = Math.hypot(step.x, step.z)
    if (r < (target ? ring : 1.72)) continue
    if (r < ring && seats.some(s => Math.hypot(step.x - s.x, step.z - s.z) < 1.5 + .47 * step.scale)) continue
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
  if (!pos.length) return
  const geometry = new THREE.BufferGeometry()
  const positions = new THREE.Float32BufferAttribute(pos, 3)
  geometry.setAttribute('position', positions)
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(coords, 2))
  geometry.setAttribute('soleAxis', new THREE.Float32BufferAttribute(axes, 4))
  geometry.setIndex(indices)
  const mesh = new THREE.Mesh(geometry, snowIndent(webgpu, warmth))
  mesh.name = 'Yeti foraging trails'
  camp.add(mesh)
  registerAcrossWater(mesh, 'above')
  registerSnowFootprints(mesh, snowIndents)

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
  return {
    update(distance: number, eye: THREE.Vector3) {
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
      unregisterSnowFootprints(mesh)
      unregisterAcrossWater(mesh)
      geometry.dispose()
      mesh.material.dispose()
    },
  }
}
