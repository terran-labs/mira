/**
 * A paused game still shows an animal as finely as the camera's distance asks for (#1065, #796). The bug this
 * catches: a player pauses, brings the camera up to an animal, and looks at the coarse shape meant for far off,
 * or at nothing, until play goes on. Or the camera comes from out of sight and finds it in the pose, or in the
 * place, it was last seen in, until play goes on and it jumps. And nobody may stir while the game is paused, or
 * flicker in play: a tail whose beat is the room's clock times its speed is somewhere else in every frame.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { CAST, createCast } from '../../src/world/creatures/cast'
import { activeIceFauna } from '../../src/world/creatures/iceFauna'
import { applyPlanet } from '../../src/world/planets'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

const SEED = 894493, WORLDS = ['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'obsidian', 'badlands', 'swamp', 'ares']
let clock = 1_800_000_000
setDayClock(() => clock)
afterAll(() => { setDayClock(() => Date.now() / 1000) })

type Joints = { name: string; at: number[] }[]
/** The joint that differs most between two poses, and by how much: metres, or the share of a turn's sine, which is as much at a metre from it. */
const furthest = (a: Joints, b: Joints) => {
  let by = 0, name = '', place = false
  b.forEach((joint, i) => joint.at.forEach((value, k) => { const d = Math.abs(value - a[i].at[k]); if (d > by) { by = d; name = joint.name; place = k > 11 } }))
  return { by, name, place }
}
const say = ({ by, name, place }: ReturnType<typeof furthest>) => `${name || 'nothing'} ${place ? `went ${(100 * by).toFixed(1)} cm` : `turned ${(57.3 * by).toFixed(1)} degrees`}`

describe('a paused game', () => {
  it.each(WORLDS)('shows every kind of animal of the %s world as finely as in play, and moves none', world => {
    applyPlanet(world, SEED, { nameSeed: 1, fresh: true })
    const data = generateTerrain(SEED, currentTerrainSettings()), sampler = new HeightSampler(data)
    for (const family of CAST.filter(each => each.matches(data))) {
      const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), game = { scene, camera, isPaused: false, add() {}, remove() {} }
      const cast = createCast({ data, sampler, game: game as unknown as Game, liquidHeightAt: () => 0,
        grove: { waterAt: (x: number, z: number) => sampler.heightAt(x, z) < 0 ? 0 : NaN, grottos: [] } }, [family])
      if (!cast) continue
      try {
        const names = new Set((scene.getObjectsByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh[]).filter(mesh => mesh.name.includes(', near')).map(mesh => mesh.name.split(',')[0]))
        // Whoever draws its own shapes and not through the shared batch is known by the skin on its bones.
        if (!names.size) for (const mesh of scene.getObjectsByProperty('isSkinnedMesh', true)) {
          let root = mesh
          while (root.parent && root.parent !== scene) root = root.parent
          names.add(root.name)
        }
        // A family with bones to show is always looked at. The Yetis' camp fire has none.
        if (!names.size) continue
        const at = new THREE.Vector3()
        const wrong: string[] = []
        let seconds = 0, finer = 0, gone = 0, away = 0
        const frame = (dt: number) => { seconds += dt; clock += dt; cast.update(seconds) }
        for (const name of names) {
          const root = scene.getObjectByName(name)!
          // Its joints. The soft shadow under it is a mesh of its own, laid on the ground only for a camera that is near.
          const joints = () => {
            THREE.Object3D.prototype.updateMatrixWorld.call(root, true)
            const all: { name: string; at: number[] }[] = []
            root.traverse(node => { if (!(node as THREE.Mesh).isMesh) all.push({ name: node.name || node.type, at: [...node.matrixWorld.elements] }) })
            return all
          }
          // The animals of the ice have no place in the scene before they are first drawn, so their family is asked.
          const find = () => { const one = activeIceFauna()?.animals().find(each => each.name === name); if (one) at.set(one.x, one.y, one.z); else root.getWorldPosition(at) }
          // Some families hide all of theirs at once when nobody is near.
          const drawn = () => { for (let node: THREE.Object3D | null = root; node; node = node.parent) if (!node.visible) return false; return true }
          const seen = () => ({ shown: drawn(), shape: drawn() ? root.userData.level : undefined })
          // From where it is drawn plainly, if at all.
          find()
          for (let i = 0; i < 2; i++) { camera.position.set(at.x + 45, at.y + 2, at.z); frame(.02); find() }
          const far = seen(), before = joints()
          // The room's clock runs on while one player pauses.
          game.isPaused = true; clock += 5
          camera.position.set(at.x + 2, at.y + .5, at.z)
          cast.update(seconds)
          const paused = seen(), after = joints()
          game.isPaused = false; clock -= 5
          frame(.001)
          expect(paused, `${name}, paused`).toEqual(seen())
          // A centimetre is let through: a seal lies on the lowest point of the shape that is drawn, and on its side its shapes differ by 4 mm.
          if (far.shown && paused.shown) { const moved = furthest(before, after); if (moved.by > .01) wrong.push(`${name} moved while paused: ${say(moved)}`) }
          if (paused.shape === 0 && far.shape !== 0) finer++
          // And from out of sight, after a minute of play.
          find()
          for (const dt of [61, .02]) { camera.position.set(at.x + 400, at.y + 30, at.z); frame(dt) }
          if (seen().shown) continue
          gone++
          game.isPaused = true; clock += 5
          for (let i = 0; i < 2; i++) { find(); camera.position.set(at.x + 6, at.y + 1, at.z); cast.update(seconds) }
          const came = seen(), found = joints()
          game.isPaused = false; clock -= 5
          frame(.001)
          expect(came, `${name}, come upon while paused`).toEqual(seen())
          if (!came.shown) continue
          away++
          // Play goes on for a thousandth of a second, and another. A wing or an eyelid turns a degree in each of them,
          // but whatever was shown in the wrong place gets there in the first.
          const first = joints(), jump = furthest(found, first)
          let last = first
          const paces = [0, 1, 2].map(() => { frame(.001); const now = joints(), went = furthest(last, now); last = now; return went }), pace = paces[0]
          // What flickers does so in every frame. A leg at full stretch locks its knee within one of them, and once.
          const often = [...paces].sort((a, b) => a.by - b.by)[1]
          if (often.by > .1) wrong.push(`${name} flickers: in a thousandth of a second ${say(often)}`)
          else if (jump.by > .01 + 2 * pace.by) wrong.push(`${name} jumped when play went on: ${say(jump)}, then ${say(pace)}`)
        }
        expect(wrong).toEqual([])
        expect(finer, `${family.id}: animals the camera came up to`).toBeGreaterThan(0)
        // Birds high over the valley are in sight from anywhere.
        if (gone) expect(away, `${family.id}: animals come upon from out of sight`).toBeGreaterThan(0)
      } finally { cast.dispose() }
    }
  })
})
