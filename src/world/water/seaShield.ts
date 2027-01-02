/**
 * The sea, for a full-screen pass that reads the depth buffer.
 *
 * The water does not write depth (surface.ts configureWaterBlending), so a pass sees straight
 * through it to the seabed. On the round planet the seabed's own horizon is lower than the
 * sea's: seen from 2 m over a 20 m deep sea on a 2 km planet the sea's limb is 2.6 degrees
 * under the level and the bed's is 8.5. In the band between them the depth buffer holds the far
 * plane, and a pass that takes "far plane" to mean "open sky" lays a sky's worth of fog, shafts
 * and glare over the water. Low sun is when those are strongest, so right after sunrise the sea
 * there read as a window onto the horizon (issue 414).
 *
 * This is the sea as a sphere, intersected in closed form: no depth prepass, no texture, three
 * uniforms. The drawn planet's centre is straight under the camera (curve.ts bends the world
 * round the camera), so only the camera's height and the ray's vertical component matter.
 *
 * Off (every ray open) with no water sea, with the sea frozen out of the frame, and with the
 * camera at or under the surface, where the lens passes have their own rules.
 */
import { abs, float, Fn, If, max, min, renderGroup, select, smoothstep, sqrt, uniform } from 'three/tsl'
import { curveFactor } from '../curve'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Returned where the ray never meets the sea: far beyond any far plane. */
export const SEA_SHIELD_NONE = 1e9
/**
 * The shield sits this far under the still sea level, metres. The drawn sea has waves; on the
 * limb a shield at the still level would claim sky pixels over a trough. Low, it leaves the
 * last pixel of water to the old rule instead.
 */
export const SEA_SHIELD_DROP = 0.3
/** The camera must be this far over the shield for it to count, metres. */
const LEAST_HEIGHT = 0.05

const state = { on: false, level: 0 }

/** Once a frame, from whatever draws the sea: its still level, or null when there is no water sea in the frame. */
export function setSeaShield(level: number | null): void {
  state.on = level !== null && Number.isFinite(level)
  if (state.on) state.level = level as number
}

/** The shield's level, or null when it is off. For tests and tools. */
export const seaShieldLevel = (): number | null => (state.on ? state.level - SEA_SHIELD_DROP : null)

/**
 * Metres along a ray from a camera at height `camY` to the sea at `level` on a planet of
 * radius 1 / `invR` (flat at 0), or SEA_SHIELD_NONE where it misses. `dirY` is the vertical
 * component of the unit ray. The shader below is this, term for term.
 */
export function seaShieldDistance(camY: number, dirY: number, level: number | null, invR: number): number {
  if (level === null || !Number.isFinite(camY) || !Number.isFinite(dirY)) return SEA_SHIELD_NONE
  const h = camY - level
  if (!(h > LEAST_HEIGHT) || !(dirY < 0)) return SEA_SHIELD_NONE
  if (!(invR > 0)) return h / -dirY
  // |o + t v| = ro with o straight up at ro + h: t^2 + 2 b t + c = 0.
  const ro = 1 / invR + level
  const b = (ro + h) * dirY, c = h * (2 * ro + h), disc = b * b - c
  return disc >= 0 ? -b - Math.sqrt(disc) : SEA_SHIELD_NONE
}

const levelU = uniform(0).setGroup(renderGroup).onRenderUpdate(() => (state.on ? state.level - SEA_SHIELD_DROP : 0))
const onU = uniform(0).setGroup(renderGroup).onRenderUpdate(() => (state.on ? 1 : 0))
const invRU = uniform(0).setGroup(renderGroup).onRenderUpdate(() => curveFactor())

const distanceFn = Fn(([camY, dirY]: [N, N]) => {
  const out = float(SEA_SHIELD_NONE).toVar()
  const h = camY.sub(levelU).toVar()
  If(onU.greaterThan(0.5).and(h.greaterThan(LEAST_HEIGHT)).and(dirY.lessThan(0)), () => {
    If(invRU.greaterThan(0), () => {
      const ro = float(1).div(invRU).add(levelU).toVar()
      const b = ro.add(h).mul(dirY).toVar()
      const disc = b.mul(b).sub(h.mul(ro.mul(2).add(h))).toVar()
      If(disc.greaterThanEqual(0), () => { out.assign(b.negate().sub(sqrt(disc))) })
    }).Else(() => {
      out.assign(h.div(dirY.negate()))
    })
  })
  return out
})

/** seaShieldDistance as nodes: `camY` the camera's world height, `dirY` the unit world ray's vertical component. */
export const seaShieldDistanceNode = (camY: N, dirY: N): N => distanceFn(camY, dirY)

/**
 * Metres to a wave that stands above the sea's limb (#1990), for a pixel known to be covered by water. The ball above is
 * still water, so such a ray misses it and the air behind the wave was counted as well. The wave's own distance is not
 * stored anywhere; a crest about as far over the eye as the eye is over the sea is the guess. It equals the ball's distance
 * at the limb, so nothing steps there, and falls as the ray rises. SEA_SHIELD_NONE with the shield off.
 */
export function standingWaveDistance(camY: number, dirY: number, level: number | null, invR: number): number {
  const h = level === null ? 0 : camY - level
  if (!(h > LEAST_HEIGHT)) return SEA_SHIELD_NONE
  return Math.min(2 * h / Math.max(Math.abs(dirY), 1e-5), invR > 0 ? Math.sqrt(h * (2 * (1 / invR + level!) + h)) : SEA_SHIELD_NONE)
}

/** standingWaveDistance as nodes, term for term. */
export const standingWaveDistanceNode = (camY: N, dirY: N): N => {
  const h = camY.sub(levelU)
  const limb = select(invRU.greaterThan(0), sqrt(max(h.mul(float(1).div(max(invRU, 1e-9)).add(levelU).mul(2).add(h)), 0)), float(SEA_SHIELD_NONE))
  return select(onU.greaterThan(0.5).and(h.greaterThan(LEAST_HEIGHT)), min(h.mul(2).div(max(abs(dirY), 1e-5)), limb), float(SEA_SHIELD_NONE))
}

/** 1 where a ray from the camera reaches the sky, 0 where the sea is in the way. */
export const seaShieldOpen = (camY: N, dirY: N): N => (distanceFn(camY, dirY) as N).greaterThanEqual(SEA_SHIELD_NONE * 0.5).select(float(1), float(0))

/**
 * Smoothly feathered sky-open weight across the curved water sea's tangent limb (#496), preventing
 * a 1-pixel binary arc across open sky fog banks at altitude while still shielding water below.
 */
const openSoftFn = Fn(([camY, dirY]: [N, N]) => {
  const out = float(1).toVar()
  const h = camY.sub(levelU).toVar()
  If(onU.greaterThan(0.5).and(h.greaterThan(LEAST_HEIGHT)), () => {
    const limbDirY = float(0).toVar()
    If(invRU.greaterThan(0), () => {
      const ro = float(1).div(invRU).add(levelU).toVar()
      limbDirY.assign(sqrt(h.mul(ro.mul(2).add(h))).div(ro.add(h)).negate())
    })
    out.assign(smoothstep(limbDirY.sub(0.008), limbDirY.add(0.012), dirY))
  })
  return out
})

export const seaShieldOpenSoft = (camY: N, dirY: N): N => openSoftFn(camY, dirY)
