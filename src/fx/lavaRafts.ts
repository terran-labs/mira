import type { Node } from 'three/webgpu'
import { If, Loop, float, floor, fract, max, min, mix, sin, smoothstep, vec2, vec3, vec4 } from 'three/tsl'

type Scalar = Node<'float'>
type Point = Node<'vec2'>
type Colour = Node<'vec3'>

// The sea spans 256 cells per tile. Wrap each vertex of the noise separately,
// including the neighbours across the seam. All the octaves use integer scales.
function wrap(p: Point) {
  return p.sub(floor(p.mul(1 / 256)).mul(256))
}

function grain(p: Point) {
  const i = floor(p).toVar(), f = fract(p).toVar()
  const w = f.mul(f).mul(vec2(3).sub(f.mul(2))).toVar()
  const a = wrap(i).toVar(), b = wrap(i.add(1)).toVar()
  const h = fract(vec4(a.x, b.x, a.x, b.x).mul(.1031).add(vec4(a.y, a.y, b.y, b.y).mul(.11369))).toVar()
  const n = fract(h.mul(h.add(19.19)).mul(h.add(3.73))).toVar()
  return mix(mix(n.x, n.y, w.x), mix(n.z, n.w, w.x), w.y)
}

// Advect the fragments in metres along the channel. A gentle oscillation of
// each seed turns the shared fracture between two pieces without opening a
// discontinuity when the closest seed changes.
function crustField(p: Point, time: Scalar, wear: Scalar, open: Scalar, bank: Scalar, blur: Scalar) {
  const broad = grain(p).toVar(), torn = grain(p.mul(4).add(19.7)).toVar()
  const flake = grain(p.mul(16).add(65.3)).toVar()
  const phase = time.mul(.22).toVar()
  const q = p.add(vec2(broad, torn).sub(.5).mul(vec2(.44, .18))).add(flake.sub(.5).mul(.047)).toVar()
  const centre = floor(q).toVar(), local = fract(q).sub(.5).toVar()
  const first = float(9).toVar(), second = float(9).toVar()
  Loop(9, ({ i }: { i: Node<'int'> }) => {
    const off = vec2(float(i.mod(3)), floor(float(i).mul(1 / 3))).sub(1).toVar()
    const id = wrap(centre.add(off)).toVar()
    const h = fract(id.mul(vec2(.1031, .11369))).toVar()
    const key = h.add(h.dot(h.yx.add(33.33))).toVar()
    const jitter = fract(key.x.add(key.y).mul(key)).sub(.5).toVar()
    const turn = sin(phase.add(jitter.x.mul(13))).mul(.34).toVar()
    const r = local.sub(off).sub(jitter.mul(.75)).sub(vec2(jitter.y.negate(), jitter.x).mul(turn)).toVar()
    const d = r.dot(r).toVar()
    second.assign(min(second, max(d, first)))
    first.assign(min(first, d))
  })
  const gap = second.sub(first).toVar()
  const irregular = torn.sub(.5).mul(.16).add(flake.sub(.5).mul(.082)).toVar()
  const hot = smoothstep(.33, .89, broad.add(irregular)).toVar()
  const seam = max(.012, float(.03).add(irregular).add(wear.mul(.14))).toVar()
  const width = seam.add(hot.mul(hot).mul(.42)).add(open.mul(.98)).toVar()
  const inner = smoothstep(.6, 4.3, bank.add(torn.mul(1.1))).toVar()
  const margin = width.mul(inner).sub(gap).toVar()
  const melt = smoothstep(blur.negate(), blur, margin).toVar()
  const line = float(1).sub(smoothstep(0, blur.add(.035), gap)).toVar()
  const heat = hot.mul(.53).add(torn.mul(.38)).add(flake.mul(.22)).add(line.mul(.38)).mul(inner).toVar()
  const clinker = grain(p.mul(39)).mul(.44).add(flake.mul(.43)).add(torn.mul(.13))
  return vec3(melt, heat, clinker)
}

export function raftSurface(world: Point, river: Point, invSize: Scalar, dir: Point, time: Scalar, settle: Scalar,
  bank: Scalar, distSq: Scalar, style: Scalar, rock: Colour, floorCol: Colour, red: Colour, amber: Colour, white: Colour) {
  const wear = style.sub(1).clamp(0, 1).toVar(), open = style.sub(2).clamp(0, 1).toVar()
  const blur = distSq.sqrt().mul(.00036).add(.012).min(.18).toVar()
  const field = vec3(0).toVar()
  // Cross-fade the two fields only at a mouth. Mixing the coordinates would
  // pull the whole length of the river across the mouth as the clock advances.
  If(settle.lessThan(1), () => {
    const channel = vec2(river.x, river.y.sub(time.mul(1.45))).mul(vec2(.23, .147)).toVar()
    field.assign(crustField(channel, time, wear, open, bank, blur))
  })
  If(settle.greaterThan(0), () => {
    const sea = world.mul(invSize.mul(256)).sub(dir.mul(time.mul(.098))).toVar()
    const raft = crustField(sea, time, wear, open, bank, blur)
    field.assign(mix(field, raft, settle))
  })
  const skin = rock.mul(.82).add(floorCol.mul(.09)).mul(field.z.mul(1.24).add(.36))
  const ember = smoothstep(.11, .76, field.y)
  const glow = mix(red.mul(.24), amber.mul(.81), ember.mul(ember))
  const core = mix(glow, white, smoothstep(.83, 1.21, field.y))
  return mix(skin, core, field.x)
}
