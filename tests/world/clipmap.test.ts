import { expect, it } from 'vitest'
import { Mesh, MeshBasicMaterial, Vector3 } from 'three/webgpu'
import { clipmapSpacing, terrainClipmap } from '../../shared/previewParams'
import { adaptiveTerrainDetail, params, terrainLodBias, terrainLodMaxStep, terrainLodRadius } from '../../shared/params'
import { TERRAIN_LOD_RADII } from '../../shared/terrainLod'
import { presetCell } from '../../src/core/quality'
import { PLANETS } from '../../src/world/planetRecipes'
import { rtinDrawn, rtinOn } from '../../src/world/terrain/rtin/rtinParams'
import { createClipmapLattice } from '../../src/world/terrain/clipmapLattice'
import { reliefHarmonics, reliefProfile } from '../../src/world/terrain/clipmapMicro'
import { createClipmap } from '../../src/world/terrain/clipmap'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { RING_RADIUS as R, ClipmapCutover, ringHole, ringVertex, ringVertexInto, snapRing } from '../../src/world/terrain/clipmapGrid'
import { HeightSampler } from '../../src/world/terrain/sampler'
import type { TerrainData } from '../../src/world/terrain/generate'

it('builds the terrain material nodes before a shader builder is active', () => {
  const { position, normal, viewNormal, volcanic, road } = new ClipmapField().nodes()
  for (const node of [position, normal, viewNormal, volcanic, road]) expect(node.isNode).toBe(true)
})

it('matches the child boundary to the parent hole across positive and negative camera snaps', () => {
  for (const x of [-124.01, -4.001, -2, -0.01, 0, 1.99, 4, 13.01, 1003]) {
    for (const s of [0.5, 1, 2, 4, 8, 16]) {
      const offset = ringHole(x, 2*s)
      expect([0, 1]).toContain(offset)
      for (const side of [-1, 1]) {
        expect(snapRing(x, 2*s)+(offset+side*R/2)*2*s).toBe(snapRing(x,s)+side*R*s)
      }
    }
  }
  for (const s of [0.5, 2, 8]) for (const camera of [-2.001, -1.999, 0.2, 1.99, 2.01]) {
    const camZ = -camera
    const point = (i: number, j: number, step: number) => ringVertex(i,j,step,
      snapRing(camera,step),snapRing(camZ,step),camera,camZ,4096)
    const hx = ringHole(camera,2*s), hz = ringHole(camZ,2*s)
    for (const side of [-1,1]) for (let i = -R; i <= R; i++) {
      const parent = Math.floor(i/2)
      expect(point(i,side*R,s)).toEqual(point(hx+parent,hz+side*R/2,2*s))
      expect(point(side*R,i,s)).toEqual(point(hx+side*R/2,hz+parent,2*s))
    }
  }

})

it('keeps the drivable surface within a centimetre through moving fine-ring transitions and tile wraps', () => {
  const n = 129, size = 512
  // Gentle drivable hills (<= 22 deg everywhere) test strict +/-1 cm parity across fine-ring transitions.
  const heights = Float32Array.from({ length: n*n }, (_,i) =>
    3.5*Math.cos((i%n)*Math.PI/8)*Math.sin(Math.floor(i/n)*Math.PI/4))
  const data = { size, resolution: n, cell: 4, heights, roadDist: new Float32Array(n*n).fill(100),
    volcanic: new Float32Array(n*n) } as TerrainData
  const sampler = new HeightSampler(data)
  const field = new ClipmapField(), material = new MeshBasicMaterial()
  const meshes = createClipmap(data,material,field)
  const previous = clipmapSpacing.value
  try {
    for (const spacing of [0.5,1,2,4]) {
      params.set(clipmapSpacing.def.id, spacing)
      for (const cx of [-255.99, -33.1, 0.01, 255.99, 512.33]) {
        meshes.updateLod(new Vector3(cx,4,1.2))
        // A light on a lattice point must see the same surface as a point just inside its triangle.
        const gridX = Math.round(cx / spacing) * spacing
        expect(meshes.heightAt(gridX, 0)).toBeCloseTo(meshes.heightAt(gridX + 1e-7, 1e-7), 5)
        for (let offset = -22.3; offset < 23; offset += 0.47) {
          const x = cx+offset, z = offset*0.79
          const y = meshes.heightAt(x,z)
          expect(Math.abs(y - sampler.heightAt(x,z))).toBeLessThanOrEqual(0.010001)
          expect(meshes.heightAt(x+size,z-size)).toBeCloseTo(y, 6)
        }
      }
    }
    expect(field.atlas.image.width).toBe(n-1)
    expect(terrainClipmap.def.default).toBe(1)
    expect(terrainClipmap.def.scope).toBe('client')
  } finally {
    params.set(clipmapSpacing.def.id, previous)
    meshes.dispose()
    material.dispose()
  }
})

