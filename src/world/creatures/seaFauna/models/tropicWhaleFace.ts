/** Eyes and paired blowholes of the Tropic whale. All distances use the
 * same cheek and the same gaze. Only the near eye needs the polished draw. */
import * as THREE from 'three/webgpu'
import { color, joint, mix, smooth, type Coat } from '../../worldFauna/sculpt'
import { strokePhase } from '../swimBody'

const { PI, sin, cos, sqrt } = Math
const { lerp, clamp } = THREE.MathUtils
const radius = .295
const pupil = color(0x100e16), umber = color(0x4e291b), honey = color(0xbb7136)
const sclera = color(0xddd4bc), wet = color(0xeafaff), ink = color(0x1b2532)
const cheek = color(0x517588), crown = color(0x233e56)

class Surface {
  private points: number[] = []
  private shades: number[] = []
  private triangles: number[] = []

  point(x: number, y: number, z: number, shade: THREE.Color) {
    this.points.push(x, y, z)
    this.shades.push(shade.r, shade.g, shade.b)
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

  strip(n: number) {
    const end = this.points.length / 3
    for (let i = end - n; i < end - 1; i++)
      this.triangles.push(i - n, i - n + 1, i + 1, i - n, i + 1, i)
  }

  mesh() {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.points, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.shades, 3))
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.points.length / 3 * 2), 2))
    g.setIndex(this.triangles)
    g.computeVertexNormals()
    return g
  }
}

// A 30 cm iris, with a narrow dark limbus. The ivory outside it falls
// into shadow under the lid. A turn reveals more white on the other side.
function globe(n: number, phase: number, near: boolean) {
  const eye = new Surface()
  eye.point(0, 0, radius, pupil)
  const rings = near
    ? [.13, .22, .263, .28, .313, .39, .465, .502, .535, .56, .63, .78, .96, 1.16, 1.42, 1.78]
    : [.43, .62, 1.09, 1.76]
  for (const angle of rings) {
    const r = radius * sin(angle)
    eye.ring(n, a => {
      const x = r * cos(a), y = r * sin(a)
      const ray = .58 + .22 * sin(17 * a + phase) + .18 * cos(29 * a - phase)
      const gold = ray * (1 - smooth(angle, .3, .51))
      const iris = mix(umber, honey, gold).lerp(pupil, smooth(angle, .45, .525))
      const white = mix(sclera, ink, .23 + .77 * smooth(angle, .55, .9))
      const shade = near ? (angle < .28 ? pupil.clone() : iris.lerp(white, smooth(angle, .535, .585))) : ink
      if (near) shade.lerp(wet, 1 - smooth(Math.hypot(x + .041, y - .054), .009, .026))
      eye.point(x, y, radius * cos(angle), shade)
    })
  }
  return eye.mesh()
}

// Each lid rolls about the centre of the globe. The lower rim fits just
// inside the upper one. Two shallow folds catch the light below the eye.
function lid(n: number, upper: boolean) {
  const skin = new Surface()
  const sign = upper ? 1 : -1
  const rings = upper
    ? [0, .025, .065, .118, .22, .37, .54, .74, .95, 1.25, 1.62]
    : [0, .025, .065, .118, .20, .245, .29, .39, .435, .48, .61, .78, .95, 1.25, 1.62]
  for (const t of rings) {
    const ridge = .012 * (1 - smooth(Math.abs(t - .095), 0, .13))
    const folds = upper ? 0 : 1 - smooth(Math.min(Math.abs(t - .245), Math.abs(t - .435)), 0, .061)
    const r = radius + (upper ? .024 : .006) + ridge - .004 * folds
    for (let j = 0; j <= n; j++) {
      const x = sign * .278 * (2 * j / n - 1)
      const section = sqrt(r * r - x * x)
      const arc = Math.max(0, 1 - (x / .194) ** 2) ** .72
      const angle = Math.asin((upper ? .145 : .118) * arc / section) - .027 + t
      const shade = mix(ink, cheek, smooth(t, .015, .19)).multiplyScalar(1 - .26 * folds)
      skin.point(x, sign * section * sin(angle), section * cos(angle), shade)
    }
    if (t) skin.strip(n + 1)
  }
  return skin.mesh()
}

