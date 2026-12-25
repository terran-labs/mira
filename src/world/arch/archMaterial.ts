/**
 * World arch (#993): the monolith's one material.
 *
 * One made thing, not local rock and not masonry: a dark dense material with a controlled sheen,
 * cut into large exact panels by hairline seams, its edges sharp, polished where the doorway was
 * cut through it. It has stood on its world, and age shows only as what the world has left on
 * it: frost on Glacial, dust on the Desert, moss and run-off on Mire and Tropic, ash and soot on
 * Fire, almost nothing on the Moon. All of it is in the shader, from 3D noise at the surface's
 * own position: no texture is sampled and no UV is needed, so no face has a seam or a stretch.
 *
 * The weather goes where weather goes, and leaves walls mostly bare:
 * - it lies on upward faces (lintel top, deck, ledges);
 * - it hangs a little way down from a top edge and runs down below it as streaks (pale and
 *   matt on this dark satin surface: what the water left, since a dark stain would not show), strongest
 *   under the edge and fading over a few metres (`ledges` says where the edges are);
 * - it creeps up from the ground, and the world's own soil rides up the first hand of the foot
 *   (`bed`, each vertex's height above the ground under it);
 * - a little sits in the seams, and small spots of lichen or frost keep to the foot and to the
 *   damp under an edge. Never a blotch on an open wall, never an all-over layer.
 * It only colours and roughens: the silhouette and every edge stay as cut.
 *
 * The sign reads by day through relief: the lit glyph and its tile stand proud of the face
 * (`relief`), moved in the vertex shader by the same `destination` uniform that lights them, so
 * a step builds nothing.
 *
 * What changes with the world or the look is uniforms, so every world and all three looks share
 * one program and a change of either builds nothing. The lit glyph on the sign and the floor
 * plates' pulse are uniforms too. The material keeps the scene's fog node (the shared air,
 * `weather/atmosphere.ts`) and is bent with the planet like every other structure.
 */
import * as THREE from 'three/webgpu'
import { Fn, abs, attribute, clamp, float, floor, fract, max, min, mix, normalLocal, positionLocal, positionView, sign, sin, smoothstep, step, uniform, vec3, vec4 } from 'three/tsl'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { fastNoise3 } from '../../core/shaderF16'
import { applyCurve } from '../curve'
import { MONUMENT_ACCENT_HEX } from '../terrain/monumentShapes'
import { paletteFor } from '../terrain/palettes'
import { useAdaptiveRoughEnvironment } from '../terrain/vegBlend'
import {
  CRADLE_BEVEL_HEIGHT, MARK_GLYPH, MARK_LETTER, MARK_PLATE_BACK, MARK_PLATE_FORWARD, MARK_TILE,
  PLATE_STROKE_WIDTH, SURF_REVEAL, archAccent,
} from './archShapes'
import { ARCH_OPENING_HEIGHT, ARCH_SILL_HALF_WIDTH } from './contract'

// TSL nodes: the chained maths below is checked by the shader compiler, not by TypeScript.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** How a world weathers the stone. Colours are sRGB hex; amounts are 0..1. */
export interface ArchWeather {
  /** What settles on upward faces, at the foot and in joints: dust, ash, snow or moss. */
  settle: number
  settleUp: number
  settleFoot: number
  /** How far it creeps up from the ground, metres. */
  creep: number
  /** Roughness of the settled layer (snow and wet moss are smoother than dust). */
  settleRough: number
  /** What runs down the walls below an edge: rain, soot, rust or melt. */
  streak: number
  streakAmount: number
  /** What grows or stains in small spots: lichen, hoarfrost or scorch. */
  patch: number
  patchAmount: number
}

