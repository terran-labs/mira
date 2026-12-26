import * as THREE from 'three/webgpu'
import { attribute, positionGeometry, uniform, vec3 } from 'three/tsl'
import { scenery, type Ground } from '../../creatures/worldFauna/sculpt'
import { FLOOR_LIFT, type CavernPlacement } from '../../terrain/caves/cavernShape'
import { prevailingWindHeading, prevailingWindStrength } from '../../weather/wind'
import { bark, Camp, cord, cos, fleece, path, PI, sin, V } from '../objects/surface'
import { planApproachLamps, type ApproachLamp } from './approachLamps'
import { cavernOffsetToHearthLocal } from './layout'

const cedar = new THREE.Color(0x945638)
const tar = new THREE.Color(0x482921)
const snow = new THREE.Color(0xe0eefc)
const slate = new THREE.Color(0x526074)
const ice = new THREE.Color(0x83bcca)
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
    const y = THREE.MathUtils.lerp(c.ground(x, z) - .09, base.y + h, v)
    return new V(x, y + .045 * sin(a * 3 + phase) * sin(v * PI), z)
  }, (_, v) => snow.clone().lerp(slate, .42 * (1 - v)), true)
  for (let i = 0; i < 6; i++) {
    const angle = phase + tau * i / 6
    const x = base.x + .68 * r * cos(angle), z = base.z - .68 * r * sin(angle)
    const foot = c.ground(x, z)
    const top = base.y + h * (.66 + .16 * cos(i * 4 + phase))
    c.frame.panel(9, 4, (u, v) => {
      const a = tau * u
      const span = r * (.14 + .18 * sin(PI * v))
      const out = span * cos(a), across = span * sin(a) * 1.12
      return new V(x + out * cos(angle) - across * sin(angle),
        THREE.MathUtils.lerp(foot - .13, top, v) + .019 * sin(a + i),
        z - out * sin(angle) - across * cos(angle))
    }, (_, v) => slate.clone().lerp(snow, v === 1 ? .9 : .09 * (i % 3) + .17 * v), true)
  }
}