it('meets across every drawn ring edge, including steep and wrapped ground (#1686)', () => {
  // Exercise the actual triangle sampler from opposite sides. Alternating ridges and gentle
  // slopes test both clamps on the same boundary, without generating whole planets.
  const controls = [adaptiveTerrainDetail, clipmapSpacing, terrainLodRadius, terrainLodBias, rtinOn]
  const previous = controls.map(p => p.value), ready = rtinDrawn.ready
  const profiles = new Map<string, [number, number]>()
  for (const device of ['mobile', 'desktop'] as const) for (const level of [0, 1, 2, 3, 4, 5] as const) {
    const step = Number(presetCell('terrain.clipmapSpacing', level, device))
    const radius = Number(presetCell('terrain.lodRadius', level, device))
    profiles.set(`${step}/${radius}`, [step, radius])
  }
  const material = new MeshBasicMaterial()
  let ms = 0
  try {
    params.set(adaptiveTerrainDetail.def.id, true)
    params.set(rtinOn.def.id, 1)
    rtinDrawn.ready = true
    for (const cell of [2, 4]) {
      const size = 1024, n = size / cell + 1
      const wave = Array.from({ length: n }, (_, i) => Math.sin(i * Math.PI / 8))
      const heights = Float32Array.from({ length: n*n }, (_, i) => 24 + 6 * cell * wave[i%n] * wave[Math.floor(i/n)])
      const data = { size, resolution: n, cell, heights, roadDist: new Float32Array(n*n).fill(100),
        volcanic: new Float32Array(n*n) } as TerrainData
      const field = new ClipmapField(), ground = createClipmap(data, material, field, () => ms)
      try {
        for (const { id, values } of PLANETS) {
          const look = Number(values['terrain.look'])
          field.profile.value.fromArray(reliefProfile(look, size))
          field.harmonics.value.fromArray(reliefHarmonics(look))
          const eye = new Vector3(-size/2 + look - 4.01, 20, size/2 - look * 1.5 + 0.01)
          for (const [step, radius] of profiles.values()) {
            params.set(clipmapSpacing.def.id, step)
            params.set(terrainLodRadius.def.id, radius)
            params.set(terrainLodBias.def.id, look % 2 ? 2 : 0.5)
            for (let i = 0; i < 50; i++) { ms += 50; ground.updateLod(eye) }
            expect(ground.group.userData.radius).toBe(radius)
            let worst = 0
            for (const mesh of ground.group.children) {
              if (!mesh.visible) continue
              const s = mesh.scale.x, r = radius*s, { x, z } = mesh.position
              // The terminal ring ends at exact heightfield nodes. Far chunks cover the
              // boundary from below, so check the unlowered reference there, not the sink.
              const delta = 1e-6
              for (let k = -radius; k <= radius; k++) for (const sign of [-1, 1]) {
                const a = x + sign*r, b = z + sign*r, u = x + k*s, v = z + k*s
                const dx = ground.heightAt(a - delta, v) - ground.heightAt(a + delta, v)
                const dz = ground.heightAt(u, b - delta) - ground.heightAt(u, b + delta)
                worst = Math.max(worst, Math.abs(dx), Math.abs(dz))
              }
            }
            expect(worst, `${id} cell=${cell} step=${step} radius=${radius}`).toBeLessThan(0.0001)
          }
        }
      } finally { ground.dispose() }
    }
  } finally {
    rtinDrawn.ready = ready
    controls.forEach((p, i) => params.set(p.def.id, previous[i]))
    material.dispose()
  }
})

it('draws every ring cell once and leaves exactly the snapped child hole at every rung', () => {
  const { grid, index, rings } = createClipmapLattice()
  for (const radius of TERRAIN_LOD_RADII) {
    for (const [trim, range] of rings.get(radius)!.entries()) {
      const side = 2 * radius, cells = new Uint8Array(side * side)
      let valid = true
      for (let k = range.start; k < range.start + range.count; k += 6) {
        const a = index.getX(k), x = grid.getX(a), z = grid.getZ(a)
        valid &&= x >= -radius && x < radius && z >= -radius && z < radius
        cells[(z + radius) * side + x + radius]++
      }
      for (let z = -radius; z < radius; z++) for (let x = -radius; x < radius; x++) {
        const hole = trim < 4 && x >= (trim & 1) - radius / 2 && x < (trim & 1) + radius / 2 &&
          z >= (trim >> 1) - radius / 2 && z < (trim >> 1) + radius / 2
        valid &&= cells[(z + radius) * side + x + radius] === (hole ? 0 : 1)
      }
      expect(valid, `radius ${radius}, trim ${trim}`).toBe(true)
    }
  }
})

