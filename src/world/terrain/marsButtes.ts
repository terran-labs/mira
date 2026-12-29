import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, cameraPosition, color, float, max, mix, mx_noise_float, sin, normalView, normalWorldGeometry, positionView,
  positionWorld, smoothstep, vec3, vec4,
} from 'three/tsl'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { drain, type SliceStep } from '../../core/sliced'
import { applyCurve } from '../curve'
import { outdoorMinimum } from './alpineCliffs/surface'
import { nearCavern } from './caves/cavernLayout'
import type { TerrainData } from './generate'
import { MARS_SITE_LIMIT, MARS_SKIRT, SCREE_UNITS_PER_METRE, marsBeds } from './marsBeds'
import { laidOnceSteps, madeGround, settled, skirtLeft } from './madeGround'
import { LOOK_MARS, MARS_COLORS, MARS_RIPPLE_SLOPE_HI, MARS_RIPPLE_SLOPE_LO, MARS_WIND } from './marsRegolith'
import { marsBasalt, marsRockRoughness, marsTalusSignal, marsWallColour, marsWallRelief } from './marsStrata'
import { paletteFor } from './palettes'
import { hash2, subSeed } from './noise'
import { distanceToPolylineCapped } from './raster'
import { ROAD_SHOULDER } from './roadConstants'
import type { HeightSampler } from './sampler'
import { structuralOccupancy } from './sceneryOccupancy'
import { shadeAt } from './seamShift'
import type { OutcropRecipe, TerrainOutcropping, TerrainOutcroppings } from './TerrainOutcroppings'
import { useAdaptiveRoughEnvironment } from './vegBlend'

function enabled(data: TerrainData) {
  return Math.round(data?.settings?.look ?? -1) === LOOK_MARS && (data.settings.marsButtes ?? 1) > 0
}

export function plantMarsButtes(data: TerrainData, sampler: HeightSampler): TerrainOutcropping[] {
  return drain(plant(data, sampler))
}

/** A Mars world's buttes, on its ground as it now is (madeGround.ts): a brush moves the wall it reaches, never the search. */
function* plant(data: TerrainData, sampler: HeightSampler): Generator<SliceStep, TerrainOutcropping[]> {
  if (!enabled(data)) return []
  const made = madeGround(sampler)
  const laid = yield* laidOnceSteps(sampler, 'mars buttes', () => lay(made === sampler ? data : made.data, made))
  return settled(sampler, 'mars buttes', laid, ROAD_SHOULDER + 6, skirtLeft)
}

