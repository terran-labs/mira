import * as THREE from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { RAPIER } from '../../src/core/physics'
import { avenueNormalSampler } from '../../src/world/architecture/avenueSurface'
import { ARCH_PALETTES, type SpaceBasePlan } from '../../src/world/architecture/grammar'
import { paintOf } from './basePaint'
import { buildMergedSolidBuffer, buildSpaceBaseGeometry, FINISH_PIECE, mergedSolidBufferSteps, OPAQUE_ARCH_ROLES, SPACE_BASE_FINISH, spaceBaseGeometrySteps } from '../../src/world/architecture/meshBuilder'
import { heightfieldDesc } from '../../src/world/terrain/collider'
import { packClipmap, SMOOTH_FLAG } from '../../src/world/terrain/clipmapField'
import { MICRO_FLAG } from '../../src/world/terrain/clipmapMicro'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'

beforeAll(() => RAPIER.init())

it('keeps avenue paving above both facets of the rendered heightfield without changing wheel contact', () => {
  const cell = 4, resolution = 11, size = cell * (resolution - 1)
  const heights = Float32Array.from({ length: resolution ** 2 }, (_, i) => {
    const ix = i % resolution, iz = Math.floor(i / resolution)
    // A saddle in every cell exposes ribbon triangles that bridge the cell's diagonal.
    return ((ix + iz) % 2 ? 1.4 : -1.4) + ix * 0.13 + iz * 0.11
  })
  const data = { cell, resolution, size, heights } as TerrainData
  const sampler = new HeightSampler(data)
  const yaw = 0.72, baseX = 1.15, baseZ = -0.85, baseY = 2.4
  const cos = Math.cos(yaw), sin = Math.sin(yaw)
  const worldXZ = (x: number, z: number) =>
    [baseX + x * cos + z * sin, baseZ - x * sin + z * cos] as const
  const ground = (x: number, z: number) => sampler.heightAt(...worldXZ(x, z)) - baseY
  const plan: SpaceBasePlan = {
    archetype: 'geodesic-overpass',
    title: 'Avenue', subtitle: '', seed: 42, palette: ARCH_PALETTES.utopian,
    footprintRadius: 13, scaleVehiclePose: { x: 0, y: 0, z: 0, yaw: 0 },
    avenueTerrainGrid: { baseX: baseX + size / 2, baseZ: baseZ + size / 2, yaw, cell },
    primitives: [{ kind: 'avenue', halfWidth: 2.7, points: [[-8.4, 0, 0], [0.2, 0, 0], [9.7, 0, 0]] }],
  }
  const built = buildSpaceBaseGeometry(plan, 1, true, ground)
  expect(built.collider.indices).toHaveLength(0)
  const solid = buildMergedSolidBuffer(built)
  const paint = paintOf(solid)
  const concrete = new THREE.Color(plan.palette.deck)
  const vertexNormals = new Map<string, { role: string; normal: THREE.Vector3 }>()
  let offset = 0, sharedRoles = 0
  let brightestLane = -Infinity, darkestShoulder = Infinity
  try {
    for (const role of OPAQUE_ARCH_ROLES) {
      const { positions, normals, avenueRanges } = built.meshes[role]
      if (role === 'accent' || role === 'glow') {
        expect(positions.length).toBeGreaterThan(0)
        for (let i = offset; i < offset + positions.length / 3; i++) {
          expect(paint(i).finish).toBe(SPACE_BASE_FINISH.plain)
        }
      }
      for (let i = 0; i < positions.length; i += 3) {
        const key = Array.from(positions.subarray(i, i + 3), value => Math.round(value * 1e5)).join(',')
        const normal = new THREE.Vector3().fromArray(normals, i)
        const shared = vertexNormals.get(key)
        if (shared) {
          expect(normal.distanceTo(shared.normal)).toBeLessThan(1e-5)
          if (role !== shared.role) sharedRoles++
        } else {
          vertexNormals.set(key, { role, normal })
        }
      }
      for (const { start, end } of avenueRanges ?? []) {
        for (let i = offset + start; i < offset + end; i++) {
          const { r, g, b, surface: [roughness, metalness], finish } = paint(i)
          expect(roughness).toBeGreaterThan(0.85)
          expect(metalness).toBeLessThan(0.05)
          expect(finish).toBe(SPACE_BASE_FINISH.asphalt)
          expect(r + g + b).toBeLessThan(concrete.r + concrete.g + concrete.b)
          const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
          if (role === 'trim') brightestLane = Math.max(brightestLane, luminance)
          if (role === 'deck') darkestShoulder = Math.min(darkestShoulder, luminance)
        }
      }
      offset += positions.length / 3
    }
    expect(sharedRoles).toBeGreaterThan(0)
    expect(Number.isFinite(brightestLane) && Number.isFinite(darkestShoulder)).toBe(true)
    expect(darkestShoulder).toBeGreaterThan(brightestLane)
  } finally {
    solid.dispose()
  }

  // Use the same PlaneGeometry indices as the Lab.
  const groundGeometry = new THREE.PlaneGeometry(size, size, resolution - 1, resolution - 1).rotateX(-Math.PI / 2)
  const positions = groundGeometry.getAttribute('position')
  for (let i = 0; i < heights.length; i++) positions.setY(i, heights[i])
  expect(Array.from(groundGeometry.index!.array.slice(0, 6))).toEqual([0, resolution, 1, resolution, resolution + 1, 1])
  const material = new THREE.MeshBasicMaterial()
  const mesh = new THREE.Mesh(groundGeometry, material)
  const raycaster = new THREE.Raycaster()
  raycaster.ray.direction.set(0, -1, 0)
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  try {
    const collider = world.createCollider(heightfieldDesc(data, 0))
    // Rapier can miss a ray exactly on a shared facet edge. Verify wheel contact independently
    // inside both facets of every cell. The paving checks below still sample every triangle edge.
    for (let iz = 0; iz < resolution - 1; iz++) {
      for (let ix = 0; ix < resolution - 1; ix++) {
        for (const fraction of [0.25, 0.75]) {
          const x = (ix + fraction) * cell - size / 2
          const z = (iz + fraction) * cell - size / 2
          const hit = collider.castRay(new RAPIER.Ray({ x, y: 12, z }, { x: 0, y: -1, z: 0 }), 30, true)
          expect(hit).toBeGreaterThan(0)
          expect(12 - hit).toBeCloseTo(sampler.heightAt(x, z), 4)
        }
      }
    }
    let area = 0, samples = 0
    for (const meshData of Object.values(built.meshes)) {
      const { indices, positions: p } = meshData
      for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
        const twiceArea = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2])
        expect(twiceArea).toBeGreaterThanOrEqual(-1e-6)
        area += twiceArea / 2
        if (twiceArea <= 1e-6) continue
        // A clip vertex can be at the right height even when its triangle crosses a ridge.
        for (const [wa, wb, wc] of [[1, 1, 1], [1, 1, 0], [0, 1, 1], [1, 0, 1]]) {
          const blend = (axis: number) => (wa * p[a + axis] + wb * p[b + axis] + wc * p[c + axis]) / (wa + wb + wc)
          const [x, z] = worldXZ(blend(0), blend(2))
          const y = blend(1) + baseY
          raycaster.ray.origin.set(x, 12, z)
          const rendered = raycaster.intersectObject(mesh)[0]?.point.y
          expect(rendered).toBeDefined()
          expect(rendered!).toBeCloseTo(sampler.heightAt(x, z), 4)
          expect(y - rendered!).toBeGreaterThan(0.004)
          expect(y - rendered!).toBeLessThan(0.013)
          samples++
        }
      }
    }
    expect(samples).toBeGreaterThan(0)
    expect(area).toBeCloseTo((9.7 + 8.4) * 5.4, 3)
  } finally {
    world.free()
    material.dispose()
    groundGeometry.dispose()
  }
})

