import { Group, Object3D } from 'three/webgpu'
import { PodPart, type P2, type P3 } from './podGeometry'
import { buildPodHardware } from './podHardware'

const tau = 2 * Math.PI
const halfWidth = 0.19, thickness = 0.03, sprocketRadius = 0.15, teeth = 10

/** Convex tangents around the drive, idlers and four bogies define the unloaded belt. */
function beltStations() {
  const bogieHeight = -0.459 + thickness + 0.075
  const circles = [[0, 0, sprocketRadius], [0.603, -0.245, 0.125], [-0.499, -0.3, 0.115]]
  for (const pivot of [-0.18, 0.24])
    for (const side of [-1, 1]) circles.push([pivot + side * 0.12, bogieHeight, 0.075])
  const samples = circles.flatMap(([y, z, radius]) =>
    Array.from({ length: 96 }, (_, i): P2 => [y + radius * Math.cos(tau * i / 96), z + radius * Math.sin(tau * i / 96)]))
  samples.sort(([ay, az], [by, bz]) => ay - by || az - bz)

  function half(points: P2[]) {
    const side: P2[] = []
    for (const p of points) {
      while (side.length >= 2) {
        const a = side[side.length - 2], b = side[side.length - 1]
        if ((b[0] - a[0]) * (p[1] - a[1]) > (b[1] - a[1]) * (p[0] - a[0])) break
        side.pop()
      }
      side.push(p)
    }
    side.pop()
    return side
  }
  const hull = half(samples).concat(half(samples.reverse()))
  const nose = hull.reduce((best, p, i) => p[0] > hull[best][0] ? i : best, 0)
  const loop = [hull[0]]
  let turned = 0
  for (let i = 1; i < hull.length; i++) {
    const a = hull[i - 1], b = hull[i], c = hull[(i + 1) % hull.length]
    const dy = b[0] - a[0], dz = b[1] - a[1], ey = c[0] - b[0], ez = c[1] - b[1]
    turned += Math.abs(Math.atan2(dy * ez - dz * ey, dy * ey + dz * ez))
    const last = loop[loop.length - 1]
    if (i === nose || turned >= 11 * Math.PI / 180 || Math.hypot(b[0] - last[0], b[1] - last[1]) >= 0.45) {
      loop.push(b)
      turned = 0
    }
  }
  return loop
}

function buildBelt() {
  const part = new PodPart('Track_Belt', 'CyberTrack', 40)
  const loop = beltStations(), length = loop.length, run = [0]
  const points: P3[] = [], faces: number[][] = [], uv: P2[][] = []
  // Across the rolled shoulders U goes from 0 to 1. V measures metres around the loop.
  const section = [[-1, 0, 0], [-1, 0, 0.62], [-0.95, 0.025, 1], [0.95, 0.975, 1], [1, 1, 0.62], [1, 1, 0]]
  for (let i = 0; i < length; i++) {
    const [y, z] = loop[i], a = loop[(i + length - 1) % length], b = loop[(i + 1) % length]
    const dy = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dy, dz)
    run.push(run[i] + Math.hypot(b[0] - y, b[1] - z))
    for (const [x, , t] of section) points.push([x * halfWidth, y + dz / len * thickness * t, z - dy / len * thickness * t])
  }
  const width = section.length
  for (let i = 0; i < length; i++) {
    const next = (i + 1) % length
    for (let k = 0; k < width; k++) {
      const j = (k + 1) % width, u0 = section[k][1], u1 = section[j][1]
      faces.push([i * width + k, next * width + k, next * width + j, i * width + j])
      uv.push([[u0, run[i]], [u0, run[i + 1]], [u1, run[i + 1]], [u1, run[i]]])
    }
  }
  part.solid(points, faces, undefined, uv)

  const perimeter = run[length], horns = Math.round(perimeter / (tau * sprocketRadius / teeth))
  const wedge = [[0, 1, 2, 3], [0, 4, 5, 1], [2, 5, 4, 3], [1, 5, 2], [3, 4, 0]]
  let station = 0, phase = 0, nearest = Infinity
  for (let i = 0; i < horns; i++) {
    const distance = (i + 0.5) * perimeter / horns
    while (run[station + 1] <= distance) station++
    const a = loop[station], b = loop[(station + 1) % length], span = run[station + 1] - run[station]
    const dy = (b[0] - a[0]) / span, dz = (b[1] - a[1]) / span
    const y = a[0] + (distance - run[station]) * dy, z = a[1] + (distance - run[station]) * dz
    const foot = (x: number, along: number, rise: number): P3 => [x, y + dy * along - dz * rise, z + dz * along + dy * rise]
    const feet = [foot(-0.016, -0.024, -0.004), foot(0.016, -0.024, -0.004),
      foot(0.016, 0.024, -0.004), foot(-0.016, 0.024, -0.004), foot(-0.007, 0, 0.034), foot(0.007, 0, 0.034)]
    part.solid(feet, wedge, undefined, wedge.map(face => face.map(() => [0.5, distance])))
    const angle = Math.atan2(z, y), separation = Math.abs(angle - Math.PI / 2)
    if (separation < nearest) { nearest = separation; phase = angle }
  }
  return { belt: part.build(), phase }
}

const sources = new Map<'full' | 'compact', Group>()
let beltSource: ReturnType<typeof buildBelt> | undefined

/** The source stays in wheel coordinates for both trucks. The mount owns each moving corner. */
export function stockTrackPod(detail: 'full' | 'compact' = 'full'): Group {
  let source = sources.get(detail)
  if (!source) {
    const { belt, phase } = beltSource ??= buildBelt()
    // The variants share exactly the same belt attributes and UV seam.
    const [carrier, metal, wheel, struts] = buildPodHardware(phase, detail === 'compact')
    const sprocket = new Object3D()
    sprocket.name = 'Track_Sprocket'
    sprocket.add(wheel)
    const root = new Object3D()
    root.name = 'WheelRoot'
    root.add(belt.clone(), carrier, metal, sprocket, struts)
    source = new Group().add(root)
    source.name = 'Scene'
    source.userData.compactTrackHardware = detail === 'compact'
    sources.set(detail, source)
  }
  return source
}