function* lay(data: TerrainData, sampler: HeightSampler): Generator<SliceStep, TerrainOutcropping[]> {
  const sites: TerrainOutcropping[] = []
  // Includes space bases, monuments, architecture, arches, insets and pads.
  // Preparation runs before the arch is seated. Use the same search on first entry,
  // then let TerrainOutcroppings remove blocked sites without rerolling the rest.
  const occupied = structuralOccupancy(data.worldArch ? { ...data, worldArch: null } : data)
  const seed = subSeed(data.seed, 895)
  const normal = { x: 0, y: 1, z: 0 }
  const wind = -Math.atan2(MARS_WIND[1], MARS_WIND[0])
  const { size } = data

  function seat(x: number, z: number, sx: number, sz: number, top: number, yaw: number, kind: 0 | 1 | 2) {
    x = wrapCoord(x, data.size)
    z = wrapCoord(z, data.size)
    const centre = sampler.heightAndNormalAt(x, z, normal)
    const sy = top - centre
    const yardang = kind === 2
    if (centre < 4 || normal.y < 0.94 || sy < (yardang ? 3 : 12) || sy > sx * 1.5) return
    const radius = 1.34 * Math.max(sx, sz)
    const near = (p: { x: number; z: number }, margin: number) =>
      Math.hypot(wrapDelta(x, p.x, data.size), wrapDelta(z, p.z, data.size)) < radius + margin
    if (occupied.overlaps(x, z, radius, 10) || data.layout.spawns.some(p => near(p, 65))
        || sites.some(p => near(p, p.radius + (yardang ? 6 : 9))) || data.caves?.some(p => near(p, p.clearRadius + 10))
        || nearCavern(data, x, z, radius + 12)) return
    // A foot on the map seam can reach a channel in the adjacent tile.
    const intersects = (points: Parameters<typeof distanceToPolylineCapped>[0], closed: boolean, limit: number) => {
      const hit = (u: number, v: number) => distanceToPolylineCapped(points, closed, u, v, limit) < limit
      if (hit(x, z)) return true
      const nearX = Math.abs(x) + limit > size / 2, nearZ = Math.abs(z) + limit > size / 2
      const u = x - Math.sign(x) * size, v = z - Math.sign(z) * size
      return (nearX && hit(u, z)) || (nearZ && hit(x, v)) || (nearX && nearZ && hit(u, v))
    }
    if ((data.lava.lake && near(data.lava.lake, data.lava.lake.radius + 6))
        || data.lava.pools.some(p => near(p, p.radius + 6))
        || data.lava.rivers.some(r => intersects(r.points, false, radius + r.width + 6))
        || data.roads.some(r => {
          const limit = radius + Math.max(ROAD_SHOULDER, r.width / 2) + 6
          return intersects(r.points, r.closed, limit)
        })) return

    // Survey the ground under both the standing wall and its apron. Reject
    // a bad seat instead of cutting a terrace or moving a road.
    const c = Math.cos(yaw), s = Math.sin(yaw)
    let footMinY = centre, footMaxY = centre
    for (let j = 0; j < 24; j++) {
      const a = j * Math.PI / 12
      for (const r of [0.65, 1.03, 1.25]) {
        const u = sx * r * Math.cos(a), v = sz * r * Math.sin(a)
        const h = sampler.heightAt(x + u * c + v * s, z + v * c - u * s)
        footMinY = Math.min(footMinY, h)
        footMaxY = Math.max(footMaxY, h)
      }
    }
    if (footMinY < 2 || footMaxY - footMinY > sy * (yardang ? 0.85 : 0.58)) return
    sites.push({ x, y: centre, z, sx, sy, sz, radius, yaw, pitch: 0, roll: 0,
      archetype: kind, solid: true, footMinY, footMaxY,
      skirtBottomY: footMinY + MARS_SKIRT * sy, topY: top + sy * (yardang ? 0.42 : 0.08) })
  }

  // Trace downhill from steep ground. A change in gradient above the
  // break gives the surviving rim. Its elevation sets the whole group's cap.
  const goal = 2 + hash2(64, 11, seed) % 2
  let groups = 0
  for (let i = 0; i < 6800 && groups < goal && sites.length <= 6; i++) {
    if ((i & 511) === 511) yield
    const unit = (j: number) => hash2(i, j, seed) / 0x100000000
    const x = (unit(1) - 0.5) * size, z = (unit(2) - 0.5) * size
    const edge = sampler.heightAndNormalAt(x, z, normal)
    if (normal.y > 0.95 || edge < 12) continue
    const d = Math.hypot(normal.x, normal.z)
    const dx = normal.x / d, dz = normal.z / d
    const along = (r: number) => sampler.heightAt(x + r * dx, z + r * dz)
    let cap = edge
    for (let r = 5; r <= 50; r += 5) {
      const up = along(-r)
      if (up < cap + 0.7) break
      cap = up
    }
    if (cap - along(20) < 10) continue
    const fall = cap - along(86)
    if (fall < 15 || fall > 54) continue
    const width = Math.min(45, Math.max(27, 0.87 * fall + 7 + 6 * unit(3)))
    const first = sites.length
    const yaw = Math.atan2(dx, dz)
    // Preserve a clear corridor between remnants. The long axis follows
    // the old cliff, with the more distant remnants losing more rock.
    for (let j = 0; j < 5 && sites.length < first + 3 && sites.length < 8; j++) {
      const side = j === 0 ? 0 : (j % 2 ? -1 : 1) * (j < 3 ? 2.7 : 1.23)
      const advance = j === 0 ? 2.15 : j < 3 ? 3.17 : 4.49
      const sx = width * (j === 0 ? 1 : j < 3 ? 0.87 : 0.74)
      const u = (advance + 0.32 * unit(j + 5)) * width, v = side * width
      seat(x + dx * u + dz * v, z + dz * u - dx * v, sx, sx * (0.75 + unit(j + 15) * 0.23),
        cap, yaw + (unit(j + 10) - 0.5) * 0.6, j === 0 ? 1 : 0)
      if (j === 0 && first === sites.length) break
    }
    if (sites.length < first + 2) sites.length = first
    else groups++
  }

  yield
  // One fleet on an open flat. Stagger the prows independently of spacing.
  // Reject the entire run when a road or rolling ground leaves too few fins.
  const start = sites.length
  const [wx, wz] = MARS_WIND
  for (let i = 0; i < 520; i++) {
    if ((i & 255) === 255) yield
    const unit = (j: number) => hash2(i, 100 + j, seed) / 0x100000000
    const x = (unit(0) - 0.5) * size, z = (unit(1) - 0.5) * size
    if (sampler.heightAndNormalAt(x, z, normal) < 4 || normal.y < 0.993) continue
    const count = Math.min(MARS_SITE_LIMIT - start, 6 + Math.floor(unit(2) * 4))
    for (let j = 0; j < 11 && sites.length < start + count; j++) {
      const across = (j - 5) * 19
      const alongWind = (j % 2 ? -1 : 1) * (16 + 11 * unit(3 + j))
      const px = x + alongWind * wx - across * wz, pz = z + alongWind * wz + across * wx
      const length = 8 + 5 * unit(20 + j)
      seat(px, pz, length, 2.4 + 1.9 * unit(40 + j), sampler.heightAt(px, pz) + 3 + 5 * unit(60 + j), wind, 2)
    }
    if (sites.length >= start + 5 && sites.length >= 8) break
    sites.length = start
  }
  return sites
}

