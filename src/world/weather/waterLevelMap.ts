/**
 * Where the air ends over inland water (#631, audit row A7).
 *
 * The owner's rule for water: same water, same optics, same atmosphere. The volume of lit mist the
 * post chain adds (froxel fog) must stop where a sight line meets water, as #612 made it stop at the
 * sea's surface. The sea is a sphere and its stop is analytic (water/seaShield.ts). Lakes, pools and
 * rivers are not, so they stop by this map: the inland water's surface at rest over the world tile,
 * sampled once when the terrain is built, from the same analytic bodies the physics floats on
 * (ProceduralTerrain.liquidLevelAt).
 *
 * Per cell, half float: the inland surface's height, or SEA (the sea; its stop stays the sphere), or
 * DRY (no water, or ice: ice is opaque and the air ends at it by depth). The post chain samples it once
 * per pixel at the flat place behind the pixel, only where the froxel volume is drawn (Cinematic and
 * Ultra), and stops the air where the sight line crosses that level's shell. A dry or sea cell never
 * shortens the air path, so the sea's result is #612's exactly.
 *
 * Built in the terrain's covered rebuild (never in view); 512 x 512 on any tile, 512 KB of half floats.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, atan, float, fract, length, max, renderGroup, select, sqrt, texture, uniform, vec2, vec3 } from 'three/tsl'
import { curveRadiusNode, curveStateNode } from '../curve'

type N = any // TSL node

/** Cells per side, on any tile. 4 m cells on a 2048 m tile: narrow rivers still land in a cell. */
export const WATER_LEVEL_RES = 512
/** Codes beyond any surface height a world can hold. */
export const WATER_LEVEL_SEA = 60000
export const WATER_LEVEL_DRY = -60000
/** Past this distance a pixel has no bed behind it (the far plane): the sea's sphere alone stops the air. */
export const WATER_LEVEL_BEDLESS = 1e5

const dryTexel = new Uint16Array([THREE.DataUtils.toHalfFloat(WATER_LEVEL_DRY)])
const placeholder = new THREE.DataTexture(dryTexel, 1, 1, THREE.RedFormat, THREE.HalfFloatType)
placeholder.needsUpdate = true
let current: THREE.DataTexture = placeholder

/** The map's texture node: its value is swapped when a world is built, so no shader is rebuilt for it. */
const levelTex: N = texture(placeholder)
/** (1 / tile size, 1 while a map is built, 0, 0). */
const frameValue = new THREE.Vector4(0, 0, 0, 0)
const levelFrame: N = uniform(frameValue).setGroup(renderGroup)

function texelOf(level: number, ground: number, sea: number): number {
  if (!(level > ground)) return WATER_LEVEL_DRY
  if (level <= sea + 1e-3) return WATER_LEVEL_SEA
  return level
}

/**
 * Build the map for a tile `size` metres across from `levelAt` (the liquid surface at rest, -Infinity
 * under ice) and `groundAt`. Returns the milliseconds it took. Call from the terrain's covered rebuild.
 */
export function buildWaterLevelMap(size: number, sea: number, levelAt: (x: number, z: number) => number, groundAt: (x: number, z: number) => number, res = WATER_LEVEL_RES): number {
  const start = performance.now()
  const data = new Uint16Array(res * res)
  const cell = size / res, half = size / 2
  let wet = 0
  for (let j = 0; j < res; j++) {
    const z = -half + (j + 0.5) * cell
    for (let i = 0; i < res; i++) {
      const x = -half + (i + 0.5) * cell
      const v = texelOf(levelAt(x, z), groundAt(x, z), sea)
      if (v !== WATER_LEVEL_DRY && v !== WATER_LEVEL_SEA) wet++
      data[j * res + i] = THREE.DataUtils.toHalfFloat(v)
    }
  }
  const map = new THREE.DataTexture(data, res, res, THREE.RedFormat, THREE.HalfFloatType)
  // Codes must never blend into heights: nearest cells only.
  map.magFilter = map.minFilter = THREE.NearestFilter
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.needsUpdate = true
  if (current !== placeholder) current.dispose()
  current = map
  levelTex.value = map
  frameValue.set(1 / size, wet > 0 ? 1 : 0, 0, 0)
  return performance.now() - start
}

/** Forget the map (a world torn down). */
export function clearWaterLevelMap(): void {
  if (current !== placeholder) current.dispose()
  current = placeholder
  levelTex.value = placeholder
  frameValue.set(0, 0, 0, 0)
}

/**
 * The flat world place behind a drawn point: curve.ts draws the flat tile as a sphere of radius R
 * centred R below the camera's ground point, so the point's angle round that centre is its flat
 * distance over R and its radius less R its height.
 */
