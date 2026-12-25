/**
 * A paused game still shows an animal as finely as the camera's distance asks for (#1065, #796). The bug this
 * catches: a player pauses, brings the camera up to an animal, and looks at the coarse shape meant for far off,
 * or at nothing, until play goes on. Or the camera comes from out of sight and finds it in the pose, or in the
 * place, it was last seen in, until play goes on and it jumps. And nobody may stir while the game is paused.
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
        const at = new THREE.Vector3()
        let seconds = 0, finer = 0, away = 0
        const frame = (dt: number) => { seconds += dt; clock += dt; cast.update(seconds) }
        for (const name of names) {
          const root = scene.getObjectByName(name)!
          // Its joints. The soft shadow under it is a mesh of its own, laid on the ground only for a camera that is near.
          const joints = () => { THREE.Object3D.prototype.updateMatrixWorld.call(root, true); const all: number[] = []; root.traverse(node => { if (!(node as THREE.Mesh).isMesh) all.push(...node.matrixWorld.elements) }); return all }
          // The animals of the ice have no place in the scene before they are first drawn, so their family is asked.
          const find = () => { const one = activeIceFauna()?.animals().find(each => each.name === name); if (one) at.set(one.x, one.y, one.z); else root.getWorldPosition(at) }
          const seen = () => ({ shown: root.visible, shape: root.visible ? root.userData.level : undefined })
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
          if (far.shown && paused.shown) expect(Math.max(...after.map((value, i) => Math.abs(value - before[i]))), `${name} moved, metres`).toBeLessThan(.01)
          if (paused.shape === 0 && far.shape !== 0) finer++
          // And from out of sight, after a minute of play.
          find()
          for (const dt of [61, .02]) { camera.position.set(at.x + 400, at.y + 30, at.z); frame(dt) }
          if (seen().shown) continue
          game.isPaused = true; clock += 5
          for (let i = 0; i < 2; i++) { find(); camera.position.set(at.x + 6, at.y + 1, at.z); cast.update(seconds) }
          const came = seen(), found = joints()
          game.isPaused = false; clock -= 5
          frame(.001)
          expect(came, `${name}, come upon while paused`).toEqual(seen())
          if (!came.shown) continue
          away++
          expect(Math.max(...joints().map((value, i) => Math.abs(value - found[i]))), `${name} was not where it is, metres`).toBeLessThan(.02)
        }
        expect(finer, `${family.id}: animals the camera came up to`).toBeGreaterThan(0)
        expect(away, `${family.id}: animals come upon from out of sight`).toBeGreaterThan(0)
      } finally { cast.dispose() }
    }
  })
})
