/**
 * No animal turns over in an instant (#1148). The bug it catches: a change of what an animal does, or a limb whose
 * maths runs past a half turn, throws a head, a leg or the whole body round between one picture and the next. The fox
 * stood on its head in one frame and on its feet in the next.
 *
 * No joint has a speed limit here. Whatever really moves is on its way in the pictures before or after as well.
 */
import { afterAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { faunaRange, faunaShield, residentNear } from '../../shared/faunaParams'
import { drain } from '../../src/core/sliced'
import { groundOf, shown } from '../../src/dev/theLab/animalStand'
import { CAST } from '../../src/world/creatures/cast'
import { setWorldPeople, setWorldVehicles, type WorldPerson } from '../../src/world/people'
import { seaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'

const EPOCH = 1_800_000_000
/** Looks a second. A chipmunk bounds ten times in one, so at 60 its ordinary run would look like jumps. */
const RATE = 240
/** Degrees from one look to the next that nobody would see as a jump. */
const UNSEEN = 4
/** Seconds of an ordinary day that every family is watched for as well. */
const PLAIN = 2

/**
 * Who snapped, and when, on the seed of the laboratory. Whoever else is in the picture is watched as well. The seconds
 * belong to the timetables of December 2026: one whose animal is elsewhere by now is passed over.
 */
const SNAPPED: Record<string, { world: string; moments: [body: string, ...seconds: number[]][]; hops?: string }> = {
  'fire-glass-birds': { world: 'volcanic', moments: [['Emberling 1', 9.705, 12.085], ['Emberling 2', 10.582, 12.966, 25.9, 34.582]] },
  'volcanic-cast': { world: 'volcanic', moments: [['Basalt tortoise 1', 25.87, 102.514], ['Basalt tortoise 2', 26.946]] },
  'drylands-cast': { world: 'desert', moments: [['Fennec fox', 42.42]] },
  'desert-lizards': { world: 'desert', moments: [['Desert lizard 0', 98.101, 135.76], ['Desert lizard 1', 36.8]] },
  'glacial-ice': { world: 'ice', moments: [['Arctic fox 0.0', 3.052, 97.937, 119.981], ['Weddell seal 1', 4.215, 147.309, 223.09], ['Penguin 0.1', 77.581], ['Lead penguin 0.0', 162.882]] },
  'alpine-valley-fauna': { world: 'alpine', moments: [['Mule deer doe', 20.23, 75.34]], hops: 'Cottontail' },
}

const range = [faunaRange, faunaShield, residentNear] as { value: number }[], usual = range.map(({ value }) => value)
afterAll(() => range.forEach((param, i) => { param.value = usual[i] }))

/** The family alone in its world, everybody drawn from near by wherever the eye is, and no vehicle for a kilometre. */
async function mount(id: string, world: string) {
  const { data, sampler, leads } = groundOf(world), scene = new THREE.Group(), camera = new THREE.PerspectiveCamera(160, 1, .1, 20000)
  const covers: { warmCpuDuringBatch?(next: () => Promise<void>): unknown }[] = []
  const game = { scene, camera, isPaused: false, add(system: object) { covers.push(system) }, remove() {} }
  ;[12, 0, 400].forEach((value, i) => { range[i].value = value })
  let clock = EPOCH, seconds = 0
  setDayClock(() => clock)
  const made = CAST.find(family => family.id === id)!.create({ data, sampler, game, liquidHeightAt: seaLevel, leads: leads.plan } as never)
  const cast = Symbol.iterator in made ? drain(made) : made
  for (const cover of covers) await cover.warmCpuDuringBatch?.(async () => {})
  const cars: WorldPerson[] = []
  setWorldPeople(() => cars); setWorldVehicles(() => cars)
  return { scene, camera, cars, dispose: () => cast.dispose(), draw(s: number, dt = 1 / RATE) {
    clock = EPOCH + s; seconds += dt
    camera.updateMatrixWorld(true)
    cast.update(seconds)
    scene.updateMatrixWorld()
  } }
}

/** Everything that carries skin, down from the animal's own root, with whose it is. */
function jointsOf(scene: THREE.Object3D): Map<THREE.Object3D, string> {
  const joints = new Map<THREE.Object3D, string>()
  scene.traverse(node => {
    const mesh = node as THREE.SkinnedMesh
    if (!mesh.isSkinnedMesh || /warm-up$/.test(mesh.name)) return
    for (const bone of mesh.skeleton.bones) for (let up: THREE.Object3D | null = bone; up && up !== mesh.parent && up !== scene; up = up.parent) joints.set(up, mesh.name.split(', ')[0])
  })
  return joints
}

const side = new THREE.Vector3()
/** Which way the three sides of a joint face against what it hangs from. A stretched joint is not a turned one. */
const sidesOf = (node: THREE.Object3D) => [0, 1, 2].flatMap(i => side.setFromMatrixColumn(node.matrix, i).normalize().toArray())
/** The most one of them turned, degrees. */
const turned = (a: number[], b: number[]) => Math.max(...[0, 3, 6].map(i => 2 * Math.asin(Math.min(1, Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]) / 2)))) * 180 / Math.PI

