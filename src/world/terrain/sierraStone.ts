import { Fn, If, color, float, hash, max, min, mix, mx_noise_float, property, select, sin, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import type { GroundNode } from './material'

// Disposable Lab build. Inject an empty object before module load, then set
// its request to one or two [u,v] centres in the main scene (top left origin).
interface GraniteProbe {
  request?: [number, number][]
  result?: unknown
}
export const graniteProbe = import.meta.env?.DEV
  ? (globalThis as { __miraGraniteProbe?: GraniteProbe }).__miraGraniteProbe : undefined
export const graniteMaterials = new WeakSet<object>()

// These are WGSL fragment locals, initially zero. Share them across the
// colour, stone and fog stacks, never between fragments or render targets.
const fields = graniteProbe ? {
  gate: property('vec2', 'sierraGate'),
  support: property('vec3', 'sierraSupport'),
  land: property('vec4', 'sierraLand'),
  air: property('vec2', 'sierraAir'),
  depth: property('float', 'sierraDepth'),
} : null

export function graniteFields(builder: GroundNode) {
  return fields && graniteMaterials.has(builder.material) && builder.renderer.getMRT()?.has('granite')
    ? fields : null
}

// Exact half-float integers. Magnitude minus one is the low eleven bits,
// the sign is bit eleven. Each successive nibble holds one value, low first.
// Bin 0 means exactly zero. Bin k spans ((k-1)/15, k/15] of the indicated range.
export const graniteOutput = Fn((_: unknown[], builder: GroundNode) => {
  const f = graniteFields(builder)
  if (!f) return vec4(0)
  const bins = (x: GroundNode, count = 15) => float(x).clamp(0, 1).mul(count).ceil()
  const pack = (x: GroundNode, y: GroundNode, z: GroundNode) => {
    const n = float(x).add(float(y).mul(16)).add(float(z).mul(256)).toVar()
    return select(n.lessThan(2048), n.add(1), float(2047).sub(n))
  }
  const h = f.land.w
  // Positive stone.z uses 1..8 over 1.35 m. Negative uses 9..15 over 0.88 m.
  const height = select(h.lessThan(0), bins(h.negate().div(0.88), 7).add(8), bins(h.div(1.35), 8))
  // Reject invalid inputs before clamping can turn them into plausible bins.
  const unit = (v: GroundNode) => float(v).greaterThanEqual(0).and(float(v).lessThanEqual(1.00001))
  const valid = f.gate.y.equal(1).and(f.air.y.equal(1)).and(f.depth.greaterThan(0)).and(f.depth.lessThanEqual(65504))
    .and(unit(f.gate.x)).and(unit(f.air.x)).and(unit(f.land.x)).and(unit(f.land.y))
    .and(unit(f.support.x)).and(unit(f.support.y)).and(unit(f.support.z))
    .and(unit(f.land.z.div(0.36))).and(h.greaterThanEqual(-0.88001)).and(h.lessThanEqual(1.35001))
  return select(valid, vec4(
    pack(bins(f.gate.x), bins(f.land.x), bins(f.land.y)),
    pack(bins(f.support.x), bins(f.support.y), bins(f.support.z)),
    pack(bins(f.land.z.div(0.36)), height, bins(f.air.x)),
    select(f.gate.x.greaterThan(0.001), f.depth, f.depth.negate()),
  ), vec4(0))
})

function jointInk(distance: GroundNode, pixel: GroundNode, width: GroundNode) {
  const aa = float(pixel).mul(0.5).min(0.095)
  return float(1).sub(smoothstep(float(width).mul(0.31), float(width).add(aa), distance))
    .mul(float(width).div(max(float(width), float(pixel))))
}

// The two ends of a reach share hash values with their neighbours. Strong
// ends carry the fracture onto the next block; quiet ends leave unbroken rock.
function jointGroup(joint: GroundNode, salt: number, probe: typeof fields, share: GroundNode) {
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
  const raw = smoothstep(-0.015, 0.065, edge)
    .mul(float(1).sub(smoothstep(0.10, block.mul(0.042).add(0.139), edge)))
    .mul(reach)
  const slab = raw.mul(faceFilter).toVar()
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
  if (probe) {
    const support = raw.mul(plane.add(fall)).toVar()
    probe.support.addAssign(vec3(support, support.mul(faceFilter), core).mul(float(share)))
  }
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
  exposure: GroundNode, snowpack: GroundNode, rich: boolean, probe: typeof fields): GroundNode {
  const joints = vec3(0).toVar()
  If(joint.sideShare.greaterThan(0), () => {
    joints.addAssign(jointGroup(joint.side, 13, probe, joint.sideShare).mul(joint.sideShare))
  })
  If(joint.sideShare.lessThan(1), () => {
    const rear = float(1).sub(joint.sideShare)
    joints.addAssign(jointGroup(joint.rear, 29, probe, rear).mul(rear))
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
  return Fn((_: unknown[], builder: GroundNode) => {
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
    const probe = projected ? graniteFields(builder) : null
    if (probe) {
      probe.gate.assign(vec2(exposure, 1))
      probe.support.assign(vec3(0))
    }
    If(exposure.greaterThan(0.001), () => {
      if (projected) {
        out.assign(weatheredStone(inside, projected, slow, flecks, grain, sceneFootprint, exposure, snowpack, rich, probe))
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
  probe: typeof fields = null,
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
  const granite = mix(color(granitic ? 0x90867a : 0x464a50), color(granitic ? 0xcfc1aa : 0xcabfae), stone.x)
    .mul(mix(vec3(1), granitic ? vec3(0.26, 0.26, 0.27) : vec3(0.21, 0.26, 0.32), stone.y))
  const dryGranite = granitic && sunward
    ? granite.mul(mix(vec3(1), vec3(1.16, 1.05, 0.88), sunward))
    : granite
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
  if (probe) {
    const dry = mix(rock, float(0.48), talus.mul(0.58)).mul(float(1).sub(bank))
    probe.land.assign(vec4(dry, snowLine === null ? float(0) : shelfSnow, stone.y, stone.z))
  }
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