it('covers a wrapped planet with capped cells and samples its rendered triangles as the camera moves', () => {
  const size = 4096, n = 257, cell = size / (n - 1), half = size / 2
  const data = { size, resolution: n, cell, heights: Float32Array.from({ length: n*n }, (_, i) =>
    21 * Math.sin((i % n) * Math.PI / 8) * Math.cos(Math.floor(i / n) * Math.PI / 16)),
    roadDist: new Float32Array(n*n), volcanic: new Float32Array(n*n) } as TerrainData
  const field = new ClipmapField(), material = new MeshBasicMaterial()
  let now = 0
  const terrain = createClipmap(data, material, field, () => now), sampler = new HeightSampler(data)
  const controls = [adaptiveTerrainDetail, clipmapSpacing, terrainLodRadius, terrainLodMaxStep, terrainLodBias]
  const previous = controls.map(p => p.value)
  const camera = new Vector3()
  try {
    params.set(adaptiveTerrainDetail.def.id, true)
    params.set(clipmapSpacing.def.id, 4)
    const pool = terrain.group.children as Mesh[]
    const index = pool[0].geometry.index!, position = pool[0].geometry.getAttribute('position')
    const initial = pool.slice()
    for (const radius of TERRAIN_LOD_RADII) for (const cap of [16, 32, 64]) {
      params.set(terrainLodRadius.def.id, radius)
      params.set(terrainLodMaxStep.def.id, cap)
      params.set(terrainLodBias.def.id, radius % 32 ? 0.5 : 2)
      for (const cx of [-half - 0.2, 0.3, half + 1.1]) {
        camera.set(cx, 20, -cx * 0.7)
        for (let frame = 0; frame < 120; frame++) { now += 17; terrain.updateLod(camera) }
        expect(terrain.group.userData.radius).toBe(radius)
        let area = 0, drawn = 0
        for (const mesh of pool) {
          expect(mesh.geometry.index).toBe(index)
          expect(mesh.geometry.getAttribute('position')).toBe(position)
          if (!mesh.visible) continue
          const step = mesh.scale.x
          expect(step).toBeLessThanOrEqual(cap)
          const { start, count } = mesh.geometry.drawRange
          drawn += count / 3
          const coords = (k: number) => {
            const v = index.getX(k), ix = position.getX(v), iz = position.getZ(v)
            const x = mesh.position.x + ix*step, z = mesh.position.z + iz*step
            const d = Math.max(Math.abs(x - camera.x), Math.abs(z - camera.z)) / step
            const { x: from, y: to } = field.morphBand.value
            const t = step * 2 > cap ? 0 : Math.min(1, Math.max(0, (d-from)/(to-from)))
            const blend = t * t * (3-2*t)
            return {
              x: Math.max(camera.x-half, Math.min(camera.x+half, x-(ix & 1)*(1-2*(iz & 1))*blend*step)),
              z: Math.max(camera.z-half, Math.min(camera.z+half, z-(iz & 1)*blend*step)),
            }
          }
          // Integrate projected quad areas. Clamped fringe cells may have zero area.
          const loc = mesh.position
          for (let k = start; k < start + count; k += 6) {
            const a = index.getX(k), x = loc.x + position.getX(a)*step, z = loc.z + position.getZ(a)*step
            area += Math.max(0, Math.min(x+step,camera.x+half)-Math.max(x,camera.x-half)) *
              Math.max(0, Math.min(z+step,camera.z+half)-Math.max(z,camera.z-half))
          }
          for (let k = start; k < start + count; k += 3 * Math.max(1,Math.floor(count/93))) {
            const a = coords(k), b = coords(k+1), c = coords(k+2)
            const det = (b.x-a.x)*(c.z-a.z) - (c.x-a.x)*(b.z-a.z)
            if (Math.abs(det) < 1e-8) continue
            const x = (a.x+b.x+c.x)/3, z = (a.z+b.z+c.z)/3
            const y = (sampler.heightAt(a.x,a.z)+sampler.heightAt(b.x,b.z)+sampler.heightAt(c.x,c.z))/3
            const actual = terrain.heightAt(x,z)
            if (Math.abs(actual-y) > 1e-6 || Math.abs(terrain.heightAt(x+size,z-size)-y) > 1e-6)
              throw new Error(`Ground effect missed a rendered triangle: R${radius}, cap ${cap}, step ${step}, ${x}/${z}`)
          }
        }
        expect(area).toBeCloseTo(size * size, 4)
        expect(terrain.stats().drawn).toBe(drawn)
        expect(pool.length).toBe(initial.length)
      }
    }
    params.set(adaptiveTerrainDetail.def.id, false)
    terrain.updateLod(camera)
    expect(terrain.group.userData.radius).toBe(R)
    expect(terrain.group.userData.maxStep).toBe(0)
  } finally {
    controls.forEach((p, i) => params.set(p.def.id, previous[i]))
    terrain.dispose()
    material.dispose()
  }
})