/** The braces and flags point uphill, along local +Z, away from the drive. */
function post(c: Camp, p: ApproachLamp, base: THREE.Vector3, lean: THREE.Vector3) {
  const { height: h, postRadius: r, arm, phase } = p
  const high = p.li === 2
  const axis = (y: number) => base.clone().addScaledVector(lean, y / h).setY(base.y + y)
  const sides = high ? 18 : 14
  const dye = sin(phase) > 0 ? spruce : madder
  const rings = [-.28, .22, .34, .39, .49, .55, .64, h * .68, h - .34, h - .17, h]
  const radii = [1, 1, .96, .84, .92, .93, .8, .78, .87, .83, .75]
  c.frame.panel(sides, rings.length - 1, (u, v) => {
    const i = Math.round(v * (rings.length - 1)), a = tau * u
    const radius = r * radii[i] * (.98 + .02 * sin(3 * a + phase))
    return axis(rings[i]).add(new V(radius * cos(a), 0, -radius * sin(a)))
  }, (u, v) => bark.clone().lerp(cedar, .55 + .38 * sin(7 * tau * u + phase + v)), true)
  // Painted waist between two rims of honey-coloured end grain.
  const band = axis(.74)
  turn(c, band, [[-.11, r * .88], [0, r * .92], [.11, r * .85]], dye, sides)
  for (const y of [-.12, .12]) {
    turn(c, band, [[y - .02, r * .82], [y, r], [y + .02, r * .86]], ochre, sides)
  }
  turn(c, axis(h), [[-.04, r], [.04, 1.2 * r], [.12, r * .88], [.15, r * .32]], snow, sides, .015)

  const rise = (high ? .22 : .13) + .05 * cos(phase)
  const branch = (t: number) => axis(h - .25).add(new V(
    p.sideSign * .09 * t, rise * sin(t * 2.55) + .09 * t, t * arm))
  const beam = high ? .091 : .068
  c.rod(path(8, t => branch(t * 1.23 - .18)), beam, bark)
  c.rod(path(6, t => branch(.06 + .86 * t).add(new V(0, beam * .87, 0))), .58 * beam, snow)
  const knee = axis(h - (high ? 1.06 : .58))
  c.rod(path(5, t => knee.clone().lerp(branch(.46), t)
    .add(new V(0, -.13 * arm * sin(PI * t), 0))), beam * .69, cedar)
  for (const y of [knee.y, base.y + h - .25]) {
    const centre = axis(y - base.y)
    c.rod(path(30, t => centre.clone().add(new V(.9 * r * cos(3 * tau * t),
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

function pendant(c: Camp, pivot: THREE.Vector3, lamp: ApproachLamp) {
  const high = lamp.li === 2
  const r = high ? .263 : .173
  const centre = pivot.clone().add(new V(0, -lamp.drop, 0))
  const sides = high ? 16 : 12
  c.rod([pivot, centre.clone().add(new V(0, 1.18 * r, 0))], .021, cord)
  turn(c, centre, [[.79*r, .8*r], [.92*r, 1.12*r], [1.17*r, .62*r], [1.32*r, .17*r]], tar, sides)
  turn(c, centre, [[.99*r, 1.06*r], [1.16*r, .83*r], [1.36*r, .32*r]], snow, sides, .015)
  turn(c, centre, [[-1.24*r, .26*r], [-.98*r, .85*r], [-.85*r, .94*r], [-.73*r, .7*r]], ice, sides)
  turn(c, centre, [[-1.46*r, .09*r], [-1.29*r, .23*r], [-1.17*r, .19*r]], ochre, 8)
  for (let i = 0; i < 5; i++) {
    const a = tau * i / 5 + lamp.phase
    c.rod(path(4, t => {
      const span = r * (.68 + .24 * sin(PI * t))
      return centre.clone().add(new V(cos(a) * span, r * (1.8 * t - .9), sin(a) * span))
    }), .016, bark)
  }
  const glass = c.frame.vertexCount
  turn(c, centre, [[-.83*r, .52*r], [-.45*r, .76*r], [0, .85*r], [.54*r, .72*r], [.84*r, .51*r]], amber, sides)
  return { glass, centre, r }
}

/** A soft pool follows the driver surface. Share the same additive pass
 * across both shoulders, with no light sources or texture lookups. */
function pool(c: Camp, lamp: ApproachLamp, centre: THREE.Vector3) {
  const radius = lamp.li === 2 ? 2.45 : 1.65
  c.frame.panel(16, 4, (u, v) => {
    const x = centre.x + cos(tau * u) * v * radius
    const z = centre.z + sin(tau * u) * v * radius
    return new V(x, c.ground(x, z) + .036, z)
  }, (_, v) => new THREE.Color(1, .36, .075).multiplyScalar((1 - v * v) ** 3))
}

export function* approachLightSteps(group: THREE.Group, cave: CavernPlacement, seed: number,
  mobile: boolean, heightAt: Ground) {
  const home = cave.yetiSanctuary!
  const { dirX, dirZ } = cave
  const ground = (x: number, z: number) =>
    heightAt(home.hearthX + dirZ * x + dirX * z, home.hearthZ - dirX * x + dirZ * z)
      - home.hearthY - FLOOR_LIFT
  const frame = new Camp(ground, 2, mobile, 0)
  const pools = new Camp(ground, 2, mobile, 0)
  const pendants = []
  for (const p of planApproachLamps(cave, seed, heightAt)) {
    yield
    const { lx, lz } = cavernOffsetToHearthLocal(p.s - home.hearthS, p.t - home.hearthT)
    const base = new V(lx, p.worldY - home.hearthY - FLOOR_LIFT, lz)
    const lean = new V(p.leanX * dirZ - p.leanZ * dirX, 0, p.leanX * dirX + p.leanZ * dirZ)
    cairn(frame, p, base)
    const pivot = post(frame, p, base, lean)
    const start = frame.frame.vertexCount
    const shape = pendant(frame, pivot, p)
    pendants.push({ ...shape, pivot, start, end: frame.frame.vertexCount, phase: p.phase })
    pool(pools, p, shape.centre)
  }

  yield
  const geometry = frame.frame.geometry()
  const positions = geometry.getAttribute('position')
  // Resolve each pendant's phase into two weights once. Only the shared
  // clock changes in play. Both the cage and glass swing from the hook.
  const weights = new THREE.BufferAttribute(new Float32Array(positions.count * 3), 3)
  for (const p of pendants) {
    for (let i = p.start; i < p.end; i++) {
      const y = positions.getY(i)
      const drop = p.pivot.y - y
      const glow = i < p.glass ? 0 : 1 - .77 * Math.abs(y - p.centre.y) / p.r
      weights.setXYZ(i, drop * cos(p.phase), drop * sin(p.phase), glow)
    }
  }
  geometry.setAttribute('pendant', weights)
  geometry.computeBoundingSphere()
  geometry.boundingSphere!.radius += .2
  const motion = attribute('pendant', 'vec3')
  const swing = uniform(new THREE.Vector2())
  const breeze = uniform(new V())
  const timber = scenery(new THREE.MeshStandardNodeMaterial({
    name: 'Yeti approach lanterns', vertexColors: true, side: THREE.DoubleSide, roughness: .88,
  }), mobile)
  timber.positionNode = positionGeometry.add(breeze.mul(motion.xy.dot(swing)))
  timber.emissiveNode = vec3(1.55, .52, .075).mul(motion.z)
  const posts = new THREE.Mesh(geometry, timber)
  posts.name = 'Lantern posts'
  posts.receiveShadow = !mobile

  const wash = scenery(new THREE.MeshBasicNodeMaterial({
    name: 'Lantern light on snow', transparent: true, depthWrite: false,
    vertexColors: true, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -1,
  }), mobile)
  const light = new THREE.Mesh(pools.frame.geometry(), wash)
  light.name = 'Lantern pools'
  group.add(posts, light)
  return {
    update(seconds: number, night: number) {
      const heading = prevailingWindHeading(seconds)
      const x = cos(heading), z = sin(heading)
      breeze.value.set(x * dirZ - z * dirX, 0, x * dirX + z * dirZ)
        .multiplyScalar(.16 * prevailingWindStrength())
      swing.value.set(sin(3.2 * seconds), cos(3.2 * seconds))
      wash.opacity = .015 + .20 * night
    },
    dispose() {
      timber.dispose()
      wash.dispose()
    },
  }
}
