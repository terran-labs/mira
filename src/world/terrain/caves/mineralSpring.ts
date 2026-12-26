import * as THREE from 'three/webgpu'
import { abs, attribute, float, mix, normalView, positionViewDirection, pow, sin, smoothstep, time, vec3 } from 'three/tsl'
import { applyCurve } from '../../curve'
import { rng } from '../noise'
import type { CavernPlacement } from './cavernShape'
import type { CavernVolume } from './cavernVolume'

// One transparent surface for the basin, falling ribbons and fine spray.
// Coordinates stay local to the cave so ripples survive world wrapping.
export function mineralSpring(c: CavernPlacement, volume: CavernVolume) {
  const p = c.mineralPool!
  const x = p.x - c.centreX, z = p.z - c.centreZ
  const fx = p.fallX - c.centreX, fz = p.fallZ - c.centreZ
  const rand = rng(c.seed ^ 1383)
  const xyz: number[] = [], flow: number[] = [], index: number[] = []
  function vertex(px: number, y: number, pz: number, mode: number, alpha: number) {
    xyz.push(px, y, pz)
    flow.push(px - fx, pz - fz, mode, alpha)
    return xyz.length / 3 - 1
  }
  vertex(x, p.surface, z, 0, 1)
  const sides = 56
  for (let i = 0; i < sides; ++i) {
    const a = i * 2 * Math.PI / sides
    vertex(x + p.radius * Math.cos(a), p.surface, z + p.radius * Math.sin(a), 0, 1)
    index.push(0, 1 + (i + 1) % sides, 1 + i)
  }

  // Anchor in the actual underside. Never start the curtain in thin air.
  const rock = volume.rock
  let top = Infinity
  for (let i = 0; i < rock.positions.length; i += 3) {
    const y = rock.positions[i + 1]
    if (rock.normals[i + 1] > -0.35 || y < p.surface + 3) continue
    if ((rock.positions[i] - fx) ** 2 + (rock.positions[i + 2] - fz) ** 2 < 4) top = Math.min(top, y)
  }
  if (Number.isFinite(top)) {
    for (let i = 0; i < 42; i++) {
      const lateral = (rand() - 0.5) * 3.3
      const depth = (rand() - 0.5) * 0.65
      const width = i < 13 ? 0.06 + rand() * 0.17 : 0.008 + rand() * 0.017
      const a = rand() * Math.PI
      for (let row = 0; row <= 9; row++) {
        const f = row / 9
        const y = p.surface + (1 - f) * (top + 3 - p.surface)
        const cx = fx + c.dirX * lateral - c.dirZ * depth + 0.09 * Math.sin(f * 4 + a)
        const cz = fz + c.dirZ * lateral + c.dirX * depth + 0.1 * Math.cos(f * 5 + a)
        for (const sign of [-1, 1]) {
          const w = width * sign * (0.75 + f * f * 0.6)
          vertex(cx + w * Math.cos(a), y, cz + w * Math.sin(a), 1 + y - p.surface, 0.6)
        }
        const k = xyz.length / 3 - 2
        if (row) index.push(k - 2, k - 1, k, k, k - 1, k + 1)
      }
    }
    for (let i = 0; i < 90; ++i) {
      const a = rand() * Math.PI * 2, r = rand() * 1.9
      const cx = fx + Math.sin(a) * r, cz = fz + Math.cos(a) * r
      const w = 0.07 + rand() * 0.35
      const k = vertex(cx - w, p.surface, cz, 1, 0.35)
      vertex(cx + w, p.surface, cz, 1, 0.26)
      vertex(cx, p.surface + rand() * 0.9, cz + w, 1, 0)
      index.push(k, k + 1, k + 2)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3))
  geo.setAttribute('springFlow', new THREE.Float32BufferAttribute(flow, 4))
  geo.setIndex(index)
  geo.computeVertexNormals()
  const mat = new THREE.MeshStandardNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide })
  mat.name = 'cavern-spring'
  mat.forceSinglePass = true
  const f = attribute('springFlow', 'vec4')
  const radius = f.xy.length()
  const fall = f.z.clamp(0, 1)
  const ripples = sin(radius.mul(18).sub(time.mul(5)).add(sin(f.x.mul(3).add(f.y.mul(2)))))
  const spray = float(1).sub(smoothstep(0.1, 2.1, radius)).mul(ripples.mul(0.22).add(0.5))
  const streak = sin(f.x.mul(47).add(f.y.mul(31)).add(f.z.mul(3)).add(time.mul(17)))
  const foam = mix(spray, streak.mul(0.24).add(0.76), fall)
  const facing = abs(normalView.dot(positionViewDirection)).clamp(0, 1)
  const fresnel = pow(float(1).sub(facing), 4)
  mat.colorNode = mix(vec3(0.012, 0.058, 0.063), vec3(0.57, 0.74, 0.76), foam)
  mat.roughnessNode = foam.mul(0.28).add(ripples.mul(0.035)).add(0.11)
  mat.opacityNode = mix(fresnel.mul(0.36).add(0.48).add(spray), foam.mul(0.52), fall).mul(f.w)
  applyCurve(mat)
  const mesh = new THREE.Mesh(geo, mat)
  mesh.name = 'cavern-spring'
  mesh.visible = false
  return mesh
}
