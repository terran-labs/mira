import * as T from 'three/webgpu'
import { nearestImage } from '../../../shared/wrap'
import { clipmapSpacing, microDisplacement, microDisplacementScale } from '../../../shared/previewParams'
import { seaLevel } from '../seaLevel'
import { MICRO_FLAG, MICRO_HEIGHT, MICRO_FADE_START } from './clipmapMicro'
import { bicubicElevation } from './bicubic'
import { MORPH_START, RING_RADIUS as R, ringHole, ringIndices, ringVertex, snapRing } from './clipmapGrid'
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
  const updateLod = (camera: T.Vector3) => {
    field.eye.value.set(camera.x, camera.z)
    // Dyadic subdivisions of a physics cell preserve its triangle edges in the inner grid.
    const finest = data.cell / 2 ** Math.max(0, Math.round(Math.log2(data.cell / clipmapSpacing.value)))
    field.smooth.value = finest < data.cell ? 1 : 0
    field.finest.value = finest
    field.microGain.value = finest <= 1 ? microDisplacement.value * microDisplacementScale.value : 0
    field.sea.value = seaLevel()
    let count = 0
    for (let step = finest; ; step *= 2) {
      const trim = count ? ringHole(camera.x, step) + 2 * ringHole(camera.z, step) : 4
      let ring = rings[count++]
      if (!ring) {
        ring = new T.Mesh(geometries[trim], material)
        ring.name = 'terrain-clipmap-ring'
        ring.receiveShadow = true
        ring.frustumCulled = false
        rings.push(ring)
        group.add(ring)
      }
      ring.visible = true
      ring.geometry = geometries[trim]
      ring.scale.set(step, 1, step)
      ring.position.set(snapRing(camera.x, step), 0, snapRing(camera.z, step))
      if ((R - 2) * step >= data.size / 2) break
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
  const vertex = (ring: T.Mesh, ix: number, iz: number) => {
    const s = ring.scale.x
    const eye = field.eye.value
    const { x, z } = ringVertex(ix, iz, s, ring.position.x, ring.position.z, eye.x, eye.y, data.size / 2)
    let y = sampler.heightAt(x, z)
    if (s < data.cell) {
      const gx = (x+data.size/2)/data.cell, gz = (z+data.size/2)/data.cell
      const n = data.resolution-1
      const pixel = (i: number, j: number, flag: number) => Math.floor(field.atlas.image.data![4*((j%n+n)%n*n+(i%n+n)%n)+3] / flag) % 2
      const i = Math.floor(gx), j = Math.floor(gz), u = gx-i, v = gz-j
      const mask = (flag: number) => u+v <= 1 ? pixel(i,j,flag)*(1-u-v)+pixel(i+1,j,flag)*u+pixel(i,j+1,flag)*v :
        pixel(i+1,j+1,flag)*(u+v-1)+pixel(i,j+1,flag)*(1-u)+pixel(i+1,j,flag)*(1-v)
      const base = y
      if (mask(SMOOTH_FLAG) > 0.999) y += Math.max(-0.01, Math.min(0.01, bicubicElevation(data,gx,gz)-y))
      if (s === field.finest.value && field.microGain.value > 0) {
        const distance = Math.max(Math.abs(x-eye.x), Math.abs(z-eye.y))/s
        const range = 1 - T.MathUtils.smoothstep(distance, MICRO_FADE_START, MORPH_START)
        const shore = T.MathUtils.smoothstep(base-field.sea.value, 1, 4)
        const k = field.profile.value
        const bend = Math.sin(x*k.z+z*k.w)
        const phase = x*k.x+z*k.y+1.5*bend
        const { x: second, y: cross } = field.harmonics.value
        const wave = (1-second-cross)*Math.sin(phase) + second*Math.sin(2*phase) + cross*bend
        y += MICRO_HEIGHT * field.microGain.value * mask(MICRO_FLAG) * range * shore * wave
      }
    }
    return {x,y,z}
  }
  return {
    group, updateLod, updateSteps,
    update(next) { for (const _ of updateSteps(next)) { /* synchronous rebuild */ } },
    setLodDistances() { /* spacing follows the graphics preset directly */ },
    heightAt(rawX, rawZ) {
      const x = nearestImage(rawX, field.eye.value.x, data.size)
      const z = nearestImage(rawZ, field.eye.value.y, data.size)
      const finest = rings[0].scale.x
      const distance = Math.max(Math.abs(x-field.eye.value.x), Math.abs(z-field.eye.value.y))
      if (finest === data.cell && distance < (MORPH_START-1)*finest) return sampler.heightAt(x,z)
      for (let level = 0; level < rings.length; level++) {
        const ring = rings[level]
        if (!ring.visible) continue
        const s = ring.scale.x, ix = Math.floor((x-ring.position.x)/s), iz = Math.floor((z-ring.position.z)/s)
        const hx = ringHole(field.eye.value.x,s), hz = ringHole(field.eye.value.y,s)
        // Away from the morph strip the first cell contains the point. A moving
        // vertex can shift its triangle by at most one cell along either axis.
        for (const jOffset of CELL_OFFSETS) {
          const j = iz + jOffset
          if (j < -R || j >= R) continue
          for (const iOffset of CELL_OFFSETS) {
            const i = ix + iOffset
            if (i < -R || i >= R) continue
            if (level && i >= hx-R/2 && i < hx+R/2 && j >= hz-R/2 && j < hz+R/2) continue
            const a=vertex(ring,i,j), b=vertex(ring,i+1,j), c=vertex(ring,i,j+1), d=vertex(ring,i+1,j+1)
            for (const [p,q,r] of [[a,b,c],[d,c,b]]) {
              const det=(q.x-p.x)*(r.z-p.z)-(q.z-p.z)*(r.x-p.x)
              if (det <= 0) continue
              const u=((x-p.x)*(r.z-p.z)-(z-p.z)*(r.x-p.x))/det
              const v=((q.x-p.x)*(z-p.z)-(q.z-p.z)*(x-p.x))/det
              if (u >= -1e-9 && v >= -1e-9 && u+v <= 1+1e-9) return p.y+(q.y-p.y)*u+(r.y-p.y)*v
            }
          }
        }
      }
      return sampler.heightAt(x,z)
    },
    stats() {
      const levels = rings.filter(r => r.visible).map(() => 1)
      return { levels, drawn: rings.reduce((n,r) => n+(r.visible ? r.geometry.index!.count/3 : 0),0),
        full: 2*(data.resolution-1)**2 }
    },
    dispose() { for (const g of geometries) g.dispose(); field.atlas.dispose() },
  }
}