/** In `terrain.look` order (`LOOK_NAMES` in terrain/palettes.ts). */
export const ARCH_WEATHER: readonly ArchWeather[] = [
  // 0 Fire: grey ash on every ledge, soot down the walls, a scorch near the ground.
  { settle: 0x4a4442, settleUp: 0.6, settleFoot: 0.5, creep: 1.6, settleRough: 0.95, streak: 0x5c5856, streakAmount: 0.7, patch: 0x5a2412, patchAmount: 0.3 },
  // 1 Desert: blown sand banked at the foot and lying on the tops.
  { settle: 0xd8ac62, settleUp: 0.75, settleFoot: 0.8, creep: 1.5, settleRough: 0.95, streak: 0xb98a52, streakAmount: 0.25, patch: 0, patchAmount: 0 },
  // 2 Alpine: moss on the tops and at the foot, rain marks, pale lichen.
  { settle: 0x43512a, settleUp: 0.52, settleFoot: 0.68, creep: 1.3, settleRough: 0.85, streak: 0x617770, streakAmount: 0.39, patch: 0x9aa07a, patchAmount: 0.42 },
  // 3 Tropic: green everywhere the rain reaches.
  { settle: 0x4f7a34, settleUp: 0.95, settleFoot: 0.85, creep: 2.2, settleRough: 0.82, streak: 0x6f8468, streakAmount: 0.75, patch: 0x6e8a3e, patchAmount: 0.45 },
  // 4 Glacial: snow on the tops, drift at the foot, hoarfrost on the walls.
  { settle: 0xeef4fa, settleUp: 1, settleFoot: 0.9, creep: 1.6, settleRough: 0.6, streak: 0xb9d6e8, streakAmount: 0.35, patch: 0xdcebf5, patchAmount: 0.6 },
  // 5 Obsidian: a little dark grit, and the glass keeps its edge.
  { settle: 0x3a3446, settleUp: 0.3, settleFoot: 0.35, creep: 0.8, settleRough: 0.85, streak: 0x4c4860, streakAmount: 0.3, patch: 0, patchAmount: 0 },
  // 6 Badlands: red clay dust.
  { settle: 0xc4794c, settleUp: 0.7, settleFoot: 0.75, creep: 1.5, settleRough: 0.95, streak: 0x8a3a26, streakAmount: 0.35, patch: 0, patchAmount: 0 },
  // 7 Moon: a film of regolith at the foot and nothing else. No air, no weather.
  { settle: 0x8c8c8e, settleUp: 0.15, settleFoot: 0.3, creep: 0.5, settleRough: 0.95, streak: 0, streakAmount: 0, patch: 0, patchAmount: 0 },
  // 8 Mire: moss, slime streaks and ochre algae.
  { settle: 0x55602a, settleUp: 0.95, settleFoot: 0.9, creep: 2.6, settleRough: 0.8, streak: 0x6a7448, streakAmount: 0.8, patch: 0x7a7a34, patchAmount: 0.5 },
  // 9 Mars: iron dust on everything level, drifted against the foot.
  { settle: 0xb5643a, settleUp: 0.8, settleFoot: 0.8, creep: 1.6, settleRough: 0.95, streak: 0x8a4a2e, streakAmount: 0.35, patch: 0, patchAmount: 0 },
]

export interface ArchMaterialUniforms {
  settleColor: THREE.UniformNode<'color', THREE.Color>
  streakColor: THREE.UniformNode<'color', THREE.Color>
  patchColor: THREE.UniformNode<'color', THREE.Color>
  /** The world's own soil, riding up the foot. */
  groundColor: THREE.UniformNode<'color', THREE.Color>
  /** One on a wet site, where the base is dark and glossy at the waterline. */
  wetSite: THREE.UniformNode<'float', number>
  weathering: THREE.UniformNode<'float', number>
  /** settleUp, settleFoot, creep. */
  settle: THREE.UniformNode<'vec3', THREE.Vector3>
  /** streakAmount, patchAmount, settleRough. */
  amounts: THREE.UniformNode<'vec3', THREE.Vector3>
  /** The look's run-off edges (`ArchShape.ledges`): top edge height at x = 0, its slope, two level ledges. */
  ledges: THREE.UniformNode<'vec4', THREE.Vector4>
  /** The seams', glyphs' and plates' light. */
  accent: THREE.UniformNode<'color', THREE.Color>
  /** The winding strip's colour in reflected light. */
  inlayColor: THREE.UniformNode<'color', THREE.Color>
  /** The sign: glyph index lit before, glyph index lit now, and how far the light has moved (0..1). */
  destination: THREE.UniformNode<'vec3', THREE.Vector3>
  /** Extra light on the back and forward floor plates, 0..1 each. */
  pulse: THREE.UniformNode<'vec2', THREE.Vector2>
  /** x: every light's gain (the seams' slow breath rides on it). y: the lit glyph's gain. z: an unlit glyph's. */
  glow: THREE.UniformNode<'vec3', THREE.Vector3>
  /** How far the lit glyph and its tile stand proud of the face, metres. */
  relief: THREE.UniformNode<'float', number>
}

