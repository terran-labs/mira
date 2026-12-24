import * as THREE from 'three/webgpu'
import { rng } from './noise'

export const FERN_LEVELS = ['near', 'middle', 'far'] as const
export type FernLevel = typeof FERN_LEVELS[number]

/** Three young fronds stand between the long ones that have rolled over under their own weight. */
function crown() {
  const random = rng(572)
  return [false, true, false, false, true, false, true, false].map((young, i) => ({
    young,
    angle: (i + (random() - .5) * .32) * Math.PI / 4,
    sweep: (random() - .5) * .46,
    reach: young ? .85 + random() * .37 : 1.89 + random() * .34,
    height: young ? 1.4 + random() * .16 : 1.03 + random() * .3,
    arc: young ? 1.32 + random() * .32 : 2.49 + random() * .32,
    roll: (random() - .5) * .78,
  }))
}
const fronds = crown()
const pairs = 11
const stemSteps = { near: 11, middle: 8, far: 6 }

/** All levels share the spine and leaflet measurements. The bend is in the blade's own
 * plane, so a pair on the rising stem turns over with it on the way back down. */
export function buildFernGeometry(detail: FernLevel | boolean): THREE.BufferGeometry {
  const level = typeof detail === 'boolean' ? (detail ? 'near' : 'far') : detail
  const positions: number[] = [], colors: number[] = [], indices: number[] = []
  function vertex(p: THREE.Vector3, light: number, young: boolean) {
    positions.push(p.x, p.y, p.z)
    // Reflect a little more yellow light through the younger blades. No emissive term.
    colors.push(light * (young ? 1.19 : .93), light * (young ? 1.08 : 1), light * (young ? .94 : 1.04))
    return positions.length / 3 - 1
  }
  const steps = stemSteps[level]
  for (const f of fronds) {
    function spine(t: number) {
      const a = f.angle + f.sweep * t
      const r = f.reach * t * (.72 + .28 * t)
      return new THREE.Vector3(Math.cos(a) * r, f.height * Math.sin(t * f.arc), Math.sin(a) * r)
    }
    function frame(t: number) {
      const along = spine(t + .001).sub(spine(t - .001)).normalize()
      const across = new THREE.Vector3(-along.z, 0, along.x).normalize().applyAxisAngle(along, f.roll * t)
      return { along, across, up: new THREE.Vector3().crossVectors(across, along) }
    }
    const stem: THREE.Vector3[] = []
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, p = spine(t)
      stem.push(p)
      const halfWidth = frame(t).across.multiplyScalar(.046 * (1 - .9 * t))
      const j = vertex(p.clone().sub(halfWidth), .49 + .38 * t, f.young)
      vertex(p.clone().add(halfWidth), .49 + .38 * t, f.young)
      if (i) indices.push(j - 2, j - 1, j, j - 1, j + 1, j)
    }

    for (let i = 0; i < pairs; i++) {
      const t = .13 + .084 * i, { along, across, up } = frame(t)
      // Attach the foot to the drawn stem even where its coarser chord cuts under the arch.
      const k = Math.floor(t * steps)
      const foot = stem[k].clone().lerp(stem[k + 1], t * steps - k)
      const p = spine(t)
      const fan = Math.sin(Math.PI * (i + 1.5) / (pairs + 1.9)) ** .68
      const span = (f.young ? .31 : .505) * fan
      const width = (f.young ? .056 : .102) * fan
      const light = .69 + t * .26
      for (const side of [-1, 1]) {
        const base = vertex(foot, light * .78, f.young)
        const reach = span * (1 + .055 * side * Math.sin(i * 2.4 + f.angle))
        // u runs up the vein, v across it. The narrow root swells, folds and tapers to a hanging tip.
        function blade(u: number, v: number, ridge = 0) {
          const q = p.clone().addScaledVector(across, side * reach * u)
          q.addScaledVector(along, reach * (.27 + t * .34) * u + width * v)
          q.addScaledVector(up, reach * (u * (.31 - .45 * u) + ridge))
          return vertex(q, light * (.89 + .15 * u + .07 * Math.abs(v) + ridge), f.young)
        }
        function face(a: number, b: number, c: number) {
          if (side > 0) indices.push(a, b, c)
          else indices.push(c, b, a)
        }
        const tip = blade(1, 0)
        if (level === 'far') {
          const back = blade(.45, -1.24, .018), front = blade(.45, 1.24, .018)
          face(base, back, front)
          face(back, tip, front)
          continue
        }
        const midrib = blade(.45, 0, .058)
        const edge = level === 'near'
          ? [base, blade(.21, -.64), blade(.46, -1), blade(.74, -.69), tip, blade(.66, .89), blade(.3, .85)]
          : [base, blade(.45, -1.22), tip, blade(.45, 1.22)]
        for (let j = 0; j < edge.length; j++) face(midrib, edge[j], edge[(j + 1) % edge.length])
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
