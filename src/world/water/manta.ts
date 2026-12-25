import * as T from 'three/webgpu'
import { InstanceSkin } from '../creatures/instanceSkin'

const { smoothstep } = T.MathUtils
const TAU = 2 * Math.PI
const LEFT = 3, RIGHT = 6, LOBE = 9, TAIL = 11
export const NEAR_MANTAS = 3

/** Rest coordinates are fractions of the half span. Forward is negative Z. */
export class MantaRig {
  readonly skin: InstanceSkin
  private readonly joints: T.Bone[] = []

  constructor(capacity: number) {
    const root = new T.Object3D()
    const joint = (parent: T.Object3D, name: string, x: number, z: number) => {
      const bone = new T.Bone()
      bone.position.set(x, 0, z)
      bone.name = name
      parent.add(bone)
      this.joints.push(bone)
      return bone
    }
    const spine = joint(root, 'Spine', 0, 0)
    const head = joint(spine, 'Head', 0, -0.25)
    const pelvis = joint(spine, 'Pelvis', 0, 0.24)
    for (const side of [-1, 1]) {
      const label = side < 0 ? 'Left ' : 'Right '
      const shoulder = joint(spine, label + 'shoulder', 0.15 * side, 0)
      const wing = joint(shoulder, label + 'wing', 0.31 * side, 0)
      joint(wing, label + 'tip', 0.29 * side, 0.04)
    }
    joint(head, 'Left cephalic fin', -0.14, -0.26)
    joint(head, 'Right cephalic fin', 0.14, -0.26)
    const base = joint(pelvis, 'Tail root', 0, 0.2)
    const whip = joint(base, 'Tail', 0, 0.36)
    joint(whip, 'Tail tip', 0, 0.37)
    this.skin = new InstanceSkin(root, this.joints, capacity)
  }

  /** Same room second and seed give the same bones, including after a seek. */
  pose(t: number, seed: number, canRoll = true): void {
    const b = this.joints
    const own = (seed * 7.13 + .17) % 1
    const beat = t * (1.45 + .5 * own) + seed * TAU
    const period = 51 + 16 * own
    const meal = ((t / period + seed) % 1 + 1) % 1 * period
    const feed = smoothstep(meal, 0, 2.6) * (1 - smoothstep(meal, 10.5, 13))
    const roll = canRoll ? TAU * smoothstep(meal, 1.5, 11.5) : 0
    const lift = 1 - .39 * feed
    b[0].position.y = .04 * Math.sin(beat + 1.2)
    b[0].rotation.set(.029 * Math.cos(beat), 0, roll)
    b[1].rotation.set(.029 * Math.sin(beat + .5) + .085 * feed, .024 * Math.cos(.31 * beat), 0)
    b[2].rotation.set(.043 * Math.sin(beat - .64), .051 * Math.sin(.6 * beat), 0)
    for (let side = -1; side <= 1; side += 2) {
      const i = side < 0 ? LEFT : RIGHT
      // Absolute span angles keep the outer joint from doubling the inner
      // stroke. Twist carries a gentler wave back along the chord.
      const lead = beat + side * .075 * Math.sin(beat * .24)
      const a = .34 * lift * Math.sin(lead) + .055
      const mid = .64 * lift * Math.sin(lead - .58) + .078
      const tip = .93 * lift * Math.sin(lead - 1.19) + .105
      b[i].rotation.set(.092 * lift * Math.cos(lead), 0, side * a, 'ZXY')
      b[i + 1].rotation.set(.072 * lift * Math.cos(lead - .85), 0, side * (mid - a), 'ZXY')
      b[i + 2].rotation.set(.073 * lift * Math.cos(lead - 1.68), 0, side * (tip - mid), 'ZXY')
      const scoop = .075 * Math.sin(beat * .53 + .47 * side)
      // A curled scoop presents its edge while cruising. Roll the broad
      // face out into the flow a little before the spine banks to feed.
      b[LOBE + (side > 0 ? 1 : 0)].rotation.set(scoop - .23 * feed, side * (.08 - .3 * feed), side * (.94 - .9 * feed + scoop))
    }
    for (let i = 0; i < 3; i++) {
      const wave = .6 * beat - 1.1 * (i + 1)
      b[TAIL + i].rotation.set(.044 * Math.cos(wave), .086 * Math.sin(wave), -.095 * feed)
    }
  }
}

const bell = (x: number, centre: number, width: number) => Math.exp(-(((x - centre) / width) ** 2))

/**
 * One translucent sheet, so the underside never doubles its brightness.
 * The outer two vertices at the back of the spine continue into the whip.
 * Both resolutions sample the same boundary, markings and weight field.
 */
