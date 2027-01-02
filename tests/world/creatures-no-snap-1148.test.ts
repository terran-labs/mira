/**
 * No animal turns over in an instant (#1148). The bug it catches: a change of what an animal does, or a limb whose
 * maths runs past a half turn, throws a head, a leg or the whole body round between one picture and the next. The fox
 * stood on its head in one frame and on its feet in the next.
 *
 * It is judged by the skin and not by the joint: a chipmunk's paw spins fast and goes nowhere. Nothing has a speed
 * limit. Whatever really moves is on its way in the pictures before or after as well, and not back again in the next.
 */
import { afterAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { faunaRange, faunaShield, residentNear } from '../../shared/faunaParams'
import { drain } from '../../src/core/sliced'
import { groundOf, shown } from '../../src/dev/theLab/animalStand'
import { CAST } from '../../src/world/creatures/cast'
import { createWaftStudy } from '../../src/world/creatures/waft'
import { setWorldPeople, setWorldVehicles, type WorldPerson } from '../../src/world/people'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { seaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'

const EPOCH = 1_800_000_000
/** Looks a second. A chipmunk bounds ten times in one, so at 60 its ordinary run would look like jumps. */
const RATE = 240
/** How far a bit of skin may go at once and nobody sees it, metres. A young rabbit that a car stops in mid hop makes 2.1 cm. */
const UNSEEN = .025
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
  'glacial-ice': { world: 'ice', moments: [['Arctic fox 0.0', 3.052, 97.937, 119.981], ['Weddell seal 1', 4.215, 147.309, 223.09], ['Penguin 0.1', 77.581], ['Lead penguin 0.0', 162.882], ['Lead penguin 0.1', 1346.071], ['Walrus mother', 47.614]] },
  'alpine-valley-fauna': { world: 'alpine', moments: [['Mule deer doe', 20.23, 75.34], ['Painted pond turtle', 17.287], ['Pond turtle', 95.752]], hops: 'Cottontail' },
}

const range = [faunaRange, faunaShield, residentNear] as { value: number }[], usual = range.map(({ value }) => value)
afterAll(() => range.forEach((param, i) => { param.value = usual[i] }))

/** The family alone in its world, everybody drawn from near by wherever the eye is, and no vehicle for a kilometre. */
async function mount(id: string, world: string, somebody: string) {
  const { data, sampler, leads } = groundOf(world), scene = new THREE.Group(), camera = new THREE.PerspectiveCamera(160, 1, .1, 20000)
  const covers: { warmCpuDuringBatch?(next: () => Promise<void>): unknown }[] = []
  const game = { scene, camera, isPaused: false, worldInView: false, isApplyingQuality: false, quality: { isUltraCapturing: false, preparePostChange() {} },
    add(system: object) { covers.push(system) }, remove() {} }
  ;[12, 0, 400].forEach((value, i) => { range[i].value = value })
  let clock = EPOCH, seconds = 0
  setDayClock(() => clock)
  const made = CAST.find(family => family.id === id)!.create({ data, sampler, game, liquidHeightAt: world === 'desert' ? faunaGround(sampler, 0).stillWater : seaLevel, leads: leads.plan } as never)
  const cast = Symbol.iterator in made ? drain(made) : made
  // Both ponds may be far from the pad. Prepare the first family,
  // whose joints the guard follows, before looking from above.
  if (id === 'desert-lizards') {
    const home = scene.getObjectByName('Desert Lizards')?.userData.fauna.groups[0]?.site
    if (home) camera.position.set(home.x, home.y + 4, home.z)
  }
  for (const cover of covers) await cover.warmCpuDuringBatch?.(async () => {})
  const cars: WorldPerson[] = []
  setWorldPeople(() => cars); setWorldVehicles(() => cars)
  const draw = (s: number, dt = 1 / RATE) => {
    clock = EPOCH + s; seconds += dt
    camera.updateMatrixWorld(true)
    cast.update(seconds)
    scene.updateMatrixWorld()
  }
  if (id !== 'desert-lizards') camera.position.set(0, 90, 0)
  draw(0, 1)
  // The birds of Fire get their bodies once the world is in view and their glass has been drawn. The Alpine valley is drawn only from near by.
  const drawn = () => { const of = scene.getObjectByName(somebody)?.parent; return !!of && shown(of) }
  for (const until = performance.now() + 5000; !drawn() && performance.now() < until;) {
    game.worldInView = true
    const body = scene.getObjectByName(somebody)
    if (body) body.getWorldPosition(camera.position).y += 4
    scene.traverse(node => { if (/glass warm-up$/.test(node.name)) (node as unknown as { onAfterRender(): void }).onAfterRender() })
    draw(0)
    await new Promise(resolve => setTimeout(resolve, 1))
  }
  return { scene, camera, cars, draw, dispose: () => cast.dispose() }
}

interface Skin { who: string; far: THREE.Vector3[] }
const AXES = ['x', 'y', 'z'] as const
/** Every joint that carries skin, whose it is, and the six bits of that skin farthest out on it, in the joint's own frame. */
function skinOf(scene: THREE.Object3D): Map<THREE.Object3D, Skin> {
  const joints = new Map<THREE.Object3D, Skin>(), at = new THREE.Vector3()
  scene.traverse(node => {
    const mesh = node as THREE.SkinnedMesh
    if (!mesh.isSkinnedMesh || /warm-up$/.test(mesh.name)) return
    const { position, skinIndex, skinWeight } = mesh.geometry.attributes as Record<string, THREE.BufferAttribute>, { bones, boneInverses } = mesh.skeleton
    for (let i = 0; i < position.count; i++) {
      let most = 0
      for (let k = 1; k < 4; k++) if (skinWeight.getComponent(i, k) > skinWeight.getComponent(i, most)) most = k
      const b = skinIndex.getComponent(i, most), bone = bones[b]
      // A skeleton may be filled up with bones that hang from nothing.
      if (!bone?.parent) continue
      at.fromBufferAttribute(position, i).applyMatrix4(mesh.bindMatrix).applyMatrix4(boneInverses[b])
      let skin = joints.get(bone)
      if (!skin) joints.set(bone, skin = { who: mesh.name.split(', ')[0], far: Array.from({ length: 6 }, () => at.clone()) })
      AXES.forEach((axis, a) => {
        if (at[axis] < skin.far[2 * a][axis]) skin.far[2 * a].copy(at)
        if (at[axis] > skin.far[2 * a + 1][axis]) skin.far[2 * a + 1].copy(at)
      })
    }
  })
  return joints
}

const spot = new THREE.Vector3(), step = new THREE.Vector3()
/** Watch everybody who can be seen for `lasts` seconds from second `from`, and say whose skin went somewhere between two looks as it did between no others near them, or there and back. */
function watch(joints: Map<THREE.Object3D, Skin>, draw: (s: number, dt?: number) => void, from: number, lasts: number): string[] {
  const seen = [...joints].map(([node, { who, far }]) => ({ node, who, far, last: far.map(() => new THREE.Vector3(NaN)), by: far.map(() => new THREE.Vector3()), went: [] as number[] })), found: string[] = []
  for (let k = 0; k <= lasts * RATE; k++) {
    draw(from + k / RATE)
    for (const { node, who, far, last, by, went } of seen) {
      // Nobody sees a beaver turn over inside its lodge.
      const there = shown(node)
      let most = 0, back = 0
      far.forEach((point, i) => {
        step.subVectors(spot.copy(point).applyMatrix4(node.matrixWorld), last[i])
        most = Math.max(most, step.length())
        if (step.dot(by[i]) < 0) back = Math.max(back, Math.min(step.length(), by[i].length()))
        by[i].copy(step)
        if (there) last[i].copy(spot)
        else last[i].set(NaN, 0, 0)
      })
      went.push(there ? most : NaN)
      const [a, b, it, c, d] = went.slice(-5)
      if (there && back > UNSEEN) found.push(`${who}, ${node.name || 'whole body'}: ${(100 * back).toFixed(1)} cm there and back at once at second ${(from + k / RATE).toFixed(3)}`)
      if (it > UNSEEN && it > 3 * Math.max(a, b, c, d)) found.push(`${who}, ${node.name || 'whole body'}: ${(100 * it).toFixed(1)} cm at once at second ${(from + (k - 2) / RATE).toFixed(3)}`)
    }
  }
  return found
}

it.each(Object.entries(SNAPPED))('%s: nobody turns over from one picture to the next', async (id, { world, moments, hops }) => {
  const { scene, camera, cars, draw, dispose } = await mount(id, world, moments[0][0]), found: string[] = []
  let sights = 0
  /** The eye goes over it, and the family settles there before anybody looks from second `from` on. */
  const over = (root: THREE.Object3D, from: number) => {
    for (const before of [.1, 1 / RATE]) {
      draw(from - before, 1)
      root.getWorldPosition(spot)
      camera.position.copy(spot).y += 4
      camera.lookAt(spot)
    }
  }
  const joints = skinOf(scene)
  for (const [body, ...seconds] of moments) for (const s of seconds) {
    const root = scene.getObjectByName(body)
    if (!root) continue
    over(root, s - .15)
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
      over(root, s - .1)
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

it('keeps the Waft’s hood and hem flowing as a visitor crosses behind the stand', () => {
  const study = createWaftStudy(1098, 'near'), visitor = new THREE.Vector3(), point = new THREE.Vector3()
  const skins = ['Waft folded mantle', 'Waft eyes and hands'].map(name => {
    const mesh = study.root.getObjectByName(name) as THREE.SkinnedMesh
    return { mesh, last: Array.from({ length: mesh.geometry.attributes.position.count }, () => new THREE.Vector3()) }
  })
  // Every vertex in the gardener's frame, leaving out her flight. Allow the same travel per second at each rate.
  function pass(hz: number, speed: number) {
    let peak = 0
    for (let frame = 0; frame <= hz; frame++) {
      const offset = frame / hz - .5
      if (speed) {
        visitor.set(speed * offset, 2, -3)
        study.update(107 + offset, visitor)
      } else {
        // The sweep's slow visitor passes behind just as she looks away.
        const t = 109.294 + offset, angle = 1.1 + 5 * THREE.MathUtils.smoothstep(t, 104, 116)
        visitor.set(3 * Math.sin(angle), 2, 3 * Math.cos(angle))
        study.update(t, visitor)
      }
      study.root.updateMatrixWorld(true)
      for (const { mesh, last } of skins) for (let i = 0; i < last.length; i++) {
        mesh.getVertexPosition(i, point)
        if (frame) peak = Math.max(peak, point.distanceToSquared(last[i]))
        last[i].copy(point)
      }
    }
    expect.soft(Math.sqrt(peak), `${speed || 'slow'} at ${hz} fps`).toBeLessThanOrEqual(UNSEEN * 60 / hz)
  }
  try {
    pass(60, 0)
    for (const hz of [20, 30, 60]) for (const speed of [-16, 16]) pass(hz, speed)
  } finally { study.dispose() }
})

it('tells a snap from a fast turn', () => {
  const head = new THREE.Object3D(), joints = new Map([[head, { who: 'Somebody', far: [new THREE.Vector3(.3, 0, 0)] }]])
  const by = (turnAt: (s: number) => number) => watch(joints, s => { head.rotation.z = turnAt(s); head.updateMatrixWorld() }, 0, .5)
  expect(by(s => 12 * s)).toEqual([])
  expect(by(s => Math.sin(9 * s))).toEqual([])
  expect(by(s => s > .25 ? 1 : 0)).toHaveLength(1)
  // The clock of the world is near two thousand million, and whatever is multiplied with it rattles.
  expect(by(s => Math.sin((EPOCH + s) * (2 + s * s)))).not.toEqual([])
})
