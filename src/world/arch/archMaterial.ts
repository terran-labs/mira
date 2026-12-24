/**
 * World arch (#993): the monolith's one material.
 *
 * Dark dressed stone that has stood on its world: frosted on Glacial, dusted red on Mars, mossed
 * and streaked on Mire and Tropic, soot and heat stained on Fire, bare and sharp on the Moon.
 * The weathering is all in the shader, from 3D noise at the stone's own position (no texture is
 * sampled and no UV is needed, so there is no seam or stretch on any face). It settles on upward
 * faces, at the foot and in the course joints, runs down walls as streaks and grows in patches.
 * It only colours and roughens: the silhouette stays as cut.
 *
 * What changes with the world is uniforms, so every world and all three looks share one program
 * and a change of world builds nothing. The lit glyph on the sign and the floor plates' pulse are
 * uniforms too. The material keeps the scene's fog node (the shared air, `weather/atmosphere.ts`)
 * and is bent with the planet like every other structure.
 */
import * as THREE from 'three/webgpu'
import { Fn, abs, attribute, clamp, float, fract, max, mix, normalLocal, positionLocal, positionView, smoothstep, step, uniform, vec3, vec4 } from 'three/tsl'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { fastNoise3 } from '../../core/shaderF16'
import { applyCurve } from '../curve'
import { MONUMENT_ACCENT_HEX } from '../terrain/monumentShapes'
import { useAdaptiveRoughEnvironment } from '../terrain/vegBlend'
import { ARCH_OPENING_HEIGHT } from './contract'
import { MARK_GLYPH, MARK_LETTER, MARK_PLATE_BACK, MARK_PLATE_FORWARD } from './archShapes'

// TSL nodes: the chained maths below is checked by the shader compiler, not by TypeScript.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** How a world weathers the stone. Colours are sRGB hex; amounts are 0..1. */
export interface ArchWeather {
  /** What settles on upward faces, at the foot and in joints: dust, ash, snow or moss. */
  settle: number
  settleUp: number
  settleFoot: number
  /** How far it creeps up from the deck, metres. */
  creep: number
  /** Roughness of the settled layer (snow and wet moss are smoother than dust). */
  settleRough: number
  /** What runs down the walls: rain, soot, rust or melt. */
  streak: number
  streakAmount: number
  /** What grows or stains in patches: moss, lichen, hoarfrost or scorch. */
  patch: number
  patchAmount: number
}

/** In `terrain.look` order (`LOOK_NAMES` in terrain/palettes.ts). */
export const ARCH_WEATHER: readonly ArchWeather[] = [
  // 0 Fire: grey ash on every ledge, soot down the walls, a scorch near the ground.
  { settle: 0x4a4442, settleUp: 0.55, settleFoot: 0.5, creep: 2.2, settleRough: 0.95, streak: 0x0c0a0a, streakAmount: 0.55, patch: 0x5a2412, patchAmount: 0.3 },
  // 1 Desert: blown sand banked at the foot and lying on the tops.
  { settle: 0xd8ac62, settleUp: 0.6, settleFoot: 0.7, creep: 1.6, settleRough: 0.95, streak: 0xb98a52, streakAmount: 0.18, patch: 0, patchAmount: 0 },
  // 2 Alpine: moss at the foot, rain marks, pale lichen.
  { settle: 0x6f7a48, settleUp: 0.4, settleFoot: 0.55, creep: 1.4, settleRough: 0.9, streak: 0x1b1c1e, streakAmount: 0.3, patch: 0x9aa07a, patchAmount: 0.22 },
  // 3 Tropic: green everywhere the rain reaches.
  { settle: 0x4f7a34, settleUp: 0.6, settleFoot: 0.7, creep: 2.4, settleRough: 0.82, streak: 0x16201a, streakAmount: 0.45, patch: 0x6e8a3e, patchAmount: 0.4 },
  // 4 Glacial: snow on the tops, drift at the foot, hoarfrost on the walls.
  { settle: 0xeef4fa, settleUp: 0.95, settleFoot: 0.8, creep: 1.8, settleRough: 0.6, streak: 0xb9d6e8, streakAmount: 0.25, patch: 0xdcebf5, patchAmount: 0.5 },
  // 5 Obsidian: a little dark grit, and the glass keeps its edge.
  { settle: 0x3a3446, settleUp: 0.25, settleFoot: 0.3, creep: 1, settleRough: 0.85, streak: 0x0a0810, streakAmount: 0.2, patch: 0, patchAmount: 0 },
  // 6 Badlands: red clay dust.
  { settle: 0xc4794c, settleUp: 0.55, settleFoot: 0.65, creep: 1.6, settleRough: 0.95, streak: 0x8a3a26, streakAmount: 0.25, patch: 0, patchAmount: 0 },
  // 7 Moon: a film of regolith at the foot and nothing else. No air, no weather.
  { settle: 0x8c8c8e, settleUp: 0.12, settleFoot: 0.25, creep: 0.6, settleRough: 0.95, streak: 0, streakAmount: 0, patch: 0, patchAmount: 0 },
  // 8 Mire: moss, slime streaks and ochre algae.
  { settle: 0x55602a, settleUp: 0.7, settleFoot: 0.8, creep: 3, settleRough: 0.8, streak: 0x14180e, streakAmount: 0.6, patch: 0x7a7a34, patchAmount: 0.5 },
  // 9 Mars: iron dust on everything level, drifted against the foot.
  { settle: 0xb5643a, settleUp: 0.7, settleFoot: 0.75, creep: 1.8, settleRough: 0.95, streak: 0x8a4a2e, streakAmount: 0.3, patch: 0, patchAmount: 0 },
]

