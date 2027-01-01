import * as THREE from 'three/webgpu'
import { Fn, attribute, diffuseColor, mix, positionGeometry, smoothstep, uniform, vec3 } from 'three/tsl'
import type { SliceStep } from '../../../core/sliced'
import { keepsake, shapeSteps } from '../../creatures/keepsakes'
import { scenery, type Ground } from '../../creatures/worldFauna/sculpt'
import { FLOOR_LIFT, type CavernPlacement } from '../../terrain/caves/cavernShape'
import { rng } from '../../terrain/noise'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { airTo } from '../../weather/atmosphere'
import { prevailingWindHeading, prevailingWindStrength } from '../../weather/wind'
import { bark, Camp, cord, cos, fleece, path, PI, sin, V } from '../objects/surface'
import { planApproachLamps, type ApproachLamp } from './approachLamps'
import { caveAlone, cavernOffsetToHearthLocal } from './layout'

const cedar = new THREE.Color(0x945638)
const tar = new THREE.Color(0x482921)
const snow = new THREE.Color(0xe0eefc)
const slate = new THREE.Color(0x526074)
const ice = new THREE.Color(0x83bcca)
export const MAX_SWAY = .16
const ochre = new THREE.Color(0xe09b40)
const madder = new THREE.Color(0xb63c32)
const spruce = new THREE.Color(0x227681)
const amber = new THREE.Color(0xe07824)
const tau = PI * 2

/** Turn a profile in metres around the timber or the lantern axis. */
function turn(c: Camp, centre: THREE.Vector3, rings: [number, number][], tint: THREE.Color,
  sides: number, ripple = 0) {
  const rows = rings.length - 1
  c.frame.panel(sides, rows, (u, v) => {
    const [y, r] = rings[Math.round(v * rows)]
    const a = u * tau
    return centre.clone().add(new V(r * cos(a), y + ripple * sin(a * 3 + v), -r * sin(a)))
  }, (u, v) => tint.clone().multiplyScalar(.80 + .2 * v + .05 * cos(5 * tau * u)), true)
}

function cairn(c: Camp, lamp: ApproachLamp, base: THREE.Vector3) {
  const { cairnRadius: r, cairnHeight: h, phase } = lamp
  // Bank the drift up the lee side of the stones. The outer ring follows
  // the actual slope even where the two shoulders have different grades.
  c.frame.panel(16, 3, (u, v) => {
    const a = tau * u
    const radius = r * (1 - .72 * v)
    const x = base.x + radius * cos(a), z = base.z - radius * sin(a)
    const y = THREE.MathUtils.lerp(c.ground(x, z) - .09, base.y + h * .88, v)
    return new V(x, y + .045 * sin(a * 3 + phase) * sin(v * PI), z)
  }, (_, v) => snow.clone().lerp(slate, 1 - THREE.MathUtils.smoothstep(v, 0, .72)), true)
  // Allocate unequal sectors around the buried core. A broad slab anchors
  // one side, with smaller stones set at different depths between slabs.
  const random = rng(Math.floor(phase * 1e8))
  const spans = [2.1, .6 + random(), .85 + random(), .7 + 1.4 * random(), .8 + random(), .6 + .7 * random()]
  const scale = tau / spans.reduce((a, b) => a + b)
  let edge = phase
  for (const size of spans) {
    const arc = size * scale
    const angle = edge + arc / 2
    edge += arc
    const bulk = size / 2.1
    const rim = r * (.84 + .14 * random())
    const depth = r * (.14 + .20 * bulk)
    const reach = rim - depth
    const foot = c.ground(base.x + reach * cos(angle), base.z - reach * sin(angle))
    const tilt = (random() - .5) * .12
    const top = base.y + h * (.1 + .68 * bulk + .14 * random())
    const frost = .18 + .52 * random()
    c.frame.panel(12, 5, (u, v) => {
      const a = tau * u
      const span = .27 + .73 * sin(PI * v)
      // Polar coordinates bound even the long ends by the solid radius.
      const azimuth = angle + .5 * arc * sin(a) * span
      const radius = reach + depth * cos(a) * span
      const y = THREE.MathUtils.lerp(foot - .18, top, v) + tilt * sin(a) * span
      return new V(base.x + radius * cos(azimuth), Math.min(base.y + h, y),
        base.z - radius * sin(azimuth))
    }, (_, v) => slate.clone().lerp(snow, v === 1 ? frost : .16 * v), true)
  }
}

