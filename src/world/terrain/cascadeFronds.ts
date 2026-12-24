import * as THREE from 'three/webgpu'
import { rng } from './noise'

export const FERN_LEVELS = ['near', 'middle', 'far'] as const
export type FernLevel = typeof FERN_LEVELS[number]

/** Two unfurling croziers and one open young frond among five long outer stems. */
function crown() {
  const random = rng(572)
  return [false, true, false, false, true, false, true, false].map((young, i) => ({
    young,
    turns: i === 1 ? 1.17 : i === 4 ? .83 : 0,
    pairs: i === 1 || i === 4 ? 3 : young ? 11 : 14,
    angle: (i + (random() - .5) * .32) * Math.PI / 4 + (i === 4 ? .53 : 0),
    sweep: (random() - .5) * .46,
    reach: young ? .85 + random() * .37 : 1.89 + random() * .34,
    height: young ? 1.4 + random() * .16 : 1.03 + random() * .3,
    arc: young ? 1.32 + random() * .32 : 2.49 + random() * .32,
    roll: (random() - .5) * .78,
  }))
}
const fronds = crown()

function axis(f: typeof fronds[number], t: number) {
  const a = f.angle + f.sweep * t
  if (f.turns) {
    // Turn the last half of the stalk in a tightening spiral with an upright tangent.
    const rise = Math.min(1, t * 2), w = Math.max(0, t * 2 - 1)
    const angle = Math.PI * 2 * f.turns * w, radius = .157 - .119 * w
    const r = (f.turns < 1 ? .36 : .16) * rise * (2 - rise) + .157 - radius * Math.cos(angle)
    const y = (f.height - (f.turns < 1 ? .145 : .29)) * rise + radius * Math.sin(angle)
    return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r)
  }
  const r = f.reach * t * (.72 + .28 * t)
  const y = f.height * Math.sin(t * f.arc) - .065 * Math.max(0, (t - .84) / .16) ** 2
  return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r)
}

/** A ball around the planted foot contains every frond even after the crown leans.
 * The five hanging tips and the blades beside them are the parts nearest the bank. */
export const CROWN_RADIUS = 2.18
export const bankProbes = fronds.filter(f => !f.young).flatMap(f => {
  // A narrow ledge can pass between the hanging tip and the foot. Feel for
  // it under the arch as well as at both edges of the drooping leaflets.
  const probes = [axis(f, 1), axis(f, .96), axis(f, .27)]
  for (const t of [.52, .76, .9]) {
    const a = f.angle + f.sweep * t, width = t < .7 ? .49 : t < .85 ? .37 : .22
    const side = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a))
    const blade = axis(f, t)
    blade.y -= .1 + Math.abs(f.roll) * width * t
    probes.push(blade.clone().addScaledVector(side, width), blade.addScaledVector(side, -width))
  }
  return probes
})

/** All levels share the stem curve, leaflet positions and tips. Each blade is a strip
 * sewn across the vein. The close mesh spends its extra vertices along the two edges. */
