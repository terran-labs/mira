/** The rubbed seam on an Alpine ledge (#1528). One continuous surface down into the hillside. */
import * as T from 'three/webgpu'
import { goatMineral as mineral } from '../../../../shared/faunaParams'
import { attribute, float, mix, normalView, normalWorldGeometry, positionView, positionWorld, smoothstep as fade, vec3 } from 'three/tsl'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { resolvedQualityProfile } from '../../../core/quality'
import { applyCurve } from '../../curve'
import { graniteMinerals } from '../graniteRock'
import { graniteSurfaceNodes } from '../alpineCliffs/surface'
import { shadeAt } from '../seamShift'
import { useAdaptiveRoughEnvironment } from '../vegBlend'

type Height = (x: number, z: number) => number
export interface Rib { x: number; z: number; hx: number; hz: number }

// The same triangles tell the lips where the rock is. Rows run along the vein.
const U = 44, V = 28, stride = U + 1
const { halfLength: a, halfWidth: b, rise, hollow, vein } = mineral
const { smoothstep } = T.MathUtils

function mineralGeometry() {
  const geometry = new T.BufferGeometry()
  const n = stride * (V + 1)
  for (const [key, size] of [['position', 3], ['mineral', 3]] as const) {
    geometry.setAttribute(key, new T.BufferAttribute(new Float32Array(n * size), size))
  }
  const index = []
  for (let j = 0; j < V; j++) for (let i = 0; i < U; i++) {
    const k = j * stride + i
    index.push(k, k + stride, k + 1, k + 1, k + stride, k + stride + 1)
  }
  geometry.setIndex(index)
  return geometry
}

export function mineralMesh() {
  const geometry = mineralGeometry()
  geometry.computeVertexNormals()
  // Use the cliff's beds, stains and grain at this exact place. These bare
  // ledges do not need the cliff's snow or the lakeshore's wet reflections.
  const mobile = resolvedQualityProfile() === 'mobile'
  const material = new T.MeshStandardNodeMaterial({ roughness: 1 })
  material.name = 'Dry Sierra granite'
  if (mobile) material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material)
  const mask = attribute<'vec3'>('mineral', 'vec3')
  const p = shadeAt(positionWorld)
  const rock = graniteSurfaceNodes(p, normalWorldGeometry.y, normalView,
    float(0), float(0), float(0), mobile, float(1), mask.x)
  // Keep the cliff's colour, but its metre scale relief would hide the
  // shallow hollows. Use the fine quartz and mica from the boulders instead.
  const pixel = positionView.dFdx().length().max(positionView.dFdy().length())
  const grains = graniteMinerals(p, pixel).toVar()
  const fleck = grains.x.mul(.38).sub(grains.z.mul(.56)).add(1)
  // The mobile cliff uses a single octave of the fracture field. Match
  // each profile's colour contrast at the smaller scale of the rib.
  const chroma = mobile ? mineral.mobileCliffChroma : mineral.cliffChroma
  const bare = mix(vec3(rock.colour.g), rock.colour, chroma).mul(mineral.weathering).mul(mask.z).mul(fleck)
  const salt = mix(vec3(...mineral.saltTint), vec3(...mineral.saltCentre), fade(.45, .88, mask.y))
  const tint = mix(vec3(1), salt, mask.y)
  material.colorNode = skipInNormalsPrePass(bare.mul(tint), vec3(.5))
  applyCurve(material)
  const mesh = new T.Mesh(geometry, material)
  mesh.name = 'Goat mineral seam'
  mesh.visible = false
  mesh.receiveShadow = true
  return mesh
}

type Point = { x: number; z: number }