export interface ArchMaterial {
  material: THREE.MeshStandardNodeMaterial
  uniforms: ArchMaterialUniforms
  /** Weather and tint the stone for a world. Uniforms only: nothing is built. */
  setWorldLook(worldLook: number): void
}

const between = (x: N, lo: number, hi: number): N => step(lo, x).mul(step(x, hi))
/** 1 at and below `lo`, 0 at and above `hi`. */
const under = (x: N, lo: N, hi: N): N => float(1).sub(smoothstep(lo, hi, x))

/** Build the arch's material for a world. One per arch; `setWorldLook` re-weathers it in place. */
export function createArchMaterial(worldLook: number): ArchMaterial {
  const uniforms: ArchMaterialUniforms = {
    settleColor: uniform(new THREE.Color()),
    streakColor: uniform(new THREE.Color()),
    patchColor: uniform(new THREE.Color()),
    groundColor: uniform(new THREE.Color()),
    wetSite: uniform(0),
    weathering: uniform(1),
    settle: uniform(new THREE.Vector3()),
    amounts: uniform(new THREE.Vector3()),
    ledges: uniform(new THREE.Vector4(-100, 0, -100, -100)),
    accent: uniform(new THREE.Color()),
    inlayColor: uniform(new THREE.Color()),
    destination: uniform(new THREE.Vector3(0, 0, 1)),
    pulse: uniform(new THREE.Vector2(0, 0)),
    glow: uniform(new THREE.Vector3(1, 3.8, 0.015)),
    relief: uniform(0.14),
  }
  const u = uniforms as unknown as Record<keyof ArchMaterialUniforms, N>
  const surf: N = attribute('surf', 'vec3')
  const mark: N = attribute('mark', 'float')
  const bed: N = attribute('bed', 'float')
  const glowAttr = surf.x, gloss = surf.y
  const p: N = positionLocal
  // The twist can come out of the inner wall of a shoe just above the deck.
  // End both tint and light inside the bevel, even on the longest triangles.
  const winding = glowAttr.sign().mul(smoothstep(u.ledges.z.sub(CRADLE_BEVEL_HEIGHT), u.ledges.z, p.y))

  // How lit this vertex's glyph (or its tile) is: the light crosses from the old glyph to the
  // new as `destination.z` runs 0 to 1. Flat across a mark, so it is worked out per vertex.
  const isGlyph: N = between(mark, MARK_GLYPH - 0.5, MARK_GLYPH + 24.5)
  const isTile: N = between(mark, MARK_TILE - 0.5, MARK_TILE + 24.5)
  const litAtVertex: N = (Fn(() => {
    const index = mark.sub(isTile.mul(MARK_TILE - MARK_GLYPH)).sub(MARK_GLYPH)
    return max(
      float(1).sub(clamp(abs(index.sub(u.destination.x)), 0, 1)).mul(float(1).sub(u.destination.z)),
      float(1).sub(clamp(abs(index.sub(u.destination.y)), 0, 1)).mul(u.destination.z),
    ).mul(max(isGlyph, isTile))
  }) as N)()
  const lit: N = litAtVertex.toVarying('vArchLit')

  // Colour in xyz, roughness in w, evaluated once a fragment.
  const colRough: N = (Fn(() => {
    const dist = positionView.z.negate()
    // Grain fades out with distance so nothing finer than a pixel is drawn.
    const near = under(dist, 60, 160)
    const close = under(dist, 10, 34)
    const big: N = fastNoise3(p.mul(0.21))
    const mid: N = fastNoise3(p.mul(1.1).add(17.3))
    const fine: N = fastNoise3(p.mul(5.3)).mul(near)
    const grit: N = fastNoise3(p.mul(23)).mul(close)
    const upN: N = normalLocal.y
    const up = smoothstep(0.35, 0.8, upN)
    const wall = under(abs(upN), 0.15, 0.5)
    const arris = step(surf.z, -0.5)
    const panelled = max(surf.z, 0)
    // Inlaid marks shed everything; polished faces shed most of it.
    const bare = float(1).sub(step(0.5, mark)).mul(float(1).sub(gloss.mul(0.6)))

    // A tall course of panels, with one fine joint across each one. The slab's
    // courses follow the cut of its roof. Keep the paving level under all three.
    const run = mix(p.x, p.z, step(0.5, abs(normalLocal.x)))
    const rise = mix(p.y.sub(u.ledges.y.mul(p.x)), p.z, step(0.5, abs(upN)))
    const colF = run.mul(1 / 4.1).add(0.5)
    const rowF = rise.mul(1 / 8.2).add(0.5)
    const toRow = abs(fract(rowF).sub(0.5)).mul(8.2)
    const toCol = abs(fract(colF).sub(0.5)).mul(4.1)
    const toJoint = min(float(4.1).sub(toRow), float(2.05).sub(toCol))
    const seamHalf = dist.mul(0.0003).add(0.017)
    const major = under(toJoint, seamHalf, seamHalf.mul(2.2))
    const minor = under(toRow, 0.006, seamHalf).mul(under(dist, 20, 65)).mul(0.55)
    const groove = max(major, minor).mul(panelled).mul(under(dist, 65, 155))
    // The narrow lip beside a joint takes a little more light.
    const lip = under(toJoint, seamHalf.mul(2.2), seamHalf.mul(3.8)).mul(panelled).mul(near)
    const plate = fract(sin(floor(rowF).mul(12.9898).add(floor(colF).mul(78.233))).mul(43758.5453)).sub(0.5).mul(panelled)
    const stone = mix(attribute('color', 'vec3'), u.inlayColor, winding)
      .mul(big.mul(0.07).add(mid.mul(0.035)).add(fine.mul(0.08)).add(grit.mul(0.12)).add(1))
      .mul(float(1).sub(groove.mul(0.9)).add(lip.mul(0.18)).add(plate.mul(0.14)))

    // The run-off edges above this point: how far it is below the nearest one.
    const drop0 = u.ledges.x.add(u.ledges.y.mul(p.x)).sub(p.y)
    const drop1 = u.ledges.z.sub(p.y)
    const drop2 = u.ledges.w.sub(p.y)
    const ragged = mid.mul(0.5).add(0.5)
    const below = (drop: N, reach: N): N => step(0, drop).mul(under(drop, reach.mul(0.15), reach))
    const hangLong = ragged.mul(4).add(2.5)
    const hangShort = ragged.mul(0.9).add(0.35)
    const wet = max(max(below(drop0, hangLong), below(drop1, hangLong)), below(drop2, hangLong))
    const fringe = max(max(below(drop0, hangShort), below(drop1, hangShort)), below(drop2, hangShort))

    // Streaks: noise stretched down the wall, dense under an edge and a trace elsewhere.
    const runs: N = fastNoise3(vec3(run.mul(3.7), p.y.mul(0.1), float(3.3)))
    const streak = smoothstep(0.04, 0.5, runs.add(fine.mul(0.22))).mul(wall).mul(wet.mul(0.95).add(0.05)).mul(u.amounts.x).mul(bare)

    // The settled layer. Its edges are broken by grain and grit, never a line.
    const edge = mid.mul(0.7).add(fine.mul(0.45)).add(grit.mul(0.3))
    // Wheels clear the paving. Growth follows the joints and gathers along the
    // sheltered foot of each pier. Higher ledges can carry a full cap of snow.
    const height = p.y.add(ARCH_OPENING_HEIGHT / 2)
    const jamb = smoothstep(ARCH_SILL_HALF_WIDTH - 0.8, ARCH_SILL_HALF_WIDTH, abs(p.x))
      .mul(under(abs(p.z), 2.5, 4.1)).mul(under(abs(p.x), 11, 14))
    const paving = max(jamb, lip.mul(0.6)).mul(smoothstep(-0.25, 0.45, edge))
    const onTop = up.mul(u.settle.x).mul(mix(paving, smoothstep(-0.6, 0.0, edge), smoothstep(0.3, 1, height)))
    const creepTop = u.settle.z.mul(big.mul(0.45).add(0.75)).mul(mix(1, 0.22, up))
    const atFoot = under(bed, creepTop.mul(0.25), creepTop).mul(u.settle.y).mul(smoothstep(-0.45, 0.2, edge))
    const fromEdge = fringe.mul(wall).mul(u.settle.x).mul(smoothstep(-0.2, 0.35, edge)).mul(0.85)
    // Only a trace of the world's colour in a seam: it is a shadow line, not a painted one.
    const inJoint = groove.mul(u.settle.x).mul(0.12)
    const settled = clamp(max(max(onTop, atFoot), fromEdge).add(inJoint), 0, 1).mul(bare)

    // Small spots, only where it stays damp: near the foot and under a run-off edge.
    const spot = fine.add(mid.mul(0.28))
    const dampPlace = max(wet.mul(0.7), under(bed, 0.8, 3.5))
    const patch = smoothstep(0.42, 0.6, spot.add(grit.mul(0.2))).mul(u.amounts.y).mul(wall).mul(bare).mul(dampPlace).mul(0.7)

    // The world's soil on the first hand of the foot, and under it.
    // (On a level face only a third as high, so a low deck stays stone and a ramp's foot melts into the ground.)
    const soilTop = ragged.mul(0.6).add(0.28).add(grit.mul(0.08)).mul(mix(float(1), float(0.3), up))
    const soil = under(bed, soilTop.mul(0.3), soilTop).mul(float(1).sub(step(0.5, mark)))

    const weathered = mix(mix(mix(stone, u.streakColor, streak.mul(0.8)), u.patchColor, patch), u.settleColor.mul(fine.mul(0.25).add(grit.mul(0.2)).add(1)), settled)
    const soaked = under(min(bed, height.add(0.7)), 0, 1.25).mul(u.wetSite).mul(bare)
    const aged = max(mix(stone, weathered, u.weathering), vec3(0))
    const ground = mix(aged, u.groundColor.mul(grit.mul(0.3).add(mid.mul(0.15)).add(1)), soil)
      .mul(float(1).sub(soaked.mul(0.36)))
    // A lit glyph is bright metal by day as well as a light by night.
    // A tile is its destination biome's colour: a tenth of it unlit, so the row stays quiet, all of it lit.
    const tiled = mix(ground, ground.mul(mix(float(0.1), float(1), lit)), isTile)
    const col: N = mix(tiled, mix(vec3(1, 1, 1), u.accent, 0.2), lit.mul(isGlyph))

    // A controlled sheen: satin on the faces, a brighter line on each sharp edge, a mirror on the cut.
    const dressed = mix(float(0.5), float(0.08), gloss).add(mid.mul(0.04)).add(fine.mul(0.03)).add(plate.mul(0.07)).add(groove.mul(0.3)).sub(arris.mul(0.1))
    // Run-off dries matt on the satin face, so a streak shows as a loss of sheen as well as a tint.
    const damp = mix(dressed, float(0.8), streak.mul(0.75))
    const worn = mix(mix(damp, float(0.9), patch), u.amounts.z, settled)
    const rough: N = mix(mix(dressed, worn, u.weathering), float(0.96), soil).sub(soaked.mul(0.62))
    return vec4(col, clamp(rough, 0.06, 1))
  }) as N)().toVar()

  const material = new THREE.MeshStandardNodeMaterial()
  material.name = 'world-arch'
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(material, 0.84)
  material.colorNode = skipInNormalsPrePass(colRough.xyz, vec3(0.5))
  material.roughnessNode = skipInNormalsPrePass(colRough.w, float(1))
  material.metalnessNode = skipInNormalsPrePass(gloss.mul(0.5).mul(float(1).sub(step(0.5, mark).mul(float(1).sub(isTile)))), float(0))
  material.emissiveNode = skipInNormalsPrePass((Fn(() => {
    // The sign: unlit marks are dark, the destination's glyph is bright and its tile glows softly.
    const glyph = isGlyph.mul(mix(u.glow.z, u.glow.y, lit))
    // The lit tile glows in its own biome colour, the icon on it near white.
    const tile = attribute('color', 'vec3').mul(isTile.mul(lit).mul(0.8))
    const back = between(mark, MARK_PLATE_BACK - 0.5, MARK_PLATE_BACK + 0.5)
    const forward = between(mark, MARK_PLATE_FORWARD - 0.5, MARK_PLATE_FORWARD + 0.5)
    // Seen edge on, a floor plate can shrink to a handful of bright pixels.
    // Fade its light as one pixel comes to span one to three stroke widths.
    const span = p.xz.fwidth()
    const coverage = under(max(span.x, span.y), PLATE_STROKE_WIDTH, 3 * PLATE_STROKE_WIDTH)
    const plates = back.mul(u.pulse.x.mul(3).add(0.5)).add(forward.mul(u.pulse.y.mul(3).add(0.5))).mul(coverage)
    const letter = between(mark, MARK_LETTER - 0.5, MARK_LETTER + 0.5).mul(0.35)
    // Spill from the centre seam falls off across the polished reveal. No light or
    // transparent mesh is needed, and the stone cannot cover the view through it.
    const spill = step(surf.z, SURF_REVEAL + 0.5).mul(under(abs(p.z), 0, 1.1)).mul(0.22)
    const seam = glowAttr.mul(winding).mul(1.45).add(spill)
    return u.accent.mul(seam.add(plates).add(letter)).add(mix(u.accent, vec3(1, 1, 1), lit.mul(0.6)).mul(glyph)).add(tile).mul(u.glow.x)
  }) as N)(), vec3(0))
  // The lit glyph and its tile stand proud of the face they are on (the sign is on the two faces
  // across z). Unlit ones stay flush.
  material.positionNode = positionLocal.add(vec3(0, 0, sign(positionLocal.z)).mul(litAtVertex.mul(u.relief)))
  material.customProgramCacheKey = () => 'world-arch'
  applyCurve(material)

  const setWorldLook = (look: number): void => {
    const w = ARCH_WEATHER[look] ?? ARCH_WEATHER[0]
    const pal = paletteFor(look)
    uniforms.settleColor.value.setHex(w.settle)
    uniforms.streakColor.value.setHex(w.streak)
    uniforms.patchColor.value.setHex(w.patch)
    // Between the ground's two tones and a little darker: damp soil against stone.
    uniforms.groundColor.value.setHex(pal.groundDark).lerp(new THREE.Color(pal.groundLight), 0.3).multiplyScalar(0.8)
    uniforms.settle.value.set(w.settleUp, w.settleFoot, w.creep)
    uniforms.amounts.value.set(w.streakAmount, w.patchAmount, w.settleRough)
    uniforms.accent.value.setHex(MONUMENT_ACCENT_HEX[look] ?? 0x48e8d8)
    uniforms.inlayColor.value.setRGB(...archAccent(look))
  }
  setWorldLook(worldLook)
  return { material, uniforms, setWorldLook }
}
