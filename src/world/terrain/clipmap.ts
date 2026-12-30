import * as T from 'three/webgpu'
import { adaptiveTerrainDetail, terrainLodRadius, terrainLodBias, terrainLodMaxStep } from '../../../shared/params'
import { nearestImage } from '../../../shared/wrap'
import { clipmapSpacing, microDisplacement, microDisplacementScale, terrainCavityAO, terrainLimbEase, terrainLimbEaseStart } from '../../../shared/previewParams'
import { curveFactor, setLimbEase } from '../curve'
import { limbEase, type LimbEase } from './limbEase'
import { seaLevel } from '../seaLevel'
import { MICRO_FLAG, MICRO_HEIGHT, MICRO_FADE_START } from './clipmapMicro'
import { bicubicClampLimit, bicubicElevation } from './bicubic'
import { APRON_ANCHOR, APRON_CELLS, createClipmapLattice } from './clipmapLattice'
import { ClipmapCuts } from './clipmapCuts'
import { ClipmapCutover, MORPH_START, RING_RADIUS, ringHole, ringVertexInto, snapRing } from './clipmapGrid'
import { SMOOTH_FLAG, type ClipmapField } from './clipmapField'
import type { TerrainData } from './generate'
import type { TerrainMeshes } from './mesh'
import { HeightSampler } from './sampler'
import { rtinDrawn, rtinOn } from './rtin/rtinParams'

const CELL_OFFSETS = [0, -1, 1] as const

export interface ClipmapOptions {
  /** Defer `bakeCavity(data)` into `warmCavity()` / `ensureCavityBuilt()` (#151). Default `false`. */
  deferCavity?: boolean
}

