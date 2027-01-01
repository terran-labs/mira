import * as THREE from 'three/webgpu'
import { Fn, If, color, dot, float, max, mix, normalView, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import { GLACIAL_FIELD } from './glacialFields'
import { GLACIAL_GROUND, GLACIAL_HOLD } from './glacialGround'
import { ZONE_WIND } from './elevationZones'
import type { GroundNode } from './material'
import { SNOW_SHARE, SNOW_TINT, SubsurfaceLighting } from './surfaceLook'
import { fastNoise3 } from '../../core/shaderF16'

// The existing directional light already includes the car and land shadows.
// No contribution from the sky, lamps or headlights belongs in this flash.
// `held` is the share of snow and ice, which take light a little past the terminator and glow
// where a low sun skims them (#430), or null where that is left out (a phone up to High).
class IceLighting extends SubsurfaceLighting {
  constructor(private readonly reflection: GroundNode, held: GroundNode | null, private readonly fill: GroundNode, snowGlint: GroundNode | null = null) {
    super(held ? held.mul(SNOW_SHARE) : null, SNOW_TINT, true, undefined, snowGlint)
  }

  /** Only the sky's light takes the dusk's blue: the sun's own light was added in `direct`. */
  override indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder)
    ;(builder as unknown as { context: { reflectedLight: { indirectDiffuse: GroundNode } } }).context.reflectedLight.indirectDiffuse.mulAssign(this.fill)
  }

  override direct(input: GroundNode, builder: THREE.NodeBuilder): void {
    super.direct(input, builder)
    if (!input.lightNode?.light?.isDirectionalLight) return
    const sun = input.lightColor
    // Compare with the unshadowed key so turning up sunlight cannot
    // make a chip flash through the partial shade under a vehicle.
    const key = input.lightNode.baseColorNode ?? input.lightNode.colorNode
    const visible = smoothstep(0.4, 0.85, sun.g.div(key.g.max(0.001)))
    // Use the same shaded normal as the sun's shadow lookup. The facet
    // direction selects a flash but cannot light a back face.
    const incidence = dot(normalView, input.lightDirection).max(0)
    input.reflectedLight.directSpecular.addAssign(sun.mul(this.reflection).mul(visible).mul(incidence))
  }
}

const footprint = (value: GroundNode) => value.dFdx().abs().add(value.dFdy().abs())

// Stable in tile space. Wrap the cell before hashing but take derivatives on the unwrapped coordinates.
const cellNoise = (cell: GroundNode, count: number, seed: GroundNode) =>
  cell.div(count).fract().mul(count).round().dot(vec2(127.1, 311.7)).add(seed).sin().mul(4093.73).fract()

const impact = Fn(([uv, width, count, seed]: [GroundNode, GroundNode, GroundNode, GroundNode]) => {
  const grid = uv.mul(count).toVar()
  const cell = grid.floor().toVar()
  const id = cellNoise(cell, count, seed).toVar()
  const center = vec2(id.mul(7.7).fract(), id.mul(13.9).fract()).mul(0.32).add(0.34)
  const radius = id.mul(19.4).fract().mul(0.08).add(0.11).toVar()
  const offset = grid.fract().sub(center).toVar()
  const cut = float(offset.dot(vec2(2.6, -2.1)).div(radius).add(id.mul(5))).toVar()
  const erosion = cut.sin().mul(0.28).add(cut.mul(2.7).sin().mul(0.16)).add(0.52).toVar()
  const skew = id.mul(29.2).fract().sub(0.5).mul(0.25)
  const stretched = vec2(offset.x.add(offset.y.mul(skew)), offset.y.mul(id.mul(13.8).fract().mul(0.23).add(1)))
  const r = float(stretched.length().div(radius.mul(erosion.mul(0.13).add(0.91)))).toVar()
  const visible = smoothstep(0.15, 0.37, id).mul(float(1).sub(smoothstep(0.03, 0.13, width.mul(count))))
  // Erosion changes the lip width and leaves discontinuous low ejecta around the shallow bowl.
  const floor = float(1).sub(r.mul(r)).max(0).toVar()
  const bowl = floor.mul(floor)
  const rim = smoothstep(0.66, 0.94, r).mul(float(1).sub(smoothstep(1.02, 1.34, r)))
  const ejecta = smoothstep(0.95, 1.16, r).mul(float(1).sub(smoothstep(1.19, 1.50, r)))
  const wear = smoothstep(0.24, 0.71, erosion).toVar()
  return vec2(rim.mul(wear).mul(0.31).sub(bowl.mul(0.68)),
    rim.mul(wear).mul(0.088).add(ejecta.mul(erosion).mul(0.051)).sub(bowl.mul(0.115))).mul(visible)
})