it('exchanges radius rungs only when the old and new topology have the same surface', () => {
  const size = 1024, n = 257, cell = 4
  const data = { size, resolution: n, cell, heights: Float32Array.from({ length: n*n }, (_, i) =>
    11 * Math.sin(i%n*Math.PI/8) * Math.cos(Math.floor(i/n)*Math.PI/8)),
    roadDist: new Float32Array(n*n), volcanic: new Float32Array(n*n) } as TerrainData
  const material = new MeshBasicMaterial(), field = new ClipmapField()
  const camera = new Vector3(-27.125, 0, 36.375)
  const controls = [adaptiveTerrainDetail, clipmapSpacing, terrainLodRadius, terrainLodMaxStep, terrainLodBias]
  const previous = controls.map(p => p.value)
  let now = 0
  params.set(adaptiveTerrainDetail.def.id, true)
  params.set(clipmapSpacing.def.id, 2)
  params.set(terrainLodRadius.def.id, 32)
  params.set(terrainLodMaxStep.def.id, 16)
  params.set(terrainLodBias.def.id, 2)
  const terrain = createClipmap(data, material, field, () => now)
  terrain.updateLod(camera)
  const heights = () => Array.from({ length: 160 }, (_, i) =>
    terrain.heightAt(camera.x + (i-80)*5.8, camera.z + (i%17-8)*29.4))
  try {
    for (const target of [96, 32]) {
      params.set(terrainLodRadius.def.id, target)
      let swaps = 0
      for (let i = 0; i < 140; i++) {
        const old = terrain.group.userData.radius, band = field.morphBand.value.clone(), before = heights()
        now += 17
        terrain.updateLod(camera)
        if (old === terrain.group.userData.radius) continue
        swaps++
        expect(field.morphBand.value).toEqual(band)
        expect(Math.max(...heights().map((h, j) => Math.abs(h-before[j])))).toBeLessThan(1e-7)
      }
      expect(terrain.group.userData.radius).toBe(target)
      expect(swaps).toBe(TERRAIN_LOD_RADII.length - 1)
    }
  } finally {
    controls.forEach((p, i) => params.set(p.def.id, previous[i]))
    terrain.dispose()
    material.dispose()
  }
})

it('welds each transitioning edge to both a normal parent and a capped apron at every radius', () => {
  const band = new ClipmapCutover(), child = {x: 0,z: 0}, parent = {x: 0,z: 0}
  let worst = 0
  for (const radius of TERRAIN_LOD_RADII) for (const bias of [0.5, 1, 2]) {
    band.settle(radius, bias)
    for (const step of [0.5, 8]) for (const eye of [-1024.01, -0.01, 15.99, 1024.2]) {
      const cx = eye, cz = -eye, px = snapRing(cx,step), pz = snapRing(cz,step)
      for (const cap of [false,true]) for (const side of [-1,1]) for (let i = -radius; i <= radius; i++) {
        const ox = cap ? px : snapRing(cx, 2*step), oz = cap ? pz : snapRing(cz, 2*step)
        const hx = cap ? 0 : ringHole(cx,2*step), hz = cap ? 0 : ringHole(cz,2*step)
        for (const vertical of [false,true]) {
          const ix = vertical ? radius*side : i, iz = vertical ? i : radius*side
          ringVertexInto(ix,iz,step,px,pz,cx,cz,2048,child,band.start,band.end)
          ringVertexInto(hx+Math.floor(ix/2), hz+Math.floor(iz/2), 2*step, ox,oz,cx,cz,2048,parent,band.start,band.end,!cap)
          worst = Math.max(worst, Math.abs(child.x-parent.x), Math.abs(child.z-parent.z))
        }
      }
    }
  }
  expect(worst).toBe(0)
})
