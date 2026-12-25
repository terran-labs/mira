import * as T from 'three/webgpu'
import { Fn, If, abs, attribute, dot, float, fwidth, length, max, mix, normalView,
  positionView, positionViewDirection, sin, smoothstep, uniform, vec2, vec3 } from 'three/tsl'
import { headlightLevel } from '../../world/headlightDaylight'
import { mergedSurfaces, packedFinishes, standardEmission } from '../skins/mergeStatic'
import { bumpNormal } from '../skins/showroom'
import { reyAmberGlow, reyTailoring, reyWeave } from './params'
import type { ReySkeleton } from './skeleton'

const { smoothstep: ramp, clamp } = T.MathUtils

/** Short free edges cast a narrow contact band. Project onto the bind surface
 * once, before any joint can turn a plate away from the camera. */
function preparePattern(parts: T.BufferGeometry[], cuts: number[], suit: number, gold: number) {
  const edges: number[][] = []
  for (const part of parts) {
    const plate = part.userData.reyPlate
    const { position: p, surfaceId } = part.attributes
    // The showroom discards unused UVs. Spend the same eight bytes on bind
    // coordinates, hinge weight and edge tint. Only amber uses the -1 tag.
    part.deleteAttribute('uv')
    const panel = new T.Int16BufferAttribute(new Int16Array(4 * p.count), 4, true)
    part.setAttribute('reyPanel', panel)
    const amber = part.userData.reyLens && surfaceId.getX(0) !== gold
    for (let i = 0; i < p.count; i++) panel.setXYZW(i, p.getX(i), p.getY(i), 0, amber ? -1 : 0)
    if (!plate) continue
    const { count, rings } = plate
    const tint = rings === 4 ? [-.72, -.51, .36, .022] : [-.49, .16]
    for (let j = 0; j < count; j++) {
      const i = (rings === 4 ? count : 0) + j, next = j + 1 === count ? i + 1 - count : i + 1
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i)
      const dx = p.getX(next) - x, dy = p.getY(next) - y, dz = p.getZ(next) - z
      edges.push([x, y, z, dx, dy, dz, 1 / Math.max(1e-9, dx * dx + dy * dy + dz * dz)])
      for (let k = 0; k < rings; k++) {
        const highlight = tint[k] > 0 ? .77 + .23 * Math.cos(3.1 * j + 1.74 * k) : 1
        panel.setW(j + count * k, tint[k] * highlight)
      }
    }
  }
  // Millimetre-scale piping and two signed distances to fold valleys.
  // The fourth component is interpolated in the same bind frame as the other three.
  for (const part of parts) {
    const { position: p, reyPanel: panel, surfaceId } = part.attributes
    const lines = new T.Int16BufferAttribute(new Int16Array(4 * p.count), 4, true)
    part.setAttribute('reyPattern', lines)
    if (!part.userData.reySuit) continue
    for (let i = 0; i < p.count; i++) {
      if (surfaceId.getX(i) !== suit) continue
      const px = p.getX(i), x = Math.abs(px), y = p.getY(i), z = p.getZ(i)
      let dist2 = .035 ** 2
      if (z < .015) for (const e of edges) {
        const a = px - e[0], b = y - e[1], c = z - e[2]
        if (Math.abs(a) > .18 || Math.abs(b) > .18) continue
        const t = clamp((a * e[3] + b * e[4] + c * e[5]) * e[6], 0, 1)
        dist2 = Math.min(dist2, (a - t * e[3]) ** 2 + (b - t * e[4]) ** 2 + (c - t * e[5]) ** 2)
      }
      const shadow = -.42 * (1 - Math.sqrt(dist2) / .035) ** 2
      // Negative weights follow the hinge. Positive weights gather at the torso.
      let seam = z + .025 - .063 * (y - .18), mask = 1, fold = 0, a = 0, b = 0
      if (cuts[i] === 1) {
        seam = z + .008 + .14 * (y - .18) * (y - .34)
        mask = ramp(x, .21, .25) * (1 - ramp(y, .39, .466))
        fold = -ramp(-z, -.036, .006) * (1 - ramp(Math.abs(y - .18), .046, .112))
        a = y - .145 + .35 * (x - .23)
        b = y - .183 - .21 * (x - .23)
      } else if (cuts[i] === 2) {
        seam = z + .004
        mask = ramp(x, .10, .147)
        const ankle = y < -.54
        fold = -ramp(z, -.036, .03) * (ankle ? ramp(-y, .534, .621) : 1 - ramp(Math.abs(y + .45), .046, .09))
        // Keep the same sign across the gap between two sets of creases.
        // A change of sign would draw a third set across the shin or ribs.
        a = ankle ? -y - .642 + .28 * (x - .115) : y + .48 - .33 * (x - .115)
        b = ankle ? -y - .616 - .24 * (x - .115) : y + .444 + .17 * (x - .115)
      } else {
        mask = (1 - ramp(y, .335, .40)) * ramp(x, .066, .11)
        if (y > .24) {
          fold = ramp(x, .093, .155) * ramp(y, .24, .33) * (1 - ramp(y, .383, .46))
          a = .342 - y + (x - .158) * .64
          b = .31 - y + (x - .158) * 1.02
        } else {
          fold = ramp(x, .042, .135) * ramp(y, .066, .109) * (1 - ramp(y, .167, .243))
          a = y - .111 + (x - .11) * .15 + z * .055
          b = y - .151 + (x - .11) * .44 + z * .19
        }
      }
      panel.setZ(i, fold)
      panel.setW(i, shadow)
      lines.setXYZW(i, seam, mask, a, b)
    }
  }
}