export function flatFromDrawn(drawn: N): N {
  const state = curveStateNode as N, R = curveRadiusNode as N
  const out = (drawn as N).toVar() as N
  If(state.z.greaterThan(0), () => {
    const v = drawn.sub(vec3(state.x, R.negate(), state.y)).toVar()
    const across = length(v.xz).max(1e-6).toVar()
    const angle = atan(across, v.y)
    const xz = vec2(state.x, state.y).add(v.xz.div(across).mul(angle.mul(R))).toVar()
    out.assign(vec3(xz.x, length(v).sub(R), xz.y))
  })
  return out
}

/**
 * How far the air reaches along a sight line before inland water: the distance at which the ray from
 * `camPos` along the unit `ray` crosses the water's shell over the flat place behind the pixel at
 * `dist`, or `dist` itself where there is no inland water behind the pixel. Never shorter than the
 * crossing and never longer than `dist`.
 */
export const inlandAirStop = Fn(([camPos, ray, dist]: [N, N, N]) => {
  const out = float(dist).toVar()
  If(levelFrame.y.greaterThan(0.5).and(dist.lessThan(WATER_LEVEL_BEDLESS)), () => {
    const bed = flatFromDrawn(camPos.add(ray.mul(dist))).toVar()
    const code = levelTex.sample(fract(bed.xz.mul(levelFrame.x).add(0.5))).level(float(0)).r.toVar()
    // Inland water only (a height, not a code), and only where the bed lies under it.
    If(code.greaterThan(WATER_LEVEL_DRY / 2).and(code.lessThan(WATER_LEVEL_SEA / 2)).and(bed.y.lessThan(code)), () => {
      const state = curveStateNode as N, R = curveRadiusNode as N
      // The level's shell: a sphere of radius R + level round the drawn centre, or a plane when flat.
      const curved = state.z.greaterThan(0)
      const centre = vec3(state.x, R.negate(), state.y)
      const rel = camPos.sub(centre).toVar()
      const shell = R.add(code)
      const b = rel.dot(ray).toVar()
      const disc = b.mul(b).sub(rel.dot(rel).sub(shell.mul(shell))).toVar()
      const sphereHit = b.negate().sub(sqrt(max(disc, 0)))
      const planeHit = code.sub(camPos.y).div(select(ray.y.abs().greaterThan(1e-6), ray.y, float(-1e-6)))
      const hit = select(curved, select(disc.greaterThan(0), sphereHit, dist), planeHit)
      // A camera already under that water has no air in front of it on this ray; leave the path alone.
      If(hit.greaterThan(0), () => { out.assign(hit.min(dist)) })
    })
  })
  return out
}, { camPos: 'vec3', ray: 'vec3', dist: 'float', return: 'float' })

/** The CPU mirror of a cell's code: what the map stores for a place with this level, ground and sea. */
export const waterLevelTexel = texelOf

type V3 = { x: number; y: number; z: number }

/** flatFromDrawn on the CPU, for a bend at (bx, bz) with radius R (0 or less: flat). */
export function flatFromDrawnCpu(p: V3, bx: number, bz: number, R: number): V3 {
  if (!(R > 0)) return { x: p.x, y: p.y, z: p.z }
  const vx = p.x - bx, vy = p.y + R, vz = p.z - bz
  const across = Math.max(Math.hypot(vx, vz), 1e-6), angle = Math.atan2(across, vy)
  return { x: bx + vx / across * angle * R, y: Math.hypot(vx, vy, vz) - R, z: bz + vz / across * angle * R }
}

/** inlandAirStop on the CPU, given the code the map holds behind the pixel. */
export function inlandAirStopCpu(cam: V3, ray: V3, dist: number, code: number, bx: number, bz: number, R: number): number {
  if (!(dist < WATER_LEVEL_BEDLESS)) return dist
  if (!(code > WATER_LEVEL_DRY / 2 && code < WATER_LEVEL_SEA / 2)) return dist
  const bed = flatFromDrawnCpu({ x: cam.x + ray.x * dist, y: cam.y + ray.y * dist, z: cam.z + ray.z * dist }, bx, bz, R)
  if (!(bed.y < code)) return dist
  let hit: number
  if (R > 0) {
    const rx = cam.x - bx, ry = cam.y + R, rz = cam.z - bz, shell = R + code
    const b = rx * ray.x + ry * ray.y + rz * ray.z
    const disc = b * b - (rx * rx + ry * ry + rz * rz - shell * shell)
    hit = disc > 0 ? -b - Math.sqrt(disc) : dist
  } else {
    hit = (code - cam.y) / (Math.abs(ray.y) > 1e-6 ? ray.y : -1e-6)
  }
  return hit > 0 ? Math.min(hit, dist) : dist
}
