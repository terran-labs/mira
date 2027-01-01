import * as THREE from 'three/webgpu'
import { atan, cos, float, mix, positionGeometry, sin, smoothstep, uniform, uv, vec2, vec3 } from 'three/tsl'
import { residentMid, residentNear } from '../../../shared/faunaParams'
import { drumStage } from '../../audio/song/harpStage'
import { fastNoise3 } from '../../core/shaderF16'
import type { DrumPlay } from '../creatures/glacialFauna/yetiDrumPlay'
import { keepsake } from '../creatures/keepsakes'
import { scenery, type Ground } from '../creatures/worldFauna/sculpt'
import { lodDitherKeep, lodFadeValue } from '../lod/lodFadeNode'
import { LodField, lodViewFactor, registerLodKind } from '../lod/lodTransitions'
import { DRUM } from './drumSite'
import { drumShape, drumYaw, strikerShape } from './drumShape'

/** Procedural surface finish covering the stretched rawhide drumhead (uv.y ~ 4)
 * and the carved cedar, rawhide lacing, and glacial stone plinth (uv.y ~ 0). */
function finish() {
  const st = uv()
  const isHide = st.y.greaterThan(2)
  const p = vec2(st.x, isHide.select(st.y.sub(4), st.y)).toVar()
  const radius = p.length().toVar()
  const angle = atan(p.y, radius.greaterThan(.00001).select(p.x, 1)).toVar()
  const edge = radius.fwidth().max(.0015).toVar()
  const fine = float(1).sub(smoothstep(.006, .03, edge))
  const line = (distance: THREE.Node<'float'>, width: number) =>
    float(1).sub(smoothstep(float(width).sub(edge), edge.add(width), distance.abs()))

  // Weathered tribal mineral-pigment motif on natural stretched rawhide.
  const ray = cos(angle.mul(7)).toVar()
  const sun = radius.sub(ray.mul(.042)).toVar()
  const wave = radius.add(sin(angle.mul(7)).mul(.028)).add(ray.mul(.018))
  const teal = vec3(.065, .28, .33), ochreRed = vec3(.56, .16, .075), warmGold = vec3(.86, .54, .18)
  const disc = mix(warmGold, vec3(.96, .92, .85), smoothstep(.095, .13, sun))
  const inner = mix(disc, ochreRed, line(sun.sub(.132), .009).mul(.82))
  const paint = mix(inner, teal, line(wave.sub(.395), .032).mul(.80))
  const rings = mix(paint, ochreRed, line(radius.sub(.49), .013).add(line(radius.sub(.305), .006)).clamp().mul(.82))
  const band = mix(rings, warmGold, line(wave.sub(.392), .006).mul(.85))
  const tension = cos(angle.mul(16)).mul(.058).mul(smoothstep(.24, .56, radius))
  const seam = radius.sub(.53)
  const thread = cos(angle.mul(96).add(seam.mul(117)))
  const holes = line(seam.abs().sub(.015), .003)
  const sewing = smoothstep(.22, .72, thread).mul(line(seam, .016).mul(.34).sub(holes.mul(.82)))
  const fibreNoise = fastNoise3(vec3(p.mul(89), isHide.select(0, positionGeometry.y.mul(29)))).toVar()
  const hideShade = smoothstep(.50, .57, radius).mul(-.42).add(.96).add(tension)
    .add(sewing).add(fibreNoise.mul(.16))
  const rawhideCol = mix(vec3(.88, .85, .78), band.mul(hideShade), fine)

  // Carved timber stave grain, hoop cuts, and weathered stone grain.
  const y = positionGeometry.y
  const cutLine = smoothstep(.968, 1, cos(angle.mul(16))).mul(.52)
  const fibre = sin(angle.mul(219).add(sin(y.mul(11).add(angle.mul(29))).mul(2)))
  const wood = smoothstep(.34, .58, radius).mul(float(1).sub(smoothstep(.59, .62, radius)))
  const notch = sin(angle.mul(56).add(y.mul(46))).mul(.11)
  const hoop = smoothstep(.59, .62, radius).mul(float(1).sub(smoothstep(.63, .65, radius)))
  const wear = wood.mul(fibre.mul(.18).sub(cutLine)).add(hoop.mul(notch)).add(fibreNoise.mul(.16))
  const timberCol = vec3(float(.93).add(wear.mul(fine)))

  const color = isHide.select(rawhideCol, timberCol)
  const roughness = isHide.select(float(.84), float(.92))
  return { color, roughness, isHide, radius }
}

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

