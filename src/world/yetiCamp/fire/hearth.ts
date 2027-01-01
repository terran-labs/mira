import * as THREE from 'three/webgpu'
import { drain, type SliceStep } from '../../../core/sliced'
import { weatheredGranite, type GraniteForm } from '../../terrain/graniteBoulders/weathered'
import { perlin, rng, smoothstep } from '../../terrain/noise'

export type Ground = (x: number, z: number) => number
export type Detail = 0 | 1 | 2
const turn = Math.PI * 2

export function hearth(...args: Parameters<typeof hearthShapeSteps>): THREE.BufferGeometry {
  return drain(hearthShapeSteps(...args))
}

/** One solid draw. A separate stream for each craft keeps the same arrangement across LODs. In pieces, for a fire lit in play (#1477). */
export function* hearthShapeSteps(seed: number, ground: Ground, detail: Detail, mobile: boolean): Generator<SliceStep, THREE.BufferGeometry> {
  const templates = new Map<number, THREE.BufferGeometry>()
  try {
    return yield* buildHearth(seed, ground, detail, mobile, templates)
  } finally {
    for (const template of templates.values()) template.dispose()
  }
}

function* buildHearth(seed: number, ground: Ground, detail: Detail, mobile: boolean, templates: Map<number, THREE.BufferGeometry>) {
  const positions: number[] = [], colors: number[] = [], heat: number[] = [], indices: number[] = []
  const p = new THREE.Vector3(), color = new THREE.Color()
  const close = detail === 2, fine = close && !mobile
  const vertex = (x: number, y: number, z: number, glow: number, phase: number) => {
    positions.push(x, y, z)
    colors.push(color.r, color.g, color.b)
    heat.push(glow, phase)
  }
  function stone(form: GraniteForm, x: number, z: number, across: number, high: number, deep: number,
    yaw: number, shade: number, coal = false) {
    const key = form + (coal ? 10 : 0)
    let g = templates.get(key)
    if (!g) {
      g = weatheredGranite(form, coal ? (fine ? 1 : 0) : (fine ? 3 : close ? 1 : 0), coal)
      templates.set(key, g)
    }
    const a = g.getAttribute('position'), joint = g.getAttribute('aStoneJoint')
    const offset = positions.length / 3, s = Math.sin(yaw), c = Math.cos(yaw)
    const y = ground(x, z) + high * (coal ? .62 : .39)
    for (let i = 0; i < a.count; i++) {
      p.fromBufferAttribute(a, i)
      const px = x + c * across * p.x - s * deep * p.z, pz = z + s * across * p.x + c * deep * p.z
      const py = y + p.y * high
      const grain = perlin(px * 15 + py * 5, pz * 15 - py * 9, seed)
      const rim = joint.getZ(i), shelter = joint.getW(i)
      if (coal) {
        color.setHex(0x161512).multiplyScalar(.65 + .55 * rim + grain * .4)
        vertex(px, py, pz, shade * smoothstep(-.46, .37, grain + .24 - rim * .33), x * 16 + z * 8)
      } else {
        // Soot in the lee, worn silver shoulders and sheltered dark splits.
        const outer = smoothstep(.76, 1.17, Math.hypot(px, pz))
        const frost = smoothstep(.16, .82, p.y + grain * .42) * outer
        color.setHex(0x697585).multiplyScalar(shade * (.7 + .23 * rim + grain * .3)
          * (.4 + shelter * .6) * (.28 + outer * .72) * smoothstep(-.66, .38, p.y))
        color.lerp(ice, frost * .55)
        vertex(px, py, pz, 0, 0)
      }
    }
    for (const index of g.index!.array) indices.push(offset + index)
  }

  const ice = new THREE.Color(0xbed5df)
  const ring = rng(seed ^ 0x39a)
  // Sweep unequal arcs, with heavier windbreak stones opposite the approach.
  const spans = Array.from({ length: 12 }, () => .77 + ring() * .47)
  const scale = turn / spans.reduce((sum, span) => sum + span)
  let angle = ring() * .36, laid = 0
  for (const span of spans) {
    if (laid++ % 4 === 3) yield
    const arc = span * scale, mid = angle + arc * .5, r = .95 + .09 * ring()
    const x = Math.cos(mid) * r, z = Math.sin(mid) * r
    stone(Math.floor(ring() * 6) as GraniteForm, x, z, Math.min(.34, arc * .56),
      .145 + .105 * ring() + Math.max(0, -z) * .105, .19 + .082 * ring(),
      mid + Math.PI * .5 + (ring() - .5) * .45, .76 + ring() * .52)
    angle += arc
    yield
  }

  // The char bed is a low mound with an irregular lip buried in the snow.
  const sides = fine ? 32 : 16
  const layer = (start: number, count: number, inward = false) => {
    for (let i = 0; i < count; i++) {
      const a = start + i, b = start + (i + (inward ? count - 1 : 1)) % count
      indices.push(a, b, a + count, b, b + count, a + count)
    }
  }
  const center = positions.length / 3
  color.setHex(0x12110f)
  vertex(0, ground(0, 0) + .108, 0, .74, 0)
  for (let row = 1; row <= 4; row++) {
    const start = positions.length / 3
    for (let i = 0; i < sides; i++) {
      const a = turn * i / sides, r = row * (.219 + .009 * Math.sin(7 * a))
      const x = Math.cos(a) * r, z = Math.sin(a) * r, grit = perlin(x * 10, z * 10, seed)
      const y = ground(x, z) + .11 - r * r * .17 + .04 * grit
      vertex(x, y, z, Math.max(0, .55 + grit) * (1 - smoothstep(.38, .76, r)), i)
      if (row === 1) indices.push(center, start + (i + 1) % sides, start + i)
    }
    if (row > 1) layer(start - sides, sides)
  }
  const bed = rng(seed ^ 0x506)
  for (let i = 0; i < (close ? 30 : detail ? 16 : 0); i++) {
    const a = i * 2.4, r = .13 + bed() * .52, size = .079 + bed() * .079
    stone(i % 4 as GraniteForm, Math.cos(a) * r, Math.sin(a) * r, size, size * .8, size * .76,
      a, .42 + bed() * .83, true)
    if (i % 8 === 7) yield
  }
  yield

  // Two half-burnt billets laid across two more. Warp the cross sections along
  // the grain and leave bright fissures in the bark and recessed, broken ends.
  const wood = rng(seed ^ 0x331), yaw = wood() * .62 - .31
  for (let k = 0; k < 4; k++) {
    const top = k >= 2, side = (k % 2 ? 1 : -1) * (.17 + wood() * .075)
    const a = yaw + (top ? 1.39 : 0) + (wood() - .5) * .29, c = Math.cos(a), s = Math.sin(a)
    const radius = .086 + wood() * .027, half = .56 + wood() * .125
    const count = fine ? 16 : close ? 10 : 7, steps = fine ? 9 : close ? 6 : 3
    const first = positions.length / 3
    for (let j = 0; j <= steps + 2; j++) {
      const end = j === 0 || j === steps + 2
      const along = Math.min(1, Math.max(0, (j - 1) / steps)) * 2 - 1
      const start = positions.length / 3
      for (let i = 0; i < count; i++) {
        const phi = i * turn / count + along * .16
        const split = Math.max(0, Math.sin(phi * 5 + k + along * .6))
        const length = along * (half + .032 * Math.cos(phi * 3.0) - (end ? .027 : 0))
        const width = radius * (end ? .67 : 1.04 - split * .15 + .06 * Math.sin(phi * 3 + k))
        const across = side + width * Math.cos(phi)
        const x = c * length - s * across, z = s * length + c * across
        const y = ground(x, z) + (top ? .34 : .165) + width * Math.sin(phi) + .018 * Math.cos(4 * along + k)
        const hot = (end ? .15 : .63 - .45 * Math.abs(along)) * split ** 3
        color.setHex(end ? 0x27211b : 0x191815).multiplyScalar(.9 + .32 * Math.cos(5 * along + k) - split * .44)
        vertex(x, y, z, hot, k * 7 + along * 2)
      }
      if (j > 0) layer(start - count, count, true)
    }
    const last = first + (steps + 2) * count
    for (let i = 1; i < count - 1; i++) {
      indices.push(first, first + i, first + i + 1, last, last + i + 1, last + i)
    }
  }
  yield
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.setAttribute('coal', new THREE.Float32BufferAttribute(heat, 2))
  geometry.setIndex(indices)
  yield
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return geometry
}