export interface ArchMaterialUniforms {
  settleColor: THREE.UniformNode<'color', THREE.Color>
  streakColor: THREE.UniformNode<'color', THREE.Color>
  patchColor: THREE.UniformNode<'color', THREE.Color>
  /** settleUp, settleFoot, creep. */
  settle: THREE.UniformNode<'vec3', THREE.Vector3>
  /** streakAmount, patchAmount, settleRough. */
  amounts: THREE.UniformNode<'vec3', THREE.Vector3>
  /** The seams', glyphs' and plates' light. */
  accent: THREE.UniformNode<'color', THREE.Color>
  /** The sign: glyph index lit before, glyph index lit now, and how far the light has moved (0..1). */
  destination: THREE.UniformNode<'vec3', THREE.Vector3>
  /** Extra light on the back and forward floor plates, 0..1 each. */
  pulse: THREE.UniformNode<'vec2', THREE.Vector2>
  /** x: every light's gain (the seams' slow breath rides on it). y: the lit glyph's gain. z: an unlit glyph's. */
  glow: THREE.UniformNode<'vec3', THREE.Vector3>
}

export interface ArchMaterial {
  material: THREE.MeshStandardNodeMaterial
  uniforms: ArchMaterialUniforms
  /** Weather and tint the stone for a world. Uniforms only: nothing is built. */
  setWorldLook(worldLook: number): void
}

/** The deck's height in the arch's frame: the settled layer creeps up from here. */
const DECK_Y = -ARCH_OPENING_HEIGHT / 2

const between = (x: N, lo: number, hi: number): N => step(lo, x).mul(step(x, hi))

