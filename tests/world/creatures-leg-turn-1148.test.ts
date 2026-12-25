/**
 * A walking animal's leg never turns right round from one frame to the next (#1148). The bug this catches: as a crouching
 * animal's bone passed through level, or its knee through straight, the bone spun half a turn in one frame, and a player
 * saw the skin of the leg wring and flash. Each animal is watched over the moments at which it once did that worst, on a
 * walk that 200 seconds of play had searched. The faults were half turns. The most any of these joints turns today is 58
 * degrees, a goat kid's forearm, so a quarter turn a frame leaves every gait room to be tuned.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { bearLegs, bearScale, blackBear } from '../../src/world/creatures/alpineBig/models'
import { rideMother, RIDE } from '../../src/world/creatures/alpineBig/ride'
import { CAST, createCast } from '../../src/world/creatures/cast'
import type { CreatureMember } from '../../src/world/creatures/plan'
import { newCreaturePose, settlePose, standPose } from '../../src/world/creatures/pose'
import { applyCreaturePose } from '../../src/world/creatures/rig'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { setWorldPeople, setWorldVehicles } from '../../src/world/people'
import { applyPlanet } from '../../src/world/planets'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

const SEED = 894493, MOST = 90, FPS = 60, BEFORE = 1.5, AFTER = .5
const ONCE: Record<string, readonly (readonly [name: string, clock: number])[]> = {
  volcanic: [['Basalt tortoise 1', 1800136240.904], ['Basalt tortoise 3', 1800136688.82]],
  obsidian: [['Emberling leader', 1800139024.87], ['Late Emberling', 1800138080.52]],
  alpine: [['Beaver on the bank', 1800000696.217], ['Mountain goat nanny', 1800004421.633], ['Mountain goat kid', 1800005122.266], ['Black bear adult 1', 1800009308.316]],
}
let clock = 0
setDayClock(() => clock)
const player = { id: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, radius: 2 }
setWorldPeople(() => [player] as never)
setWorldVehicles(() => [player] as never)
afterAll(() => { setDayClock(() => Date.now() / 1000); setWorldPeople(() => []); setWorldVehicles(() => []) })

describe('the legs of a walking animal', () => {
  it.each(Object.keys(ONCE))('never spin round in one frame on the %s world', world => {
    applyPlanet(world, SEED, { nameSeed: 1, fresh: true })
    const data = generateTerrain(SEED, currentTerrainSettings()), sampler = new HeightSampler(data)
    const wrong: string[] = [], watched = new Set<string>()
    for (const family of CAST.filter(each => each.matches(data))) {
      const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), game = { scene, camera, isPaused: false, add() {}, remove() {} }
      const cast = createCast({ data, sampler, game: game as unknown as Game, liquidHeightAt: () => 0,
        grove: { waterAt: (x: number, z: number) => sampler.heightAt(x, z) < 0 ? 0 : NaN, grottos: [] } }, [family])
      if (!cast) continue
      try {
        let seconds = 0
        for (const [name, moment] of ONCE[world]) {
          const root = scene.getObjectByName(name)
          if (!root) continue
          watched.add(name)
          const legs: THREE.Object3D[] = [], at = new THREE.Vector3(), scale = new THREE.Vector3(), turn = new THREE.Quaternion(), body = new THREE.Quaternion()
          root.traverse(node => { if (/thigh|shin|arm|gaskin|haunch|hip|knee|hock|elbow|wrist|shoulder/i.test(node.name) && !(node as THREE.Mesh).isMesh) legs.push(node) })
          expect(legs.length, `${name} has legs`).toBeGreaterThan(3)
          const frame = (dt: number) => {
            clock += dt; seconds += dt; cast.update(seconds)
            root.getWorldPosition(at)
            camera.position.set(at.x + 12, at.y + 3, at.z)
            player.x = at.x + 30; player.y = at.y; player.z = at.z
          }
          // Long enough since the last animal that nobody is still on the way.
          clock = moment - BEFORE; seconds += 211
          for (let i = 0; i < 3; i++) frame(0)
          let last: THREE.Quaternion[] | undefined, most = 0, who = '', when = 0
          for (let i = 0; i < (BEFORE + AFTER) * FPS; i++) {
            frame(1 / FPS)
            THREE.Object3D.prototype.updateMatrixWorld.call(root, true)
            root.matrixWorld.decompose(at, body, scale); body.invert()
            const now = legs.map(leg => { leg.matrixWorld.decompose(at, turn, scale); return turn.clone().premultiply(body) })
            if (last) now.forEach((q, k) => { const by = THREE.MathUtils.radToDeg(q.angleTo(last![k])); if (by > most) { most = by; who = legs[k].name; when = clock } })
            last = now
          }
          if (!(most < MOST)) wrong.push(`${name}: ${who} turned ${most.toFixed(0)} degrees in one frame at ${when.toFixed(3)}`)
        }
      } finally { cast.dispose() }
    }
    expect(wrong).toEqual([])
    expect([...watched].sort()).toEqual(ONCE[world].map(([name]) => name).sort())
  })
  // The bug: the legs a cub rolls over fold up beside its hips, and there an elbow and a knee turned right round in one frame,
  // and lay in the ground on the way.
  it('never spin round, or sink into the ground, as a black bear cub rolls onto its back', () => {
    const batch = new FaunaBatch(), palette = materials(false), root = new THREE.Group()
    const model = blackBear({ batch, palette, mobile: false, random: randomStream(373048) }, root, 'cub')
    const member = { spec: { species: { legs: bearLegs }, scale: bearScale.cub }, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: 1 } as unknown as CreatureMember
    const legs: THREE.Object3D[] = [], body = newCreaturePose(4), at = new THREE.Vector3(), wrong: string[] = []
    root.traverse(node => { if (/^(Upper arm|Forearm|Wrist|Thigh|Shin|Hock)$/.test(node.name) && node.parent !== root) legs.push(node) })
    expect(legs).toHaveLength(12)
    try {
      for (const [ahead, across] of [[0, 0], [.2, 0], [-.2, 0], [0, .2], [0, -.2]]) {
        const ground = (x: number, z: number) => ahead * x + across * z
        let last: THREE.Quaternion[] | undefined
        // Over in 1.7 seconds and back again.
        for (let i = 0; i <= 3.4 * FPS; i++) {
          const f = 1 - Math.abs(i / (1.7 * FPS) - 1)
          standPose(member, member, ground, body); settlePose(member, ground, body)
          applyCreaturePose(model.rig, member, body)
          model.pose({ stand: 0, sit: 0, roll: f * f * (3 - 2 * f), scratch: 0, sniff: 0, blink: 0, yaw: 0, time: i / FPS })
          root.updateMatrixWorld(true)
          const now = legs.map(leg => leg.getWorldQuaternion(new THREE.Quaternion())), where = `on ${ahead}, ${across} at frame ${i}`
          legs.forEach((leg, k) => {
            const by = last ? THREE.MathUtils.radToDeg(now[k].angleTo(last[k])) : 0
            if (!(by < MOST)) wrong.push(`${leg.name} turned ${by.toFixed(0)} degrees ${where}`)
            leg.getWorldPosition(at)
            const deep = ground(at.x, at.z) - at.y
            if (!(deep < .01)) wrong.push(`${leg.name} is ${(1000 * deep).toFixed(0)} mm in the ground ${where}`)
          })
          last = now
        }
      }
    } finally { batch.dispose(); palette.dispose() }
    expect(wrong).toEqual([])
  })
  // The bug: as a paw of the cub settled on its mother's side, its knee ran out of reach and snapped straight, 33 degrees in one
  // frame. The same joints turn by up to 20 there now. The hop up and the slide down are quicker, and are not held to this.
  it('never snap straight as a black bear cub settles on its mother', () => {
    const batch = new FaunaBatch(), palette = materials(false), root = new THREE.Group()
    const model = blackBear({ batch, palette, mobile: false, random: randomStream(373048) }, root, 'cub')
    const spec = { species: { legs: bearLegs }, dx: 0, dz: 0 }, still = { legs: [], z: 0, hx: 1, hz: 0, seed: 137 }
    const cub = { ...still, spec: { ...spec, scale: bearScale.cub }, x: -RIDE.from } as unknown as CreatureMember
    const group = { id: 0, stops: [{ x: 0, z: 0, activity: 'graze' }], members: [{ ...still, spec: { ...spec, scale: 1 }, x: 0 }, cub], cycle: 100, phase: 0 }
    const plan = { bears: 0, plan: { groups: [group] } } as unknown as Parameters<typeof rideMother>[0]
    const frame = { body: newCreaturePose(4), faces: Array.from({ length: 4 }, () => ({ x: 0, y: 1, z: 0 })) }
    const joints: THREE.Object3D[] = [], wrong: string[] = []
    root.traverse(node => { if (/^(Upper arm|Forearm|Thigh|Shin)$/.test(node.name) && node.parent !== root) joints.push(node) })
    expect(joints).toHaveLength(8)
    try {
      for (const [ahead, across] of [[0, 0], [.15, 0], [-.15, 0], [0, .15], [0, -.15]]) {
        const ground = (x: number, z: number) => ahead * x + across * z
        let last: THREE.Quaternion[] | undefined
        for (let i = 1.5 * FPS; i <= RIDE.slides * FPS; i++) {
          const time = i / FPS
          standPose(cub, cub, ground, frame.body); settlePose(cub, ground, frame.body)
          for (const foot of frame.body.feet) foot.face = undefined
          rideMother(plan, 0, time, ground, bearScale.cub, frame)
          applyCreaturePose(model.rig, cub, frame.body)
          model.pose({ stand: 0, sit: 0, roll: 0, scratch: 0, sniff: .12, blink: 0, yaw: 0, time, brace: 0 })
          root.updateMatrixWorld(true)
          const now = joints.map(joint => joint.getWorldQuaternion(new THREE.Quaternion()))
          if (last) now.forEach((q, k) => {
            const by = THREE.MathUtils.radToDeg(q.angleTo(last![k]))
            if (!(by < 25)) wrong.push(`${joints[k].name} turned ${by.toFixed(0)} degrees ${time.toFixed(2)} s into the ride on ${ahead}, ${across}`)
          })
          last = now
        }
      }
    } finally { batch.dispose(); palette.dispose() }
    expect(wrong).toEqual([])
  })
})
