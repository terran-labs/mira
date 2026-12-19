import { Fn, If, color, float, hash, max, min, mix, mx_noise_float, sin, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import type { GroundNode } from './material'

function jointInk(distance: GroundNode, pixel: GroundNode, width: GroundNode) {
  const aa = float(pixel).mul(0.5).min(0.095)
  return float(1).sub(smoothstep(float(width).mul(0.31), float(width).add(aa), distance))
    .mul(float(width).div(max(float(width), float(pixel))))
}

// The two ends of a reach share hash values with their neighbours. Strong
// ends carry the fracture onto the next block; quiet ends leave unbroken rock.
function jointGroup(joint: GroundNode, salt: number) {
  const phase = float(joint.x).add(0.5).toVar()
  const strip = phase.floor().div(8).fract().mul(8).toVar()
  const block = hash(strip.add(salt).toUint()).toVar()
  const height = float(joint.y).add(block.mul(0.96)).toVar()
  const row = height.floor().div(8).fract().mul(8).toVar()
  const next = row.add(1).div(8).fract().mul(8)
  const foot = hash(row.mul(8).add(strip).add(salt * 31).toUint()).toVar()
  const head = hash(next.mul(8).add(strip).add(salt * 31).toUint()).toVar()
  const t = height.fract().toVar()
  const drift = mix(foot, head, t).toVar()
  const reach = smoothstep(0.13, 0.63, drift).toVar()
  const edge = phase.fract().sub(0.5).sub(block.sub(0.5).mul(0.38))
    .sub(drift.sub(0.5).mul(0.24)).toVar()
  const pixel = float(joint.z).add(float(joint.w).mul(0.24)).toVar()
  const core = jointInk(edge.abs(), pixel, block.mul(0.012).add(0.010)).mul(reach)

  // The joint bounds the raised slab. Its ramp eases into the parent face
  // well inside the strip. The oblique scarp ends within that same slab.
  const below = t.sub(block.mul(0.21).add(0.28)).add(edge.mul(block.sub(0.5).mul(0.96))).toVar()
  const ledgePixel = float(joint.w).add(pixel.mul(0.48)).toVar()
  const faceFilter = float(1).sub(smoothstep(0.13, 0.39, max(pixel, ledgePixel))).toVar()
  const slab = smoothstep(-0.015, 0.065, edge)
    .mul(float(1).sub(smoothstep(0.10, block.mul(0.042).add(0.139), edge)))
    .mul(reach).mul(faceFilter).toVar()
  // A recessed face under the scarp and a brighter upper face share an edge.
  // Keep a broad colour cue when the narrow opening is smaller than a pixel.
  const fall = smoothstep(-0.14, -0.062, below)
    .mul(float(1).sub(smoothstep(-0.034, 0.012, below)))
  const plane = smoothstep(-0.012, 0.083, below)
    .mul(float(1).sub(smoothstep(0.19, 0.36, below)))
  const shadow = max(core.mul(0.33), slab.mul(fall).mul(0.36))
  const tone = slab.mul(plane.mul(0.21).sub(fall.mul(0.12)))
  // Metres of shading relief. This only bends the lighting normal.
  const relief = slab.mul(plane.mul(1.35).sub(fall.mul(0.72))).sub(core.mul(0.16))
  return vec3(shadow, tone, relief)
}

interface SierraJointInputs { side: GroundNode; rear: GroundNode; sideShare: GroundNode }

// Fixed projections keep the phase in world space. Use the native surface
// normal to blend the results, so turning a face never drags a crack across it.
export function sierraJointInputs(p: GroundNode, inverseTile: GroundNode, dx: GroundNode, dy: GroundNode, normal: GroundNode): SierraJointInputs {
  const tile = float(inverseTile)
  const width = (axis: GroundNode) => max(vec3(dx).dot(axis).abs(), vec3(dy).dot(axis).abs())
  const pack = (a: GroundNode, b: GroundNode) => vec4(vec3(p).dot(a), vec3(p).dot(b), width(a), width(b)).toVar()
  const nx = float(normal.x).mul(float(normal.x)), nz = float(normal.z).mul(float(normal.z))
  return {
    side: pack(vec3(tile.mul(8), -0.0035, tile.mul(32)), vec3(tile.mul(-8), 0.0068, tile.mul(8))),
    rear: pack(vec3(tile.mul(32), -0.0045, tile.mul(-8)), vec3(tile.mul(8), 0.0073, tile.mul(8))),
    sideShare: smoothstep(0.36, 0.64, nx.div(max(nx.add(nz), 0.0001))).toVar(),
  }
}

function weatheredStone(inside: GroundNode, joint: SierraJointInputs, slow: GroundNode,
  flecks: GroundNode, grain: GroundNode, footprint: GroundNode,
  exposure: GroundNode, snowpack: GroundNode, rich: boolean): GroundNode {
  const joints = vec3(0).toVar()
  If(joint.sideShare.greaterThan(0), () => {
    joints.addAssign(jointGroup(joint.side, 13).mul(joint.sideShare))
  })
  If(joint.sideShare.lessThan(1), () => {
    joints.addAssign(jointGroup(joint.rear, 29).mul(float(1).sub(joint.sideShare)))
  })
  const speckles = float(grain).mul(float(inside)).mul(float(1).sub(smoothstep(0.22, 0.69, footprint)))
  const tone = float(0.74).add(slow.mul(0.075)).add(flecks.mul(0.027)).add(speckles.mul(rich ? 0.07 : 0.045))
    .add(joints.y).clamp(0, 1)
  const shadow = joints.x.clamp(0, 1)
  const relief = joints.z.mul(rich ? 1 : 0.73)
    .mul(float(exposure)).mul(float(1).sub(float(snowpack).mul(0.86)))
  return vec4(tone, shadow, relief, exposure)
}

/**
 * One structural field for stone colour and bump relief. The horizontal phases
 * span an integer number of cycles per tile, including the oblique cross joints.
 * Feather the reused terrain noise at the point where its coordinates wrap.
 */
export function sierraStone(
  p: GroundNode, inverseTile: GroundNode, slope: GroundNode, backdrop: GroundNode, snowpack: GroundNode,
  broad: GroundNode, mid: GroundNode, grain: GroundNode, footprint: GroundNode, rich: boolean,
  granitic = false, joint?: SierraJointInputs,
): GroundNode {
  return Fn(() => {
    const out = vec4(0.5, 0, 0, 0).toVar()
    // Evaluate scene derivatives before the exposure branch on both backends.
    const projected = granitic && joint ? {
      side: vec4(joint.side).toVar(), rear: vec4(joint.rear).toVar(), sideShare: float(joint.sideShare).toVar(),
    } : null
    const sceneFootprint = projected ? float(footprint).toVar() : footprint
    const tile = float(inverseTile)
    const map = vec2(p.x, p.z).mul(tile).toVar()
    const seam = vec2(0.5).sub(map.add(0.5).fract().sub(0.5).abs())
    const inside = smoothstep(0, tile.mul(38), min(seam.x, seam.y))
    const slow = float(broad).mul(inside).toVar()
    const flecks = float(mid).mul(inside).toVar()
    const exposedSlope = granitic ? smoothstep(0.05, 0.17, slope)
      : smoothstep(0.029, 0.29, float(slope).add(slow.mul(0.07).add(flecks.mul(0.055))
        .mul(smoothstep(0.018, 0.12, float(slope)))))
    const exposure = exposedSlope.mul(float(backdrop)).toVar()
    If(exposure.greaterThan(0.001), () => {
      if (projected) {
        out.assign(weatheredStone(inside, projected, slow, flecks, grain, sceneFootprint, exposure, snowpack, rich))
        return
      }
      const y = float(p.y)
      const fold = sin(map.dot(vec2(7, -9)).add(y.mul(0.0016)).mul(Math.PI * 2)).toVar()
      const block = sin(map.dot(vec2(17, 11)).sub(y.mul(0.0033)).mul(Math.PI * 2)).toVar()
      const strike = map.dot(vec2(37, 29)).sub(y.mul(0.0045)).add(fold.mul(0.32))
        .add(slow.mul(0.65)).add(block.mul(0.15)).add(flecks.mul(0.18)).fract().toVar()
      const shear = map.dot(vec2(-23, 39)).add(y.mul(0.013)).sub(fold.mul(0.22))
        .add(block.mul(0.28)).add(flecks.mul(0.24)).fract().toVar()
      const edge = min(strike, float(1).sub(strike)).toVar()
      const cross = min(shear, float(1).sub(shear)).toVar()
      const pixel = float(footprint).mul(tile.mul(77).add(0.018)).toVar()
      const resolved = float(1).sub(smoothstep(0.10, 0.37, pixel))
      const split = smoothstep(-0.25, 0.49, slow.mul(0.63).add(block.mul(0.43))).toVar()
      const main = float(1).sub(smoothstep(0.013, pixel.mul(0.55).add(0.11), edge)).mul(split)
      const minor = float(1).sub(smoothstep(0.018, pixel.mul(0.59).add(0.065), cross))
        .mul(float(1).sub(smoothstep(0.13, 0.31, edge))).mul(smoothstep(-0.20, 0.47, flecks.sub(fold.mul(0.19))))
      const fracture = max(main, minor.mul(0.77)).mul(resolved)
      const wash = smoothstep(0.05, 0.16, strike).mul(float(1).sub(smoothstep(0.20, 0.43, strike)))
        .mul(split).mul(resolved).toVar()
      const ledge = smoothstep(0.11, 0.27, shear).mul(float(1).sub(smoothstep(0.50, 0.79, shear)))
        .mul(split).mul(resolved).toVar()
      const mottle = smoothstep(-0.59, 0.59, slow.mul(0.66).add(flecks.mul(0.48)).add(block.mul(0.28)))
      const crystals = rich ? float(grain).mul(inside).mul(float(1).sub(smoothstep(0.22, 0.76, float(footprint)))).mul(0.16)
        : float(0)
      // Runoff stains follow vertical cracks over tens of metres. Stretch in
      // height only, so walls facing different bearings have the same grain.
      const runoff = mx_noise_float(vec3(p).mul(vec3(0.071, 0.009, 0.071))
        .add(slow.mul(0.81))).mul(inside).toVar()
      const rib = smoothstep(-0.33, 0.33, runoff.add(flecks.mul(0.27))).toVar()
      const stain = float(1).sub(smoothstep(0.009, 0.08, runoff.add(flecks.mul(0.09)).abs()))
        .mul(smoothstep(0.18, 0.55, slope)).mul(resolved)
      const tone = mottle.mul(0.39).add(ledge.mul(0.21)).add(rib.mul(0.42)).add(0.035).add(crystals).clamp(0, 1)
      const shadow = max(max(fracture, wash.mul(0.56)), stain.mul(0.74)).toVar()
      const relief = ledge.mul(rich ? 0.53 : 0.38).sub(fracture.mul(rich ? 0.65 : 0.42))
        .sub(wash.mul(0.15)).mul(exposure).mul(float(1).sub(float(snowpack).mul(0.86)))
      out.assign(vec4(tone, shadow, relief, exposure))
    })
    return out
  })().toVar()
}

/**
 * Large-scale granite structure that survives at a kilometre (#762): dark water stains down
 * the fall line, sheet joints as dark crack lines with lighter and greyer blocks between them,
 * and lichen on the gentler rock. Each field is drawn on the face's own plane: across the
 * slope by a world axis, down it by height alone. So a stain runs straight down the fall line
 * on a sheer wall or a sixty degree slab alike, whatever the face's bearing or shape.
 * Returns a colour multiplier. No texture reads: three 2D noises per projection, five on rich
 * tiers; a face takes one projection, or both in a narrow band near the diagonal.
 */
export function graniteFace(p: GroundNode, normal: GroundNode, phase: GroundNode, broad: GroundNode,
  mid: GroundNode, footprint: GroundNode, rich: boolean): GroundNode {
  return Fn(() => {
    const up = vec3(normal)
    const steep = smoothstep(0.22, 0.62, float(1).sub(up.y)).toVar()
    // Each world shifts every field by its own seeded phase.
    const at = vec3(p).add(vec3(phase).mul(61)).toVar()
    const nx = float(up.x).mul(up.x), nz = float(up.z).mul(up.z)
    const facingX = smoothstep(0.36, 0.64, nx.div(max(nx.add(nz), 0.0001))).toVar()
    // x: stain, y: sheet joints, z: cross joints, w: broad seeps, in face coordinates (across, height).
    const fields = (across: GroundNode) => {
      const y = float(at.y)
      // Stains: crisp bands a few metres wide and a hundred or more long.
      const run = mx_noise_float(vec2(float(across).mul(0.11), y.mul(0.0032)))
      // One octave spreads less than two; widen it so both tiers stain as much rock.
      const runs = rich ? run.add(mx_noise_float(vec2(float(across).mul(0.29), y.mul(0.009)).add(13)).mul(0.35)) : run.mul(1.25)
      // Joints: the zero contour of a field sixteen times longer than it is wide wanders down the wall.
      const sheet = mx_noise_float(vec2(float(across).mul(0.04), y.mul(0.0025)).add(41))
      const cross = rich ? mx_noise_float(vec2(float(across).mul(0.006), y.mul(0.03)).add(87)) : float(1)
      // Broad seeps fifteen to twenty-five metres wide: the stain a phone still resolves at 700 m.
      const seep = mx_noise_float(vec2(float(across).mul(0.032), y.mul(0.0017)).add(151))
      return vec4(runs, sheet, cross, seep)
    }
    const f = vec4(0).toVar()
    If(facingX.greaterThan(0), () => { f.addAssign(fields(at.z).mul(facingX)) })
    If(facingX.lessThan(1), () => { f.addAssign(fields(at.x).mul(float(1).sub(facingX))) })
    const stain = max(smoothstep(0.08, 0.34, f.x), smoothstep(0.18, 0.42, f.w).mul(0.75)).mul(steep).mul(smoothstep(-0.4, 0.15, float(broad))).toVar()
    // A joint is a shadowed groove about a metre and a half wide. Fade it with the pixel's
    // footprint instead of letting it alias.
    const width = max(float(0.05), float(footprint).mul(0.06).add(0.004)).toVar()
    const ink = (field: GroundNode, w: GroundNode) => float(1).sub(smoothstep(w.mul(0.35), w, float(field).abs()))
      .mul(float(0.05).div(w).min(1))
    // Break each joint into segments tens of metres long, so no contour closes into a loop.
    const cracks = ink(f.y, width).mul(smoothstep(0.25, 0.55, float(1).sub(up.y)))
      .mul(smoothstep(-0.55, 0.25, float(mid))).toVar()
    if (rich) cracks.assign(max(cracks, ink(f.z, width.mul(1.4)).mul(0.3).mul(steep)))
    const block = smoothstep(-0.16, 0.16, f.y)
    const tone = mix(vec3(0.84, 0.85, 0.88), vec3(1.09, 1.05, 1.0), block)
    const lichen = smoothstep(0.25, 0.7, float(mid)).mul(float(1).sub(steep.mul(0.6))).mul(0.35)
    return tone
      .mul(mix(vec3(1), vec3(0.34, 0.33, 0.32), stain.mul(0.9)))
      .mul(float(1).sub(cracks.mul(0.8)))
      .mul(mix(vec3(1), vec3(0.78, 0.8, 0.7), lichen))
  })()
}

export function sierraShelfSnow(p: GroundNode, normal: GroundNode, summit: GroundNode, line: GroundNode,
  broad: GroundNode, mid: GroundNode, cavity: GroundNode): GroundNode {
  const up = vec3(normal)
  const lee = up.x.mul(0.49).sub(up.z.mul(0.87))
  const drift = float(p.y).sub(line).div(summit).add(lee.mul(0.035))
    .add(float(cavity).max(0).mul(0.055)).add(float(broad).mul(0.074)).add(float(mid).mul(0.035))
  return smoothstep(-0.036, 0.041, drift).mul(smoothstep(0.58, 0.88, up.y))
}

/** Dry meadow, granular moraine gravel and shadowed granite under windblown snow. */
export function sierraLandColour(
  p: GroundNode, normal: GroundNode, summit: GroundNode, stone: GroundNode, cavity: GroundNode,
  broad: GroundNode, mid: GroundNode, fine: GroundNode, footprint: GroundNode, snowLine: GroundNode | null,
  granitic = false, shelfSnow?: GroundNode, sunward?: GroundNode, closeGrain?: GroundNode,
  facePhase?: GroundNode, richFace = false,
): GroundNode {
  const y = float(p.y)
  const up = vec3(normal)
  const slope = float(1).sub(up.y).toVar()
  const hollow = float(cavity).max(0).toVar()
  const mottled = smoothstep(-0.48, 0.51, float(broad).mul(0.65).add(float(mid).mul(0.35)))
  const chips = smoothstep(-0.39, 0.48, float(mid).mul(0.38).add(float(fine).mul(0.73))).toVar()
  const grit = float(0).toVar()
  if (!granitic) {
    const near = float(1).sub(smoothstep(0.035, 0.21, footprint)).toVar()
    If(near.greaterThan(0.001), () => { grit.assign(mx_noise_float(vec3(p).mul(5.7)).mul(near)) })
  }
  // The finer fragments go quiet with the raster. Keep the existing 1.4 m
  // and 11 m fields as independent, low-contrast mid-distance soil cues.
  const duff = granitic ? float(closeGrain ?? 0).toVar() : float(0)
  const pale = duff.sub(0.018).max(0).min(0.24)
  const dark = duff.negate().sub(0.015).max(0).min(0.24)
  const litterBed = float(fine).mul(float(1).sub(smoothstep(0.28, 0.67, float(footprint).mul(0.7))))
  const leanSoil = float(mid).mul(float(1).sub(smoothstep(0.24, 0.65, float(footprint).mul(0.09))))
    .clamp(-0.52, 0.52)
  const soilTone = leanSoil.mul(0.15).add(litterBed.mul(0.12)).clamp(-0.14, 0.14)
  const warmLight = float(sunward ?? 0)
  const meadow = granitic
    ? mix(mix(color(0x50583d), color(0x5a6046), mottled), color(0x86795d), pale.mul(warmLight.mul(0.31).add(0.66)))
      .mul(float(1).add(soilTone).sub(dark.mul(0.48)))
    : mix(color(0x273d1e), color(0x838347), mottled).mul(float(0.79).add(chips.mul(0.39)).add(grit.mul(0.57)))
  // #762: granite reflects about 0.25 to 0.35 of light. The earlier 0.55 bleached under a
  // morning sun on the walls that face it.
  const granite = mix(color(granitic ? 0x5e5952 : 0x464a50), color(granitic ? 0x9f9686 : 0xcabfae), stone.x)
    .mul(mix(vec3(1), granitic ? vec3(0.26, 0.26, 0.27) : vec3(0.21, 0.26, 0.32), stone.y))
  // A sunlit face once took a strong cream cast here and read as a different rock from the
  // shaded peak beside it (#762). Keep only a slight warmth.
  // Faces turned from the sun see only the blue sky, which made shaded granite read cold blue
  // (worst on phones). Lean them warm, as light bounced from sunlit rock and ground would.
  const litGranite = granitic && sunward
    ? granite.mul(mix(vec3(1.12, 1.0, 0.86), vec3(1.05, 1.02, 0.96), sunward))
    : granite
  const dryGranite = granitic && facePhase
    ? litGranite.mul(graniteFace(p, normal, facePhase, broad, mid, footprint, richFace))
    : litGranite
  const alpine = smoothstep(float(summit).mul(0.43), float(summit).mul(0.69),
    y.add(float(broad).mul(36)))
  const rock = max(float(stone.w), alpine.mul(0.79)).toVar()
  const talus = smoothstep(0.055, 0.25, slope).mul(float(1).sub(smoothstep(0.30, 0.53, slope)))
    .mul(granitic ? max(float(0.46), hollow.mul(0.68)) : chips)
  const scree = mix(color(0x776f61), dryGranite, granitic ? float(0.48) : float(0.39).add(chips.mul(0.44)))
  const hillside = mix(mix(meadow, dryGranite, rock), scree, talus.mul(0.58))
  // The glacial basin has a physical water surface at world y=0.
  const bank = float(1).sub(granitic ? smoothstep(0.08, 2.75, y.add(float(mid).mul(0.53)))
    : smoothstep(0.25, 2.45, y.add(float(mid).mul(1.9))))
  const wet = float(1).sub(smoothstep(-0.32, 0.90, y.add(float(mid).mul(granitic ? 0.17 : 0.48))))
  // Pale exposed silt belongs to the narrow capillary band above the lake.
  // Recesses stay damp and the rest of the bank resolves as muted mineral soil.
  const strandY = y.add(leanSoil.mul(0.095))
  const silt = smoothstep(-0.04, 0.14, strandY).mul(float(1).sub(smoothstep(0.22, 0.62, strandY)))
    .mul(float(1).sub(hollow.mul(0.68).clamp(0, 0.68))).mul(litterBed.mul(0.13).add(0.27))
  const gravel = granitic
    ? mix(mix(color(0x747168), color(0x918775), silt), color(0x979489), pale.mul(0.69))
      .mul(float(1).add(soilTone.mul(0.76)).sub(dark.mul(0.54)))
      .mul(float(1).sub(wet.mul(hollow.mul(0.16).add(0.21)).clamp(0, 0.40)))
    : mix(color(0x534c40), color(0xa59b87), chips)
      .mul(mix(float(1), float(0.64), wet)).mul(grit.mul(0.85).add(1))
  const ground = mix(hillside, gravel, bank).toVar()
  if (snowLine === null) return ground.mul(float(1).sub(hollow.mul(0.22)))
  if (granitic && shelfSnow) {
    const snow = mix(color(0xbfc4c7), color(0xf6f3e9), mottled)
    return mix(ground, snow, shelfSnow).mul(float(1).sub(hollow.mul(0.22)))
  }
  // The same snow line as the landscape settings. Flurries rest on ledges
  // below the line, leaving windward ribs and sheer walls exposed.
  const lee = up.x.mul(0.49).sub(up.z.mul(0.87))
  const drift = y.sub(snowLine).div(summit).add(lee.mul(0.075)).add(hollow.mul(0.13))
    .add(float(broad).mul(0.15)).add(float(mid).mul(0.072)).add(float(fine).mul(0.012))
  const shelf = up.y.add(float(mid).mul(granitic ? 0.11 : 0.19)).add(lee.mul(0.09)).sub(stone.y.mul(0.14))
  const snowLand = smoothstep(-0.088, 0.028, drift).mul(smoothstep(0.32, 0.69, shelf))
  const powder = mix(color(0xb9cfdf), color(0xfffdf4), mottled)
  return mix(ground, powder, snowLand).mul(float(1).sub(hollow.mul(0.22)))
}
