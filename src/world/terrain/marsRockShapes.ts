/** Wind erosion on basalt float rocks. Local +X follows the abrasive flow.
 * The placement seed already supplies the rock's orientation and proportions. */
import * as THREE from 'three/webgpu'
import { MARS_ROCK_SKIRT_DEPTH } from './marsRockLayout'

const hollow = (x: number, z: number) => Math.exp(-x * x - z * z)

// Loft a narrow crest above a broad bed. Just one sector is undercut, on
// the windward side where the saltating sand can attack the lower wall.
const LENGTH = [0.65, 0.94, 1, 0.93, 0.83, 0.73, 0.60, 0.40]
const WIDTH = [0.65, 0.95, 1, 0.91, 0.66, 0.39, 0.24, 0.105]
const RISE = [-0.29, 0.08, 0.25, 0.33, 0.41, 0.52, 0.70, 0.83]

function ventifact(row: number, a: number, look: number, phase: number) {
  const u = Math.cos(a), v = Math.sin(a)
  const height = RISE[row]
  const pocket = hollow((u + 0.83) / 0.44, (v - 0.28) / 0.76)
  const lip = row === 2 ? -0.18 : row === 3 ? 0.07 : 0
  const scallop = 0.064 * Math.sin(3 * a + phase + 0.55 * height)
    + 0.035 * Math.cos(5 * a - 1.2 * height) + 0.025 * Math.sin(8 * a + phase)
  const r = 1 + scallop + lip * pocket
  const x = LENGTH[row] * u * r + (look === 3 ? 0.14 * height : 0) + 0.045 * height * Math.cos(phase)
  // One swept crest, a pair of ribs, or a raked blade with a blunt nose.
  const sweep = look === 1 ? 0.10 * Math.sin(3 * x) : look === 2 ? -0.11 * x : 0.48 * x - 0.12
  const width = WIDTH[row] ** (look === 2 ? 0.54 : look === 3 ? 1.19 : 1)
  const z = width * v * r * (1 - 0.16 * u) + sweep * (1 - 0.52 * width)
  const t = z - sweep
  const groove = Math.sin(14 * t + phase + 1.5 * x)
  const pit = hollow((x + 0.27) / 0.26, (t - 0.32) / 0.17)
    + hollow((x - 0.36) / 0.21, (t + 0.41) / 0.14)
  const ridge = look === 1 ? -0.30 * x - 0.08 * t
    : look === 2 ? -0.355 * hollow(t / 0.27, x / 0.69) + 0.09 * x
      : 0.40 * x - 0.10 * t
  const lift = Math.max(0, (height - 0.27) / 0.56)
  const crown = ridge + 0.068 * groove - 0.19 * pit + 0.05 * Math.sin(6 * x + phase)
  const y = height + (row >= 2 && row <= 4 ? 0.095 * pocket : 0) + lift * crown
    + (0.048 * Math.cos(4 * a + height + phase) + 0.025 * Math.sin(7 * a - phase)) * WIDTH[row]
  // Exposed ribs shed dust even when a wide instance flattens their normals.
  const scour = 0.49 + 0.15 * groove - 0.18 * x - 0.24 * pit + 0.21 * lift
  return [x, y, z, scour]
}

// Each choice describes a different parent rock. A single smooth elevation
// field runs through its rim and crown, so a broken bed continues around a corner.
function slabCrown(look: number, x: number, z: number, phase: number): number {
  const rake = z + 0.10 * Math.sin(3 * x + phase) + 0.09 * x
  const weather = 0.024 * Math.sin(6 * x + 3 * z + phase)
    + 0.018 * Math.sin(8 * z - 3 * x) + 0.012 * Math.cos(13 * rake + 5 * x)
  const cut = x + 0.37 * z + weather
  if (look === 1) return -0.35 * cut - 0.075 * Math.tanh(10 * (cut - 0.42)) + weather
  if (look === 2) {
    // Two scarps across the upper bed leave three ledges.
    const across = z - 0.27 * x + weather
    return -0.205 * Math.tanh(15 * (across - 0.25)) - 0.21 * Math.tanh(15 * (across + 0.38))
      + 0.065 * x + weather
  }
  // Conjugate joints cleave the upper sheet into angular lobes.
  const split = 0.68 * x - z + 0.05 + weather
  return 0.25 * x - 0.14 * Math.tanh(12 * split)
    - 0.32 * hollow(split / 0.18, (x + z) / 1.8) - 0.22 * hollow(cut / 0.16, z / 0.9) + weather
}

// Radii follow the section from the buried skirt over the lip to the crown.
// At distance retain the foot, waist, overhang, break and inner crown.
const SLAB = [0.61, 0.86, 0.92, 0.92, 0.92, 0.94, 0.86, 0.68, 0.47, 0.23]
const HEIGHT = [-0.30, 0.07, 0.32, 0.41, 0.49, 0.57, 0.68, 0.73, 0.76, 0.77]
const VENT_NEAR = [0, 1, 2, 3, 4, 5, 6, 7]
const VENT_FAR = [0, 2, 3, 6]
const NEAR = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
const FAR = [0, 2, 5, 6, 8]