/** The stone plinth sits in the contact map in camp space. Both beaters share one draw. */
export function createDrum(play: DrumPlay, mobile: boolean, shapes: ReturnType<typeof drumShape>[], ground: Ground, fire: THREE.Node<'vec3'>) {
  const root = new THREE.Group()
  root.name = 'Solstice drum'
  const field = new LodField(kind, 1)
  const parts = shapes.map(({ geometry, shake }, i) => {
    // A terrain stroke moves the base. Keep the original material so the
    // hearth can reuse its lit copy, including the fade bound to its mask.
    const paint = keepsake(`Solstice drum ${kind.levels[i]} ${mobile}`, () => {
      const fade = uniform(1)
      const material = scenery(new THREE.MeshStandardNodeMaterial({
        name: 'Solstice drum', side: THREE.DoubleSide, vertexColors: true, roughness: .92,
      }), mobile)
      const surf = finish()
      material.colorNode = surf.color
      material.roughnessNode = surf.roughness
      // Grazing firelight catches the hearth-facing rim of the rawhide head and bentwood hoop.
      const face = positionGeometry.xz.sub(vec2(DRUM.x, DRUM.z)).dot(vec2(-DRUM.x, -DRUM.z).normalize())
      const facing = smoothstep(.18, .62, face)
      const rim = surf.isHide.select(
        smoothstep(.42, .56, surf.radius).mul(.09),
        smoothstep(.58, .62, surf.radius).mul(float(1).sub(smoothstep(.63, .65, surf.radius))).mul(.04),
      )
      material.emissiveNode = vec3(fire).mul(facing).mul(rim)
      // The frost island sits below the wood UVs. Feather each disc with
      // the LOD pixel threshold so it still writes depth in the opaque pass.
      const grain = uv().add(vec2(0, 4))
      const cover = float(.88).mul(float(1).sub(smoothstep(.025, 1, grain.dot(grain))))
      material.maskNode = lodDitherKeep(fade).and(uv().y.greaterThan(-2).or(lodDitherKeep(cover)))
      return { material, fade, dispose() { material.dispose() } }
    }, fire)
    const { material, fade } = paint
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'Solstice drum ' + kind.levels[i]
    mesh.receiveShadow = !mobile
    root.add(mesh)
    return { mesh, material, fade, shake, paint }
  })
  const grip = new THREE.Group()
  grip.position.set(DRUM.x, ground(DRUM.x, DRUM.z), DRUM.z)
  grip.rotation.y = drumYaw
  const striker = new THREE.InstancedMesh(strikerShape(mobile), parts[0].material, 2)
  striker.name = 'Solstice felt beater'
  striker.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  // One local bound covers both raised hands and the resting pair.
  striker.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, DRUM.head + .5, .4), 1.6)
  const beaters = [play.hands.L, play.hands.R]
  const transform = new THREE.Matrix4(), rotation = new THREE.Quaternion()
  striker.receiveShadow = !mobile
  grip.add(striker)
  root.add(grip)
  const X = new THREE.Vector3(1, 0, 0), point = new THREE.Vector3()
  let last = NaN
  const quiet = () => {
    if (drumStage.part !== play.part) return
    drumStage.cancelPending?.()
    drumStage.part = undefined
  }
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
      if (striker.visible) {
        for (let i = 0; i < beaters.length; i++) {
          const { at, along } = beaters[i]
          transform.makeRotationFromQuaternion(rotation.setFromUnitVectors(X, along)).setPosition(at)
          striker.setMatrixAt(i, transform)
        }
        striker.instanceMatrix.needsUpdate = true
      }
      if (playing && play.gesture.held) drumStage.part = play.part
      else quiet()
    },
    dispose() {
      quiet()
      striker.dispose()
      striker.geometry.dispose()
      for (const { mesh, paint } of parts) { mesh.geometry.dispose(); paint.dispose() }
      root.removeFromParent()
    },
  }
}
