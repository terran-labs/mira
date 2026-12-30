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

/** A seven-ray sun, a double border and an undulating aurora. Filtering
 * the paint by pixel size keeps the same design on the lighter phone mesh. */
function finish() {
  const st = uv(), hide = st.y.greaterThan(2)
  const p = vec2(st.x, hide.select(st.y.sub(4), st.y)).toVar()
  const radius = p.length().toVar()
  const angle = atan(p.y, radius.greaterThan(.00001).select(p.x, 1)).toVar()
  const edge = radius.fwidth().max(.0015).toVar()
  const fine = float(1).sub(smoothstep(.006, .03, edge))
  const ray = cos(angle.mul(7)).toVar()
  const sun = radius.sub(ray.mul(.046)).toVar()
  const wave = radius.add(sin(angle.mul(7)).mul(.031)).add(ray.mul(.02))
  const line = (distance: THREE.Node<'float'>, width: number) =>
    float(1).sub(smoothstep(float(width).sub(edge), edge.add(width), distance.abs()))
  const blue = vec3(.025, .27, .36), red = vec3(.62, .12, .046), amber = vec3(.99, .57, .105)
  const disc = mix(amber, vec3(1), smoothstep(.11, .14, sun))
  const inner = mix(disc, red, line(sun.sub(.139), .009))
  const paint = mix(inner, blue, line(wave.sub(.428), .035))
  const rings = mix(paint, red, line(radius.sub(.52), .014).add(line(radius.sub(.333), .006)).clamp())
  const band = mix(rings, amber, line(wave.sub(.425), .006))
  const tension = cos(angle.mul(14)).mul(.065).mul(smoothstep(.25, .61, radius))
  // Pairs of slanting stitches tuck into the wet hide just inside the
  // hoop. Their spacing follows the fourteen lashings below the rim.
  const seam = radius.sub(.564)
  const thread = cos(angle.mul(84).add(seam.mul(117)))
  const holes = line(seam.abs().sub(.016), .003)
  const sewing = smoothstep(.22, .72, thread).mul(line(seam, .017).mul(.36).sub(holes.mul(.88)))
  const fibreNoise = fastNoise3(vec3(p.mul(91), hide.select(0, positionGeometry.y.mul(29)))).toVar()
  const shade = smoothstep(.536, .61, radius).mul(-.48).add(.98).add(tension)
    .add(sewing).add(fibreNoise.mul(.18))
  // A narrow split between staves, and fibres that run lengthwise.
  const y = positionGeometry.y
  const cut = smoothstep(.968, 1, cos(angle.mul(14))).mul(.62)
  const fibre = sin(angle.mul(219).add(sin(y.mul(11).add(angle.mul(29))).mul(2)))
  const wood = smoothstep(.58, .607, radius).mul(float(1).sub(smoothstep(.618, .635, radius)))
  // Cut the hoop across the grain. Pick out the exposed edge of each
  // notch, leaving the low side dark even in the orange firelight.
  const notch = sin(angle.mul(56).add(y.mul(46))).mul(.12)
  const hoop = smoothstep(.62, .635, radius).mul(float(1).sub(smoothstep(.64, .65, radius)))
  const wear = wood.mul(fibre.mul(.21).sub(cut)).add(hoop.mul(notch)).add(fibreNoise.mul(.17))
  const timber = vec3(float(.93).add(wear.mul(fine)))
  return hide.select(mix(vec3(.9), band.mul(shade), fine), timber)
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

/** The feet are in the contact map in camp space. Only the striker follows the wrist. */
export function createDrum(play: DrumPlay, mobile: boolean, shapes: ReturnType<typeof drumShape>[], ground: Ground, fire: THREE.Node<'vec3'>) {
  const root = new THREE.Group()
  root.name = 'Solstice drum'
  const field = new LodField(kind, 1)
  const parts = shapes.map(({ geometry, shake }, i) => {
    // A terrain stroke moves the feet. Keep the original material so the
    // hearth can reuse its lit copy, including the fade bound to its mask.
    const paint = keepsake(`Solstice drum ${kind.levels[i]} ${mobile}`, () => {
      const fade = uniform(1)
      const material = scenery(new THREE.MeshStandardNodeMaterial({
        name: 'Solstice cedar', side: THREE.DoubleSide, vertexColors: true, roughness: .93,
      }), mobile)
      material.colorNode = finish()
      // Grazing firelight catches the waxed rim on the hearth side. The
      // felt and the frost use separate coordinates in this same draw.
      const face = positionGeometry.xz.sub(vec2(DRUM.x, DRUM.z)).dot(vec2(.67, .74))
      const facing = smoothstep(.22, .62, face)
      const rim = uv().y.greaterThan(2).select(smoothstep(.45, .6, uv().sub(vec2(0, 4)).length()).mul(.1),
        smoothstep(.623, .635, uv().length()).mul(float(1).sub(smoothstep(.637, .644, uv().length()))).mul(.041))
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
      for (const { mesh, paint } of parts) { mesh.geometry.dispose(); paint.dispose() }
      root.removeFromParent()
    },
  }
}