// The four functions below are the ground's broad colour, at any place and in either shader stage. The
// terrain paints itself with them and a plant's foot asks them for the ground it stands in (#1067), so
// a change to the ground moves the feet with it.

/** Where the glacier lies: x its share of the ground, y the bare share, z and w the phases of its flow. */
export const glacialSignals = (uv: GroundNode, phases: GroundNode, land: GroundNode) => Fn(() => {
  const field = GLACIAL_FIELD
  const { x: u, y: v } = uv
  const diagonal = u.add(v).mul(field.tau).add(phases.x).toVar()
  const across = u.sub(v).mul(field.tau).add(phases.y).toVar()
  const flow = diagonal.sin().toVar()
  const basin = across.add(flow.mul(field.flowBend)).cos().toVar()
  const tongue = u.mul(2).add(v).mul(field.tau).add(phases.z).add(basin.mul(field.tongueBend)).sin().toVar()
  const occupation = smoothstep(field.edgeStart, field.edgeEnd,
    float(basin.add(tongue.mul(field.tongueWeight)).add(flow.mul(field.flowWeight)))).toVar()
  const ice = occupation.mul(float(land)).toVar()
  return vec4(ice, land.sub(ice), across.add(flow.mul(field.flowBend)), diagonal)
})()

/** The slow swing between deeper and paler ice, -1 to 1, along the glacier's flow. */
export const glacialInhomogeneity = (signals: GroundNode): GroundNode => signals.z.mul(4).add(signals.w.mul(3)).cos()

/** The ice before its glints, facets and cracks: its depth colour milked with pearl. */
export const glacialMilkyIce = (inhomogeneity: GroundNode): GroundNode =>
  mix(color(GLACIAL_GROUND.depth), color(GLACIAL_GROUND.pearl), inhomogeneity.mul(0.24).add(GLACIAL_GROUND.milk))

/** The ice's roughness where nothing has cracked it. */
export const GLACIAL_ICE_ROUGHNESS = 0.46
/** Dry snow: matt, with a soft sheen toward a low sun. The ridges at the wheels set their own. */
export const GLACIAL_SNOW_ROUGHNESS = 0.62

/** The share of the ground that holds snow or ice: glacialGround.ts `glacialHold`, term for term. */
export const glacialHoldNode = (slope: GroundNode, big: GroundNode, mid: GroundNode, fine: GroundNode, hollow: GroundNode): GroundNode => {
  const H = GLACIAL_HOLD, lean = float(slope)
  const wander = smoothstep(H.wanderFrom, H.wanderTo, lean)
  const s = lean.add(wander.mul(float(big).mul(H.big).add(float(mid).mul(H.mid)).add(float(fine).mul(H.fine)).sub(float(hollow).clamp(-1, 1).mul(H.hollow))))
  return float(1).sub(smoothstep(H.full, H.none, s)).mul(float(1).sub(smoothstep(H.steep, H.cliff, lean)))
}

/** Snow: white in sun, blue in its own shade, a little duller where the wind has packed it and bluer in a hollow. */
export const glacialSnowColour = (normal: GroundNode, sun: GroundNode, big: GroundNode, mid: GroundNode, fine: GroundNode, hollow: GroundNode): GroundNode => {
  const G = GLACIAL_GROUND
  const lit = smoothstep(-0.15, 0.55, dot(vec3(normal), vec3(sun)))
  const sunlit = mix(vec3(...G.snowPacked), vec3(...G.snowFresh), smoothstep(-0.4, 0.6, float(fine)))
  const crust = smoothstep(-0.1, 0.8, float(mid).mul(0.6).add(float(big).mul(0.6)))
  return mix(vec3(...G.snowShade), sunlit, lit)
    .mul(vec3(1, 1, 1).sub(vec3(...G.crust).mul(crust)))
    .mul(vec3(1, 1, 1).sub(vec3(...G.hollow).mul(float(hollow).clamp(0, 1))))
}

