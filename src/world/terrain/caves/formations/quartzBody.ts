import { Vector3 } from 'three/webgpu'
import { rng } from '../../noise'
import { FindBuilder } from '../findGeometry'

/** The two lips run in opposite directions, meeting at each end. Work in
 * metres in the local wall frame, positive Z towards the passage. */
export function quartzBody(seed: number, fine: boolean, lip: Vector3[], surface: (x: number, y: number) => number) {
  const b = new FindBuilder(), steps = lip.length / 2
  const low = (i: number) => lip[i], high = (i: number) => lip[(lip.length - i) % lip.length]
  const normal = new Vector3(), edge = new Vector3()
  function face(a: Vector3, d: Vector3, e: Vector3, ka: number, kd: number, ke: number, wet: number) {
    normal.subVectors(d, a).cross(edge.subVectors(e, a)).normalize()
    // The finds material reflects the cave minimum at night. Concentrate
    // the cold colour at the roots, leaving clear facets to catch the lamps.
    const vertex = (p: Vector3, k: number) => b.vertex(p, normal,
      { r: 0.29 * k, g: 0.68 * k, b: k }, [0.86, k, wet, 0])
    b.idx.push(vertex(a, ka), vertex(d, kd), vertex(e, ke))
  }

  // A broken, shallow bed of blue-white grains closes the fracture.
  const grains = rng(seed ^ 0x824)
  const bed = low(0).clone()
  for (let i = 1; i <= steps; i++) {
    const next = low(i).clone().lerp(high(i), 0.38 + 0.24 * grains())
    if (i < steps) next.z -= 0.08 + 0.09 * grains()
    const k = 0.65 + 0.32 * grains()
    if (i > 1) {
      face(low(i - 1), low(i), bed, 0.23, 0.39, k, 0.55)
      face(high(i), high(i - 1), bed, 0.34, 0.26, k, 0.52)
    }
    if (i < steps) {
      face(bed, low(i), next, k, 0.39, 0.76, 0.62)
      face(bed, next, high(i), k, 0.76, 0.34, 0.64)
    }
    bed.copy(next)
  }

  const rand = rng(seed)
  function grow(t: number, top: boolean, length: number, broken = false) {
    const i = Math.floor(t * steps), f = t * steps - i
    const a = low(i).clone().lerp(low(i + 1), f), d = high(i).clone().lerp(high(i + 1), f)
    const root = a.clone().lerp(d, top ? 0.9 : 0.1)
    root.z -= 0.035
    const axis = new Vector3((rand() - 0.5) * 1.1, (top ? -1 : 1) * (0.45 + rand() * 0.5), 1).normalize()
    const side = axis.clone().cross(new Vector3(0, 1, 0)).normalize()
    const up = axis.clone().cross(side)
    const spin = rand() * Math.PI, radius = length * (length > 0.5 ? 0.2 : 0.32)
    const large = length > 0.5
    const reach = broken ? 0.46 : 0.76
    const ring = Array.from({ length: 6 }, (_, j) => {
      const angle = spin + j * Math.PI / 3 + 0.15 * rand()
      return side.clone().multiplyScalar(Math.cos(angle)).addScaledVector(up, Math.sin(angle))
        .multiplyScalar(radius * (0.79 + 0.31 * rand()))
    })
    const shoulder = ring.map(p => root.clone().addScaledVector(p, 0.88).addScaledVector(axis, length * (reach + 0.1 * rand())))
    const tip = root.clone().addScaledVector(axis, length * (broken ? 0.49 : 1)).addScaledVector(side, radius * 0.16)
    // The wall curves back on itself. Measure relief from the uncut rock
    // at the tip, and carry the shoulder with it so the prism stays tapered.
    if (large) {
      const delta = surface(tip.x, tip.y) + 0.36 + (length - 0.77) * 1.6 - tip.z
      tip.z += delta
      for (const p of shoulder) p.z += delta * reach
    }
    const base = ring.map(p => root.clone().add(p))
    for (let j = 0; j < 6; j++) {
      const l = (j + 1) % 6
      const k = 0.72 + 0.39 * rand()
      const wet = large ? 0.96 : 0.8
      face(base[j], base[l], shoulder[l], k, k, k * 0.53, wet)
      face(base[j], shoulder[l], shoulder[j], k, k * 0.53, k * 0.53, wet)
      face(shoulder[j], shoulder[l], tip, 0.56 * k, 0.56 * k, 0.27 * k, broken ? 0.43 : wet)
    }
  }
  grow(0.32, false, 0.83)
  grow(0.54, true, 0.77)
  grow(0.71, false, 0.88)
  for (let j = 0; j < 12; j++) grow(0.12 + 0.068 * j, j % 2 === 0, 0.25 + rand() * 0.12, j % 5 === 2)
  const count = fine ? 130 : 44
  for (let i = 0; i < count; i++) grow(0.04 + 0.92 * (i + rand()) / count, i % 2 === 1, 0.08 + rand() * 0.065)
  return b.data()
}
