import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { residentMid, residentNear } from '../../../shared/faunaParams'
import { drumStage } from '../../audio/song/harpStage'
import type { DrumPlay } from '../creatures/glacialFauna/yetiDrumPlay'
import { scenery, type Ground } from '../creatures/worldFauna/sculpt'
import { lodDitherKeep, lodFadeValue } from '../lod/lodFadeNode'
import { LodField, lodViewFactor, registerLodKind } from '../lod/lodTransitions'
import { DRUM } from './drumSite'
import { drumShape, drumYaw, strikerShape } from './drumShape'

const kind = registerLodKind({
  id: 'glacial.solsticeDrum', levels: ['near', 'middle', 'far'], transition: 'dither', shadow: 'none',
  reaches: () => [residentNear.value, residentMid.value],
})

export function* drumSteps(ground: Ground, mobile: boolean) {
  const shapes = []
  for (const detail of [2, 1, 0] as const) {
    shapes.push(drumShape(ground, detail, mobile))
    yield
  }
  return shapes
}

/** The feet are in the contact map in camp space. Only the striker follows the wrist. */
export function createDrum(play: DrumPlay, mobile: boolean, shapes: ReturnType<typeof drumShape>[], ground: Ground) {
  const root = new THREE.Group()
  root.name = 'Solstice drum'
  const field = new LodField(kind, 1)
  const parts = shapes.map(({ geometry, shake }, i) => {
    const fade = uniform(1)
    const material = scenery(new THREE.MeshStandardNodeMaterial({
      name: 'Solstice cedar', side: THREE.DoubleSide, vertexColors: true, roughness: .93,
    }), mobile)
    material.maskNode = lodDitherKeep(fade)
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'Solstice drum ' + kind.levels[i]
    mesh.receiveShadow = !mobile
    root.add(mesh)
    return { mesh, material, fade, shake }
  })
  const grip = new THREE.Group()
  grip.position.set(DRUM.x, ground(DRUM.x, DRUM.z), DRUM.z)
  grip.rotation.y = drumYaw
  const striker = new THREE.Mesh(strikerShape(mobile), parts[0].material)
  striker.name = 'Solstice felt beater'
  striker.receiveShadow = !mobile
  grip.add(striker)
  root.add(grip)
  const X = new THREE.Vector3(1, 0, 0), point = new THREE.Vector3()
  let last = NaN
  const quiet = () => { if (drumStage.part === play.part) drumStage.part = undefined }
  return {
    root, quiet,
    update(seconds: number, camera: THREE.PerspectiveCamera, playing: boolean) {
      const distance = grip.getWorldPosition(point).distanceTo(camera.position)
      field.begin()
      const level = field.step(0, distance * lodViewFactor(camera.fov), seconds - last || 0)
      last = seconds
      for (let i = 0; i < parts.length; i++) {
        const { mesh, fade, shake } = parts[i]
        mesh.visible = i === level || i === field.from[0]
        if (!mesh.visible) continue
        fade.value = lodFadeValue(field.mix[0], i !== level)
        shake(play.age, play.strength)
      }
      striker.visible = level !== 2
      striker.material = parts[level].mesh.material
      striker.position.copy(play.at)
      striker.quaternion.setFromUnitVectors(X, play.along)
      if (playing && play.gesture.held) drumStage.part = play.part
      else quiet()
    },
    dispose() {
      quiet()
      striker.geometry.dispose()
      for (const { mesh, material } of parts) { mesh.geometry.dispose(); material.dispose() }
      root.removeFromParent()
    },
  }
}