/** The three laid together. `dust` is the thin snow on a cliff's ledges, drawn over the rock and never counted as cover. */
export const glacialLand = (rock: GroundNode, snowColour: GroundNode, iceColour: GroundNode, snow: GroundNode, ice: GroundNode, dust: GroundNode): GroundNode =>
  mix(vec3(rock), snowColour, dust).mul(float(1).sub(snow).sub(ice)).add(vec3(snowColour).mul(snow)).add(vec3(iceColour).mul(ice))

/** What the land makes of the palette's rock: `tint` its tone, `balance` its cool slate, and its roughness. */
export function glacialRock(land: GroundNode, regolith: GroundNode) {
  const ash = smoothstep(-0.54, 0.53, regolith.x.mul(0.85).add(regolith.y.mul(0.85))).toVar()
  // About the former mean tone (ash near 0.5, fine noise near 0), with a quarter of its broad blotches
  // and a quarter of its grain relief: the Moon palette's own variation and the craters carry the rest.
  const dryTone = ash.sub(0.5).mul(0.30).add(regolith.y.mul(0.12)).mul(0.25).add(GLACIAL_GROUND.rockTone)
  return {
    tint: float(1).add(land.mul(dryTone.sub(1))),
    balance: mix(vec3(1), vec3(...GLACIAL_GROUND.rockBalance), land),
    roughness: float(0.84).add(ash.mul(0.11)),
  }
}

/**
 * Wind drifts, out to where a pixel spans them: long whalebacks lying along the wind, and on a full
 * shader the shorter ridges cut across their backs. Metres of height, and a crest's paleness. The
 * decimetre ridges at the wheels are sastrugi.ts.
 */
const windDrifts = (at: GroundNode, cover: GroundNode, foot: GroundNode, lean: boolean): GroundNode => Fn(() => {
  const out = vec2(0).toVar()
  const [wx, wz] = ZONE_WIND
  const far = float(1).sub(smoothstep(0.5, 1.5, foot)).toVar()
  If(cover.greaterThan(0.001).and(far.greaterThan(0.001)), () => {
    const along = float(at.dot(vec2(wx, wz))).toVar(), across = float(at.dot(vec2(-wz, wx))).toVar()
    const back = float(fastNoise3(vec3(along.mul(0.05), across.mul(0.15), 3.1))).toVar()
    // Rounded backs meeting in a sharp trough read as dunes; a crest line reads as wind-cut snow.
    const crest = float(1).sub(smoothstep(0, 0.55, back.abs())).toVar()
    const height = crest.mul(0.30).add(back.mul(0.22)).mul(far).toVar()
    const pale = crest.mul(far).toVar()
    if (!lean) {
      const near = float(1).sub(smoothstep(0.14, 0.45, foot)).toVar()
      If(near.greaterThan(0.001), () => {
        const ridge = float(fastNoise3(vec3(along.mul(0.17).add(back.mul(0.9)), across.mul(0.62), 9.4))).toVar()
        const lip = float(1).sub(smoothstep(0, 0.42, ridge.abs()))
        height.addAssign(lip.mul(0.075).add(ridge.mul(0.05)).mul(near))
      })
    }
    out.assign(vec2(height, pale).mul(cover))
  })
  return out
})().toVar()

/**
 * Glacial's terrain-only finish. The mask follows the CPU atlas sampler, including across wraps.
 * `noises` is the shared broad, mid and fine noise, `hollow` the baked cavity, `at` the ground's place
 * for its noise in metres, height and all, and `foot` the metres a pixel spans. `slope` is the land's
 * own, not the drawn triangle's (clipmapField.ts `nativeSlope`), and `paved` the share of road and pad.
 */
