import { Mesh } from 'three/webgpu'
import { nearestImage } from '../../../shared/wrap'
import { laneLights, painted } from '../architecture/riftColony/deck'
import type { ColonyPart, ColonySite } from './colony'
import type { RaceCrater } from './raceCrater'
import { LAUNCH_LENGTH, launchPoint } from './raceTracks'

// Low inlaid pairs in the Garden's steady lane material. Amber marks the
// last two pairs before the lip. The driving surface stays unobstructed.
export function raceLights({ game, materials, ground, staged }: Pick<ColonySite, 'materials' | 'ground' | 'staged'> & { game: Pick<ColonySite['game'], 'camera' | 'scene'> }, c: RaceCrater): ColonyPart {
  const positions: number[] = [],
    colors: number[] = [],
    faces: number[] = []
  const centre = launchPoint(c, 0.55),
    size = ground.data.size
  for (let i = 0; i < 8; i++) {
    const t = 0.19 + i * 0.11
    for (const side of [-1, 1]) {
      // A buried skirt, a sloping bronze bezel and a flush lens. The
      // outside corners follow the sand to keep the uphill side seated.
      const ring = (length: number, width: number, lift: number, paint: number[]) => {
        const start = positions.length / 3
        for (const [along, across] of [
          [-1, -1],
          [-1, 1],
          [1, 1],
          [1, -1],
        ]) {
          const p = launchPoint(c, t + (along * length) / LAUNCH_LENGTH, side * 5.6 + across * width)
          positions.push(p.x - centre.x, ground.heightAt(p.x, p.z) + lift, p.z - centre.z)
          colors.push(...paint)
        }
        return start
      }
      const bevel = (foot: number, head: number) => {
        for (let j = 0; j < 4; j++) {
          const k = (j + 1) % 4
          faces.push(foot + j, foot + k, head + k, foot + j, head + k, head + j)
        }
      }
      const foot = ring(1.26, 0.49, -0.13, laneLights.stone)
      const rim = ring(1.15, 0.375, 0.084, laneLights.stone)
      bevel(foot, rim)
      bevel(ring(1.15, 0.375, 0.084, laneLights.bronze), ring(0.94, 0.19, 0.11, laneLights.bronze))
      const lens = ring(0.94, 0.19, 0.11, i < 6 ? laneLights.sky : laneLights.amber)
      faces.push(lens, lens + 1, lens + 2, lens, lens + 2, lens + 3)
    }
  }
  const mesh = new Mesh(painted(positions, colors, faces).geometry, materials.solid)
  mesh.name = 'Rift launch lights'
  mesh.receiveShadow = true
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
