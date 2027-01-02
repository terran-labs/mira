/**
 * Ice under a lead's water on a phone (#1019), src/world/terrain/sunkIce.ts.
 *
 * The bugs these catch: the water closing over a slab's wall, so the slab is a white sheet on black water;
 * the water clearing where there is no wall (past the near rim of the slab a player stands on, at a turn or
 * lean the slab does not have, or in the pale notched fringe that stood round every slab's foot); and the edge distance, with its loop over every lead, worked out twice.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { updateCurve } from '../../src/world/curve'
import { Floes } from '../../src/world/terrain/floes/Floes'
import { FLOE_DRIFT_SHAPES, FLOE_SHAPES, TONGUE_RADIUS, TONGUE_SHAPE, floeInside } from '../../src/world/terrain/floes/shape'
import { FLOE_FREEBOARD, FLOE_THICKNESS, type FloePlan } from '../../src/world/terrain/floes/plan'
import { buildFloeGeometry } from '../../src/world/terrain/floes/geometry'
import { seaLeadSlabs } from '../../src/world/terrain/seaIce'
import { SLABS, SUNK_SIZE, clearSlab, setSlab, slabDepthCpu } from '../../src/world/terrain/sunkIce'
import { createLeadWater } from '../../src/world/terrain/volcanics'

afterEach(() => { params.set(qualityProfile.def.id, qualityProfile.def.default) })

const vecs = () => Array.from({ length: SUNK_SIZE + 3 }, () => new THREE.Vector4())
/** Every outline at the sizes it comes in: slabs adrift from small to giant, a tongue only at its own. */
const SIZES = [...Array.from({ length: FLOE_DRIFT_SHAPES }, (_, shape) => [6, 15, 40].map(r => [shape, r] as const)).flat(), [TONGUE_SHAPE, TONGUE_RADIUS] as const]
/** Metres each way from a tongue's middle its sides stand in open water: past that lie the firm ice and the slab's rim. */
const OPEN = 12
/** Metres down to the sea bed: what is seen where no ice is. */
const BED = 20
/** Metres (x, z) lies inside the slab's outline. */
const inside = (shape: number, r: number, yaw: number, x: number, z: number): number => {
  const c = Math.cos(yaw), s = Math.sin(yaw)
  return floeInside(shape, (x * c + z * s) / r, (-x * s + z * c) / r) * r
}

