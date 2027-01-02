import { Vector3, Vector4 } from 'three/webgpu'
import { Fn, If, cos, float, max, mix, renderGroup, sin, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { params } from '../../../shared/params'
import { effectiveGroundCoverGridN } from '../../core/captureLimits'
import type { GroundNode } from './material'
import { fireGroundLook } from './pbrTerrainPackRegistry'
import { fireLook, greenCover, type FireLook } from './fireLook'

// Sample the planting rule at its two elevation limits. The same shader
// and pack serve open groves, dense fern beds and exposed cut banks.
const ground: Record<FireLook, { beds: number; humus: number }> = {
  A: { beds: 1 / 3, humus: .57 },
  B: { beds: 1 / 3, humus: 1 },
  C: { beds: 1, humus: 1 },
}
const look = fireLook()
const ridge = greenCover(1, 1, 78, look)
const floorLook = uniform(new Vector4(ridge, greenCover(1, 1, 18, look) - ridge, ground[look].beds, ground[look].humus))
// Area weighted colour of the far sierraFern, including its planting
// tint and the shade cast by overlapping fronds at the edge of the stand.
const fernColour = uniform(new Vector3(.02196, .07084, .00754))
// Match GroundCover's live budget and its last possible frond, including
// expanded capture grids. A change of quality never rebuilds the material.
const plantBudget = new Vector3()
const value = (id: string) => Number(params.get(id)?.value ?? 0)
const plants = uniform(plantBudget).setGroup(renderGroup).onRenderUpdate(() => {
  const amount = value('cover.density') > 0 ? value('terrain.groundCover') * value('terrain.flowers')
    * value('cover.flowers') * value('cover.undergrowth') : 0
  const reach = effectiveGroundCoverGridN(64, 1.6) * .8 * .95 * (value('cover.reach') || 1)
  return plantBudget.set(reach, amount, look === 'A' ? 1 : 0)
})

export interface FireFloor {
  at: GroundNode
  distance: GroundNode
  shade: GroundNode
  litter: GroundNode
  fernBed: GroundNode
}

/** Linear reflectance of the forest floor and the fraction of fine detail
 * still resolved. Share it with the procedural ground while the pack loads. */
function fireEarth(floor: FireFloor, soil: GroundNode, bank: GroundNode, slope: GroundNode,
  hollow: GroundNode, big: GroundNode, mid: GroundNode, fine: GroundNode, foot: GroundNode) {
  return Fn(() => {
    const out = vec4(0).toVar()
    If(soil.greaterThan(0), () => {
      const { at, distance, shade, litter } = floor
      const grain = smoothstep(12, 54, distance).oneMinus().toVar()
      // Bend the broad, roughly 120 m colour changes around the hollows.
      // Cross them with shorter swales at 20 m, independent of the pack UVs.
      const drift = sin(at.xz.dot(vec2(.047, -.023)).add(big.mul(3.8))).toVar()
      const swale = sin(at.xz.dot(vec2(.122, .29)).add(drift.mul(2)).add(mid.mul(2.1))).toVar()
      const stain = drift.mul(.25).add(swale.mul(.21)).add(big.mul(.52)).add(mid.mul(.36)).toVar()
      const fleck = fine.mul(grain).toVar()
      const rust = smoothstep(.38, .78, stain.add(fleck.mul(.26)))
      // Moss needs all three conditions: a shaded hollow and a small tuft.
      // A dark patch between fronds must still read as humus.
      const moss = smoothstep(.24, .62, hollow).mul(smoothstep(.46, .89, shade))
        .mul(smoothstep(.44, .67, fleck.sub(mid.mul(.11))))
      const earth = mix(vec3(...fireGroundLook.colour[2]), vec3(.059, .028, .016), rust).mul(floorLook.w).toVar()
      earth.assign(mix(earth, vec3(.012, .017, .008), moss))
      const leaves = smoothstep(.17, .54, fleck.add(mid.mul(.15))).mul(litter).mul(grain)
      earth.assign(mix(earth, vec3(.122, .094, .049), leaves))

      // About 35 degrees. Filter the ash and coal lines by the footprint
      // in metres so they thin away instead of flickering on distant cliffs.
      const face = smoothstep(.176, .241, slope).toVar()
      If(face.greaterThan(0), () => {
        // In a gully the exposed beds slump downslope and are locally
        // buried by loose soil. Let each bed thin at a different place.
        const fold = swale.mul(.48).add(mid.mul(.82)).clamp(-1, 1).toVar()
        const slip = mid.add(fleck.mul(.16)).add(hollow.mul(.62)).sub(swale.mul(.25)).toVar()
        const slump = smoothstep(.33, .53, slip)
        const gully = smoothstep(.43, .75, slip.add(hollow.mul(.34))).toVar()
        const height = at.y.add(drift.mul(1.6)).add(swale.mul(.39)).add(big.mul(.84))
          .add(fleck.mul(.11)).add(slump.mul(.85))
        const bed = height.mul(1 / 6.8).fract().toVar()
        const blur = foot.mul(.11).add(.009).min(.14).toVar()
        const strip = (centre: number, width: GroundNode) => {
          const offset = bed.sub(centre).abs()
          return smoothstep(blur.negate(), blur, width.sub(offset)).mul(width.div(blur).min(1))
        }
        const ash = smoothstep(-.25, .32, fold.add(big.mul(.31))).mul(.021)
        const layer = mix(vec3(.046, .034, .042), vec3(.032, .016, .011), strip(.43, fold.mul(.049).add(.185))).toVar()
        layer.assign(mix(layer, vec3(.077, .032, .020), strip(.78, mid.mul(.054).add(.114))))
        layer.assign(mix(layer, vec3(.205, .161, .099), strip(.652, ash)))
        layer.assign(mix(layer, vec3(.008, .007, .009), strip(.21, fold.mul(-.014).add(.036))))
        earth.assign(mix(earth, layer, face.mul(floorLook.z).mul(gully.oneMinus())))
      })
      earth.mulAssign(stain.mul(.34).add(1))
      // Never tint the bare ground visible between the real fronds.
      If(distance.greaterThan(plants.x).and(floor.fernBed.greaterThan(0)), () => {
        const low = smoothstep(18, 78, at.y).oneMinus()
        const cover = smoothstep(.16, .74, bank).mul(smoothstep(.84, .96, slope.oneMinus()))
          .mul(floorLook.x.add(floorLook.y.mul(low))).mul(plants.y).mul(floor.fernBed)
          .mul(mix(float(1), litter, plants.z)).toVar()
        // Cross two warped runs of fronds (4 and 7 m) with the 20 m
        // swales. The same gaps break up the sides and the interior.
        const detail = smoothstep(.6, 3, foot).oneMinus()
        const curl = sin(at.xz.dot(vec2(1.35, .72)).add(mid.mul(5)).add(swale.mul(2))).mul(detail).toVar()
        const tuft = sin(at.xz.dot(vec2(-.63, .67)).add(big.mul(7)).add(curl)).mul(detail).toVar()
        const gaps = curl.mul(.23).add(tuft.mul(.16)).add(mid.mul(.18)).add(swale.mul(.17)).add(.5)
        const filled = smoothstep(-.08, .08, cover.mul(.66).add(.08).sub(gaps)).mul(cover.mul(2).min(1))
        const tone = curl.mul(-.20).add(tuft.mul(.07)).sub(mid.mul(.36)).add(swale.mul(.19)).add(1)
        const beyond = smoothstep(plants.x, plants.x.add(14), distance)
        earth.assign(mix(earth, fernColour.mul(tone), filled.mul(beyond)))
      })
      out.assign(vec4(earth, grain))
    })
    return out
  })().toVar()
}

/** The old basalt kerb and its luminous inlay stay exposed. Only the
 * travelled centre carries a layer of compacted ash over the glass. */
export function compactFireAsh(colour: GroundNode, rough: GroundNode, pattern: GroundNode, rut: GroundNode, grit: GroundNode) {
  const inside = pattern.z.mul(pattern.w.oneMinus()).toVar()
  const ash = pattern.x.mul(.27).add(.91).add(grit.mul(.46)).sub(rut.mul(.31)).mul(.035)
  return {
    colour: mix(vec3(colour), vec3(ash), inside),
    roughness: mix(float(rough), rut.mul(-.08).add(.9), inside),
  }
}

/**
 * The terrain carries the extent of a flow, well beyond the metre scale
 * marks in the maps. Sheltered hollows collect fines and exposed lips
 * break first. The same body is visible while loading and on a phone
 * without a spare binding. All inputs already belong to the ground.
 */
export function fireGround(slope: GroundNode, hollow: GroundNode, fold: GroundNode,
  big: GroundNode, mid: GroundNode, fine: GroundNode, grit: GroundNode, foot: GroundNode, deposit: GroundNode,
  floor: FireFloor) {
  const swept = big.mul(.64).add(mid.mul(.53)).sub(hollow.mul(.83)).toVar()
  const lip = slope.add(fold.max(0).mul(.13)).add(fine.mul(.012))
  const broken = smoothstep(.037, .218, lip.add(swept.mul(.29)).add(.097))
  const coverDetail = smoothstep(-.24, .28, mid.sub(big.mul(.41))).mul(.57).add(.43)
  const tone = swept.mul(.28).add(mid.mul(.16)).add(1).clamp(.72, 1.2).toVar()
  const base = mix(vec3(...fireGroundLook.colour[3]), vec3(...fireGroundLook.colour[1]), broken)
  const surface = fine.mul(.29).add(grit.mul(.52)).add(1).clamp(.56, 1.45)
  // First fill the low seams. Grit breaks a thin strip of exposed glass,
  // and the raised edge throws a contact shadow into the loose crumbs.
  // Keep every root (deposit >= .55) on solid earth on either backend.
  const notch = grit.mul(.93).sub(fine.mul(.53)).add(hollow.mul(.42)).clamp(-.6, .6)
  const bank = deposit.clamp(0, 1).toVar()
  const cut = bank.sub(bank.mul(float(.55).sub(bank).max(0)).mul(notch).mul(3))
  const soil = smoothstep(.19, .549, cut).toVar()
  const shadow = soil.mul(soil.oneMinus()).mul(-1.26).add(1).toVar()
  const floorTint = fireEarth(floor, soil, bank, slope, hollow, big, mid, fine, foot)
  const earth = floorTint.rgb.mul(mix(float(1), surface, floorTint.w))
  const colour = mix(base.mul(surface), earth, soil).mul(tone).mul(shadow)
  const polish = .32
  const rough = mix(float(polish), float(.29), broken)
  return {
    colour, tone: tone.mul(shadow),
    roughness: mix(max(float(.26), rough.add(grit.mul(.19)).add(fine.mul(.06))), float(.87), soil),
    flow: { soil, floorTint, fold, broken: broken.toVar(), coverDetail: coverDetail.toVar(), polish, grainRough: .32, foot },
  }
}

/** The pack stores normal XY and roughness, so reconstructing Z after
 * filtering would give a unit vector even when all the detail is gone.
 * Fit the loss in mean squared XY at successive mips of the source maps.
 * GGX uses alpha = roughness². Add slope variance to alpha². */
export function fireFlowRelief(at: GroundNode, distance: GroundNode, fields: GroundNode, foot: GroundNode,
  lean: GroundNode, rough: GroundNode) {
  const away = smoothstep(8, 65, distance).toVar()
  const grain = foot.div(foot.add(.49))
  const variance = grain.mul(.046)
  // A pressure front bends around the high land. A slower crossing
  // swell breaks its back into tongues. Neither uses a tile boundary.
  const front = at.dot(vec3(.32, .41, .49)).add(fields.x.mul(6)).add(fields.y.mul(2.15))
  const swell = sin(at.dot(vec3(-.179, .065, .141)).add(fields.x.mul(2.8))).toVar()
  const curl = front.add(swell.mul(3.7)).toVar()
  const lip = sin(curl).mul(.69).add(sin(curl.mul(2.43).add(fields.y.mul(3.2))).mul(.31)).toVar()
  const broken = fields.y.mul(.65).add(fields.z.mul(.36)).add(.64).clamp(.12, 1).toVar()
  const rise = lip.mul(broken).toVar()
  const pressure = vec3(.52, .48, .74).mul(rise).add(vec3(-.29, .13, .21).mul(swell))
  // Leave gaps in the pressure ridges where the two currents diverge.
  // Preserve the broad swell and soften the narrow, polished shoulders.
  const run = smoothstep(-.49, -.13, fields.x.add(fields.y.mul(.51)).add(swell.mul(.26))).toVar()
  // The exposed floor of a fracture is shallow. Its sides steepen at
  // the lip. Apply the same profile to the inward normals in the pack
  // and at the wheel, before the long pressure fronts turn the rock.
  const face = lean.mul(lean.dot(lean).mul(10).min(1.04).add(.59))
  const tilted = face.add(pressure.mul(away).mul(.51).mul(run))
  // The sine tilts the normal furthest on the shoulder. Its upward
  // zero crossing marks the crest, where the cosine peaks. The smaller
  // folds can tilt the shoulder without polishing the whole slope.
  const crown = smoothstep(.8, 1, cos(curl)).mul(broken).mul(run.mul(.93)).toVar()
  // Only short stretches of a distant crown face the sun together.
  // Bend the intervals with the same swell and grain that turn the rock.
  const far = smoothstep(18, 65, distance).toVar()
  const facet = at.xz.mul(1 / 6.4).add(vec2(swell, fields.y).mul(.18)).fract().sub(.5).toVar()
  const exposed = smoothstep(.04, .13, facet.dot(facet)).oneMinus()
  const lipPolish = crown.mul(mix(float(1), exposed.mul(.92), far)).toVar()
  const scatter = lipPolish.mul(-.142).add(.176).mul(away)
  const slopeLoss = variance.mul(3.8)
  const lost = slopeLoss.mul(lipPolish.mul(.69).mul(away).oneMinus()).add(scatter)
  const alpha = rough.clamp(.16, .96).pow2()
  return { tilted, rough: alpha.mul(alpha).add(lost).sqrt().sqrt().min(.96), flash: far.mul(lipPolish.mul(2).min(1)) }
}