export function mineralSurface(site: Rib, ground: Height, low: Point, edge: Point, high: Point) {
  const { x, z, hx, hz } = site
  const y = ground(x, z)
  const length = Math.hypot(edge.x - low.x, edge.z - low.z)
  const ex = (edge.x - low.x) / length, ez = (edge.z - low.z) / length
  // When viewed end on, a channel to the edge can cut right through the
  // billy's spot. Keep a round cup in that case.
  const bx = high.x - low.x, bz = high.z - low.z
  const open = bx * ex + bz * ez <= 0 || Math.abs(bx * ez - bz * ex) >= 2 * mineral.runnelWidth
  const geometry = mineralGeometry()
  const points = geometry.getAttribute('position').array
  const mask = geometry.getAttribute('mineral').array
  for (let j = 0; j <= V; j++) for (let i = 0; i <= U; i++) {
    const u = i * 2 / U - 1, v = j * 2 / V - 1, k = j * stride + i
    const dx = hx * a * u - hz * b * v, dz = hz * a * u + hx * b * v
    const grain = Math.sin(u * 18 + v * 7) * Math.sin(11 * v - 5 * u)
    const drift = v + .14 * u + .06 * Math.sin(6 * u) + .034 * grain
    const cup = 1 - smoothstep(Math.hypot(x + dx - high.x, z + dz - high.z), .08, mineral.wornRadius)
    // Open the kid's hollow into a shallow runnel. A closed rim hides her muzzle
    // at eye level. The edge faces the fixed parking place regardless of camera.
    const rx = x + dx - low.x, rz = z + dz - low.z
    const along = open ? Math.max(0, rx * ex + rz * ez) : 0
    const across = Math.hypot(rx - along * ex, rz - along * ez)
    const trough = 1 - smoothstep(across, mineral.runnelWidth * .6, mineral.runnelWidth * 2)
    const lower = trough * (mineral.lowLip + along * mineral.runnelFall)
    // Along the split the two sides break at different heights. Carve the
    // fractures into the same grid the mouths and hooves sample.
    const split = u - .18 * v + .025 * grain
    const crack = Math.min(Math.abs(split + .59), Math.abs(split - .07), Math.abs(u + .28 * v - .65))
    const fissure = 1 - smoothstep(crack, .006, .061)
    const block = (split < -.59 ? -.32 : split < .07 ? .95 : split < .64 ? .2 : .69)
    const rim = Math.max(Math.abs(u) + .13 * v * v, Math.abs(v) + .12 * u * u)
      + .037 * grain + .085 * u * v - block * .042
    const lip = smoothstep(rim, .69, .91)
    const shoulder = smoothstep(rim, .31, .69) * (1 - trough) * (1 - cup)
    const rock = mineral.shoulder * (block + .32 * grain) * shoulder
    const veinMask = (1 - smoothstep(Math.abs(drift) * b, vein * .25, vein * 1.55)) * (1 - smoothstep(Math.abs(u), .46, .83))
    const runnel = 1 - smoothstep(across, .042, mineral.wornRadius)
    const worn = Math.max(veinMask, runnel, cup) * (1 - lip)
    const fracture = fissure * (1 - worn) * smoothstep(rim, .22, .58)
    // Keep the broad, shallow contact bed even where only a hairline is pale.
    const bed = (1 - smoothstep(Math.abs(drift) * b, .054, .213)) * (.57 + .34 * Math.cos(10 * u + .7) + .09 * grain)
    const thickness = rise * (1 - .42 * v * v + .07 * grain) + rock - lower
      - hollow * bed - mineral.jointDepth * fracture - lip * (rise + .16)
    points.set([dx, ground(x + dx, z + dz) - y + thickness, dz], k * 3)
    // The runnel is carved all the way out, but only the two hollows
    // collect salt. Short traces follow the line between the contact points.
    const span = Math.max(.0001, bx * bx + bz * bz)
    const t = (rx * bx + rz * bz) / span
    const cross = Math.abs(rx * bz - rz * bx) / Math.sqrt(span)
    const flecks = smoothstep(Math.sin(27 * t + grain), .24, .88) * (1 - smoothstep(cross, .01, vein))
    const trace = t > .2 && t < .8 ? flecks * .7 : 0
    const kid = 1 - smoothstep(Math.hypot(rx, rz), .083, mineral.wornRadius * 1.1)
    const salt = Math.max(kid, cup, trace) * (1 - smoothstep(rim, .5, .7))
    const tone = mineral.topShade + (1 - mineral.topShade) * smoothstep(rim, .46, .68)
    mask.set([.84 - .5 * lip - .55 * fracture, salt, tone * (1 - .51 * fracture - .36 * lip)], k * 3)
  }
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return {
    y,
    seat(mesh: ReturnType<typeof mineralMesh>) {
      const g = mesh.geometry
      // Only copy into the already warm buffers when the nearest band changes.
      for (const name of ['position', 'normal', 'mineral']) {
        const attr = g.getAttribute(name)
        attr.array.set(geometry.getAttribute(name).array)
        attr.needsUpdate = true
      }
      g.boundingSphere = geometry.boundingSphere
    },
    height(px: number, pz: number) {
      const dx = px - x, dz = pz - z
      const u = ((dx * hx + dz * hz) / a + 1) * U / 2
      const v = ((dz * hx - dx * hz) / b + 1) * V / 2
      const base = ground(px, pz)
      if (u < 0 || v < 0 || u >= U || v >= V) return base
      const i = Math.floor(u), j = Math.floor(v), f = u - i, h = v - j
      const k = (j * stride + i) * 3 + 1, l = k + stride * 3
      const top = f + h <= 1
        ? points[k] * (1 - f - h) + points[k + 3] * f + points[l] * h
        : points[l + 3] * (f + h - 1) + points[k + 3] * (1 - h) + points[l] * (1 - f)
      return Math.max(base, y + top)
    },
  }
}