it('keeps the same terrain normal on both sides of a rotated grid boundary', () => {
  const ground = (x: number, z: number) => x * 0.37 - z * 0.23
  const normalAt = avenueNormalSampler(ground, { baseX: 3, baseZ: 7, yaw: 0.72, cell: 4 })
  const expected = new THREE.Vector3(-0.37, 1, 0.23).normalize()
  for (const point of [[0, 0, 0], [2.1, 8, -3.2], [-8, -3, 6]] as const) {
    expect(new THREE.Vector3(...normalAt([...point])).distanceTo(expected)).toBeLessThan(1e-8)
  }
})

it('makes a long avenue in small pieces, so a base made ahead of a driver never holds the picture (#1511)', () => {
  let asked = 0
  const ground = (x: number, z: number) => { asked++; return Math.sin(x * 0.05) + Math.cos(z * 0.07) }
  const plan: SpaceBasePlan = {
    archetype: 'geodesic-overpass',
    title: 'Avenue', subtitle: '', seed: 42, palette: ARCH_PALETTES.utopian,
    footprintRadius: 200, scaleVehiclePose: { x: 0, y: 0, z: 0, yaw: 0 },
    avenueTerrainGrid: { baseX: 400, baseZ: 400, yaw: 0.72, cell: 4 },
    primitives: [{ kind: 'avenue', halfWidth: 6, points: Array.from({ length: 201 }, (_, i) => [i * 2 - 200, 0, 0] as const) }],
  }
  const job = spaceBaseGeometrySteps(plan, 1, false, ground)
  let most = 0, after = 0
  for (;;) {
    const before = asked, step = job.next()
    most = Math.max(most, asked - before)
    after = asked === before ? after + 1 : 0
    if (!step.done) continue
    // One piece reads the ground for a few metres of the road, not for all 400, and puts together a share of its triangles.
    expect(most).toBeLessThan(asked / 50)
    expect(step.value.triangleCount).toBeGreaterThan(5000)
    expect(after).toBeGreaterThan(step.value.triangleCount / FINISH_PIECE)
    const merging = mergedSolidBufferSteps(step.value)
    let pieces = 0, merged = merging.next()
    for (; !merged.done; pieces++) merged = merging.next()
    merged.value.dispose()
    // Its corners and its faces, each a share at a time.
    expect(pieces).toBeGreaterThan(2 * step.value.triangleCount / FINISH_PIECE)
    return
  }
})

