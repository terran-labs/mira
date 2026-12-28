import { Vector3 } from 'three/webgpu'
import { rng } from '../../noise'
import { FindBuilder } from '../findGeometry'

// X along the joint, Y up, Z towards the driver. One cavity backs both
// openings. At the narrowest part the stone between them is still solid.
export function quartzBody(seed: number, fine: boolean, windows: Vector3[][]) {
  const rand = rng(seed), b = new FindBuilder()
  const v = (x: number, y: number, z: number) => new Vector3(x, y, z)
  const tint = (p: Vector3, k: number, wet: number, blue: number) => {
    const r = k * (1 - blue * 0.54), g = k * (0.93 - blue * 0.11)
    return b.vertex(p, normal, { r, g, b: k * (0.83 + blue * 0.35) }, [blue, k, wet, 0])
  }
  const normal = new Vector3(), u = new Vector3()
  function triangle(a: Vector3, d: Vector3, e: Vector3, ka: number, kd: number, ke: number, quartz = false) {
    normal.subVectors(d, a).cross(u.subVectors(e, a)).normalize()
    const wet = quartz ? 0.88 : 0.14
    const hue = quartz ? 0.86 : 0.43
    b.idx.push(tint(a, ka, wet, hue), tint(d, kd, wet, hue), tint(e, ke, wet, hue))
  }
  function quad(a: Vector3, d: Vector3, e: Vector3, f: Vector3, k: number, l: number, quartz = false) {
    triangle(a, d, e, k, k, l, quartz)
    triangle(a, e, f, k, l, l, quartz)
  }

  // The fracture lips reflect the pale root. A shallow return on the back
  // of the bridge allows a driver to see the same band through either side.
  for (const lip of windows) {
    const rings = [lip]
    for (const depth of [0.12, 0.34, 0.53]) {
      rings.push(lip.map(p => {
        const spread = depth > 0.3 ? 1.12 : 0.97
        const cx = lip === windows[0] ? -0.48 : 0.94
        return v(cx + (p.x - cx) * spread, p.y * spread, p.z - depth * (0.92 + 0.16 * rand()))
      }))
    }
    for (let r = 1; r < rings.length; r++) {
      const a = rings[r - 1], d = rings[r]
      for (let i = 0; i < a.length; i++) {
        const j = (i + 1) % a.length
        const light = (0.7 + rand() * 0.45) * (0.68 - 0.12 * a[i].x)
        quad(a[i], a[j], d[j], d[i], [0, 0.072, 0.16, 0.025][r] * light, [0, 0.16, 0.065, 0.017][r] * light)
      }
    }
  }
  // The walls of the geode meet behind the prism. Its foot grows out of
  // the rough left bank, while a deep recess frames the termination.
  let last: Vector3[] = []
  const count = fine ? 34 : 20
  for (let j = 0; j <= 4; j++) {
    const row: Vector3[] = []
    for (let i = 0; i < count; i++) {
      const a = 2 * Math.PI * i / count, r = [1, 1, 0.94, 0.82, 0.36][j] * (0.96 + rand() * 0.09)
      const x = Math.cos(a) * 3.38 * r + 0.13
      row.push(v(x, Math.sin(a) * 1.92 * r + 0.28 * x, -[0.22, 1.36, 2.31, 2.97, 3.45][j] - rand() * 0.15))
    }
    for (let i = 0; i < count; i++) {
      const k = (i + 1) % count, light = (0.019 + rand() * 0.024) * (1 - row[i].x * 0.19)
      if (j) quad(last[i], last[k], row[k], row[i], light, light * 0.74)
      if (j === 4) triangle(row[i], row[k], v(0, 0, -3.56), light, light, 0.014)
    }
    last = row
  }
  function prism(root: Vector3, end: Vector3, radius: number, main: boolean) {
    const axis = end.clone().sub(root).normalize()
    const across = axis.clone().cross(v(0, 0, -1)).normalize()
    const out = axis.clone().cross(across)
    const spin = main ? 0.12 : rand(), phase = rand()
    const faces = Array.from({ length: 6 }, (_, i) => {
      const a = i * Math.PI / 3 + spin + (rand() - 0.5) * 0.22
      return across.clone().multiplyScalar(Math.cos(a)).addScaledVector(out, Math.sin(a)).multiplyScalar(radius * (0.89 + 0.19 * rand()))
    })
    // Narrow pairs of rings carry the growth lines across all six faces.
    // One side steps in at the last interruption. Keep its ledge on Medium.
    const levels = main ? [0, 0.31, 0.52, 0.531, 0.556, 0.702, 0.714, 0.72, 0.86] : [0, 0.74]
    if (main && fine) {
      for (const t of [0.36, 0.403, 0.481, 0.58, 0.643, 0.672, 0.765, 0.809, 0.835]) levels.push(t, t + 0.003, t + 0.008)
      levels.sort((a, d) => a - d)
    }
    const rings = levels.map(t => faces.map((offset, i) => {
      const ledge = main && (i === 1 || i === 2) && t >= 0.714
      const shoulder = main && t === 0.86 ? [0.03, -0.064, -0.071, 0.01, 0.028, -0.02][i] : 0
      return root.clone().lerp(end, t + shoulder).addScaledVector(offset, 1 - t * 0.13 - (ledge ? 0.16 : 0))
    }))
    for (let i = 0; i < 6; i++) {
      const j = (i + 1) % 6, strength = (0.75 + 0.33 * rand()) * (main ? 1 : 0.83)
      function milky(t: number) {
        const band = t === 0.531 ? 0.35 : t === 0.556 ? 1.35 : 1
        return strength * band * (0.89 - 0.47 * t + 0.067 * Math.sin(t * 37 + phase + i))
      }
      for (let k = 1; k < rings.length; k++) {
        const a = rings[k - 1], d = rings[k], t = levels[k]
        const line = t - levels[k - 1] < 0.004 ? 0.53 : 1
        quad(a[i], a[j], d[j], d[i], milky(levels[k - 1]) * line, milky(t) * line, true)
      }
      const shoulder = rings[rings.length - 1]
      triangle(shoulder[i], shoulder[j], end, milky(0.87), milky(0.87), 0.24 * strength, true)
    }
  }
  prism(v(-2.79, -0.77, -2.08), v(1.48, 0.57, -2.26), 0.66, true)
  if (fine) {
    prism(v(-2.67, -0.94, -2.25), v(-0.49, 0.43, -1.72), 0.26, false)
    prism(v(-2.54, -0.94, -1.93), v(-0.96, -0.73, -1.28), 0.23, false)
    for (let i = 0; i < 17; i++) {
      const y = rand() * 1.62 - 1.48, z = -1.34 - rand() * 1.03
      prism(v(-2.87, y, z), v(-2.4 + rand() * 0.72, y + rand() * 0.58, z + 0.4 * rand()), 0.13 + rand() * 0.1, false)
    }
  }
  return b.data()
}