function createMaterial(mobile: boolean) {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.86 })
  material.name = 'Mars iron beds and wind-cut basalt'
  if (mobile) material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material, 0.86)
  const bed = attribute('marsBed', 'vec4')
  // Match the clipmap inset below. Only fallen stones use the two mask
  // bytes for height, and the low byte must never drive patches of sand.
  const fallen = bed.w.greaterThanEqual(0.99).and(bed.y.lessThan(0.5))
  const offset = bed.y.mul(256).add(bed.z).mul(255 / SCREE_UNITS_PER_METRE)
  const surface = fallen.select(vec3(1, 0, offset), vec3(bed.y, bed.z, 0)).toVarying()
  const pal = paletteFor(LOOK_MARS)
  const p = positionWorld, pN = shadeAt(p).toVar()
  const bedPoint = p.add(vec3(0, surface.z, 0))
  const big = mx_noise_float(pN.mul(0.012)).toVarying()
  const huge = mx_noise_float(pN.mul(0.0025)).toVarying()
  const mid = mx_noise_float(pN.mul(0.09)).toVar()
  const dist = p.sub(cameraPosition).length().toVar()
  const fine = Fn(() => {
    const out = float(0).toVar()
    const fade = float(1).sub(smoothstep(140, 220, dist)).toVar()
    If(fade.greaterThan(0.001), () => {
      out.assign(mx_noise_float(pN.mul(0.7)).mul(fade))
    })
    return out
  })().toVar()
  const steepness = float(1).sub(normalWorldGeometry.y)
  // Dust softens the colour at the foot, but a buried cliff is still
  // rock. Only shallow surfaces carry the ground's wind ripple pattern.
  const shallow = float(1).sub(smoothstep(MARS_RIPPLE_SLOPE_LO, MARS_RIPPLE_SLOPE_HI, steepness))
  const wallRock = max(smoothstep(0.12, 0.42, steepness).mul(surface.x.mul(0.7).add(0.3)), bed.w).toVar()
  const basalt = marsBasalt(bedPoint, big, mid, wallRock, wallRock)
  const ms = vec4(0, 0, 0, basalt).toVar()
  const worldFoot = max(p.dFdx().length(), p.dFdy().length()).toVar()
  const resolved = (frequency: number) => float(1).sub(smoothstep(0.25, 0.75, worldFoot.mul(frequency)))
  const inputs = { p: bedPoint, pN, big, mid, fine, ms, worldFoot, resolved, jointedMesh: true }
  const sand = shallow.mul(float(1).sub(surface.x)).mul(float(1).sub(smoothstep(0.18, 0.84, surface.y))).toVar()
  const drift = Fn(() => marsTalusSignal(sand, dist, inputs))().toVar()
  const grain = Fn(() => {
    const grit = float(0).toVar()
    If(dist.lessThan(22), () => {
      const fade = float(1).sub(smoothstep(8, 22, dist)).mul(resolved(7))
      grit.assign(mx_noise_float(pN.mul(vec3(4, 8, 4))).mul(fade))
    })
    return grit
  })().toVar()
  const stone = Fn(() => {
    const soil = mix(color(pal.groundDark), color(pal.groundLight),
      smoothstep(-1.1, 1.1, huge.mul(0.9).add(big.mul(0.45)).add(mid.mul(0.25))))
    const strata = sin(bedPoint.y.mul(0.3).add(big.mul(7)).add(mid.mul(2.5))).mul(0.5).add(0.5)
    const rock = mix(color(pal.rockDark), color(pal.rockLight), strata.mul(0.22).add(mid.mul(0.45)).add(0.35))
    const out = mix(soil, rock, wallRock).toVar()
    marsWallColour(out, wallRock, dist, inputs)
    out.assign(mix(out, color(MARS_COLORS.ochreCrest), drift.y.mul(1.05).clamp(0, 0.44)))
    out.assign(mix(out, color(MARS_COLORS.hematiteTrough), drift.y.mul(-1.15).clamp(0, 0.42)))
    const lag = mix(color(MARS_COLORS.basaltSand), color(MARS_COLORS.charcoalBasalt), fine.mul(0.35).add(0.5).clamp(0, 1))
    const scree = smoothstep(-0.12, 0.62, mid.mul(0.65).add(fine.mul(0.55))).mul(surface.y)
    out.assign(mix(out, lag, drift.z.mul(0.74).add(scree.mul(0.58))))
    const dust = smoothstep(0.06, 0.64, mid.negate().add(fine.mul(0.39))).mul(normalWorldGeometry.y.max(0))
    const ironstone = mix(rock.mul(0.56), lag, float(0.37).add(mid.mul(0.28)))
    out.assign(mix(out, mix(ironstone, soil, dust.mul(0.74)), bed.w.mul(0.52)))
    return out.mul(bed.x).mul(grain.mul(0.10).add(1))
  })()
  material.colorNode = skipInNormalsPrePass(stone, vec3(0.5))
  material.roughnessNode = skipInNormalsPrePass(marsRockRoughness(ms, mid, fine, bed.w), float(0.86))
  material.emissiveNode = skipInNormalsPrePass(outdoorMinimum(normalView).floor, vec3(0))
  const relief = Fn(() => {
    const h = fine.mul(0.035).add(grain.mul(0.012)).add(drift.x.mul(2.35)).toVar()
    marsWallRelief(h, wallRock, dist, inputs, surface.z)
    return h
  })()
  const dx = positionView.dFdx(), dy = positionView.dFdy()
  const a = dy.cross(normalView), b = normalView.cross(dx)
  const det = dx.dot(a)
  const dRx = relief.dFdx(), dRy = relief.dFdy()
  const quadClean = smoothstep(0.08, 0.36, det.abs().div(max(dx.dot(dx), dy.dot(dy)).max(1e-8)))
    .mul(float(1).sub(smoothstep(0.45, 1.2, max(dRx.abs(), dRy.abs()).div(max(dx.length(), dy.length()).max(1e-4)))))
  const slope = a.mul(dRx).add(b.mul(dRy)).mul(det.sign()).mul(quadClean)
  material.normalNode = normalView.mul(det.abs().max(1e-8)).sub(slope).normalize()
  applyCurve(material)
  return { material }
}