export function buildFernGeometry(detail: FernLevel | boolean): THREE.BufferGeometry {
  const level = typeof detail === 'boolean' ? (detail ? 'near' : 'far') : detail
  const positions: number[] = [], colors: number[] = [], indices: number[] = []
  function vertex(p: THREE.Vector3, light: number, young: boolean) {
    positions.push(p.x, p.y, p.z)
    const warmth = young ? 1 : Math.max(0, light - .65)
    colors.push(light * (.80 + .56 * warmth), light * (1 + .12 * warmth), light * (1 - .34 * warmth))
    return positions.length / 3 - 1
  }
  for (const f of fronds) {
    const steps = f.turns ? (level === 'near' ? 16 : 10) : level === 'near' ? f.pairs : level === 'middle' ? 8 : 5
    const spine = (t: number) => axis(f, t)
    function frame(t: number) {
      const along = spine(t + .001).sub(spine(t - .001)).normalize()
      const a = f.angle + f.sweep * t
      const side = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a))
      const across = side.addScaledVector(along, -side.dot(along)).normalize()
      across.applyAxisAngle(along, f.turns ? 1.32 * Math.min(1, t * 2.2) : f.roll * t)
      return { along, across, up: new THREE.Vector3().crossVectors(across, along) }
    }
    // Spend most of a curled stem's sections in its last turn.
    const knots: number[] = [], stem: THREE.Vector3[] = []
    for (let i = 0; i <= steps; i++) {
      const t = f.turns ? (i < 3 ? i / 6 : .5 + .5 * (i - 3) / (steps - 3)) : i / steps
      const p = spine(t)
      // Bias a chord toward the arc between its two ends. Otherwise a coarse stem
      // cuts below the fine one by as much as the width of a blade at its foot.
      if (!f.turns && i > 0 && i < steps) {
        const chord = spine(t - 1 / steps).lerp(spine(t + 1 / steps), .5)
        p.lerp(chord, -1 / 6)
      }
      knots.push(t)
      stem.push(p)
      const halfWidth = frame(t).across.multiplyScalar(f.turns ? .033 - .015 * t : .04 - .036 * t)
      const j = vertex(p.clone().sub(halfWidth), .35 + .57 * t, f.young)
      vertex(p.clone().add(halfWidth), .35 + .57 * t, f.young)
      if (i) indices.push(j - 2, j - 1, j, j - 1, j + 1, j)
    }

    for (let i = 0; i < f.pairs; i++) {
      const u = (i + .5) / f.pairs
      const t = f.turns ? .18 + .29 * u : .105 + .895 * (1 - (1 - u) ** 1.25)
      const { along, across, up } = frame(t)
      const k = knots.findIndex(v => v > t) - 1
      const foot = stem[k].clone().lerp(stem[k + 1], (t - knots[k]) / (knots[k + 1] - knots[k]))
      const p = spine(t)
      // Longest a third of the way out, falling almost to nothing at the hanging tip.
      const fan = Math.sqrt(3 * u) * (1.5 * (1 - u)) ** .75
      const span = (f.turns ? .15 : f.young ? .30 : .54) * fan
      const width = (f.turns ? .036 : f.young ? .046 : .066) * Math.sqrt(fan)
      const light = .5 + .52 * t
      for (const side of [-1, 1]) {
        const base = vertex(foot, light * .85, f.young)
        const reach = span * (1 + .065 * side * Math.sin(i * 2.4 + f.angle))
        function edge(s: number, v: number) {
          const q = p.clone().addScaledVector(across, side * reach * s)
          q.addScaledVector(along, reach * (.25 + .26 * t + .05 * s) * s + width * v)
          q.addScaledVector(up, reach * s * (.02 - .13 * s + (level === 'far' ? .02 * (1 - s) : 0)))
          return vertex(q, light * (.93 + .12 * s + .03 * Math.abs(v)), f.young)
        }
        function face(a: number, b: number, c: number) {
          if (side > 0) indices.push(a, b, c)
          else indices.push(c, b, a)
        }
        const tip = edge(1, 0)
        if (level === 'far') {
          const back = edge(.46, -1.18), front = edge(.46, 1.18)
          face(base, back, front)
          face(back, tip, front)
          continue
        }
        if (level === 'middle') {
          const a = edge(.36, -.99), b = edge(.54, -.99)
          const c = edge(.54, .99), d = edge(.36, .99)
          face(base, a, d)
          face(a, b, d)
          face(d, b, c)
          face(b, tip, c)
          continue
        }
        const a = edge(.21, -.60), b = edge(.43, -1), c = edge(.69, -.74)
        const d = edge(.69, .72), e = edge(.45, 1), g = edge(.21, .6)
        face(base, a, g)
        face(a, b, g)
        face(g, b, e)
        face(b, c, e)
        face(e, c, d)
        // Six triangles in the heart, seven on the exposed leaves.
        if (i < 2 || f.turns) face(c, tip, d)
        else {
          const h = edge(.88, -.36)
          face(c, h, d)
          face(d, h, tip)
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.name = 'archipelago-fern-' + level
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}
