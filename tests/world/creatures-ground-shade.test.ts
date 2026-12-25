import { afterEach, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { faunaShade } from '../../shared/faunaParams'
import { footprintOf, GroundShade, GROUND_SHADE_ORDER, SHADE, shadeKeeps } from '../../src/world/creatures/groundShade'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { BIOME_LOOKS, gradeFor } from '../../src/fx/post/looks'
import { postToneMap } from '../../src/fx/post/params'
import { dimAmount } from '../../src/world/sky/dimLight'
import { autoExposure, luminance } from '../../src/world/sky/skyMath'
import { skyAutoExposure, skyExposure } from '../../src/world/sky/skyParams'
import { skyAccessLight } from '../../src/world/terrain/caves/skyAccessNodes'
import { CAVE_MIN_TINT, caveMinimum, exposedForShown, nightGroundMinimum, openGroundTarget } from '../../src/world/terrain/caves/skyAccessParams'

afterEach(() => { params.set(faunaShade.def.id, 1) })

/** Where slot `i`'s disc puts a point of the unit disc, or null when it is taken up. */
function on(shade: GroundShade, i: number, x: number, z: number): THREE.Vector3 | null {
  const m = new THREE.Matrix4()
  shade.mesh.getMatrixAt(i, m)
  return m.determinant() === 0 ? null : new THREE.Vector3(x, 0, z).applyMatrix4(m)
}
const plan = { x: 0, z: 0, long: 1, wide: .5, low: 0, close: 1 }

it('lays each standing animal a shade on its own ground, under every heading and slope', () => {
  const ground = (x: number, z: number) => 5 + .3 * x - .2 * z
  const root = new THREE.Group(), shade = new GroundShade([plan], ground, false)
  for (const yaw of [0, .7, 2.4, -1.9]) {
    root.position.set(12, ground(12, -7), -7)
    root.rotation.y = yaw
    shade.begin(); shade.lay(0, root, 0, 0); shade.end()
    expect(shade.mesh.visible).toBe(true)
    for (const [x, z] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const p = on(shade, 0, x, z)!
      const over = p.y - ground(p.x, p.z)
      expect(over).toBeGreaterThan(0)
      expect(over).toBeLessThan(.03)
    }
    // Its long side lies along the animal's own heading.
    const nose = on(shade, 0, 1, 0)!.sub(on(shade, 0, 0, 0)!), ahead = new THREE.Vector3(1, 0, 0).applyEuler(root.rotation)
    expect(nose.x * ahead.x + nose.z * ahead.z).toBeCloseTo(1, 3)
  }
  shade.dispose()
})

/** An animal on its feet at (12, 5, -7), and the ground as a height over the plane they stand on, by metres ahead and to the right. */
function standing(yaw: number, pitch: number, roll: number, over: (ahead: number, right: number) => number, scale = 1) {
  const root = new THREE.Group()
  root.position.set(12, 5, -7); root.rotation.y = yaw; root.scale.setScalar(scale)
  root.userData.stance = { pitch, roll }
  const tilt = new THREE.Matrix4().makeRotationY(yaw).multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(roll, 0, pitch)))
  const [ahead, up, right] = [0, 1, 2].map(i => new THREE.Vector3().setFromMatrixColumn(tilt, i))
  const plane = (x: number, z: number) => 5 - (up.x * (x - 12) + up.z * (z + 7)) / up.y
  const ground = (x: number, z: number) => {
    const at = new THREE.Vector3(x - 12, plane(x, z) - 5, z + 7)
    return plane(x, z) + over(at.dot(ahead), at.dot(right))
  }
  return { root, plane, ground }
}
const RIM = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const