/** Build the arch's material for a world. One per arch; `setWorldLook` re-weathers it in place. */
export function createArchMaterial(worldLook: number): ArchMaterial {
  const uniforms: ArchMaterialUniforms = {
    settleColor: uniform(new THREE.Color()),
    streakColor: uniform(new THREE.Color()),
    patchColor: uniform(new THREE.Color()),
    settle: uniform(new THREE.Vector3()),
    amounts: uniform(new THREE.Vector3()),
    accent: uniform(new THREE.Color()),
    destination: uniform(new THREE.Vector3(0, 0, 1)),
    pulse: uniform(new THREE.Vector2(0, 0)),
    glow: uniform(new THREE.Vector3(1, 3.2, 0.05)),
  }
  const u = uniforms as unknown as Record<keyof ArchMaterialUniforms, N>
  const surf: N = attribute('surf', 'vec3')
  const mark: N = attribute('mark', 'float')
  const glowAttr = surf.x, gloss = surf.y, course = surf.z
  const p: N = positionLocal

  // Colour in xyz, roughness in w, evaluated once a fragment.
  const colRough: N = (Fn(() => {
    // Close grain fades out with distance so nothing finer than a pixel is drawn.
    const near = float(1).sub(smoothstep(60, 160, positionView.z.negate()))
    const big: N = fastNoise3(p.mul(0.33))
    const mid: N = fastNoise3(p.mul(1.4).add(17.3))
    const fine: N = fastNoise3(p.mul(6.1)).mul(near)
    const upN: N = normalLocal.y
    const up = smoothstep(0.3, 0.85, upN)
    const wall = float(1).sub(smoothstep(0.1, 0.5, abs(upN)))
    // Inlaid marks and polished faces shed most of what lands on them.
    const bare = float(1).sub(step(0.5, mark)).mul(float(1).sub(gloss.mul(0.6)))

    // Hairline course joints, a little uneven, on faces that carry masonry.
    const row = fract(p.y.mul(1 / 2.3).add(big.mul(0.03)))
    const joint = float(1).sub(smoothstep(0.004, 0.02, abs(row.sub(0.5)))).mul(course).mul(near)

    const stone = attribute('color', 'vec3').mul(big.mul(0.12).add(fine.mul(0.06)).add(1)).mul(float(1).sub(joint.mul(0.35)))

    // Settled layer: level faces, the foot (a ragged line that creeps up the wall) and the joints.
    const creepTop = u.settle.z.mul(mid.mul(0.6).add(0.55)).add(DECK_Y)
    const foot = float(1).sub(smoothstep(float(DECK_Y - 0.1), creepTop, p.y)).mul(0.85)
    const settled = clamp(
      up.mul(u.settle.x).mul(mid.mul(0.5).add(fine.mul(0.3)).add(0.75))
        .add(foot.mul(u.settle.y).mul(big.mul(0.5).add(0.8)))
        .add(joint.mul(u.settle.x).mul(0.6)),
      0, 1,
    ).mul(bare)

    // Streaks: noise stretched twenty to one down the wall.
    const run: N = fastNoise3(vec3(p.x.mul(1.7), p.y.mul(0.08), p.z.mul(1.7)).add(5.1))
    const streak = smoothstep(0.05, 0.5, run.add(mid.mul(0.25))).mul(wall).mul(u.amounts.x).mul(bare)

    // Patches: slow blotches that keep off the level tops.
    const blot: N = fastNoise3(p.mul(0.75).add(31.7))
    const patch = smoothstep(0.1, 0.45, blot.add(fine.mul(0.4))).mul(u.amounts.y).mul(float(1).sub(up)).mul(bare)

    // A vec3 and a float: typed loosely because the vec4 overloads do not resolve through `N`.
    const col: N = mix(mix(mix(stone, u.streakColor, streak.mul(0.7)), u.patchColor, patch), u.settleColor.mul(fine.mul(0.15).add(1)), settled)
    const rough: N = mix(mix(mix(float(0.86), float(0.12), gloss).add(big.mul(0.05)), float(0.9), max(streak, patch).mul(0.7)), u.amounts.z, settled)
    return vec4(col, clamp(rough, 0.06, 1))
  }) as N)().toVar()

  const material = new THREE.MeshStandardNodeMaterial()
  material.name = 'world-arch'
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(material, 0.84)
  material.colorNode = skipInNormalsPrePass(colRough.xyz, vec3(0.5))
  material.roughnessNode = skipInNormalsPrePass(colRough.w, float(1))
  material.metalnessNode = skipInNormalsPrePass(gloss.mul(0.5).mul(float(1).sub(step(0.5, mark))), float(0))
  material.emissiveNode = skipInNormalsPrePass((Fn(() => {
    // The sign: every glyph holds a faint light, the destination's is bright, and the light
    // crosses from the old glyph to the new as `destination.z` runs 0 to 1.
    const index = mark.sub(MARK_GLYPH)
    const isGlyph = between(mark, MARK_GLYPH - 0.5, MARK_GLYPH + 24.5)
    const lit = max(
      float(1).sub(clamp(abs(index.sub(u.destination.x)), 0, 1)).mul(float(1).sub(u.destination.z)),
      float(1).sub(clamp(abs(index.sub(u.destination.y)), 0, 1)).mul(u.destination.z),
    )
    const glyph = isGlyph.mul(mix(u.glow.z, u.glow.y, lit))
    const back = between(mark, MARK_PLATE_BACK - 0.5, MARK_PLATE_BACK + 0.5)
    const forward = between(mark, MARK_PLATE_FORWARD - 0.5, MARK_PLATE_FORWARD + 0.5)
    const plates = back.mul(u.pulse.x.mul(3).add(0.5)).add(forward.mul(u.pulse.y.mul(3).add(0.5)))
    const letter = between(mark, MARK_LETTER - 0.5, MARK_LETTER + 0.5).mul(0.12)
    const seam = glowAttr.mul(2.1)
    return u.accent.mul(seam.add(glyph).add(plates).add(letter)).mul(u.glow.x)
  }) as N)(), vec3(0))
  material.customProgramCacheKey = () => 'world-arch'
  applyCurve(material)

  const setWorldLook = (look: number): void => {
    const w = ARCH_WEATHER[look] ?? ARCH_WEATHER[0]
    uniforms.settleColor.value.setHex(w.settle)
    uniforms.streakColor.value.setHex(w.streak)
    uniforms.patchColor.value.setHex(w.patch)
    uniforms.settle.value.set(w.settleUp, w.settleFoot, w.creep)
    uniforms.amounts.value.set(w.streakAmount, w.patchAmount, w.settleRough)
    uniforms.accent.value.setHex(MONUMENT_ACCENT_HEX[look] ?? 0x48e8d8)
  }
  setWorldLook(worldLook)
  return { material, uniforms, setWorldLook }
}
