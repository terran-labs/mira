/** Eyes and paired blowholes of the Tropic whale. All distances use the
 * same cheek and the same gaze. Only the near eye needs the polished draw. */
import * as THREE from 'three/webgpu'
import { color, joint, mix, smooth, type Coat } from '../../worldFauna/sculpt'
import { strokePhase } from '../swimBody'
import { eye } from './tropicWhaleSkin'

const { PI, sin, cos } = Math
const { lerp, clamp } = THREE.MathUtils
const { radius } = eye
const pupil = color(0x100e16), umber = color(0x311c19), honey = color(0x80522e)
const sclera = color(0xb7a995), wet = color(0xeafaff), ink = color(0x1b2532)
const crown = color(0x233e56), wetRim = color(0x36586b)

class Surface {
  private points: number[] = []
  private shades: number[] = []
  private reflections: number[] = []
  private triangles: number[] = []

  point(x: number, y: number, z: number, shade: THREE.Color, glint = 0, amber = 0) {
    this.points.push(x, y, z)
    this.shades.push(shade.r, shade.g, shade.b)
    this.reflections.push(glint, amber)
  }

  // A single pole, then rings running anticlockwise around local +Z.
  ring(n: number, add: (angle: number) => void) {
    const start = this.points.length / 3
    for (let j = 0; j < n; j++) {
      add(2 * PI * j / n)
      const a = start + j, b = start + (j + 1) % n
      if (start === 1) this.triangles.push(0, a, b)
      else this.triangles.push(a - n, a, b, a - n, b, b - n)
    }
  }

  mesh() {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.points, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.shades, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.reflections, 2))
    g.setIndex(this.triangles)
    g.computeVertexNormals()
    return g
  }
}

// A 30 cm iris, with a narrow dark limbus. The ivory outside it falls
// into shadow under the lid. A turn reveals more white on the other side.
function globe(n: number, phase: number, near: boolean) {
  const lens = new Surface()
  lens.point(0, 0, radius, pupil)
  // Centre a sample in the glint. Match the spacing across the pupil
  // to the spacing round it so its reflection has a soft, round edge.
  const start = near ? Math.atan2(.028, -.041) : 0
  const rings = near
    ? [.106, .15, .182, .208, .232, .254, .268, .28, .313, .39, .465, .502, .535, .56, .63, .78, .96, 1.16, 1.42, 1.78]
    : [.245, .39, .54, .85, 1.32, 1.76]
  for (const angle of rings) {
    const r = radius * sin(angle)
    lens.ring(n, a => {
      a += start
      const x = r * cos(a), y = r * sin(a)
      const ray = .58 + .22 * sin(17 * a + phase) + .18 * cos(29 * a - phase)
      const gold = ray * smooth(angle, .32, .44) * (1 - smooth(angle, .465, .51))
      const iris = mix(umber, honey, gold).lerp(pupil, smooth(angle, .45, .525))
      const white = mix(sclera, ink, .31 + .69 * smooth(angle, .67, .99))
      const shade = angle < .28 ? pupil.clone() : iris.lerp(white, smooth(angle, .56, .705))
      shade.multiplyScalar(1 - .43 * smooth(y, .017, .062))
      const distance = Math.hypot(x + .041, y - .028)
      const glint = near ? Math.exp(-((distance / .015) ** 2)) : n > 7 ? 1 - smooth(distance, .009, .042) : 0
      shade.lerp(wet, glint)
      // Keep the black pupil. The warm reflection lies low on the iris.
      const rim = smooth(angle, .35, .455) * (1 - smooth(angle, .47, .53))
      const amber = (.036 + .45 * rim) * (.55 + .45 * ray) * (.65 - .35 * sin(a))
      lens.point(x, y, radius * cos(angle), shade, glint, amber)
    })
  }
  return lens.mesh()
}