const hinges = new WeakMap<T.Object3D, T.Vector4>()
const breathing = new WeakMap<T.Object3D, number>()
const zero = new T.Vector4(0, 0, 0, 0)

/** Bend of the limb axis, ignoring twist around it. Works for both IK and Euler poses. */
function flex(joint: T.Bone): number {
  const { x, z } = joint.quaternion
  return ramp(2 * (x * x + z * z), .015, 1.54)
}

export function tailor(parts: T.BufferGeometry[], cuts: number[], suit: number, gold: number,
  material: T.MeshStandardNodeMaterial, rig: ReySkeleton) {
  preparePattern(parts, cuts, suit, gold)
  // Cold Medium omits the weave graph. Once drawn on High, a downward
  // Auto step just turns off its uniform without compiling during play.
  let woven = false
  packedFinishes.set(mergedSurfaces.get(material)!, {
    get key() {
      woven ||= reyWeave.value
      return '|reySuit' + suit + (woven ? '|weave' : '')
    },
    upgrade: id => id === reyWeave.def.id && !woven && reyWeave.value,
    apply: m => shadeSuit(m, suit, woven),
  })
  shadeSuit(material, suit, true) // The laboratory draws the authored material directly.
  standardEmission.add(material.emissiveNode!)
  const bend = new T.Vector4()
  return (body: T.Object3D, breath: number) => {
    bend.set(flex(rig.leftArm.elbow), flex(rig.rightArm.elbow), flex(rig.leftLeg.knee), flex(rig.rightLeg.knee))
    hinges.set(body, bend)
    breathing.set(body, breath)
  }
}