/** The braces and flags point uphill, along local +Z, away from the drive. */
function post(c: Camp, p: ApproachLamp, base: THREE.Vector3, lean: THREE.Vector3, far: boolean) {
  const { height: h, postRadius: r, arm, phase } = p
  const high = p.li === 2
  const axis = (y: number) => base.clone().addScaledVector(lean, y / h).setY(base.y + y)
  const rise = (high ? .22 : .13) + .05 * cos(phase)
  const branch = (t: number) => axis(h - .25).add(new V(
    p.sideSign * .09 * t, rise * sin(t * 2.55) + .09 * t, t * arm))
  const beam = high ? .091 : .068
  if (far) {
    c.rod([base, axis(h)], r * .88)
    c.rod([axis(h - .25), branch(.6), branch(1)], beam)
    c.rod([axis(h - (high ? 1.06 : .58)), branch(.46)], beam * .69)
    turn(c, axis(h), [[-.04, r], [.13, .68 * r]], snow, 5)
    turn(c, base, [[-.17, p.cairnRadius], [p.cairnHeight, .2]], slate, 6)
    return branch(1)
  }
  const sides = high ? 16 : 12
  const dye = sin(phase) > 0 ? spruce : madder
  const rings = [-.28, .26, .35, .42, .54, .58, .65, h * .59, h * .69, h - .34, h - .17, h]
  const radii = [1, 1, .98, .75, .98, .98, .86, .79, .87, .92, .83, .75]
  c.frame.panel(sides, rings.length - 1, (u, v) => {
    const i = Math.round(v * (rings.length - 1)), a = tau * u
    const radius = r * radii[i] * (.96 + .04 * sin(3 * a + phase + .9 * v))
    return axis(rings[i]).add(new V(radius * cos(a), 0, -radius * sin(a)))
  }, (u, v) => bark.clone().lerp(cedar, .44 + .54 * sin(5 * tau * u + phase + 1.2 * v)), true)
  // Painted waist between two rims of honey-coloured end grain.
  const band = axis(.74)
  c.frame.panel(sides, 4, (u, v) => {
    const radius = r * (.87 + .07 * sin(PI * v))
    return band.clone().add(new V(radius * cos(tau * u), (v - .5) * .225, -radius * sin(tau * u)))
  }, (u, v) => {
    const tooth = Math.abs(.5 - ((sides * u / 4) % 1))
    return tooth === Math.abs(v - .5) ? fleece : dye
  }, true)
  for (const y of [-.12, .12]) {
    turn(c, band, [[y - .02, r * .82], [y, r], [y + .02, r * .86]], ochre, sides)
  }
  turn(c, axis(h), [[-.04, r], [.04, 1.2 * r], [.12, r * .88], [.15, r * .32]], snow, sides, .015)

  c.rod(path(8, t => branch(t * 1.23 - .18)), beam, bark)
  c.rod(path(6, t => branch(.06 + .86 * t).add(new V(0, beam * .87, 0))), .58 * beam, snow)
  const knee = axis(h - (high ? 1.06 : .58))
  c.rod(path(5, t => knee.clone().lerp(branch(.46), t)
    .add(new V(0, -.13 * arm * sin(PI * t), 0))), beam * .69, cedar)
  for (const y of [knee.y, base.y + h - .25]) {
    const centre = axis(y - base.y)
    c.rod(path(24, t => centre.clone().add(new V(.9 * r * cos(3 * tau * t),
      .13 * (t - .5), .9 * r * sin(3 * tau * t)))), .024, cord)
  }

  if (high || cos(phase) > .3) {
    // A short garland between the lashing and hook, with the largest
    // pennant at the hall end. Bow it out past the knee brace.
    const line = (t: number) => branch(.06).lerp(branch(.82), t)
      .add(new V(.16 * p.sideSign * sin(PI * t), -.17 * sin(PI * t), 0))
    c.rod(path(6, line), .014, cord)
    const dyes = [dye, ochre, dye === madder ? spruce : madder]
    dyes.forEach((tint, i) => {
      c.frame.panel(3, 3, (u, v) => {
        const t = .22 + .28 * i
        return line(t + (u - .5) * .24 * (1 - v)).add(new V(
          .044 * sin(PI * v + u) * p.sideSign, -v * arm * (.15 + .047 * i), .054 * v))
      }, (_, v) => tint.clone().lerp(fleece, v === 1 / 3 ? .29 : 0))
    })
  }
  return branch(1)
}

