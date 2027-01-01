import { Mesh } from 'three/webgpu'
import { nearestImage } from '../../../shared/wrap'
import { laneLights, painted } from '../architecture/riftColony/deck'
import type { ColonyPart, ColonySite } from './colony'
import type { RaceCrater } from './raceCrater'
import { launchPoint } from './raceTracks'

// Low inlaid pairs in the Garden's steady lane material. Amber marks the
// last two pairs before the lip. The driving surface stays unobstructed.
export function raceLights({ game, materials, ground, staged }: ColonySite, c: RaceCrater): ColonyPart {
  const positions: number[] = [],
    colors: number[] = [],
    faces: number[] = []
  const centre = launchPoint(c, 0.55),
    size = ground.data.size
  for (let i = 0; i < 8; i++) {
    const t = 0.19 + i * 0.11
    for (const side of [-1, 1]) {
      const first = positions.length / 3
      for (const [along, across] of [
        [-0.008, -0.24],
        [-0.008, 0.24],
        [0.008, 0.24],
        [0.008, -0.24],
      ]) {
        const p = launchPoint(c, t + along, side * 5.6 + across)
        positions.push(p.x - centre.x, ground.heightAt(p.x, p.z) + 0.14, p.z - centre.z)
        colors.push(...(i < 6 ? laneLights.sky : laneLights.amber))
      }
      faces.push(first, first + 1, first + 2, first, first + 2, first + 3)
    }
  }
  const mesh = new Mesh(painted(positions, colors, faces).geometry, materials.solid)
  mesh.name = 'Rift launch lights'
  const draw = () => {
    const p = game.camera.position
    mesh.position.set(nearestImage(centre.x, p.x, size), 0, nearestImage(centre.z, p.z, size))
    mesh.visible = (p.x - mesh.position.x) ** 2 + (p.z - mesh.position.z) ** 2 < 320 * 320
  }
  mesh.visible = false
  if (!staged) draw()
  game.scene.add(mesh)
  return {
    draw,
    fixedUpdate() {},
    meshes: () => [mesh],
    dispose() {
      mesh.removeFromParent()
      mesh.geometry.dispose()
    },
  }
}