export function createClipmap(data: TerrainData, material: T.Material, field: ClipmapField,
  clock: () => number = () => performance.now(), options?: ClipmapOptions): TerrainMeshes {
  const group = new T.Group()
  group.name = 'terrain-clipmap'
  const sampler = new HeightSampler(data)
  const wantCavity = terrainCavityAO.value > 0.5
  if (options?.deferCavity && wantCavity) {
    field.update(data, { deferCavity: true })
  } else {
    field.setCavity(wantCavity)
    field.update(data)
  }
  const lattice = createClipmapLattice()
  // Inset meshes share this material and so this vertex layout (clipmapField.ts, insetFrame); rings carry zeros.
  const insetFrameZero = new T.BufferAttribute(new Float32Array(lattice.grid.count * 4), 4)
  const rings: T.Mesh[] = []
  const cuts: ClipmapCuts[] = []
  const cutover = new ClipmapCutover()
  let radius = RING_RADIUS, ringCount = 0, drawnCount = 0
  let apronStep = 0, apronX = 0, apronZ = 0
  const spacingFor = (target: number) => {
    const safeTarget = Number.isFinite(target) && target > 0 ? target : data.cell
    return data.cell / 2 ** Math.max(0, Math.round(Math.log2(data.cell / safeTarget)))
  }
  const reserveMeshes = () => {
    const smallest = spacingFor(0.5), half = data.size / 2
    const levels = 1 + Math.max(0, Math.ceil(Math.log2(half / ((RING_RADIUS - 2) * smallest))))
    const smallestCap = smallest * 2 ** Math.max(0, Math.floor(Math.log2(16 / smallest)))
    const tiles = Math.ceil((Math.ceil(half / smallestCap) + 1) / APRON_CELLS)
    while (rings.length < levels + 4 * tiles * tiles) {
      const geometry = new T.BufferGeometry()
      geometry.setAttribute('position', lattice.grid)
      geometry.setAttribute('insetFrame', insetFrameZero)
      geometry.setIndex(lattice.index)
      // Covered preparation can warm every object's bindings with one parked triangle.
      geometry.setDrawRange(0, 3)
      // The shader displaces this lattice; its centre is sufficient for opaque draw sorting.
      geometry.boundingSphere = new T.Sphere(new T.Vector3(), Math.SQRT2 * APRON_ANCHOR)
      const mesh = new T.Mesh(geometry, material)
      mesh.name = 'terrain-clipmap-ring'
      mesh.receiveShadow = true
      mesh.frustumCulled = mesh.visible = false
      group.add(mesh)
      rings.push(mesh)
      cuts.push(new ClipmapCuts())
    }
  }
  reserveMeshes()
  const ringCache: { step: number; x: number; z: number; first: number; length: number; maxMorph: number; cutCells: Uint8Array | null; data: TerrainData; order: number }[] = []
  let lodValid = false
  let lastCx = Number.NaN, lastCy = Number.NaN, lastCz = Number.NaN, lastGroundH = Number.NaN
  let lastInvR = Number.NaN, lastSea = Number.NaN, lastAdaptive = false
  let lastTarget = Number.NaN, lastCap = Number.NaN, lastBias = Number.NaN
  let lastCutR = Number.NaN, lastCutStart = Number.NaN, lastCutEnd = Number.NaN
  let lastFarMode = false, lastWantCavity = false, lastMicroGain = Number.NaN
  let lastLimbStr = Number.NaN, lastLimbStart = Number.NaN, lastCutCells: Uint8Array | null = null
  let lastData: TerrainData | null = null, lastRtinFinest = Number.NaN
  const place = (step: number, x: number, z: number, first: number, length: number) => {
    const idx = drawnCount++
    const mesh = rings[idx]
    const order = idx < 30 ? idx : 30
    const maxMorph = field.maxMorphStep.value
    const cutCells = field.cutCells
    const rc = ringCache[idx]
    if (
      mesh.visible && rc
      && rc.step === step && rc.x === x && rc.z === z && rc.first === first && rc.length === length
      && rc.maxMorph === maxMorph && rc.cutCells === cutCells && rc.data === data && rc.order === order
    ) return
    mesh.visible = true
    // Order clipmap rings strictly innermost-first (0, 1, 2, ..., well below AlienSkyMesh at 1000)
    // so near terrain and vehicles Early-Z reject distant rings regardless of snap-center depth.
    mesh.renderOrder = order
    const span = step <= maxMorph ? 2 * step : step
    cuts[idx].place(mesh.geometry, lattice, data, cutCells, x, z, step, span, first, length)
    if (mesh.scale.x !== step) mesh.scale.set(step, 1, step)
    if (mesh.position.x !== x || mesh.position.z !== z) mesh.position.set(x, 0, z)
    if (rc) {
      rc.step = step; rc.x = x; rc.z = z; rc.first = first; rc.length = length
      rc.maxMorph = maxMorph; rc.cutCells = cutCells; rc.data = data; rc.order = order
    } else {
      ringCache[idx] = { step, x, z, first, length, maxMorph, cutCells, data, order }
    }
  }
  let lastCell = -1, lastSpacing = -1, finest = data.cell
  const limb: LimbEase = { gain: 0, from: 0, to: 0 }
  const updateLod = (camera: T.Vector3, groundHeight = 0) => {
    const cx = camera.x, cy = camera.y, cz = camera.z
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)) return
    const spacing = clipmapSpacing.value
    const adaptive = adaptiveTerrainDetail.value
    const target = adaptive ? terrainLodRadius.value : RING_RADIUS
    const cap = adaptive ? terrainLodMaxStep.value : 0
    const bias = adaptive ? terrainLodBias.value : 1
    if (!adaptive || !drawnCount) cutover.settle(target, bias)
    else cutover.approach(target, bias, clock)
    const farMode = rtinOn.value > 0.5 && rtinDrawn.ready
    const invR = curveFactor()
    const sea = seaLevel()
    const wantCavity = terrainCavityAO.value > 0.5
    const limbStr = Number(terrainLimbEase.value)
    const limbStart = Number(terrainLimbEaseStart.value)
    if (data.cell !== lastCell || spacing !== lastSpacing) {
      lastCell = data.cell
      lastSpacing = spacing
      finest = spacingFor(spacing)
      lodValid = false
    }
    const microGain = finest <= 1 ? microDisplacement.value * microDisplacementScale.value : 0
    const rtinFinest = farMode ? rtinDrawn.finest : 0
    if (
      lodValid
      && cx === lastCx && cy === lastCy && cz === lastCz && groundHeight === lastGroundH
      && invR === lastInvR && sea === lastSea && adaptive === lastAdaptive
      && target === lastTarget && cap === lastCap && bias === lastBias
      && cutover.radius === lastCutR && cutover.start === lastCutStart && cutover.end === lastCutEnd
      && farMode === lastFarMode && wantCavity === lastWantCavity && !field.cavityPending
      && microGain === lastMicroGain && limbStr === lastLimbStr && limbStart === lastLimbStart
      && field.cutCells === lastCutCells && data === lastData && rtinFinest === lastRtinFinest
    ) return
    field.eye.value.set(cx, cz)
    radius = cutover.radius
    field.morphBand.value.set(cutover.start, cutover.end)
    field.maxMorphStep.value = cap ? cap / 2 : 1e10
    // Far terrain (#762, rtin/): the rings stop at the grid's own spacing, where they are exact; the
    // last of them does not morph toward a coarser lattice that is no longer drawn, and there is no
    // apron. Error-bounded chunks draw everything beyond.
    // Only once the chunks are built (the terrain worker may still be on them): until then the
    // rings reach the horizon as before.
    if (farMode) field.maxMorphStep.value = data.cell / 2
    field.smooth.value = finest < data.cell ? 1 : 0
    field.finest.value = finest
    field.setMicroGain(microGain)
    // The planet's outline from above (#607, #762): 0 below the derived floor and while driving
    // or skimming within LIMB_EASE_AGL_START m of local terrain, so mountain roads & elevated lakes
    // never squash distant peaks. Broad footprint + exponential filter prevents cliff-edge snaps.
    limbEase({
      radius: invR > 0 ? 1 / invR : Infinity, height: cy, halfTile: data.size * 0.5,
      relief: field.relief, strength: limbStr, startDegrees: limbStart,
      groundHeight,
    }, limb)
    // curve.ts draws everything standing on the land with it, and this clipmap's normals follow.
    setLimbEase(limb.gain, limb.from, limb.to)
    field.sea.value = sea
    if (!wantCavity || !field.cavityPending) field.setCavity(wantCavity)
    group.userData.radius = radius
    group.userData.maxStep = cap
    group.userData.morphStart = cutover.start
    const half = data.size / 2, ranges = lattice.rings.get(radius)!
    const previous = drawnCount
    let nearReach = 0
    let boxMinX = 0, boxMinZ = 0, boxMaxX = 0, boxMaxZ = 0
    drawnCount = ringCount = apronStep = 0
    for (let step = finest; ; step *= 2) {
      const covered = (radius - 2) * step >= half
      if (!farMode && !covered && step > field.maxMorphStep.value) {
        // The terminal grid has no coarser parent. Align its hole to the child's
        // snapped edge, then extend at this exact spacing to both wrap boundaries.
        apronStep = step
        apronX = snapRing(cx, step / 2)
        apronZ = snapRing(cz, step / 2)
        const reach = Math.ceil(half / step) + 1
        const tiles = Math.ceil(reach / APRON_CELLS), span = Math.ceil(reach / tiles)
        for (let q = 0; q < 4; q++) {
          const sx = q & 1 ? -1 : 1, sz = q & 2 ? -1 : 1
          for (let z = 0; z < tiles; z++) for (let x = 0; x < tiles; x++) {
            const hole = ringCount && !x && !z ? radius / 2 : 0
            const first = lattice.apronStart + 6 * (q * APRON_CELLS ** 2 + hole ** 2)
            place(step, apronX + sx * (x * span + APRON_ANCHOR) * step,
              apronZ + sz * (z * span + APRON_ANCHOR) * step, first, 6 * (span ** 2 - hole ** 2))
          }
        }
        break
      }
      const trim = ringCount ? ringHole(cx, step) + 2 * ringHole(cz, step) : 4
      const range = ranges[trim]
      const ox = snapRing(cx, step), oz = snapRing(cz, step)
      place(step, ox, oz, range.start, range.count)
      ringCount++
      if (covered || (farMode && step >= data.cell)) {
        nearReach = (radius - 2) * step
        const halfSpan = radius * step
        boxMinX = ox - halfSpan; boxMinZ = oz - halfSpan
        boxMaxX = ox + halfSpan; boxMaxZ = oz + halfSpan
        break
      }
    }
    field.farOn.value = farMode ? 1 : 0
    field.farReach.value = farMode ? nearReach : 0
    if (farMode) {
      field.farBox.value.set(boxMinX, boxMinZ, boxMaxX, boxMaxZ)
      field.farCollar.value = Math.max(0.6, rtinFinest + 0.35)
    } else {
      field.farBox.value.set(0, 0, 0, 0)
    }
    for (let i = drawnCount; i < previous; i++) {
      rings[i].visible = false
      rings[i].geometry.setDrawRange(0, 3)
    }
    lodValid = true
    lastCx = cx; lastCy = cy; lastCz = cz; lastGroundH = groundHeight
    lastInvR = invR; lastSea = sea; lastAdaptive = adaptive
    lastTarget = target; lastCap = cap; lastBias = bias
    lastCutR = cutover.radius; lastCutStart = cutover.start; lastCutEnd = cutover.end
    lastFarMode = farMode; lastWantCavity = wantCavity; lastMicroGain = microGain
    lastLimbStr = limbStr; lastLimbStart = limbStart; lastCutCells = field.cutCells
    lastData = data; lastRtinFinest = rtinFinest
  }
  updateLod(new T.Vector3())
  function* updateSteps(next: TerrainData) {
    field.update(next)
    data = sampler.data = next
    lodValid = false
    ringCache.length = 0
    reserveMeshes()
    yield
  }
  // Ground effects and cords query the drawn triangle, including the moving transition strip.
  const vA = { x: 0, y: 0, z: 0 }, vB = { x: 0, y: 0, z: 0 }, vC = { x: 0, y: 0, z: 0 }, vD = { x: 0, y: 0, z: 0 }
  const vertexInto = (s: number, ox: number, oz: number, ix: number, iz: number, out: { x: number; y: number; z: number }) => {
    const eye = field.eye.value
    const halfTile = data.size * 0.5
    ringVertexInto(ix, iz, s, ox, oz, eye.x, eye.y, halfTile, out,
      field.morphBand.value.x, field.morphBand.value.y, s <= field.maxMorphStep.value)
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
      if (sm > 0.999) {
        const h00 = atlas[4 * (row0 + i0)], h10 = atlas[4 * (row0 + i1)]
        const h01 = atlas[4 * (row1 + i0)], h11 = atlas[4 * (row1 + i1)]
        const gLow = Math.hypot(h10 - h00, h01 - h00) * invCell
        const gHigh = Math.hypot(h11 - h01, h11 - h10) * invCell
        let triGrad = gLow < gHigh ? gLow : gHigh
        if (u < 0.001) {
          const im = i0 === 0 ? n - 1 : i0 - 1
          // Adjacent triangle across u = 0 is cell (i-1, j)'s high triangle [(i0,j1),(i0-1,j1),(i0,j0)].
          const gLeft = Math.hypot(h01 - atlas[4 * (row1 + im)], h01 - h00) * invCell
          if (gLeft < triGrad) triGrad = gLeft
        }
        if (v < 0.001) {
          const jm = j0 === 0 ? n - 1 : j0 - 1
          // Adjacent triangle across v = 0 is cell (i, j-1)'s high triangle [(i1,j0),(i0,j0),(i1,j0-1)].
          const gDown = Math.hypot(h10 - h00, h10 - atlas[4 * (jm * n + i1)]) * invCell
          if (gDown < triGrad) triGrad = gDown
        }
        const maxDelta = bicubicClampLimit(triGrad)
        y += Math.max(-maxDelta, Math.min(maxDelta, bicubicElevation(data, gx, gz) - y))
      }
      if (s === field.finest.value && field.microGain.value > 0) {
        const distance = Math.max(Math.abs(ox + ix * s - eye.x), Math.abs(oz + iz * s - eye.y)) / s
        const range = 1 - T.MathUtils.smoothstep(distance, field.morphBand.value.x - (MORPH_START - MICRO_FADE_START), field.morphBand.value.x)
        const shore = T.MathUtils.smoothstep(base - field.sea.value, 1, 4)
        const gain = MICRO_HEIGHT * field.microGain.value * range * shore
        if (gain > 0) {
          const m = lowTri
            ? ((wCorner & MICRO_FLAG) ? 1 - u - v : 0) + ((w10 & MICRO_FLAG) ? u : 0) + ((w01 & MICRO_FLAG) ? v : 0)
            : ((wCorner & MICRO_FLAG) ? u + v - 1 : 0) + ((w01 & MICRO_FLAG) ? 1 - u : 0) + ((w10 & MICRO_FLAG) ? 1 - v : 0)
          if (gain * m > 1e-5) {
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
  const cellHeight = (s: number, ox: number, oz: number, i: number, j: number, x: number, z: number) => {
    vertexInto(s, ox, oz, i, j, vA); vertexInto(s, ox, oz, i + 1, j, vB)
    vertexInto(s, ox, oz, i, j + 1, vC); vertexInto(s, ox, oz, i + 1, j + 1, vD)
    const h = triHeight(vA, vB, vC, x, z)
    return Number.isNaN(h) ? triHeight(vD, vC, vB, x, z) : h
  }
  return {
    group, updateLod, updateSteps,
    update(next) { for (const _ of updateSteps(next)) { /* synchronous rebuild */ } },
    setLodDistances() { /* spacing follows the graphics preset directly */ },
    heightAt(rawX, rawZ) {
      if (!Number.isFinite(rawX) || !Number.isFinite(rawZ)) return 0
      const eyeX = field.eye.value.x, eyeZ = field.eye.value.y
      const size = data.size, half = size * 0.5
      const relX = rawX - eyeX, relZ = rawZ - eyeZ
      const x = relX >= -half && relX < half ? rawX : nearestImage(rawX, eyeX, size)
      const z = relZ >= -half && relZ < half ? rawZ : nearestImage(rawZ, eyeZ, size)
      const distance = Math.max(Math.abs(x - eyeX), Math.abs(z - eyeZ))
      if (finest === data.cell && distance < (field.morphBand.value.x - 1) * finest) return sampler.heightAt(x, z)
      // Ground lights query whole runs of vertices. Inside the fixed part of the
      // first ring the other three corners have zero weight at a lattice point.
      if (ringCount && distance < (field.morphBand.value.x - 1) * finest) {
        const origin = rings[0].position
        const i = (x - origin.x) / finest, j = (z - origin.z) / finest
        if (Number.isInteger(i) && Number.isInteger(j)) {
          vertexInto(finest, origin.x, origin.z, i, j, vA)
          return vA.y
        }
      }
      const halfR = radius * 0.5
      for (let level = 0; level < ringCount; level++) {
        const ring = rings[level]
        const s = ring.scale.x, invS = 1 / s
        const ix = Math.floor((x - ring.position.x) * invS), iz = Math.floor((z - ring.position.z) * invS)
        const hx = level ? ringHole(eyeX, s) : 0, hz = level ? ringHole(eyeZ, s) : 0
        const holeMinX = hx - halfR, holeMaxX = hx + halfR
        const holeMinZ = hz - halfR, holeMaxZ = hz + halfR
        // Away from the morph strip the first cell contains the point. A moving
        // vertex can shift its triangle by at most one cell along either axis.
        for (let jo = 0; jo < 3; jo++) {
          const j = iz + CELL_OFFSETS[jo]
          if (j < -radius || j >= radius) continue
          for (let io = 0; io < 3; io++) {
            const i = ix + CELL_OFFSETS[io]
            if (i < -radius || i >= radius) continue
            if (level && i >= holeMinX && i < holeMaxX && j >= holeMinZ && j < holeMaxZ) continue
            const h = cellHeight(s, ring.position.x, ring.position.z, i, j, x, z)
            if (!Number.isNaN(h)) return h
          }
        }
      }
      if (apronStep) {
        const i = Math.floor((x - apronX) / apronStep), j = Math.floor((z - apronZ) / apronStep)
        const h = cellHeight(apronStep, apronX, apronZ, i, j, x, z)
        if (!Number.isNaN(h)) return h
      }
      return sampler.heightAt(x, z)
    },
    stats() {
      const levels: number[] = Array(ringCount).fill(1)
      if (apronStep) levels.push(drawnCount - ringCount)
      let drawn = 0
      for (let i = 0; i < drawnCount; i++) drawn += rings[i].geometry.drawRange.count / 3
      return { levels, drawn, full: 2 * (data.resolution - 1) ** 2 }
    },
    dispose() {
      setLimbEase(0, 0, 0)
      for (let i = 0; i < rings.length; i++) {
        cuts[i].attachForDisposal(rings[i].geometry)
        rings[i].geometry.dispose()
      }
      field.dispose()
    },
  }
}