it.each([
  ['open ground', () => 0],
  ['a ledge with the drop on its right', (_: number, right: number) => right > .3 ? -20 : 0],
  ['a ledge with the drop ahead', (ahead: number) => ahead > .5 ? -20 : 0],
  ['a shelf under a wall', (_: number, right: number) => right < -.2 ? 6 : 0],
] as const)('lies flat under the feet of an animal on %s', (where, over) => {
  for (const yaw of [0, .7, 2.4, -1.9]) for (const [pitch, roll] of [[0, 0], [.35, 0], [0, -.3], [-.3, .25]]) {
    const { root, plane, ground } = standing(yaw, pitch, roll, over), shade = new GroundShade([plan], ground, true)
    shade.begin(); shade.lay(0, root, 0, 0); shade.end()
    for (const [x, z] of RIM) {
      const p = on(shade, 0, x, z)!
      expect(p.y - plane(p.x, p.z)).toBeGreaterThan(0)
      // Under a wall it may lie a little higher, never up at the belly.
      expect(p.y - plane(p.x, p.z)).toBeLessThan(plan.wide * .6)
    }
    if (where !== 'a shelf under a wall') expect(on(shade, 0, 0, 0)!.y - 5).toBeLessThan(.04)
    shade.dispose()
  }
})

it('lies over a rock that stands up between the front feet and the back', () => {
  const { root, ground } = standing(.7, .1, 0, ahead => Math.abs(ahead) < .25 ? .12 : 0), shade = new GroundShade([plan], ground, true)
  shade.begin(); shade.lay(0, root, 0, 0); shade.end()
  for (const x of [-.2, 0, .2]) { const p = on(shade, 0, x, 0)!; expect(p.y).toBeGreaterThan(ground(p.x, p.z)) }
  shade.dispose()
})

it('stays on the ground and fades as an animal is carried off its feet', () => {
  const { root, ground } = standing(.7, 0, 0, () => 0), shade = new GroundShade([plan], ground, true)
  const strength = () => (shade.mesh.geometry.attributes.aShade as THREE.BufferAttribute).getX(0)
  const step = (up: number) => { root.position.y = 5 + up; shade.begin(); shade.lay(0, root, 0, 0); shade.end(); return on(shade, 0, 0, 0) }
  step(0); const full = strength()
  expect(step(.5)!.y - 5).toBeLessThan(.3)
  expect(strength()).toBeLessThan(full * .75)
  expect(strength()).toBeGreaterThan(0)
  expect(step(2)).toBeNull()
  expect(step(0)).not.toBeNull()
  // It turns its shade with it, standing on the same spot.
  const before = on(shade, 0, 1, 0)!
  root.userData.stance.pitch = .3; step(0)
  expect(on(shade, 0, 1, 0)!.y).toBeGreaterThan(before.y + .1)
  shade.dispose()
})

it('takes the shade up when an animal flies, swims under the ice, hides or the setting is off', () => {
  const root = new THREE.Group(), shade = new GroundShade([plan], () => 0, true)
  const step = () => { shade.begin(); shade.lay(0, root, 0, 0); shade.end(); return on(shade, 0, 0, 0) }
  expect(step()).not.toBeNull()
  root.position.y = 3; expect(step()).toBeNull()
  root.position.y = -2; expect(step()).toBeNull()
  root.position.y = 0; expect(step()).not.toBeNull()
  root.visible = false; expect(step()).toBeNull(); expect(shade.mesh.visible).toBe(false)
  root.visible = true; expect(step()).not.toBeNull()
  params.set(faunaShade.def.id, 0); expect(step()).toBeNull()
  shade.dispose()
})

it('draws before the water, so the water covers and bends it like the ground it lies on', () => {
  const shade = new GroundShade([plan], () => 0, false)
  expect(shade.mesh.renderOrder).toBe(GROUND_SHADE_ORDER)
  expect(GROUND_SHADE_ORDER).toBeLessThan(WATER_RENDER_ORDER)
  shade.dispose()
})

it('measures a body by its bulk, not by one long thin part', () => {
  const box = new THREE.BoxGeometry(2, 1, .6).translate(0, .5, 0), tail = new THREE.BoxGeometry(3, .01, .01).translate(-2.5, .5, 0)
  const read = (g: THREE.BufferGeometry) => (i: number, out: THREE.Vector3) => { out.fromBufferAttribute(g.attributes.position as THREE.BufferAttribute, i) }
  const body = footprintOf(box.index!.array, read(box))
  expect(body.long).toBeGreaterThan(1)
  expect(body.long).toBeLessThan(2.2)
  expect(body.wide).toBeLessThan(body.long / 2)
  expect(body.low).toBe(0)
  const n = box.attributes.position.count
  const both = footprintOf([...box.index!.array, ...[...tail.index!.array].map(i => i + n)], (i, out) => i < n ? read(box)(i, out) : read(tail)(i - n, out))
  expect(both.long).toBeLessThan(body.long * 1.35)
})

