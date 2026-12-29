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
 * the otter goes 5.8 cm with 5.7, and the others no further than in ordinary life.
 */
import { afterEach, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'
import { setWorldPeople, setWorldVehicles, type WorldPerson } from '../../src/world/people'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'

afterEach(() => {
  setDayClock(() => Date.now() / 1000)
  setWorldPeople(() => [])
  setWorldVehicles(() => [])
})

const START = 1_800_014_600, WATER = .04, STEP = 1 / 60
/** Seconds after the start at which the car comes: moments in which each of them jumped. */
const VISITS = [46, 69, 92, 184]
/** The car's speed: it comes at 6 m/s, and either drives by or stands beside the animal from 5.5 to 10 seconds. */
const drivesBy = () => 6
const brakes = (t: number) => t < 4 ? 6 : t < 10 ? Math.max(0, 6 - 4 * (t - 4)) : Math.min(6, 4 * (t - 10))

it('lets no animal jump as a visitor slows down beside it, or drives off again', () => {
  const terrain = generateTerrain(373048, { ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4 })
  const sampler = new HeightSampler(terrain), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let now = START, seconds = 0
  setDayClock(() => now)
  const animals = createAlpineFauna({ scene, camera } as Game, (x, z) => sampler.heightAt(x, z), () => WATER, true)
  // Somebody is always in the world. Far away, they are nobody to these animals.
  const visitor = { id: 1, x: 1e4, y: 0, z: 1e4, vx: 0, vy: 0, vz: 0, radius: 2 } satisfies WorldPerson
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
        visitor.x = visitor.z = 1e4; visitor.vx = 0
        // In sight, and not so near that the camera itself is company. Long enough out of sight to have forgotten the last visit.
        now = from; seconds += 60; camera.position.set(1e4, 0, 1e4); animals.update(seconds)
        const watch = () => { root.getWorldPosition(at); camera.position.set(at.x + 18, at.y + 6, at.z) }
        watch(); frame(); watch(); frame()
        home.copy(at)
        for (let t = 0, way = 28.5; t < span; t += STEP) {
          if (car) {
            way -= car(t) * STEP
            visitor.x = home.x + way; visitor.z = home.z + near; visitor.vx = -car(t)
            visitor.y = name === 'River otter' ? WATER - 1.2 : home.y
          }
          const { x, z } = root.position
          watch(); frame()
          if (car && name === 'River otter' && t > .1) {
            // A departing diver can leave the next target behind the otter.
            // It can tread water to turn but must never swim tail first.
            const yaw = root.rotation.y
            const step = (root.position.x - x) * Math.cos(yaw) - (root.position.z - z) * Math.sin(yaw)
            if (step < -1e-6) throw Error(`Otter swam backwards by ${-step} m at ${now}`)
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
