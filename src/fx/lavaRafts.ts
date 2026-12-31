import type { Node } from 'three/webgpu'
import { Fn, If, Loop, float, floor, fract, max, min, mix, select, sin, smoothstep, vec2, vec3, vec4 } from 'three/tsl'

type Scalar = Node<'float'>
type Point = Node<'vec2'>
type Colour = Node<'vec3'>

// Wrap every corner, including the neighbouring tile, at the period of
// this octave. The period is always a power of two.
function wrap(p: Point, cells: Scalar) {
  return fract(p.div(cells)).mul(cells)
}

const grain = Fn(([p, cells]: [Point, Scalar]) => {
  const i = floor(p).toVar(), f = fract(p).toVar()
  const w = f.mul(f).mul(vec2(3).sub(f.mul(2))).toVar()
  const a = wrap(i, cells).toVar(), b = wrap(i.add(1), cells).toVar()
  const h = fract(vec4(a.x, b.x, a.x, b.x).mul(.1031).add(vec4(a.y, a.y, b.y, b.y).mul(.11369))).toVar()
  const n = fract(h.mul(h.add(19.19)).mul(h.add(3.73))).toVar()
  return mix(mix(n.x, n.y, w.x), mix(n.z, n.w, w.x), w.y)
}).setLayout({ name: 'raftGrain', type: 'float', inputs: [{ name: 'point', type: 'vec2' }, { name: 'cells', type: 'float' }] })

// Shared with the fitted Fire curtain. Wrap each integer corner before
// hashing it, so adjacent cells agree without relying on GPU sine precision.
export const fallGrain = (p: Point) => grain(p, float(256))

// Advect the fragments in metres along the channel. A gentle oscillation of
// each seed turns the shared fracture between two pieces without opening a
// discontinuity when the closest seed changes.
const crustField = Fn(([p, time, bank, blur, cells]: [Point, Scalar, Scalar, Scalar, Scalar]) => {
  const broad = grain(p, cells).toVar(), torn = grain(p.mul(4).add(19.7), cells).toVar()
  const flake = grain(p.mul(16).add(65.3), cells).toVar()
  const cinder = grain(p.mul(57).add(flake.mul(1.6)), cells).toVar()
  const irregular = torn.sub(.5).mul(.16).add(flake.sub(.5).mul(.082)).toVar()
  const hot = smoothstep(.33, .89, broad.add(irregular)).toVar()
  // The open core tears the crust right up to the strip held by the bank.
  const inner = smoothstep(.7, 4.6, bank.add(torn.mul(1.1))).toVar()
  // Only the cooler banks hold solid rotating rafts. Out in the open
  // current use the two advected grain scales for a torn film instead.
  // Ease between them before skipping the neighbour search entirely.
  const gap = broad.sub(.5).add(irregular).abs().mul(1.64).toVar()
  If(inner.lessThan(1), () => {
    const phase = time.mul(.22).toVar()
    const q = p.add(vec2(broad, torn).sub(.5).mul(vec2(.4, .2))).add(flake.sub(.5).mul(.055)).add(cinder.sub(.5).mul(.021)).toVar()
    const centre = floor(q).toVar(), local = fract(q).sub(.5).toVar()
    const first = float(9).toVar(), second = float(9).toVar()
    Loop(9, ({ i }: { i: Node<'int'> }) => {
      const off = vec2(float(i.mod(3)), floor(float(i).mul(1 / 3))).sub(1).toVar()
      const id = wrap(centre.add(off), cells).toVar()
      const h = fract(id.mul(vec2(.1031, .11369))).toVar()
      const key = h.add(h.dot(h.yx.add(33.33))).toVar()
      const jitter = fract(key.x.add(key.y).mul(key)).sub(.5).toVar()
      const turn = sin(phase.add(jitter.x.mul(13))).mul(.34).toVar()
      const r = local.sub(off).sub(jitter.mul(.75)).sub(vec2(jitter.y.negate(), jitter.x).mul(turn)).toVar()
      const d = r.dot(r).toVar()
      second.assign(min(second, max(d, first)))
      first.assign(min(first, d))
    })
    gap.assign(mix(second.sub(first), gap, smoothstep(.8, 1, inner)))
  })
  const seam = max(.016, float(.032).add(irregular.mul(.46)))
  const width = hot.mul(hot.mul(hot).mul(.17).add(.27)).add(irregular).add(seam)
  const margin = width.add(1.163).mul(inner).sub(gap).sub(.32).toVar()
  const melt = smoothstep(blur.negate(), blur, margin).toVar()
  const line = float(1).sub(smoothstep(0, blur.add(.031), gap)).toVar()
  // Stretch fine skins along the advected channel. Bend them with the
  // same eddies that break the rafts, so they travel with the hot core.
  const thread = grain(p.mul(vec2(31, 5)).add(torn.mul(1.7)).add(flake.mul(.69)), cells).toVar()
  const heat = hot.mul(.355).add(torn.mul(.30)).add(flake.mul(.21)).add(cinder.mul(.17))
    .add(line.mul(.1204)).add(thread.mul(.32)).sub(.011).mul(inner).toVar()
  // A last thread of incandescence in the skin, then cooler broken clinker.
  const fleck = grain(p.mul(127), cells).toVar()
  const vein = float(1).sub(smoothstep(.004, .034, flake.add(torn.mul(.18)).sub(.59).abs()))
  const clinker = cinder.mul(.49).add(fleck.mul(.38)).add(flake.mul(.36))
    .add(vein.mul(torn.mul(2.1)).mul(float(1).sub(smoothstep(.014, .04, blur))))
  const rim = smoothstep(-.18, .02, margin).mul(1.55)
  return vec3(melt, heat, clinker.add(rim))
}).setLayout({
  name: 'fireCrustField', type: 'vec3',
  inputs: [
    { name: 'point', type: 'vec2' }, { name: 'age', type: 'float' },
    { name: 'bankDepth', type: 'float' }, { name: 'blur', type: 'float' }, { name: 'cells', type: 'float' },
  ],
})

