import * as T from 'three/webgpu'
import { nearestImage } from '../../../shared/wrap'
import { clipmapSpacing, microDisplacement, microDisplacementScale } from '../../../shared/previewParams'
import { seaLevel } from '../seaLevel'
import { MICRO_FLAG, MICRO_HEIGHT, MICRO_FADE_START } from './clipmapMicro'
import { bicubicElevation } from './bicubic'
import { MORPH_START, RING_RADIUS as R, ringHole, ringIndices, ringVertexInto, snapRing } from './clipmapGrid'
import { SMOOTH_FLAG, type ClipmapField } from './clipmapField'
import type { TerrainData } from './generate'
import type { TerrainMeshes } from './mesh'
import { HeightSampler } from './sampler'

const CELL_OFFSETS = [0, -1, 1] as const

export function createClipmap(data: TerrainData, material: T.Material, field: ClipmapField): TerrainMeshes {
  const group = new T.Group()
  group.name = 'terrain-clipmap'
  const sampler = new HeightSampler(data)
  field.update(data)
  // Every ring shares one lattice and one of five fixed index buffers.
  const positions: number[] = []
  for (let z = -R; z <= R; z++) for (let x = -R; x <= R; x++) positions.push(x, 0, z)
  const grid = new T.Float32BufferAttribute(positions, 3)
  const geometries = Array.from({ length: 5 }, (_, i) => {
    const g = new T.BufferGeometry()
    g.setAttribute('position', grid)
    // Vertex positions are unit-grid coordinates until the vertex shader samples the atlas.
    g.setIndex(new T.BufferAttribute(ringIndices(i === 4 ? null : { x: i % 2, z: i >> 1 }), 1))
    return g
  })
  const rings: T.Mesh[] = []
  let lastCell = -1
  let lastSpacing = -1
  let cachedFinest = data.cell
  const updateLod = (camera: T.Vector3) => {
    const cx = camera.x, cz = camera.z
    field.eye.value.set(cx, cz)
    // Dyadic subdivisions of a physics cell preserve its triangle edges in the inner grid.
    const spacing = clipmapSpacing.value
    if (data.cell !== lastCell || spacing !== lastSpacing) {
      lastCell = data.cell
      lastSpacing = spacing
      cachedFinest = data.cell / 2 ** Math.max(0, Math.round(Math.log2(data.cell / spacing)))
    }
    const finest = cachedFinest
    field.smooth.value = finest < data.cell ? 1 : 0
    field.finest.value = finest
    field.microGain.value = finest <= 1 ? microDisplacement.value * microDisplacementScale.value : 0
    field.sea.value = seaLevel()
    const halfSize = data.size * 0.5
    let count = 0
    for (let step = finest; ; step *= 2) {
      const trim = count ? ringHole(cx, step) + 2 * ringHole(cz, step) : 4
      let ring = rings[count++]
      const geom = geometries[trim]
      if (!ring) {
        ring = new T.Mesh(geom, material)
        ring.name = 'terrain-clipmap-ring'
        ring.receiveShadow = true
        ring.frustumCulled = false
        rings.push(ring)
        group.add(ring)
      }
      ring.visible = true
      if (ring.geometry !== geom) ring.geometry = geom
      if (ring.scale.x !== step) ring.scale.set(step, 1, step)
      const sx = snapRing(cx, step), sz = snapRing(cz, step)
      if (ring.position.x !== sx || ring.position.z !== sz) ring.position.set(sx, 0, sz)
      if ((R - 2) * step >= halfSize) break
    }
    for (let i = count; i < rings.length; i++) rings[i].visible = false
  }
  updateLod(new T.Vector3())
  function* updateSteps(next: TerrainData) {
    field.update(next)
    data = sampler.data = next
    yield
  }
  // Ground effects and cords query the drawn triangle, including the moving transition strip.
  const vA = { x: 0, y: 0, z: 0 }, vB = { x: 0, y: 0, z: 0 }, vC = { x: 0, y: 0, z: 0 }, vD = { x: 0, y: 0, z: 0 }
  const vertexInto = (ring: T.Mesh, ix: number, iz: number, out: { x: number; y: number; z: number }) => {
    const s = ring.scale.x
    const eye = field.eye.value
    const halfTile = data.size * 0.5
    ringVertexInto(ix, iz, s, ring.position.x, ring.position.z, eye.x, eye.y, halfTile, out)
    let y = sampler.heightAt(out.x, out.z)
    if (s < data.cell) {
      const invCell = 1 / data.cell
      const gx = (out.x + halfTile) * invCell, gz = (out.z + halfTile) * invCell
      const n = data.resolution - 1
      const atlas = field.atlas.image.data!
      const i = Math.floor(gx), j = Math.floor(gz), u = gx - i, v = gz - j
      const i0 = ((i % n) + n) % n, i1 = i0 + 1 < n ? i0 + 1 : 0
      const j0 = ((j % n) + n) % n, j1 = j0 + 1 < n ? j0 + 1 : 0
      const row0 = j0 * n, row1 = j1 * n
      const w10 = atlas[4 * (row0 + i1) + 3] | 0
      const w01 = atlas[4 * (row1 + i0) + 3] | 0
      const lowTri = u + v <= 1
      const wCorner = lowTri ? (atlas[4 * (row0 + i0) + 3] | 0) : (atlas[4 * (row1 + i1) + 3] | 0)
      const base = y
      const sm = lowTri
        ? ((wCorner & SMOOTH_FLAG) ? 1 - u - v : 0) + ((w10 & SMOOTH_FLAG) ? u : 0) + ((w01 & SMOOTH_FLAG) ? v : 0)
        : ((wCorner & SMOOTH_FLAG) ? u + v - 1 : 0) + ((w01 & SMOOTH_FLAG) ? 1 - u : 0) + ((w10 & SMOOTH_FLAG) ? 1 - v : 0)
      if (sm > 0.999) y += Math.max(-0.01, Math.min(0.01, bicubicElevation(data, gx, gz) - y))
      if (s === field.finest.value && field.microGain.value > 0) {
        const distance = Math.max(Math.abs(out.x - eye.x), Math.abs(out.z - eye.y)) / s
        const range = 1 - T.MathUtils.smoothstep(distance, MICRO_FADE_START, MORPH_START)
        const shore = T.MathUtils.smoothstep(base - field.sea.value, 1, 4)
        const gain = MICRO_HEIGHT * field.microGain.value * range * shore
        if (gain > 1e-6) {
          const m = lowTri
            ? ((wCorner & MICRO_FLAG) ? 1 - u - v : 0) + ((w10 & MICRO_FLAG) ? u : 0) + ((w01 & MICRO_FLAG) ? v : 0)
            : ((wCorner & MICRO_FLAG) ? u + v - 1 : 0) + ((w01 & MICRO_FLAG) ? 1 - u : 0) + ((w10 & MICRO_FLAG) ? 1 - v : 0)
          if (m > 0) {
            const k = field.profile.value
            const bend = Math.sin(out.x * k.z + out.z * k.w)
            const phase = out.x * k.x + out.z * k.y + 1.5 * bend
            const { x: second, y: cross } = field.harmonics.value
            const wave = (1 - second - cross) * Math.sin(phase) + second * Math.sin(2 * phase) + cross * bend
            y += gain * m * wave
          }
        }
      }
    }
    out.y = y
  }
  const triHeight = (
    p: { x: number; y: number; z: number }, q: { x: number; y: number; z: number }, r: { x: number; y: number; z: number },
    x: number, z: number,
  ): number => {
    const det = (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x)
    if (det <= 0) return Number.NaN
    const invDet = 1 / det
    const u = ((x - p.x) * (r.z - p.z) - (z - p.z) * (r.x - p.x)) * invDet
    const v = ((q.x - p.x) * (z - p.z) - (q.z - p.z) * (x - p.x)) * invDet
    return u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9 ? p.y + (q.y - p.y) * u + (r.y - p.y) * v : Number.NaN
  }
  return {
    group, updateLod, updateSteps,
    update(next) { for (const _ of updateSteps(next)) { /* synchronous rebuild */ } },
    setLodDistances() { /* spacing follows the graphics preset directly */ },
    heightAt(rawX, rawZ) {
      const eyeX = field.eye.value.x, eyeZ = field.eye.value.y
      const size = data.size, half = size * 0.5
      const relX = rawX - eyeX, relZ = rawZ - eyeZ
      const x = relX >= -half && relX < half ? rawX : nearestImage(rawX, eyeX, size)
      const z = relZ >= -half && relZ < half ? rawZ : nearestImage(rawZ, eyeZ, size)
      const finest = rings[0].scale.x
      const distance = Math.max(Math.abs(x - eyeX), Math.abs(z - eyeZ))
      if (finest === data.cell && distance < (MORPH_START - 1) * finest) return sampler.heightAt(x, z)
      for (let level = 0; level < rings.length; level++) {
        const ring = rings[level]
        if (!ring.visible) continue
        const s = ring.scale.x, invS = 1 / s
        const ix = Math.floor((x - ring.position.x) * invS), iz = Math.floor((z - ring.position.z) * invS)
        const hx = ringHole(eyeX, s), hz = ringHole(eyeZ, s)
        // Away from the morph strip the first cell contains the point. A moving
        // vertex can shift its triangle by at most one cell along either axis.
        for (let jo = 0; jo < 3; jo++) {
          const j = iz + CELL_OFFSETS[jo]
          if (j < -R || j >= R) continue
          for (let io = 0; io < 3; io++) {
            const i = ix + CELL_OFFSETS[io]
            if (i < -R || i >= R) continue
            if (level && i >= hx - R / 2 && i < hx + R / 2 && j >= hz - R / 2 && j < hz + R / 2) continue
            vertexInto(ring, i, j, vA); vertexInto(ring, i + 1, j, vB)
            vertexInto(ring, i, j + 1, vC); vertexInto(ring, i + 1, j + 1, vD)
            const h1 = triHeight(vA, vB, vC, x, z)
            if (h1 === h1) return h1
            const h2 = triHeight(vD, vC, vB, x, z)
            if (h2 === h2) return h2
          }
        }
      }
      return sampler.heightAt(x, z)
    },
    stats() {
      const levels = rings.filter(r => r.visible).map(() => 1)
      return { levels, drawn: rings.reduce((n,r) => n+(r.visible ? r.geometry.index!.count/3 : 0),0),
        full: 2*(data.resolution-1)**2 }
    },
    dispose() { for (const g of geometries) g.dispose(); field.atlas.dispose() },
  }
}