export const MARS_OUTCROP_RECIPE: OutcropRecipe = {
  id: 'mars-buttes',
  groupName: 'mars-buttes',
  meshPrefix: 'mars-bed',
  buttresses: 'single',
  matches: enabled,
  plant,
  buildGeometry: () => new THREE.BufferGeometry(),
  buildSite: marsBeds,
  createMaterial,
}

// Open ground uses the terrain atlas across the foot. Higher up, the
// existing packed inset AO channel carries the shade beneath each ledge.
export function refreshMarsGround(outcrops: TerrainOutcroppings, ground: THREE.Material | null) {
  if (outcrops.group.name !== MARS_OUTCROP_RECIPE.groupName || !outcrops.active) return
  const material = ground ?? outcrops.material
  if (!material) return
  for (const child of outcrops.group.children) {
    const mesh = child as THREE.Mesh
    // OutcropBatch has already baked the nonuniform scale and rotation.
    // Its wrap shifts positions only, so these world normals stay valid.
    if (ground && !mesh.geometry.hasAttribute('insetFrame')) {
      const normal = mesh.geometry.getAttribute('normal')
      const bed = mesh.geometry.getAttribute('marsBed')
      const frame = new THREE.BufferAttribute(new Float32Array(normal.count * 4), 4)
      for (let i = 0; i < normal.count; i++) {
        const atlas = 1 - Math.max(bed.getY(i), bed.getZ(i), bed.getW(i))
        const ao = Math.round(bed.getX(i) * 255)
        // The ground shader uses this normal to classify bare rock. At
        // the angle of repose it cuts a contour across the sand. Keep
        // the dust response on the fan and the exact ground at its toe.
        const sand = bed.getY(i) === 0 && bed.getW(i) === 0 ? bed.getZ(i) : 0
        // Lighting normalizes this vector. Length two marks bare rock,
        // with any excess carrying its local bedding offset in metres.
        const cover = bed.getW(i)
        const shift = bed.getY(i) < 0.5
          ? (256 * bed.getY(i) + bed.getZ(i)) * (255 / SCREE_UNITS_PER_METRE)
          : 10 * bed.getZ(i)
        const stone = cover >= 0.99 ? 2 + shift : 1 + cover
        const slope = stone * (1 - 0.65 * sand)
        frame.setXYZW(i, normal.getX(i) * slope, normal.getY(i) * stone, normal.getZ(i) * slope, 2 * ao + atlas)
      }
      mesh.geometry.setAttribute('insetFrame', frame)
    }
    mesh.material = material
    mesh.userData.clipmapInset = ground ? 1 : 0
    mesh.receiveShadow = true
  }
}