export function raftSurface(world: Point, river: Point, invSize: Scalar, dir: Point, time: Scalar, settle: Scalar,
  bank: Scalar, distSq: Scalar, bubble: Scalar, rock: Colour, floorCol: Colour, red: Colour, amber: Colour, white: Colour) {
  const distance = distSq.sqrt().toVar()
  const blur = distance.mul(.00036).add(.012).min(.18).toVar()
  const field = vec3(0).toVar()
  // Cross-fade the two fields only at a mouth. Mixing the coordinates would
  // pull the whole length of the river across the mouth as the clock advances.
  If(settle.lessThan(.999), () => {
    const channel = vec2(river.x, river.y.sub(time.mul(1.45))).mul(vec2(.30668, .19844)).toVar()
    field.assign(crustField(channel, time, bank, blur, float(256)))
  })
  If(settle.greaterThan(.001), () => {
    // An integer diagonal basis puts the fine grain along the prevailing
    // drift and still repeats exactly across both axes of the world.
    const drift = fract(world.mul(invSize)).mul(256).sub(dir.mul(time.mul(.098))).toVar()
    const sea = vec2(drift.y.sub(drift.x), drift.y.add(drift.x)).toVar()
    // All three fixed scales drift together. Blend colours between
    // scales so moving the camera cannot tow the rafts.
    const near = distance.lessThan(200)
    const scale = select(near, float(1), float(.25)).toVar()
    const blend = select(near, smoothstep(54, 148, distance), smoothstep(260, 620, distance)).toVar()
    const layer = (s: Scalar) => crustField(sea.mul(s), time, bank, distance.mul(s).mul(.00036).add(.012).min(.18), s.mul(256))
    const ocean = vec3(0).toVar()
    If(blend.lessThan(1), () => { ocean.assign(layer(scale)) })
    If(blend.greaterThan(0), () => { ocean.assign(mix(ocean, layer(scale.mul(.25)), blend)) })
    field.assign(mix(field, ocean, smoothstep(.001, .999, settle)))
  })
  const skin = rock.add(floorCol.mul(.37)).mul(field.z.mul(field.z).add(.32))
  const ember = smoothstep(.085, .795, field.y)
  const glow = mix(red.mul(.12), amber.mul(.76), ember.mul(ember))
  const core = mix(glow, white, smoothstep(.83, 1.26, field.y.add(bubble)))
  return mix(skin, core, max(field.x, smoothstep(.05, .55, bubble)))
}