export function glacialSurface(
  uv: GroundNode, phases: GroundNode, normal: GroundNode, toEye: GroundNode, sun: GroundNode, land: GroundNode,
  noises: GroundNode, hollow: GroundNode, at: GroundNode, foot: GroundNode, lean: boolean, slope: GroundNode, paved: GroundNode,
) {
  const field = GLACIAL_FIELD
  const signals = glacialSignals(uv, phases, land).toVar()
  const regolith = noises.yz
  const held = glacialHoldNode(slope, noises.x, noises.y, noises.z, hollow).toVar()
  const ice = signals.x.mul(held).toVar(), snow = signals.y.mul(held).toVar()

  const bareRock = float(land).mul(float(1).sub(held)).toVar()

  // Slate splits level. x is its shelves, a hand to a forearm thick, which also catch the snow on a cliff;
  // y its leaves, two fingers thick, for a face at arm's length. Each goes before a pixel can span it.
  // A phone up to High goes without: its shader is slow enough to build (#1424).
  const slate = lean ? null : Fn(() => {
    const out = vec2(0).toVar()
    If(bareRock.greaterThan(0.001).and(foot.lessThan(0.30)), () => {
      const q = vec3(at).toVar()
      out.x.assign(float(fastNoise3(q.mul(vec3(0.45, 3.1, 0.45)))).mul(float(1).sub(smoothstep(0.09, 0.30, foot))))
      If(foot.lessThan(0.045), () => {
        out.y.assign(float(fastNoise3(q.mul(vec3(1.4, 15, 1.4)).add(7.3))).mul(float(1).sub(smoothstep(0.014, 0.045, foot))))
      })
    })
    return out
  })().toVar()

  const layers = Fn(() => {
    const flow = signals.w.mul(7).add(signals.z.mul(5)).toVar()
    const shear = signals.w.mul(16).sub(signals.z.mul(8)).toVar()
    const phase = signals.z.mul(19).add(flow.sin().mul(2.9)).add(shear.cos().mul(0.77)).div(field.tau).toVar()
    const span = footprint(phase).toVar()
    const resolved = float(1).sub(smoothstep(0.007, 0.047, span)).toVar()
    // Taper a continuous fault along the flow. The side crack leaves the main fault from the
    // same phase and fades out as it forks, so its ends never form isolated rectangular stamps.
    const along = flow.mul(2).add(shear.sin()).toVar()
    const run = smoothstep(-0.60, 0.48, along.sin().add(shear.mul(3).cos().mul(0.37))).toVar()
    const width = run.mul(0.014).toVar()
    const offset = phase.add(0.5).fract().sub(0.5).abs()
    const primary = float(1).sub(smoothstep(width.mul(0.44), width.add(span.mul(0.50)).add(0.001), offset)).mul(run)
    const fork = smoothstep(0.11, 0.93, shear.add(along.mul(3)).cos()).toVar()
    const forkOffset = fork.mul(fork).mul(0.090)
    const forkWidth = width.mul(float(1).sub(fork)).mul(0.66).toVar()
    const forkDistance = phase.sub(forkOffset).add(0.5).fract().sub(0.5).abs()
    const secondary = float(1).sub(smoothstep(forkWidth.mul(0.40), forkWidth.add(span.mul(0.42)).add(0.001), forkDistance))
      .mul(run).mul(float(1).sub(fork))
    const opening = max(primary, secondary).toVar()
    const walls = opening.mul(resolved).toVar()
    const throat = smoothstep(0.56, 0.96, opening).mul(resolved).toVar()
    return vec3(walls, throat, walls.mul(-0.075).sub(throat.mul(0.095)))
  })().toVar()

  const rock = Fn(() => {
    const width = max(footprint(uv.x), footprint(uv.y)).toVar()
    const bare = signals.y.mul(smoothstep(0.53, 0.94, normal.y)).toVar()
    const response = vec2(0).toVar()
    If(bare.greaterThan(0.001).and(width.lessThan(0.13 / 7)), () => {
      response.assign(impact(uv, width, float(7), phases.x.mul(4)).mul(vec2(1.6, 1)))
      // Small impact scars survive at wheel height. Cull them once their rims cannot resolve.
      const smallScale = lean ? 43 : 57
      If(width.lessThan(0.13 / smallScale), () => {
        response.addAssign(impact(uv, width, float(smallScale), phases.z.mul(7).add(9)).mul(vec2(0.29, 0.78)))
      })
    })
    return response.mul(bare)
  })().toVar()

  const inhomogeneity = glacialInhomogeneity(signals).toVar()
  const view = toEye.normalize().toVar()
  const n = vec3(normal).normalize().toVar()
  const cosView = n.dot(view).clamp(0, 1).toVar()
  const lit = smoothstep(-0.04, 0.32, n.dot(sun)).toVar()
  // Reuse the glacier's flow coordinates. Both phases advance by whole turns at tile
  // seams. On a 2 km world the cells are about 47 cm across, bent along the ice grain.
  const flecks = Fn(() => {
    const out = vec4(0).toVar()
    const count = 3072, maxRadius = 0.30, cutoff = 0.30
    const grid = vec2(signals.wz).mul(count / field.tau).toVar()
    // Differentiate continuous coordinates before branching or taking the cell fraction.
    const pixel = float(footprint(grid).length()).toVar()
    // Glacial has no separate powder mask. Leave level meadows and open cracks quiet.
    // Fade out before projection from above can stretch a chip down an ice wall.
    const slope = smoothstep(0.004, 0.020, float(1).sub(n.y)).mul(smoothstep(0.5, 0.71, n.y))
    const light = slope.mul(smoothstep(0, 0.32, n.dot(sun))).mul(smoothstep(0, 0.18, float(sun.y)))
      .mul(float(1).sub(layers.x)).toVar()
    If(signals.x.greaterThan(0).and(light.greaterThan(0)).and(pixel.lessThan(maxRadius * cutoff)), () => {
      // Reduce to a single turn before the sine. Large arguments can repeat on mobile GPUs.
      const cell = grid.floor().div(count).fract().mul(count).round()
      const turns = vec2(cell.mul(vec2(0.22877, 0.60777)).fract()).toVar()
      const phase = turns.x.add(turns.y).add(phases.y.div(field.tau)).fract().sub(0.5)
      const id = float(phase.mul(field.tau).sin().mul(4093.73).fract()).toVar()
      // Tilt selects a reflection angle only. Blending a tilted surface normal at
      // the edge would bring back the bright rings fixed in #756.
      const half = sun.add(view).toVar()
      const bisector = half.div(half.length().max(1e-4)).toVar()
      const lane = smoothstep(0.87, 0.967, n.dot(bisector)).toVar()
      const tilt = vec2(id.mul(31.2).fract(), id.mul(17.9).fract()).sub(0.5).mul(0.64).toVar()
      const facing = n.add(vec3(tilt.x, 0, tilt.y)).normalize().dot(bisector)
      // Four faces share one patch of ice. Fold the reflection into the
      // nearest quadrant so each face still catches only a narrow angle.
      const delta = vec2(bisector.xz.sub(n.xz)).abs().sub(tilt.abs())
      const glint = float(1).sub(smoothstep(0.0006, 0.027, delta.dot(delta)))
      const flash = mix(smoothstep(0.982, 0.999, facing), glint, lane).toVar()
      If(flash.greaterThan(0), () => {
        const radius = id.mul(13.8).fract().mul(maxRadius * 0.5).add(maxRadius * 0.5).toVar()
        // Even a 0.6-radius sliver fades out by two pixels across it.
        const width = pixel.div(radius).toVar()
        const resolved = float(1).sub(smoothstep(0.12, cutoff, width))
        const centre = vec2(id.mul(29.3).fract(), id.mul(61.1).fract()).mul(0.32).add(0.34)
        const q = grid.fract().sub(centre).div(radius).toVar()
        // Intersect straight cuts. The two sloping ends each lose a
        // corner when they meet before the end cap. One cut makes a triangle.
        const axis = vec2(1, id.mul(51.3).fract().sub(.5).mul(1.6)).normalize()
        const u = q.dot(axis).mul(1.12).toVar()
        const v = q.dot(vec2(axis.y, axis.x.negate())).abs().mul(id.mul(71.4).fract().add(1.75)).toVar()
        const tip = u.mul(id.mul(37.2).fract().add(.46))
        const tail = u.mul(id.mul(43.7).fract().add(.46)).negate()
        const polygon = max(u.abs(), v.add(max(tip, tail)))
        const triangle = max(u.negate(), v.mul(2.5).add(u.mul(1.16)))
        const edge = id.lessThan(.2).select(triangle, polygon).toVar()
        const shape = float(1).sub(smoothstep(float(1).sub(width.mul(2).clamp(0.16, 0.57)), 1, edge))
        // A bright centre falls off inside the chipped edge.
        const core = float(1).sub(smoothstep(0.08, 0.86, edge).mul(lane).mul(0.74))
        const weight = shape.mul(core).mul(resolved).mul(light).mul(flash).mul(mix(id, 1, lane.mul(0.52)))
        const tint = id.mul(8.3).fract().toVar()
        const opal = mix(mix(color(0xff679d), color(0x41ffc3), smoothstep(0.22, 0.4, tint)),
          color(0x669cff), smoothstep(0.59, 0.76, tint))
        const colour = mix(vec3(1), opal, smoothstep(0.65, 0.84, id.mul(47.7).fract()))
        const reflection = mix(vec3(0.11), colour.mul(1.8), lane)
        out.assign(vec4(reflection.mul(weight), weight))
      })
    })
    return out
  })().toVar()

  const iceColour = Fn(() => {
    const out = vec3(glacialMilkyIce(inhomogeneity)).toVar()
    If(signals.x.greaterThan(0), () => {
      const grazing = float(1).sub(smoothstep(0.04, 0.78, cosView))
      const interference = cosView.mul(4.8).add(inhomogeneity.mul(1.3)).cos()
      const pearlTint = mix(color(0x98e1d4), color(0xd3baf4), smoothstep(-0.52, 0.64, interference))
      out.assign(mix(out, pearlTint, grazing.mul(lit).mul(0.38)))
    })
    const cleaved = mix(out, color(0x31959e), layers.x.mul(0.66))
    return mix(cleaved, color(0x1e5870), layers.y.mul(0.80))
  })()

  // The Moon palette supplies the rock's grey, varied by the shared terrain noise and cooled to slate (#1441).
  const tone = glacialRock(land, regolith)
  const grainHeight = regolith.x.mul(0.18).add(regolith.y.mul(0.13)).mul(float(land).sub(ice).sub(snow)).mul(0.25)
  const drifts = windDrifts(vec3(at).xz, snow, foot, lean)
  const low = smoothstep(GLACIAL_GROUND.duskFrom[0], GLACIAL_GROUND.duskFrom[1], float(sun.y))
    .mul(float(1).sub(smoothstep(GLACIAL_GROUND.duskGone[0], GLACIAL_GROUND.duskGone[1], float(sun.y))))
  const fill = mix(vec3(1), vec3(...GLACIAL_GROUND.duskFill), low.mul(float(held).mul(land).add(bareRock.mul(0.85)).add(float(paved).mul(0.6)).min(1))).toVar()
  // The Moon's craters stay under the snow as soft bowls, their rims a shade paler and their floors a shade bluer.
  const snowColour = glacialSnowColour(normal, sun, noises.x, noises.y, noises.z, hollow)
    .mul(float(1).add(rock.y.mul(0.35)).add(drifts.y.mul(0.03)).sub(0.015)).min(1).toVar()
  const relief = rock.x.add(grainHeight).add(drifts.x).add(layers.z.mul(ice)), rockTint = tone.tint.add(rock.y)
  return {
    ice,
    snow,
    held: ice.add(snow).toVar(),
    iceColour,
    snowColour,
    relief: slate ? relief.add(slate.x.mul(0.035).add(slate.y.mul(0.007)).mul(bareRock)) : relief,
    shelves: slate ? slate.x : null,
    rockTint: slate ? rockTint.add(slate.x.mul(0.10).add(slate.y.mul(0.13)).mul(bareRock)) : rockTint,
    rockBalance: tone.balance,
    rockCoverage: land,
    rockRoughness: tone.roughness,
    iceRoughness: float(GLACIAL_ICE_ROUGHNESS).add(layers.x.mul(0.11)),
    // A trace of sky gloss remains when the direct reflection is shadowed.
    facet: flecks.w.mul(ice).mul(0.1),
    snowRoughness: GLACIAL_SNOW_ROUGHNESS,
    setupLightingModel: Object.assign(
      () => new IceLighting(flecks.xyz.mul(ice), lean ? null : ice.add(snow), fill),
      // true only if direct() adds nothing where NdotL <= 0: the snow's glow does.
      { frontFacesOnly: lean },
    ),
    lightingModel: (snowGlint: GroundNode | null = null) => Object.assign(
      () => new IceLighting(flecks.xyz.mul(ice), lean ? null : ice.add(snow), fill, lean ? null : snowGlint),
      { frontFacesOnly: lean },
    ),
  }
}