describe('ice under the water on a phone', () => {
  it('is found where the line of sight meets the wall, on every shape, size and turn', () => {
    const data = vecs()
    let seen = 0, worst = 0
    for (const [shape, r] of SIZES) for (const yaw of [0, 0.7, 2.9, -2]) {
      const slot = shape % SLABS, cx = 300 + 7 * shape, cz = -180
      for (let s = 0; s < SLABS; s++) clearSlab(data, 3, s)
      setSlab(data, 3, slot, shape, cx, cz, r, yaw, 0.5, 0, 0)
      for (let b = 0; b < 48; b++) for (const down of [0.35, 0.6, 1]) {
        // An eye outside the slab, looking at its middle: the water it sees the wall through lies before the rim.
        const a = b * Math.PI / 24, ux = Math.cos(a), uz = Math.sin(a)
        let rim = r; while (rim > 0 && inside(shape, r, yaw, ux * rim, uz * rim) < 0) rim -= 0.005
        if (shape === TONGUE_SHAPE && Math.abs(ux * Math.cos(yaw) + uz * Math.sin(yaw)) * rim > OPEN) continue
        rim *= 0.986 // the drawn wall stands back a little under the snow
        for (const depth of [0.1, 0.4, 0.7]) {
          const out = rim + depth / Math.tan(down)
          const found = slabDepthCpu(data, 3, cx + ux * out, cz + uz * out, ux * Math.cos(down), Math.sin(down), uz * Math.cos(down), BED)
          worst = Math.max(worst, Math.abs(found - depth)); seen++
        }
      }
    }
    expect(seen, 'the tongue too').toBeGreaterThan(FLOE_DRIFT_SHAPES * 3 * 4 * 48 * 3 * 3)
    // On a slab 80 metres across. A third of a metre of this water hides a twentieth of what is under it.
    expect(worst).toBeLessThan(0.4)
  })

  it('is not found looking away from the slab, below its foot, or with no slab near', () => {
    const data = vecs(), r = 20, eye = (down: number, way: number) => [way * Math.cos(down), Math.sin(down), 0] as const
    for (let s = 0; s < SLABS; s++) clearSlab(data, 0, s)
    expect(slabDepthCpu(data, 0, 0, 0, ...eye(0.5, 1), BED)).toBe(BED)
    setSlab(data, 0, 2, 1, 0, 0, r, 0, 0.5, 0, 0)
    let rim = r; while (inside(1, r, 0, rim, 0) < 0) rim -= 0.005
    // From the slab, over its near rim: the open sea.
    expect(slabDepthCpu(data, 0, rim + 0.3, 0, ...eye(0.5, -1), BED)).toBe(BED)
    // The line of sight passes under the foot, which is less than the slab's thickness down.
    expect(slabDepthCpu(data, 0, rim + (FLOE_THICKNESS - 0.4) / Math.tan(0.8), 0, ...eye(0.8, 1), BED)).toBe(BED)
    expect(slabDepthCpu(data, 0, 200, 0, ...eye(0.5, 1), BED)).toBe(BED)
  })

  it('is not looked for behind the white shelf of the firm ice, where only a tongue stands', () => {
    // The bug: a hard-edged white wedge in the water beside the tongue's root, the shelf seen through water cleared for the wall behind it.
    const data = vecs(), down = 0.5
    for (let s = 0; s < SLABS; s++) clearSlab(data, 0, s)
    setSlab(data, 0, 0, TONGUE_SHAPE, 0, 0, TONGUE_RADIUS, 0, 0.5, 0, 0)
    let rim = TONGUE_RADIUS; while (inside(TONGUE_SHAPE, TONGUE_RADIUS, 0, 0, rim) < 0) rim -= 0.005
    const found = (edge: number) => slabDepthCpu(data, 0, 0, rim * 0.986 + 0.5 / Math.tan(down), 0, Math.sin(down), Math.cos(down), BED, edge)
    expect(found(-2)).toBe(BED)
    expect(found(-30)).toBeCloseTo(0.5, 0)
  })

  it('is the slab\'s own top where a lean has put its rim under water', () => {
    const data = vecs(), r = 10, lean = 0.12
    for (let s = 0; s < SLABS; s++) clearSlab(data, 0, s)
    setSlab(data, 0, 0, 2, 50, 50, r, 1.1, 0.5, -lean, 0)
    const eye = [0.8, 0.6, 0] as const
    expect(slabDepthCpu(data, 0, 50 + 6.5, 50, ...eye, BED)).toBeCloseTo((6.5 * lean - 0.5) / (1 + lean * eye[0] / eye[1]), 5)
    // The other side stands clear of the sea.
    expect(slabDepthCpu(data, 0, 50 - 5, 50, ...eye, BED)).toBeCloseTo(0, 5)
  })

  it.each(['tongue', 'drifting slab'])('sees the nearer wall on both sides of a %s beside a large slab', kind => {
    // The Glacial shore view in the tongue's frame. Also put two free slabs within sight of the same water.
    const tongue = kind === 'tongue', shape = tongue ? TONGUE_SHAPE : 1, r = tongue ? TONGUE_RADIUS : 14
    const pair = vecs()
    for (let i = 0; i < SLABS; i++) clearSlab(pair, 0, i)
    setSlab(pair, 0, 3, shape, 0, 0, r, 0, 0.22, 0.0135, 0)
    setSlab(pair, 0, 1, 0, 32.62, 0, 27, -1.414, 1.78, 0.073, 0)
    const alone = (without: number) => {
      const data = pair.map(v => v.clone())
      clearSlab(data, 0, without)
      return data
    }
    const first = alone(1), second = alone(3)
    for (const side of [-1, 1]) {
      let hits = 0
      for (let x = 13.75; x >= -14.25; x -= 0.25) {
        if (inside(shape, r, 0, x, 0) < 0) continue
        let rim = r
        while (rim > 0 && inside(shape, r, 0, x, side * rim) < 0) rim -= 0.01
        const z = side * (rim + 0.55)
        const eye = new THREE.Vector3(7.75 - x, 3.4, side * 12 - z).normalize()
        const depth = (data: THREE.Vector4[]) => slabDepthCpu(data, 0, x, z, eye.x, eye.y, eye.z, BED)
        const near = Math.min(depth(first), depth(second))
        if (near < BED) hits++
        expect(depth(pair), `side ${side}, x ${x}`).toBeCloseTo(near, 5)
      }
      expect(hits).toBeGreaterThan(0)
    }
  })

  it('clears over the wall that is drawn and closes where the wall ends, level and tilted, from the sea and from the slab', () => {
    // Rays from an eye through the water at the drawn slab, as the phone's picture has them.
    const views: [shape: number, r: number, leanX: number, eye: number[], at: number[]][] = [
      [1, 39.6, 0, [33, 3.4, 38], [22, 0, 30]], [1, 39.6, 0, [58, 6, 30], [30, 0, 22]], [0, 10, 0, [17, 3.5, 8], [5, 0, 2]],
      [0, 10, -0.17, [17, 3.5, 8], [5, 0, 2]], [0, 10, -0.17, [-2, 3.2, 0], [9, 0, 1]],
    ]
    const W = 96, H = 44, p = new THREE.Vector3()
    for (const [shape, r, lean, eye, at] of views) {
      const g = buildFloeGeometry(shape, 0, r), v = g.positions.slice(), data = vecs()
      for (let i = 0; i < v.length; i += 3) { v[i] *= r; v[i + 2] *= r; v[i + 1] += FLOE_FREEBOARD + lean * v[i] }
      for (let s = 0; s < SLABS; s++) clearSlab(data, 0, s)
      setSlab(data, 0, 1, shape, 0, 0, r, 0, FLOE_FREEBOARD, lean, 0)
      const camera = new THREE.PerspectiveCamera(60, W / H, 0.1, 500)
      camera.position.fromArray(eye); camera.lookAt(at[0], at[1], at[2]); camera.updateMatrixWorld()
      const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(v, 3))), ray = new THREE.Raycaster()
      mesh.geometry.setIndex(new THREE.BufferAttribute(g.indices.subarray(g.ranges[0].start, g.ranges[0].start + g.ranges[0].count), 1))
      let wall = 0, hidden = 0, bare = 0
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const dir = p.set((x + 0.5) / W * 2 - 1, 1 - (y + 0.5) / H * 2, 0.5).unproject(camera).sub(camera.position).normalize()
        if (dir.y > -0.01) continue
        const reach = eye[1] / -dir.y, wx = eye[0] + dir.x * reach, wz = eye[2] + dir.z * reach
        if (Math.hypot(wx, wz) > r + 12) continue
        ray.set(camera.position, dir)
        const hit = ray.intersectObject(mesh)[0]
        if (hit && hit.distance < reach) continue
        const found = slabDepthCpu(data, 0, wx, wz, -dir.x, -dir.y, -dir.z, BED)
        if (hit && hit.point.y > -1) { wall++; if (found > 2.5) hidden++ } else if (!hit && found < 2) bare++
      }
      const view = `shape ${shape}, ${r} m, lean ${lean}`
      expect(wall, view).toBeGreaterThan(40)
      expect(hidden / wall, `${view}: wall the water closes over`).toBeLessThan(0.1)
      expect(bare / wall, `${view}: water cleared over no ice`).toBeLessThan(0.1)
    }
  })

  it('is told of the slabs nearest the camera as they lie, over the edge of the world map too, and of none once they are gone', () => {
    params.set(qualityProfile.def.id, 1)
    const water = createLeadWater(), size = 2048, n = 7
    // A row of slabs over the seam: the camera beside the fourth.
    const f32 = (f: (i: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i))
    const plan: FloePlan = { count: n, size, sea: 3, homeX: Float64Array.from({ length: n }, (_, i) => ((900 + 50 * i + 1024) % size) - 1024), homeZ: new Float64Array(n), radius: f32(i => 8 + i),
      shape: Uint8Array.from({ length: n }, (_, i) => i % FLOE_SHAPES), amp: f32(() => 0), rate: f32(() => 0), phaseA: f32(() => 0), phaseB: f32(() => 0), yaw: f32(i => i * 0.9), swing: f32(() => 0), swingRate: f32(() => 0), swingPhase: f32(() => 0) }
    const camera = new THREE.Vector3(1050, 6, 30)
    updateCurve(camera, size)
    const floes = new Floes(new THREE.Scene(), { plan: () => plan, revision: () => 1, roomTime: () => 0, riders: () => [], view: out => out.copy(camera),
      tuning: () => ({ tipGiant: 3, tipSmall: 8, refMass: 100, period: 3, damping: 0.5, giantRadius: 40, gravity: 9.81 }) }, null)
    try {
      floes.update()
      const { data, base } = seaLeadSlabs()!, down = 0.6
      // From the camera's side, each of the four nearest shows its wall 40 cm down, on the camera's side of the seam.
      for (const i of [2, 3, 4, 5]) {
        const x = 900 + 50 * i, r = plan.radius[i], yaw = plan.yaw[i]
        let rim = r; while (inside(plan.shape[i], r, yaw, 0, rim) < 0) rim -= 0.005
        const found = slabDepthCpu(data, base, x, rim + 0.4 / Math.tan(down), 0, Math.sin(down), Math.cos(down), BED)
        expect(Math.abs(found - 0.4), `slab ${i}`).toBeLessThan(0.4)
      }
      expect(data[base + 3].x).toBeCloseTo(FLOE_FREEBOARD, 1)
      floes.dispose()
      expect(slabDepthCpu(data, base, 1050, 0, 0, 1, 0, BED)).toBe(BED)
    } finally { water.material.dispose() }
  })
})