function pendant(c: Camp, pivot: THREE.Vector3, lamp: ApproachLamp, far: boolean) {
  const high = lamp.li === 2
  const r = high ? .263 : .173
  const centre = pivot.clone().add(new V(0, -lamp.drop, 0))
  const sides = high ? 16 : 12
  c.rod([pivot, centre.clone().add(new V(0, 1.18 * r, 0))], .021, cord)
  if (far) {
    turn(c, centre, [[.75 * r, r], [1.25 * r, .34 * r]], tar, 5)
    const glass = c.frame.vertexCount
    turn(c, centre, [[-.9 * r, .67 * r], [0, r], [.8 * r, .63 * r]], amber, 6)
    return { glass, centre, r }
  }
  turn(c, centre, [[.79 * r, .8 * r], [.92 * r, 1.12 * r], [1.17 * r, .62 * r], [1.32 * r, .17 * r]], tar, sides)
  turn(c, centre, [[.99 * r, 1.06 * r], [1.16 * r, .83 * r], [1.36 * r, .32 * r]], snow, sides, .015)
  turn(c, centre, [[-1.24 * r, .26 * r], [-.98 * r, .85 * r], [-.85 * r, .94 * r], [-.73 * r, .7 * r]], ice, sides)
  turn(c, centre, [[-1.46 * r, .09 * r], [-1.29 * r, .23 * r], [-1.17 * r, .19 * r]], ochre, 8)
  for (let i = 0; i < 5; i++) {
    const a = tau * i / 5 + lamp.phase
    c.rod(path(4, t => {
      const span = r * (.68 + .24 * sin(PI * t))
      return centre.clone().add(new V(cos(a) * span, r * (1.8 * t - .9), sin(a) * span))
    }), .016, bark)
  }
  const glass = c.frame.vertexCount
  turn(c, centre, [[-.83 * r, .52 * r], [-.45 * r, .76 * r], [0, .85 * r], [.54 * r, .72 * r], [.84 * r, .51 * r]], amber, sides)
  return { glass, centre, r }
}

/** Project a unit disc onto the drift. Carry the two offsets to the pixel
 * so the small bright centre and the long tail need no extra rings. */
function pool(c: Camp, lamp: ApproachLamp, centre: THREE.Vector3, base: THREE.Vector3, facing: number[]) {
  const radius = lamp.li === 2 ? 9.2 : 6.2
  // A short bank can put the last pair closer than the usual crest.
  const crest = Math.min(6.5, -lamp.s)
  const dx = (centre.x - base.x) / radius, dz = (centre.z - base.z) / radius
  // The outer ring is buried. Allow for the wash sitting just above
  // the snow so it does not brighten the bottom edge of the stones.
  const rim = .91 * lamp.cairnRadius / radius
  const projection = 1 / (rim * Math.hypot(dx, dz))
  // Keep the rings close enough to follow the break in slope at the gate.
  c.frame.panel(28, 12, (u, v) => {
    const x = centre.x + cos(tau * u) * v * radius
    const z = centre.z + sin(tau * u) * v * radius
    const y = c.ground(x, z) + .036
    // The height field climbs onto the roof at the cave mouth. Fade on
    // the last stretch of snow so no lit triangles span the opening.
    const approach = THREE.MathUtils.smoothstep(base.z - z - lamp.s, crest - 1.75, crest)
    const below = THREE.MathUtils.smoothstep(centre.y - y, .2, 1)
    // Signed distance along the arm, in cairn radii. The front edge is +1.
    const along = ((x - base.x) * dx + (z - base.z) * dz) / radius
    facing.push(approach * below, along * projection)
    return new V(x, y, z)
  }, (u, v) => {
    const x = cos(tau * u) * v, z = sin(tau * u) * v
    // The wash sits above the ground and crosses the lowest stones. Carry
    // the linear part of |offset + delta|² so the pixel can exclude the
    // entire cairn even when its edge falls between two rings of the pool.
    return new THREE.Color(x, z, 2 * (x * dx + z * dz) + dx * dx + dz * dz - rim * rim)
  })
}