export function buildWindRock(kind: 0 | 1, detail: 1 | 3, look: 1 | 2 | 3): THREE.BufferGeometry {
  const vent = kind === 1
  // Fixed seeds keep the wind direction and broken edges aligned across levels.
  const seed = (vent ? [10, 20, 23] : [8, 19, 3])[look - 1]
  const phase = seed * Math.PI * (3 - Math.sqrt(5))
  const drift = 0.06
  const count = (vent ? 10 : 8) * (detail === 3 ? 2 : 1)
  const rows = vent ? (detail === 3 ? VENT_NEAR : VENT_FAR) : (detail === 3 ? NEAR : FAR)
  const vertices: number[] = [0, -MARS_ROCK_SKIRT_DEPTH, 0]
  const indices: number[] = []
  const scourMask = [0]

  for (const row of rows) {
    const h = HEIGHT[row]
    for (let i = 0; i < count; i++) {
      const theta = i * 2 * Math.PI / count
      const a = theta + 0.05 * Math.sin(4 * theta + phase)
      if (vent) {
        const [x, y, z, scour] = ventifact(row, a, look, phase)
        vertices.push(x, y, z)
        scourMask.push(scour)
        continue
      }
      const u = Math.cos(a), v = Math.sin(a)
      const contour = 1 / Math.pow(u ** 4 + v ** 4, 0.25) - 0.18 * hollow((u - 0.62) / 0.3, (v + 0.72) / 0.3)
      const scallop = 0.035 * Math.sin(5 * a + 1.6 * h + phase) + 0.025 * Math.cos(3 * a - 6 * h)
      const scour = 0.032 * Math.sin(3 * a + phase) * Math.cos(14 * h + v)
      const bite = look === 1 ? 0.20 * hollow((u + 0.35) / 0.36, (v - 0.93) / 0.34)
        : look === 2 ? 0.21 * hollow((u - 0.91) / 0.42, (v + 0.38) / 0.47)
          : 0.24 * hollow((u + 0.56) / 0.4, (v + 0.6) / 0.41)
      const lip = 0.5 + 0.5 * Math.sin(2 * a + phase)
      const ledge = (row === 3 ? -0.08 : row === 2 ? 0.025 : 0) * lip
      const r = SLAB[row] * (contour + scallop - scour + ledge
        - bite * Math.max(0, 1 - 3 * Math.abs(h - 0.58)))
      const x = u * r + drift * Math.min(1, h / 0.5)
      const z = v * r + 0.04 * Math.min(h, 0.5) * Math.sin(phase)
      const lift = Math.max(0, (h - 0.26) / 0.51)
      // Project the same bedding height down the wall. Sampling the pit at
      // each radius separately can fold the undercut through the overhang.
      const edge = 0.90 * contour
      const px = row <= 6 ? edge * u : x
      const pz = row <= 6 ? edge * v : z
      const y = h + lift * 0.38 * Math.tanh(slabCrown(look, px, pz, phase) / 0.37)
        + (0.022 * Math.sin(4 * a + phase + h * 4) + 0.048 * Math.cos(a + phase)) * r
      vertices.push(x, y, z)
      scourMask.push(0.49 + 0.11 * Math.sin(z * 8 + phase + x * 3) - 0.12 * x + (y - 0.62) * 0.59)
    }
  }
  const top = vertices.length / 3
  if (vent) {
    vertices.push(look === 3 ? 0.12 : 0, look === 2 ? 0.45 : look === 3 ? 0.94 : 0.88, look === 3 ? -0.06 : 0)
    scourMask.push(look === 2 ? 0.15 : 0.78)
  } else {
    vertices.push(drift, 0.77 + 0.38 * Math.tanh(slabCrown(look, drift, 0, phase) / 0.37), 0)
    scourMask.push(look === 3 ? 0.20 : 0.52)
  }

  // A closed shell with two poles. Both fans share the ring vertices.
  // Two triangles per row and sector give 320 near and 80 far.
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count
    indices.push(0, i + 1, j + 1)
    for (let k = 1; k < rows.length; k++) {
      const a = 1 + (k - 1) * count + i, b = 1 + (k - 1) * count + j
      const c = a + count, d = b + count
      if ((i + k) % 2) indices.push(a, c, b, b, c, d)
      else indices.push(a, c, d, a, d, b)
    }
    indices.push(top, top - count + j, top - count + i)
  }

  // Keep the existing local envelope at both levels, including the buried skirt.
  const g = new THREE.BufferGeometry()
  const pos = new THREE.Float32BufferAttribute(vertices, 3)
  g.setAttribute('position', pos)
  g.setIndex(indices)
  const bounds = new THREE.Box3().setFromBufferAttribute(pos)
  const { min, max } = bounds
  const height = vent ? 0.86 : 0.82
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i)
    pos.setXYZ(i,
      (pos.getX(i) - min.x) * 2 / (max.x - min.x) - 1,
      y > 0 ? y * height / max.y : y,
      (pos.getZ(i) - min.z) * 2 / (max.z - min.z) - 1)
  }
  g.computeVertexNormals()
  // The local wind keeps following the flutes after instancing. Bake exposure
  // and height here because the world normal is flattened by nonuniform scale.
  const normal = g.getAttribute('normal')
  const wear = new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2)
  for (let i = 0; i < pos.count; i++) {
    const scour = scourMask[i] - 0.22 * normal.getX(i)
    wear.setXY(i, Math.max(0, scour), pos.getY(i))
  }
  g.setAttribute('marsWear', wear)
  g.computeBoundingSphere()
  return g
}