function vent(n: number) {
  const skin = new Surface()
  skin.point(0, 0, .017, pupil)
  for (const [r, height] of [[.23,.018], [.32,.026], [.48,.036], [.7,.033], [.91,.018], [1.12,-.046]]) {
    skin.ring(n, a => {
      const x = .36 * r * cos(a)
      const y = .172 * r * sin(a) + .056 * (x / .36) ** 2
      // The opening alone is dark. A shallow, skin-coloured guard
      // blends into the wet stripe on the back.
      const guard = mix(wetRim, crown, smooth(r, .48, .91))
      skin.point(x, y, height - .23 * x * x, mix(pupil, guard, smooth(r, .23, .32)))
    })
  }
  return skin.mesh()
}

// +Z faces out from the cheek. Eye itself stays on the skull, so a camera
// following the face is independent of the pupil's tracking or a blink.
export function whaleFace(ctx: Coat, root: THREE.Group, skull: THREE.Group, skullX: number, [x, y, height]: [number, number, number, number], phase: number, lids: THREE.Group) {
  const { batch, mobile } = ctx
  if (!batch) throw new Error('The whale face needs its body batch')
  const eyes = [-1, 1].map(side => {
    const frame = joint(skull, side < 0 ? 'Eye' : 'Far eye', eye.x - skullX, eye.y, side * eye.z)
    const normal = eye.outward.clone()
    normal.z *= side
    const tangent = new THREE.Vector3().crossVectors(THREE.Object3D.DEFAULT_UP, normal).normalize()
    const up = new THREE.Vector3().crossVectors(normal, tangent)
    frame.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(tangent, up, normal))
    const iris = joint(frame, 'Iris', 0, 0, -eye.inset)
    const nostril = joint(skull, 'Blowhole', x - skullX, y + height - .008, side * .239)
    nostril.rotation.set(-PI / 2 + side * .093, 0, side * .21)
    batch.add(iris, true, batch.worn ? [] : [
      globe(mobile ? 32 : 48, phase, true), globe(20, phase, false), globe(7, phase, false),
    ])
    batch.add(nostril, false, batch.worn ? [] : [vent(mobile ? 16 : 28), vent(10)])
    return { side, frame, iris, nostril }
  })

  const aim = new THREE.Vector3()
  const inverse = new THREE.Matrix4()
  return (seconds: number, visitor: THREE.Vector3 | undefined, rise: number, breath: number, upright: number) => {
    const blink = 1 - smooth(1 - cos(strokePhase(seconds, 1 / 9.4, phase)), .005, .125)
    let attention = 0, follow = 0
    for (const { side, frame, iris, nostril } of eyes) {
      // The visitor is in the frame containing the animal. The stand or a
      // pod may have turned that frame, so take out only the whale's pose.
      let yaw = side * (.083 + .265 * rise), pitch = .075
      if (visitor) {
        frame.updateWorldMatrix(true, false)
        inverse.copy(frame.matrixWorld).invert()
        if (root.parent) inverse.multiply(root.parent.matrixWorld)
        aim.copy(visitor).applyMatrix4(inverse)
        aim.z += eye.inset
        aim.normalize()
        const interest = smooth(aim.z, -.04, .36)
        const across = clamp(Math.atan2(aim.x, aim.z), -.4, .4)
        const above = clamp(Math.asin(clamp(aim.y, -1, 1)), -.31, .34)
        yaw = lerp(yaw, across, interest)
        pitch = lerp(pitch, above, interest)
        follow += above * interest
        attention += interest
      }
      // The skull has already followed the light during the rise. Keep the
      // remaining gaze within the aperture instead of rolling under the lid.
      yaw *= 1 - .82 * upright
      pitch *= 1 - .78 * upright
      // Retract into the socket on a blink so the entire wet surface
      // passes under the fold, including the crescent below the pupil.
      iris.position.z = -eye.inset - .048 * smooth(blink, .63, .98)
      iris.rotation.set(-pitch, yaw, 0, 'YXZ')
      nostril.scale.y = .156 + .844 * breath
    }
    // Hinge at the lower lid. It lifts a few millimetres as the heavier
    // upper lid descends. The corners soften into the cheek on either side.
    const lift = .055 * Math.min(1, attention) * (1 - blink)
    const travel = lift - .78 * blink
    lids.position.y = eye.y + .038 * follow / Math.max(1, attention) * (1 - blink) + .9 * eye.lower * travel
    lids.scale.set(1, 1 + travel, 1 + .004 * blink)
  }
}
