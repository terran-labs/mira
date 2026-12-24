import * as T from 'three/webgpu'
import { attribute, buffer, float, instanceIndex, uint } from 'three/tsl'
import { shoalTraffic } from '../water/fishLamp'
import { lanternMinnow, ventShrimp, ventWorm, type VentDetail } from './ventShapes'

export const FIELD_CAPACITY = 12

/** Three's BufferNode supports dynamic element lookup, omitted by the current declarations. */
export function ventRow(data: T.TypedArray, index: T.Node<'uint'>): T.Node<'vec4'> {
  const table = buffer(data, 'vec4', data.length / 4) as unknown as {
    element(i: T.Node<'uint'>): T.Node<'vec4'>
  }
  return table.element(index)
}

/** A field instance draws one ordinal (e.g. the second shrimp and second fish) from
 * every visible vent. Repeat the small meshes across vent slots, never across animals.
 * Index order is M...M N F...F M...M. A contiguous slice covers every possible mix:
 * with near, take M N F; without near, take F M. Only indices repeat in the last run.
 * Changing distance edits the draw range and a slot table, never the meshes or springs. */
export function ventField(worms: boolean) {
  const geometry = new T.InstancedBufferGeometry()
  const positions: number[] = [], normals: number[] = [], colours: number[] = [], parts: number[] = []
  const indices: number[] = []
  const firstShapeSize: number[] = []
  function tier(detail: VentDetail, start: number, count: number) {
    const shapes = worms ? [ventWorm(detail)] : [ventShrimp(detail), lanternMinnow(detail)]
    firstShapeSize[detail] = shapes[0].index!.count
    const first = indices.length
    for (let slot = start; slot < start + count; slot++) {
      for (const shape of shapes) {
        const base = positions.length / 3
        positions.push(...shape.attributes.position.array)
        normals.push(...shape.attributes.normal.array)
        colours.push(...shape.attributes.color.array)
        const p = shape.attributes.part.array
        for (let i = 0; i < p.length; i += 4) parts.push(p[i], p[i+1], p[i+2], slot)
        for (const index of shape.index!.array) indices.push(base + index)
      }
    }
    for (const shape of shapes) shape.dispose()
    return (indices.length - first) / count
  }
  const cap = FIELD_CAPACITY
  const midSize = tier(1, 0, cap)
  const nearStart = indices.length
  const nearSize = tier(0, cap, 1)
  const farSize = tier(2, cap + 1, cap)
  const farEnd = indices.length
  for (let i = 0; i < nearStart; i++) indices.push(indices[i])
  geometry.setIndex(indices)
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new T.Float32BufferAttribute(normals, 3))
  geometry.setAttribute('color', new T.Float32BufferAttribute(colours, 3))
  const name = worms ? 'aWormPart' : 'aCritSurf'
  geometry.setAttribute(name, new T.Float32BufferAttribute(parts, 4))
  geometry.instanceCount = 1
  geometry.setDrawRange(nearStart, nearSize)

  const slots = new Float32Array((2 * cap + 1) * 4)
  const part = attribute(name, 'vec4')
  const row = ventRow(slots, uint(part.w))
  const offset = worms ? float(instanceIndex) : float(instanceIndex).mul(2).add(part.x)
  // A shallow shore can exclude an individual worm. Never read the next vent in its place.
  const index = uint(row.x.add(offset.min(row.y.sub(1).max(0))))
  const valid = offset.lessThan(row.y).select(1, 0)

  function select(sites: readonly FieldSite[], mobile: boolean) {
    let near = false, middle = 0, far = 0
    for (const site of sites) {
      if (site.detail === 0) near = true
      if (site.detail === 1) middle++
      if (site.detail === 2) far++
    }
    let m = near ? cap - middle : 0
    let f = cap + 1 + (near ? 0 : cap - far)
    for (let i = 0; i < sites.length; i++) {
      const site = sites[i]
      const slot = site.detail === 0 ? cap : site.detail === 1 ? m++ : f++
      slots[slot * 4 + 2] = i
      slots[slot * 4] = worms ? site.wormStart : site.swimmerStart
      slots[slot * 4 + 1] = worms ? site.wormCount : site.swimmerCount
    }
    const first = near ? nearStart - middle * midSize : farEnd - far * farSize
    geometry.setDrawRange(first, middle * midSize + far * farSize + (near ? nearSize : 0))
    geometry.instanceCount = (worms ? 20 : 8) / (mobile ? 2 : 1)
  }
  /** Show just one animal from a single real vent slot in the solar laboratory. */
  function isolate(detail: VentDetail, minnow: boolean) {
    select([{ x: 0, y: 0, z: 0, detail, wormStart: 0, wormCount: 1, swimmerStart: 0, swimmerCount: 2 }], false)
    geometry.instanceCount = 1
    const { start, count } = geometry.drawRange
    const split = firstShapeSize[detail]
    if (minnow) geometry.setDrawRange(start + split, count - split)
    else geometry.setDrawRange(start, split)
  }
  return { geometry, part, index, valid, select, isolate, vent: uint(row.z) }
}

export interface FieldSite {
  x: number
  y: number
  z: number
  wormStart: number
  wormCount: number
  swimmerStart: number
  swimmerCount: number
  detail: VentDetail
  enteredAt?: number
}

/** Measure to the middle of the chimney, including height when approaching from above. */
export function chooseVentDetail(sites: FieldSite[], eye: { x: number; y: number; z: number }, mobile: boolean) {
  let nearest = (mobile ? 7 : 10) ** 2
  let close: FieldSite | undefined
  const middle = (mobile ? 21 : 32) ** 2
  for (const site of sites) {
    const d = (site.x - eye.x) ** 2 + (site.y - eye.y) ** 2 + (site.z - eye.z) ** 2
    if (d < nearest) { nearest = d; close = site }
  }
  let changed = false
  for (const site of sites) {
    const d = (site.x - eye.x) ** 2 + (site.y - eye.y) ** 2 + (site.z - eye.z) ** 2
    const next = site === close ? 0 : d < middle ? 1 : 2
    if (site.detail !== next) changed = true
    site.detail = next
  }
  return changed
}

/** One short pause in feeding on approach. Remain out beside a parked vehicle
 * and wait until it has moved clear before the next approach can trigger it.
 * Lane w is zero for no visitor, one when settled, or one plus seconds since
 * arrival. Each worm times its own response within the first four seconds. */
export function ventVisitors(sites: readonly FieldSite[], out: Float32Array, seconds: number,
  vehicles: readonly { x: number; y: number; z: number }[] = shoalTraffic.vehicles) {
  for (let i = 0; i < sites.length; i++) {
    const site = sites[i]
    let best = 12 * 12
    const j = i * 4
    let nearest: { x: number; y: number; z: number } | undefined
    for (const v of vehicles) {
      const d = (v.x - site.x) ** 2 + (v.y - site.y) ** 2 + (v.z - site.z) ** 2
      if (d < best || (d === best && nearest && (v.x < nearest.x ||
          (v.x === nearest.x && (v.y < nearest.y || (v.y === nearest.y && v.z < nearest.z)))))) {
        best = d
        nearest = v
      }
    }
    if (best > 8 * 8) site.enteredAt = undefined
    if (!nearest) { out[j + 3] = 0; continue }
    if (best < 6 * 6) site.enteredAt ??= seconds
    const t = seconds - (site.enteredAt ?? -Infinity)
    out[j] = nearest.x
    out[j+1] = nearest.y
    out[j+2] = nearest.z
    out[j+3] = 1 + (t > 0 && t < 4 ? t : 0)
  }
}