/** The posts and the light they throw on the snow. Neither hangs on the ground, so they outlive a brush stroke (keepsakes.ts). */
function lanternPaint(mobile: boolean) {
  const motion = attribute('pendant', 'vec4')
  const warmth = uniform(0), glow = uniform(1)
  const swing = uniform(new THREE.Vector2())
  const breeze = uniform(new V())
  const timber = scenery(new THREE.MeshStandardNodeMaterial({
    name: 'Yeti approach lanterns', vertexColors: true, side: THREE.DoubleSide, roughness: .88,
  }), mobile)
  timber.positionNode = positionGeometry.add(breeze.mul(motion.xy.dot(swing)))
  timber.emissiveNode = vec3(1.48, .43, .048).mul(motion.z).mul(glow)
    .add(diffuseColor.rgb.mul(vec3(1, .78, .48)).mul(motion.w).mul(warmth))
  const wash = scenery(new THREE.MeshBasicNodeMaterial({
    name: 'Lantern light on snow', transparent: true, depthWrite: false,
    fog: false, polygonOffset: true, polygonOffsetFactor: -1,
    blending: THREE.CustomBlending, blendSrc: THREE.DstColorFactor, blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  }), mobile)
  // Multiply the snow already in the frame, retaining its ripples and
  // contrast. Draw before the footprints and contact shadows.
  wash.lights = false
  const intensity = uniform(0)
  const patch = attribute('color', 'vec3')
  const r2 = patch.xy.dot(patch.xy)
  // Spread the bounce along the trail, with a soft shoulder and zero
  // slope at the edge. Only the rim term is squared.
  const rim = r2.oneMinus().clamp()
  const fade = rim.mul(rim).div(r2.mul(6).add(1))
  // Fade over a few centimetres on the lit side. Only the lee of the stones
  // casts a wider shadow. The unlit pool needs no surface normals.
  const facing = attribute('facing', 'vec2')
  const front = smoothstep(-.8, .05, facing.y)
  const contact = smoothstep(0, mix(.00475, .000375, front), r2.add(patch.z))
  // DstColor + One adds light without replacing any of the snow or its air.
  const spill = vec3(26, 9, 1.6).mul(intensity).mul(fade).mul(contact).mul(facing.x)
  wash.colorNode = Fn((_: unknown[], builder: THREE.NodeBuilder & { fogNode?: unknown }) =>
    spill.mul(airTo(builder.fogNode).transmit))()
  return { timber, wash, warmth, glow, swing, breeze, intensity, dispose() { timber.dispose(); wash.dispose() } }
}

interface ApproachShapes { posts: THREE.BufferGeometry; pools: THREE.BufferGeometry; split: number }

/** The posts at both distances and the light under them, on the snow as it lies. A stroke that leaves this bank alone leaves them too. */
export function approachShapeSteps(cave: CavernPlacement, seed: number, mobile: boolean, heightAt: Ground): Generator<SliceStep, ApproachShapes> {
  return shapeSteps('approach light shapes', [caveAlone(cave), seed, mobile], heightAt, height => makeApproachShapes(cave, seed, mobile, height), ({ posts, pools }) => [posts, pools])
}