it('shows beside the trunk of an animal on thin legs with a long thin neck', () => {
  const trunk = new THREE.CapsuleGeometry(.2, .6, 8, 24).rotateZ(Math.PI / 2).translate(0, .8, 0), parts: THREE.BufferGeometry[] = [trunk]
  for (const x of [-.35, .35]) for (const z of [-.1, .1]) parts.push(new THREE.CylinderGeometry(.03, .03, .7, 12).translate(x, .35, z))
  parts.push(new THREE.CylinderGeometry(.06, .06, .8, 12).translate(.5, 1.2, 0))
  const index: number[] = [], at: THREE.Vector3[] = []
  for (const g of parts) {
    const from = at.length, p = g.attributes.position as THREE.BufferAttribute
    for (let i = 0; i < p.count; i++) at.push(new THREE.Vector3().fromBufferAttribute(p, i))
    for (const i of g.index!.array) index.push(from + i)
  }
  const { wide } = footprintOf(index, (i, out) => { out.copy(at[i]) }, true)
  expect(wide).toBeGreaterThan(.2 * 1.5)
  expect(wide).toBeLessThan(.2 * 2.2)
})

it('can be seen round a body lying on the ground, and is fainter under one on long legs', () => {
  // On a phone this is the only thing that keeps an animal from seeming to hover.
  const ball = new THREE.SphereGeometry(.5, 24, 16).translate(0, .5, 0), read = (up: number) => (i: number, out: THREE.Vector3) => {
    out.fromBufferAttribute(ball.attributes.position as THREE.BufferAttribute, i); out.y += up
  }
  const lying = footprintOf(ball.index!.array, read(0))
  expect(lying.close).toBeGreaterThan(.95)
  const shade = new GroundShade([lying], () => 0, true), { position, color } = shade.mesh.geometry.attributes
  // The first ring of the disc past the ball's own edge: what a player sees beside it.
  let rim = 0
  for (let i = 0; i < position.count; i++) if (position.getX(i) * lying.long >= .5 && position.getX(i) < 1) rim = Math.max(rim, color.getW(i))
  expect(rim).toBeGreaterThan(.1)
  shade.dispose()
  // The same body a metre up, on one thin leg.
  const n = ball.attributes.position.count, leg = new THREE.CylinderGeometry(.03, .03, 1, 6).translate(0, .5, 0)
  const standing = footprintOf([...ball.index!.array, ...[...leg.index!.array].map(i => i + n)], (i, out) => {
    if (i < n) read(1)(i, out)
    else out.fromBufferAttribute(leg.attributes.position as THREE.BufferAttribute, i - n)
  })
  expect(standing.close).toBeLessThan(.75)
  expect(standing.close).toBeGreaterThan(.2)
})

it('is darker than the ground it lies on at 22 h', () => {
  // Painted, not lit, it kept its daylight colour, and every hoof stood in a faint orange glow (25 December 2026).
  const before = skyAccessLight.night
  skyAccessLight.night = dimAmount(-.5) // the sun is far below the horizon
  try {
    const g = gradeFor(BIOME_LOOKS.alpine, 1, { contrast: 0, saturation: 1, warmth: 0 })
    // The least the ground shows at night, and the shade with the eye as wide open as it goes.
    const least = exposedForShown(openGroundTarget(nightGroundMinimum.def.default, caveMinimum.def.default),
      { gain: luminance(g.gain), lift: luminance(g.lift), contrast: g.contrast }, Number(postToneMap.def.default))
    const exposure = skyExposure.def.default * autoExposure(1e-9, skyAutoExposure.def.default)
    SHADE.forEach((paint, c) => expect(paint * shadeKeeps() * exposure, 'red green blue'.split(' ')[c]).toBeLessThan(least * CAVE_MIN_TINT[c]))
  } finally { skyAccessLight.night = before }
})