/** Watch everybody who can be seen for `lasts` seconds from second `from`, and say who turned between two looks what they turned between no others near them. */
function watch(joints: Map<THREE.Object3D, string>, draw: (s: number, dt?: number) => void, from: number, lasts: number): string[] {
  const seen = [...joints].map(([node, who]) => ({ node, who, last: undefined as number[] | undefined, turns: [] as number[] })), found: string[] = []
  for (let k = 0; k <= lasts * RATE; k++) {
    draw(from + k / RATE)
    for (const joint of seen) {
      // Nobody sees a beaver turn over inside its lodge.
      const now = shown(joint.node) ? sidesOf(joint.node) : undefined
      joint.turns.push(now && joint.last ? turned(joint.last, now) : NaN)
      joint.last = now
      const [a, b, it, c, d] = joint.turns.slice(-5)
      if (it > UNSEEN && it > 3 * Math.max(a, b, c, d)) found.push(`${joint.who}, ${joint.node.name || 'whole body'}: ${it.toFixed(0)} degrees at once at second ${(from + (k - 2) / RATE).toFixed(3)}`)
    }
  }
  return found
}

it.each(Object.entries(SNAPPED))('%s: nobody turns over from one picture to the next', async (id, { world, moments, hops }) => {
  const { scene, camera, cars, draw, dispose } = await mount(id, world), spot = new THREE.Vector3(), found: string[] = []
  let sights = 0
  /** The eye goes over it, and the family settles there before anybody looks. */
  const over = (root: THREE.Object3D, s: number) => {
    for (const before of [.4, .3]) {
      draw(s - before, 1)
      root.getWorldPosition(spot)
      camera.position.copy(spot).y += 4
      camera.lookAt(spot)
    }
  }
  camera.position.set(0, 90, 0)
  draw(0, 1)
  const joints = jointsOf(scene)
  for (const [body, ...seconds] of moments) for (const s of seconds) {
    const root = scene.getObjectByName(body)
    if (!root) continue
    over(root, s)
    found.push(...watch(joints, draw, s - .15, .3))
    if (shown(root)) sights++
  }
  // A car stops it in the middle of a hop, and drives off again while it is on its way back.
  const root = hops && scene.getObjectByName(hops)
  if (root) {
    const was = new THREE.Vector3(), ahead = new THREE.Vector3(), alone = new THREE.Vector3()
    let stops = 0
    for (let s = 500; s < 800 && stops < 2; s += .7) {
      draw(s - .1, 1); root.getWorldPosition(was); draw(s, .1); root.getWorldPosition(spot)
      if (spot.distanceTo(was) < .03) continue
      draw(s + 1, 1); root.getWorldPosition(alone)
      over(root, s)
      found.push(...watch(joints, draw, s - .1, .1))
      root.getWorldPosition(spot)
      ahead.set(2.6, 0, 0).applyQuaternion(root.quaternion).add(spot)
      cars.push({ id: 7, x: ahead.x, y: ahead.y, z: ahead.z, vx: 0, vy: 0, vz: 0, radius: 2, hull: 2, beam: 1, nose: 2, tail: 2, long: 2, heading: root.rotation.y + Math.PI / 2, driving: false } as WorldPerson)
      found.push(...watch(joints, draw, s + 1 / RATE, 1))
      // Without the car it would be somewhere else by now.
      if (root.getWorldPosition(was).distanceTo(alone) > .1) stops++
      cars.length = 0
      found.push(...watch(joints, draw, s + 1 + 2 / RATE, .5))
    }
    expect(stops, 'hops that a car broke off').toBeGreaterThan(0)
  }
  found.push(...watch(joints, draw, 400, PLAIN))
  dispose()
  expect(sights, 'moments at which their animal was in sight').toBeGreaterThan(0)
  expect(found).toEqual([])
})

it('tells a snap from a fast turn', () => {
  const head = new THREE.Object3D(), joints = new Map([[head, 'Somebody']])
  const by = (turnAt: (s: number) => number) => watch(joints, s => { head.rotation.z = turnAt(s); head.updateMatrix() }, 0, .5)
  expect(by(s => 12 * s)).toEqual([])
  expect(by(s => Math.sin(9 * s))).toEqual([])
  expect(by(s => s > .25 ? 1 : 0)).toHaveLength(1)
})
