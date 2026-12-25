/**
 * An animal keeps inside its own shield, whatever it is doing (#797, #1065). The bug this catches: a vehicle glances
 * off a bear, the shield lights up, and a paw or a wing sticks out of the bubble.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { CAST, createCast } from '../../src/world/creatures/cast'
import type { ShieldEllipsoid } from '../../src/world/creatures/worldFauna/batch'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { applyPlanet } from '../../src/world/planets'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

const SEED = 894493
let clock = 1_800_000_000
setDayClock(() => clock)
afterAll(() => { setDayClock(() => Date.now() / 1000) })

describe('an animal in its shield', () => {
  // The heron's round is 120 s and it flies for eight of them, the owl's 32 s, the otter's 44 s; the Yetis' and bears' are longer.
  it.each(['ice', 'desert', 'badlands', 'swamp', 'alpine'])('stays in it on the %s world, walking, flying, swimming and at play', world => {
    applyPlanet(world, SEED, { nameSeed: 1, fresh: true })
    const data = generateTerrain(SEED, currentTerrainSettings()), sampler = new HeightSampler(data)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), at = new THREE.Vector3(), into = new THREE.Matrix4()
    const cast = createCast({ data, sampler, game: { scene, camera, isPaused: false, add() {}, remove() {} } as unknown as Game, liquidHeightAt: () => 0,
      grove: { waterAt: (x: number, z: number) => sampler.heightAt(x, z) < 0 ? 0 : NaN, grottos: [] } }, CAST.filter(each => each.matches(data)))!
    try {
      const near = (scene.getObjectsByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh[]).filter(mesh => mesh.name.includes(', near'))
      const kinds = new Map<string, THREE.Object3D>()
      scene.traverse(root => { const kind = root.name.replace(/[\s\d]+$/, ''); if (root.userData.shieldBounds && !kinds.has(kind)) kinds.set(kind, root) })
      expect(kinds.size).toBeGreaterThan(1)
      const out: string[] = []
      let seconds = 1
      for (const [kind, root] of kinds) {
        const meshes = near.filter(mesh => { let node: THREE.Object3D | null = mesh.skeleton.bones[0]; while (node && node !== root) node = node.parent; return node })
        let worst = 0 // metres
        // The camera counts as a vehicle here, and one that comes out of nowhere has a goat step aside: that is measured too, from the first frame on.
        const goat = kind.includes('goat'), steps = goat ? [53.7, ...Array<number>(75).fill(.03)] : [6.7, .03]
        for (let j = 0; j < (goat ? 20 : 90); j++) for (const [s, dt] of steps.entries()) {
          clock += dt; seconds += dt
          root.getWorldPosition(at); camera.position.set(at.x + 1.5, at.y + .5, at.z)
          cast.update(seconds)
          if (!root.visible || dt > 1 || (goat && (s + j) % 5)) continue
          THREE.Object3D.prototype.updateMatrixWorld.call(root, true)
          into.copy(root.matrixWorld).invert()
          const shield = root.userData.shieldBounds as ShieldEllipsoid, scale = root.scale.x
          for (const mesh of meshes) {
            const place = skinPlacer(mesh, into)
            for (let i = j % 7; i < mesh.geometry.attributes.position.count; i += 7) {
              place(i, at)
              const x = at.x * scale - shield.offsetX, y = at.y * scale - shield.offsetY, z = at.z * scale
              worst = Math.max(worst, Math.hypot(x, y, z) * (1 - 1 / Math.hypot(x / shield.rx, y / shield.ry, z / shield.rz)))
            }
          }
        }
        // Two centimetres show to nobody.
        if (worst > .02) out.push(`${kind} ${(100 * worst).toFixed(1)} cm`)
      }
      expect(out, 'who reaches out, and how far').toEqual([])
    } finally { cast.dispose() }
  })
})