// All measurements below are in the original bind pose. Only the footprint
// uses the moving surface. The threads cannot swim when Rey twists his wrist.
function shadeSuit(m: T.MeshStandardNodeMaterial, suit: number, woven: boolean) {
  const bends = uniform(zero).onObjectUpdate(({ object }) => object && hinges.get(object) || zero)
  const strength = uniform(1).onRenderUpdate(() => reyTailoring.value)
  const light = uniform(0).onObjectUpdate(({ scene, object }) => {
    const night = scene ? headlightLevel(scene as T.Scene) : 0
    return night * reyAmberGlow.value * (.18 + .075 * (object && breathing.get(object) || 0))
  })
  const pos = attribute<'vec4'>('reyPanel', 'vec4')
  const line = attribute<'vec4'>('reyPattern', 'vec4')
  const cloth = attribute<'float'>('surfaceId', 'float').round().equal(suit)
  const stone = pos.w.lessThan(-.85)
  const span = length(fwidth(positionView)).mul(.707).toVar()
  const weave = woven ? uniform(1).onRenderUpdate(() => Number(reyWeave.value)) : null
  const detail = Fn(() => {
    const tint = float(1).toVar(), height = float(0).toVar()
    If(cloth, () => {
      const y = pos.y, rear = y.lessThan(-.19)
      const side = pos.x.lessThan(0)
      const bend = rear.select(side.select(bends.z, bends.w), side.select(bends.x, bends.y))
      const crease = pos.z
      const load = max(crease, crease.negate().mul(bend)).mul(smoothstep(.004, .014, span).oneMinus()).toVar()
      If(load.greaterThan(.001), () => {
        // Two creases close together, with a third, smaller return at a bent elbow.
        const distances = vec3(line.z, line.w, line.w.mul(2).sub(line.z)).mul(vec3(142, 125, 157))
        const weights = vec3(.83, 1, crease.lessThan(0).and(rear.not()).select(.68, 0))
        const valleys = distances.mul(distances).add(1).reciprocal()
        const offset = distances.sub(1.5)
        const ridges = offset.mul(offset).add(1).reciprocal()
        const pit = dot(valleys, weights).mul(load)
        const edge = dot(ridges.mul(ridges), weights).mul(load)
        tint.addAssign(edge.mul(.24).sub(pit.mul(.55).min(.65)))
        height.addAssign(edge.mul(.0018).sub(pit.mul(.006)))
      })
      const pipe = line.y.mul(smoothstep(.004, .012, span).oneMinus())
      const width = max(.0013, span.mul(.60))
      const groove = smoothstep(.001, width.add(.0026), abs(line.x.sub(.0034))).oneMinus()
      const ridge = smoothstep(.00045, width.add(.0028), abs(line.x.add(.0018))).oneMinus()
      tint.addAssign(pipe.mul(ridge.mul(.43).sub(groove.mul(.30))))
      height.addAssign(pipe.mul(ridge.mul(.0014).sub(groove.mul(.0007))))
      if (weave) {
        const facing = abs(dot(normalView, positionViewDirection))
        const near = smoothstep(5, 9, length(positionView)).oneMinus()
        const thread = smoothstep(.0015, .0043, span.div(max(.07, facing.mul(facing)))).oneMinus().mul(near).mul(weave)
        If(thread.greaterThan(0), () => {
          const axis = abs(pos.x).mul(.7).add(line.x.mul(.71))
          const warp = sin(axis.add(y.mul(.38)).mul(793))
          const weft = sin(y.sub(axis.mul(.46)).mul(937))
          tint.addAssign(thread.mul(warp.mul(.047).add(weft.mul(.051)).add(warp.mul(weft).mul(.036))))
        })
      }
    })
    const lip = stone.select(0, pos.w)
    return vec2(tint.add(lip).sub(1).mul(strength).add(1).max(.04), height.mul(strength))
  })().toVar()

  const base = m.colorNode as T.Node<'vec3'>
  const paint = Fn(() => {
    const color = vec3(base).mul(detail.x).toVar()
    If(stone, () => {
      const lens = pos.xy.sub(vec2(0, .405)).div(.047)
      const fleck = lens.add(vec2(.31, -.43)).mul(vec2(1, 1.45))
      const glint = smoothstep(.009, .051, dot(fleck, fleck)).oneMinus()
      const vein = smoothstep(.006, .10, abs(lens.y.sub(lens.x.mul(.22)).add(.24))).oneMinus()
      const facet = smoothstep(-.41, .68, lens.x.mul(.27).sub(lens.y))
      color.assign(mix(vec3(.49, .085, .007), vec3(.98, .36, .03), facet)
        .add(vec3(1, .95, .82).mul(glint.mul(.43).add(vein.mul(.07)))))
    })
    return color
  })
  const lens = pos.xy.sub(vec2(0, .405)).div(.047)
  const inner = dot(lens, lens).oneMinus().max(0).mul(light)
  const emission = m.emissiveNode as T.Node<'vec3'>
  m.colorNode = paint()
  m.normalNode = bumpNormal(detail.y, m.normalNode ?? normalView)
  m.emissiveNode = stone.select(vec3(1, .59, .12).mul(inner), emission)
}
