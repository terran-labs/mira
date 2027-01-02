/**
 * A visitor who slows down is worth a look, and one who speeds by is not (#1170). The bug this catches: an animal made
 * up its mind in one frame and its body went along. A doe's head was up at once as a player braked beside her, and an
 * otter was metres further on, with the diver.
 *
 * No drawn point of an animal may go further in one frame, because a visitor brakes, waits and leaves, than the quickest
 * of them goes in ordinary life. The animal itself says how far that is: five minutes with nobody near, and the same car
 * driving by without braking, because an animal steps aside for a car quicker than it walks of itself.
 *
 * Half again of that is allowed. Two samples of the same walk do not hold the same quickest frame, and that is all the
 * half is for. Before the cure the quickest point of the doe went 45.8 cm in a frame, with 19.8 in ordinary life, of the
 * buck 47.6 with 13.9, of the rabbit 23.2 with 13.8, and of the otter 6.84 m with 52.8 cm. With it
 * the others go no further than in ordinary life, and the otter 4.1 cm with 3.1 on the Alpine visitors get.
 *
 * Nor may the otter swing round in a frame. Beside a car it turned at full rate one way and in the next frame at full
 * rate the other, 2.67 degrees, at every one of these visits (#2182).
 */
import { afterEach, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { SIERRA_DEER_FAMILY } from '../../src/world/creatures/worldFauna/species'
import { VEER } from '../../src/world/creatures/worldFauna/valleyTraffic'
import { setWorldPeople, setWorldVehicles, type WorldPerson } from '../../src/world/people'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { deerWorld, valleyAnimals } from './deerWorld'

afterEach(() => {
  setDayClock(() => Date.now() / 1000)
  setWorldPeople(() => [])
  setWorldVehicles(() => [])
})

const START = 1_800_014_600, STEP = 1 / 60
/** Seconds after the start at which the car comes: moments in which each of them jumped. */
const VISITS = [46, 69, 92, 184]
/** The car's speed: it comes at 6 m/s, and either drives by or stands beside the animal from 5.5 to 10 seconds. */
const drivesBy = () => 6
const brakes = (t: number) => t < 4 ? 6 : t < 10 ? Math.max(0, 6 - 4 * (t - 4)) : Math.min(6, 4 * (t - 10))

it('lets no animal jump as a visitor slows down beside it, or drives off again', async () => {
  const valley = await deerWorld(373048), herd = valley.frame.toWorld(SIERRA_DEER_FAMILY.home), half = valley.size / 2
  // The other side of the world from all of them.
  const away = { x: herd.x + half, z: herd.z + half }
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let now = START, seconds = 0
  setDayClock(() => now)
  const animals = valleyAnimals({ scene, camera } as Game, valley)
  // Somebody is always in the world. Far away, they are nobody to these animals.
  const visitor = { id: 1, ...away, y: 0, vx: 0, vy: 0, vz: 0, radius: 2 } satisfies WorldPerson
  setWorldPeople(() => [visitor])
  setWorldVehicles(() => [visitor])
  const frame = () => { now += STEP; seconds += STEP; animals.update(seconds) }
  const said: string[] = [], wrong: string[] = []
  try {
    frame()
    for (const [name, near] of [['Mule deer doe', 6], ['Mule deer buck', 6], ['Cottontail', 4.5], ['River otter', 7]] as const) {
      const root = scene.getObjectByName(name)!, home = new THREE.Vector3(), at = new THREE.Vector3()
      const coat = scene.getObjectByName(`${name}, near coat`) as THREE.SkinnedMesh, { count } = coat.geometry.attributes.position
      const points = Array.from({ length: 160 }, (_, i) => Math.floor(i * count / 160)), was = points.map(() => new THREE.Vector3())
      /** Play `span` seconds from a moment on, with a car of this speed passing `near` metres off, and tell the furthest any point goes in a frame. */
      const play = (from: number, span: number, car?: (t: number) => number) => {
        const worst = { far: 0, when: 0 }
        visitor.x = away.x; visitor.z = away.z; visitor.vx = 0
        // In sight, and not so near that the camera itself is company. Long enough out of sight to have forgotten the last visit.
        now = from; seconds += 60; camera.position.set(away.x, 0, away.z); animals.update(seconds)
        const watch = () => { root.getWorldPosition(at); camera.position.set(at.x + 18, at.y + 6, at.z) }
        watch(); frame(); watch(); frame()
        home.copy(at)
        for (let t = 0, way = 28.5, turn = 0; t < span; t += STEP) {
          if (car) {
            way -= car(t) * STEP
            visitor.x = home.x + way; visitor.z = home.z + near; visitor.vx = -car(t)
            visitor.y = name === 'River otter' ? valley.water - 1.16 : home.y
          }
          const { x, z } = root.position, heading = root.rotation.y
          watch(); frame()
          if (car && name === 'River otter' && t > .1) {
            // A departing diver can leave the next target behind the otter.
            // It can tread water to turn but must never swim tail first.
            const yaw = root.rotation.y
            const step = (root.position.x - x) * Math.cos(yaw) - (root.position.z - z) * Math.sin(yaw)
            if (step < -1e-6) throw Error(`Otter swam backwards by ${-step} m at ${now}`)
          }
          if (name === 'River otter') {
            const last = turn
            turn = Math.atan2(Math.sin(root.rotation.y - heading), Math.cos(root.rotation.y - heading))
            if (t > .1 && Math.abs(turn - last) > VEER * STEP / 2) throw Error(`Otter swung round at ${now}: ${last}, then ${turn}`)
          }
          THREE.Object3D.prototype.updateMatrixWorld.call(root, true)
          points.forEach((point, i) => {
            coat.getVertexPosition(point, at)
            const far = at.distanceTo(was[i])
            if (t > .1 && far > worst.far) { worst.far = far; worst.when = now }
            was[i].copy(at)
          })
        }
        return worst
      }
      const most = (all: { far: number; when: number }[]) => all.reduce((a, b) => b.far > a.far ? b : a)
      const alone = play(START, 300), passed = most(VISITS.map(k => play(START + k, 15, drivesBy))), met = most(VISITS.map(k => play(START + k, 15, brakes)))
      const cm = ({ far, when }: { far: number; when: number }) => `${(100 * far).toFixed(1)} cm (${when.toFixed(2)})`
      said.push(`${name}: in one frame ${cm(met)} as a visitor brakes, waits and leaves, ${cm(passed)} as one drives by, ${cm(alone)} alone`)
      if (!(met.far > 0 && met.far <= 1.5 * Math.max(alone.far, passed.far))) wrong.push(said.at(-1)!)
    }
    expect(wrong).toEqual([])
  } finally { animals.dispose() }
}, 180_000)