it('disables clipmap bicubic smoothing and micro-displacement under Space Base avenues on Mars and Moon (#542)', () => {
  for (const planet of ['ares', 'moon'] as const) {
    applyPlanet(planet, 1, { nameSeed: 1 })
    const data = generateTerrain(1, { ...currentTerrainSettings(), spaceBases: 2 })
    expect(data.spaceBases?.length ?? 0).toBeGreaterThan(0)
    const rgba = packClipmap(data)
    const n = data.resolution - 1
    const half = data.size * 0.5
    let checkedAvenues = 0
    for (const sb of data.spaceBases ?? []) {
      const cos = Math.cos(sb.yaw), sin = Math.sin(sb.yaw)
      for (const prim of sb.plan?.primitives ?? []) {
        if (prim.kind !== 'avenue') continue
        checkedAvenues++
        for (const pt of prim.points) {
          const wx = sb.x + pt[0] * cos + pt[2] * sin
          const wz = sb.z - pt[0] * sin + pt[2] * cos
          const gx = Math.floor((wx + half) / data.cell)
          const gz = Math.floor((wz + half) / data.cell)
          // Every corner of the heightfield cell beneath an avenue must carry SMOOTH_FLAG = 0 and MICRO_FLAG = 0
          // so terrain ripples (+45 mm) and bicubic smoothing (+10 mm) never poke through the +8 mm avenue surface.
          for (const dz of [0, 1]) {
            for (const dx of [0, 1]) {
              const ix = (((gx + dx) % n) + n) % n
              const iz = (((gz + dz) % n) + n) % n
              const flags = Math.floor(rgba[(iz * n + ix) * 4 + 3])
              expect((flags & SMOOTH_FLAG) === 0, `${planet} smooth flag at (${ix},${iz})`).toBe(true)
              expect((flags & MICRO_FLAG) === 0, `${planet} micro flag at (${ix},${iz})`).toBe(true)
            }
          }
        }
      }
    }
    expect(checkedAvenues).toBeGreaterThan(0)
  }
  applyPlanet('volcanic', 1, { nameSeed: 0 })
})