function* makeApproachShapes(cave: CavernPlacement, seed: number, mobile: boolean, heightAt: Ground): Generator<SliceStep, ApproachShapes> {
  const home = cave.yetiSanctuary!
  const { dirX, dirZ } = cave
  const ground = (x: number, z: number) =>
    heightAt(home.hearthX + dirZ * x + dirX * z, home.hearthZ - dirX * x + dirZ * z)
      - home.hearthY - FLOOR_LIFT
  const camp = new Camp(ground, 1, mobile, 0)
  const pools = new Camp(ground, 2, mobile, 0)
  const poolFacing: number[] = []
  const lamps = planApproachLamps(cave, seed, heightAt)
  const pendants = []
  let split = 0
  // Both distances share buffers and one material. Swap the index range,
  // never the mesh. The camera at the gate can be 80 m from the hearth.
  for (const far of [false, true]) {
    if (far) split = camp.frame.indexCount
    for (const p of lamps) {
      if (!far) yield
      const { lx, lz } = cavernOffsetToHearthLocal(p.s - home.hearthS, p.t - home.hearthT)
      const base = new V(lx, p.worldY - home.hearthY - FLOOR_LIFT, lz)
      const lean = new V(p.leanX * dirZ - p.leanZ * dirX, 0, p.leanX * dirX + p.leanZ * dirZ)
      const foot = camp.frame.vertexCount
      if (!far) cairn(camp, p, base)
      const pivot = post(camp, p, base, lean, far)
      const start = camp.frame.vertexCount
      const shape = pendant(camp, pivot, p, far)
      pendants.push({ ...shape, pivot, base, foot, start, end: camp.frame.vertexCount, phase: p.phase })
      if (!far) pool(pools, p, shape.centre, base, poolFacing)
    }
  }
  yield
  const geometry = yield* camp.frame.geometrySteps()
  yield
  const positions = geometry.getAttribute('position')
  const normals = geometry.getAttribute('normal')
  // Resolve each pendant's phase into two weights once. Only the shared
  // clock changes in play. Both the cage and glass swing from the hook.
  const weights = new THREE.BufferAttribute(new Float32Array(positions.count * 4), 4)
  for (const p of pendants) {
    yield
    const a = cos(p.phase), b = sin(p.phase)
    const vertex = new V(), normal = new V()
    for (let i = p.foot; i < p.end; i++) {
      const y = positions.getY(i)
      const drop = i < p.start ? 0 : p.pivot.y - y
      const glow = i < p.glass ? 0 : 1 - .77 * Math.abs(y - p.centre.y) / p.r
      // Bake only the static receiver's facing and distance into the spare
      // channel. Leave a trace of scattered light on the cold side.
      const delta = vertex.fromBufferAttribute(positions, i).negate().add(p.centre)
      const d2 = delta.lengthSq()
      const facing = Math.max(0, normal.fromBufferAttribute(normals, i).dot(delta.normalize()))
      // Snow bounces light back onto the foot, especially on the stones
      // that face the bright patch. Keep the back of the post in shade.
      const reflected = 1 - THREE.MathUtils.smoothstep(y - p.base.y, .2, .92)
      const towardSnow = Math.max(0, normal.x * delta.x + normal.z * delta.z)
      const bounce = reflected * (.018 + .18 * towardSnow + .06 * facing)
      const spill = i >= p.start ? .28 : .012 + (.035 + facing) / (1 + 1.25 * d2) + bounce
      weights.setXYZW(i, drop * a, drop * b, glow, spill)
    }
  }
  yield
  geometry.setAttribute('pendant', weights)
  geometry.computeBoundingSphere()
  geometry.boundingSphere!.radius += .2
  yield
  const surface = pools.frame.geometry()
  surface.deleteAttribute('normal')
  surface.setAttribute('facing', new THREE.Float32BufferAttribute(poolFacing, 2))
  return { posts: geometry, pools: surface, split }
}

export function* approachLightSteps(group: THREE.Group, cave: CavernPlacement, seed: number,
  mobile: boolean, heightAt: Ground) {
  const { dirX, dirZ } = cave
  const { posts: geometry, pools: surface, split } = yield* approachShapeSteps(cave, seed, mobile, heightAt)
  const distantCount = geometry.index!.count - split
  geometry.setDrawRange(0, split)
  const offset = geometry.boundingSphere!.center.clone().applyAxisAngle(new V(0, 1, 0), Math.atan2(dirX, dirZ))
  const centre = new V()
  const paint = keepsake('approach lights', () => lanternPaint(mobile)), { timber, wash, warmth, swing, breeze, intensity } = paint
  const posts = new THREE.Mesh(geometry, timber)
  posts.name = 'Lantern posts'
  posts.receiveShadow = !mobile

  const light = new THREE.Mesh(surface, wash)
  light.name = 'Lantern pools'
  light.renderOrder = -1
  registerAcrossWater(light, 'above')
  group.add(posts, light)
  return {
    update(seconds: number, night: number, eye?: THREE.Vector3) {
      if (eye && group.parent) {
        centre.addVectors(group.parent.position, offset)
        if (eye.distanceToSquared(centre) > 54 * 54) geometry.setDrawRange(split, distantCount)
        else geometry.setDrawRange(0, split)
      }
      const heading = prevailingWindHeading(seconds)
      const x = cos(heading), z = sin(heading)
      breeze.value.set(x * dirZ - z * dirX, 0, x * dirX + z * dirZ)
        .multiplyScalar(MAX_SWAY * prevailingWindStrength())
      swing.value.set(sin(3.2 * seconds), cos(3.2 * seconds))
      // The parent follows the nearest wrapped image of the hearth. Keep the
      // fade independent of the post LOD and leave the timber itself opaque.
      const distance = eye && group.parent ? eye.distanceTo(group.parent.position) : 0
      const climb = THREE.MathUtils.smoothstep(distance, 120, 800)
      paint.glow.value = THREE.MathUtils.lerp(1, .28, climb)
      warmth.value = (.05 + .92 * night) * paint.glow.value
      intensity.value = night ** 4 * THREE.MathUtils.lerp(.85, .14, climb)
    },
    dispose() {
      unregisterAcrossWater(light)
      paint.dispose()
    },
  }
}