function vent(n: number) {
  const skin = new Surface()
  skin.point(0, 0, .012, pupil)
  for (const [r, height] of [[.36,.009], [.49,.024], [.57,.049], [.7,.061], [.91,.029], [1.12,-.065]]) {
    skin.ring(n, a => {
      const x = .36 * r * cos(a)
      const y = .172 * r * sin(a) + .056 * (x / .36) ** 2
      skin.point(x, y, height - .33 * x * x, mix(pupil, crown, smooth(r, .4, .72)))
    })
  }
  return skin.mesh()
}

// +Z faces out from the cheek. Eye itself stays on the skull, so a camera
// following the face is independent of the pupil's tracking or a blink.
export function whaleFace(ctx: Coat, root: THREE.Group, skull: THREE.Group, skullX: number, [x, y, height]: [number, number, number, number], phase: number) {
  const { batch, mobile } = ctx
  if (!batch) throw new Error('The whale face needs its body batch')
  const eyes = [-1, 1].map(side => {
    const frame = joint(skull, side < 0 ? 'Eye' : 'Far eye', 9.64 - skullX, -.19, side * 2.477)
    const normal = new THREE.Vector3(.228, -.138, side).normalize()
    const tangent = new THREE.Vector3().crossVectors(THREE.Object3D.DEFAULT_UP, normal).normalize()
    const up = new THREE.Vector3().crossVectors(normal, tangent)
    frame.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(tangent, up, normal))
    const iris = joint(frame, 'Iris', 0, 0, -.17)
    const upper = joint(frame, 'Upper lid', 0, 0, -.17)
    const lower = joint(frame, 'Lower lid', 0, 0, -.17)
    const nostril = joint(skull, 'Blowhole', x - skullX, y + height - .013, side * .239)
    nostril.rotation.set(-PI / 2 + side * .093, 0, side * .21)
    batch.add(iris, true, batch.worn ? [] : [
      globe(mobile ? 36 : 64, phase, true), globe(12, phase, false), globe(7, phase, false),
    ])
    batch.add(upper, false, batch.worn ? [] : [lid(mobile ? 22 : 40, true)])
    batch.add(lower, false, batch.worn ? [] : [lid(mobile ? 22 : 40, false)])
    batch.add(nostril, false, batch.worn ? [] : [vent(mobile ? 16 : 28), vent(10)])
    return { side, frame, iris, upper, lower, nostril }
  })

  const aim = new THREE.Vector3()
  const inverse = new THREE.Matrix4()
  return (seconds: number, visitor: THREE.Vector3 | undefined, rise: number) => {
    const blink = 1 - smooth(1 - cos(strokePhase(seconds, 1 / 9.4, phase)), .001, .022)
    const breath = smooth(cos(strokePhase(seconds, 1 / 21.6, phase)), .937, .994)
    for (const { side, frame, iris, upper, lower, nostril } of eyes) {
      // The visitor is in the frame containing the animal. The stand or a
      // pod may have turned that frame, so take out only the whale's pose.
      let yaw = side * (.083 + .265 * rise), pitch = .075
      if (visitor) {
        frame.updateWorldMatrix(true, false)
        inverse.copy(frame.matrixWorld).invert()
        if (root.parent) inverse.multiply(root.parent.matrixWorld)
        aim.copy(visitor).applyMatrix4(inverse).sub(iris.position).normalize()
        const interest = smooth(aim.z, -.04, .36)
        const across = clamp(Math.atan2(aim.x, aim.z), -.4, .4)
        const above = clamp(Math.asin(clamp(aim.y, -1, 1)), -.31, .34)
        yaw = lerp(yaw, lerp(across, side * .36, .42 * rise), interest)
        pitch = lerp(pitch, above, interest)
      }
      iris.rotation.set(-pitch, yaw, 0, 'YXZ')
      upper.rotation.x = lerp(-.125 * pitch, .465, blink)
      lower.rotation.x = lerp(-.061 * pitch, -.395, blink)
      nostril.scale.y = .156 + .844 * breath
    }
  }
}
