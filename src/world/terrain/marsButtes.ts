import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, cameraPosition, color, float, max, mix, mx_noise_float, sin, normalView, normalWorldGeometry, positionView,
  positionWorld, smoothstep, vec3, vec4,
} from 'three/tsl'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { drain, type SliceStep } from '../../core/sliced'
import { applyCurve } from '../curve'
import { outdoorMinimum } from './alpineCliffs/surface'
import type { TerrainData } from './generate'
import { layMarsSites } from './marsSites'
import { SCREE_UNITS_PER_METRE, marsBeds } from './marsBeds'
import { laidOnceSteps, madeGround, settled, skirtLeft } from './madeGround'
import { LOOK_MARS, MARS_COLORS, MARS_RIPPLE_SLOPE_HI, MARS_RIPPLE_SLOPE_LO } from './marsRegolith'
import { marsBasalt, marsRockRoughness, marsTalusSignal, marsWallColour, marsWallRelief } from './marsStrata'
import { paletteFor } from './palettes'
import { ROAD_SHOULDER } from './roadConstants'
import type { HeightSampler } from './sampler'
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
  const laid = yield* laidOnceSteps(sampler, 'mars buttes', () => layMarsSites(made === sampler ? data : made.data, made))
  return settled(sampler, 'mars buttes', laid, ROAD_SHOULDER + 6, skirtLeft)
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
  const drift = Fn(() => marsTalusSignal(sand, dist, normalWorldGeometry, inputs))().toVar()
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
    // Three builds a second terrain program when it finds a normal attribute.
    // The clipmap already reads the packed normal. Keep the original under a
    // different name for the standalone material when the clipmap is disabled.
    const from = ground ? 'normal' : 'marsNormal'
    const to = ground ? 'marsNormal' : 'normal'
    const original = mesh.geometry.getAttribute(from)
    if (original) {
      mesh.geometry.setAttribute(to, original)
      mesh.geometry.deleteAttribute(from)
    }
    mesh.material = material
    mesh.userData.clipmapInset = ground ? 1 : 0
    mesh.receiveShadow = true
  }
}