export function mantaShape(near = false) {
  const s = {
    position: [] as number[], normal: [] as number[], part: [] as number[], index: [] as number[],
    skinIndex: [] as number[], skinWeight: [] as number[], paint: [] as number[],
  }
  const half = near
    ? [.018, .05, .077, .091, .099, .107, .119, .13, .14, .152, .165, .174, .18, .19, .20, .23, .27, .32, .37, .43, .49, .56, .63, .7, .76, .84, .92, 1]
    : [.018, .077, .107, .14, .174, .20, .37, .56, .76, .92, 1]
  const columns = [...half.slice().reverse().map(x => -x), ...half]
  const rows = near ? 24 : 4, stride = rows + 1
  const weight = (a: number, b: number, f: number, c = 0, g = 0) => {
    s.skinIndex.push(a, b, c, 0)
    s.skinWeight.push((1 - f) * (1 - g), f * (1 - g), g, 0)
  }
  for (const x of columns) {
    const a = Math.abs(x), side = Math.sign(x), wing = x < 0 ? LEFT : RIGHT
    const across = (a - .14) / .045
    const paddle = 1 - smoothstep(Math.abs(across), .79, 1.27)
    const reach = paddle * (.14 + .047 * Math.sqrt(Math.max(0, 1 - across * across)))
    const tip = smoothstep(a, .71, 1)
    const lead = -.535 + .685 * a ** 1.63
    const back = .5 - .3 * a - .063 * Math.sin(a * Math.PI)
    for (let r = 0; r <= rows; r++) {
      const c = r / rows
      // Only the front of the sheet extends into the paddles. Stretching
      // a whole column pulls a sharp corner into every luminous ray.
      const arch = Math.sin(c * Math.PI)
      const z = lead + (back - lead) * c + .09 * tip - reach * (1 - smoothstep(c, 0, .23))
      const curl = paddle * smoothstep(-z, .47, .67)
      const y = .144 * (1 - a) ** 1.7 * arch ** .78
        + .025 * (1 - a) * Math.sin(c * TAU) + curl * (.025 + .024 * across * across)
      s.position.push(x - side * (.016 * curl + .027 * tip * (1 - arch)), y, z)
      s.part.push(a, c, 0, Math.min(1, 2 * c, 2 - 2 * c, (1 - a) * 3))
      // A pale shoulder that forks behind the eye, and five gill slits below it.
      const shoulder = bell(z, -.32 + .51 * a, .07) * bell(a, .3, .16)
      const dash = bell(a, .195 + .14 * (z + .2), .034) * bell(z, -.17, .16)
      const gill = near && r >= 6 && r <= 14 && r % 2 === 0 ? bell(a, .115, .06) : 0
      s.paint.push(1 + 2.1 * shoulder + 1.25 * dash + .8 * curl, 1 - .7 * gill)
      const head = z < 0 ? 1 : 2
      const bend = smoothstep(Math.abs(z), .12, .41)
      // The trailing edge borrows the next joint outboard, which beats later.
      const u = a + .083 * (c - .42)
      if (a <= .19) {
        const fan = smoothstep(-z, .48, .65) * paddle
        weight(0, head, bend, LOBE + (x > 0 ? 1 : 0), fan)
      } else if (u < .33) {
        weight(0, head, bend, wing, smoothstep(u, .16, .33))
      } else if (u < .59) {
        weight(wing, wing + 1, smoothstep(u, .33, .59))
      } else {
        weight(wing + 1, wing + 2, smoothstep(u, .59, .895))
      }
    }
  }
  for (let i = 0; i < columns.length - 1; i++) for (let r = 0; r < rows; r++) {
    const a = i * stride + r, b = a + stride
    s.index.push(a, a + 1, b, b, a + 1, b + 1)
  }

  let left = half.length * stride - 1, right = left + stride
  const steps = near ? 24 : 12
  for (let i = 1; i <= steps; i++) {
    const f = i / steps, k = s.position.length / 3
    for (const side of [-1, 1]) {
      s.position.push(side * (.003 + .015 * (1 - f) ** 4), .016 * Math.sin(f * Math.PI), .49 + 1.04 * f)
      s.part.push(0, f, 1, 0)
      s.paint.push(1, 1)
      if (f < .2) weight(2, TAIL, smoothstep(f, 0, .2))
      else if (f < .49) weight(TAIL, TAIL + 1, smoothstep(f, .2, .49))
      else weight(TAIL + 1, TAIL + 2, smoothstep(f, .49, .88))
    }
    s.index.push(left, k, right, right, k, k + 1)
    left = k
    right = k + 1
  }

  if (near) {
    // The eye sits in a short raised socket just outside the cephalic fin.
    for (const side of [-1, 1]) {
      const base = s.position.length / 3
      const eye = (x: number, y: number, z: number, tone: number) => {
        s.position.push(side * (.196 + x), .035 + y, -.455 + z)
        s.part.push(.196, .12, 0, .5)
        s.paint.push(tone, tone * .52)
        weight(0, 1, 1)
      }
      eye(0, 0, -.038, .38)
      for (let i = 1; i < 7; i++) for (let j = 0; j < 12; j++) {
        const b = i * Math.PI / 7, t = j * TAU / 12
        const x = Math.sin(b) * Math.cos(t), y = Math.sin(b) * Math.sin(t)
        eye(.03 * x, .026 * y, -.038 * Math.cos(b), i === 3 && j === 1 ? 5 : x > .38 ? .085 : .82)
      }
      const end = s.position.length / 3
      eye(0, 0, .038, .75)
      for (let j = 0; j < 12; j++) {
        const a = base + 1 + j, b = base + 1 + (j + 1) % 12
        s.index.push(base, b, a, end, a + 60, b + 60)
        for (let k = 0; k < 60; k += 12) {
          const l = a + k, h = b + k
          s.index.push(l, h, l + 12, h, h + 12, l + 12)
        }
      }
    }
  }
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(s.position, 3))
  geometry.setIndex(s.index)
  geometry.computeVertexNormals()
  s.normal = Array.from(geometry.getAttribute('normal').array)
  geometry.dispose()
  return s
}
