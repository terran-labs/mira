/**
 * The lobby's planet glow: a lively aura dancing round the limb of the world the player is
 * pointing at (or at its label), has focused from the keyboard, or is pressing on a touch
 * screen; a steadier, slightly stronger one round the world chosen and being flown to. One
 * world at a time. Drawn in the galaxy's own shader from noise round the limb (GLOW_GLSL), in
 * a colour from the world itself, so each glow is its own. No images.
 *
 * This module holds the parameters, which world glows, how strongly (eased in quickly, out a
 * little slower) and its colour; Galaxy.ts feeds it the pointer and focus and draws it.
 */
import { defineParam } from '../../../shared/params'

export const hoverGlowIntensity = defineParam({ id: 'lobby.hoverGlow', lobbyGroup: 'Planets', label: 'Lobby planet glow: intensity (0 off)', group: 'Graphics', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
export const hoverGlowSpeed = defineParam({ id: 'lobby.hoverGlowSpeed', lobbyGroup: 'Planets', label: 'Lobby planet glow: speed', group: 'Graphics', scope: 'client', default: 1, min: 0, max: 3, step: 0.05 })

/** Seconds to come in, and to go. */
const IN_SECONDS = 0.12, OUT_SECONDS = 0.28

export interface GlowWants {
  /** A finger down on this world (touch has no hover). */
  pressed?: string | null
  /** The pointer over this world or its label. */
  hovered?: string | null
  /** Keyboard focus on this world's label. */
  focused?: string | null
  /** The world chosen and being flown to. */
  chosen?: string | null
}
/** Which world glows, and whether it is the chosen one's steadier glow. Pressed, then hovered, then focused, then chosen. */
export function glowTarget(wants: GlowWants): { id: string; chosen: boolean } | null {
  const id = wants.pressed ?? wants.hovered ?? wants.focused ?? null
  if (id) return { id, chosen: id === wants.chosen }
  return wants.chosen ? { id: wants.chosen, chosen: true } : null
}

/**
 * The glow's state from frame to frame. Only one world glows: a new target waits for the old
 * glow to go before its own comes in, so two never show at once.
 */
export class GlowState {
  id: string | null = null
  strength = 0
  chosen = false
  /** Steps toward `target`; returns true while the glow is changing. */
  step(target: { id: string; chosen: boolean } | null, dt: number): boolean {
    const before = this.strength
    if (target && target.id === this.id) {
      this.chosen = target.chosen
      this.strength = Math.min(1, this.strength + dt / IN_SECONDS)
    } else {
      this.strength = Math.max(0, this.strength - dt / OUT_SECONDS)
      if (this.strength === 0) { this.id = target?.id ?? null; this.chosen = target?.chosen ?? false }
    }
    return this.strength !== before || (target !== null && target.id !== this.id)
  }
}

/** A world's glow colour: its land and sea mixed, saturated and brightened. Display RGB 0 to 1. */
export function glowColour(land: number, sea: number, kind: { forming?: boolean; glow?: boolean }): [number, number, number] {
  if (kind.forming) return [1, 0.55, 0.2]
  const inv255 = 1 / 255
  const ar = ((land >> 16) & 255) * inv255, ag = ((land >> 8) & 255) * inv255, ab = (land & 255) * inv255
  const br = ((sea >> 16) & 255) * inv255, bg = ((sea >> 8) & 255) * inv255, bb = (sea & 255) * inv255
  const mr = kind.glow ? br * 0.7 + ar * 0.3 : ar * 0.55 + br * 0.45
  const mg = kind.glow ? bg * 0.7 + ag * 0.3 : ag * 0.55 + bg * 0.45
  const mb = kind.glow ? bb * 0.7 + ab * 0.3 : ab * 0.55 + bb * 0.45
  let top = mr > mg ? mr : mg
  if (mb > top) top = mb
  if (top < 1e-3) top = 1e-3
  const invTop = 1 / top
  const mean = (mr + mg + mb) / 3
  // Push away from grey, then lift so the brightest channel is full.
  const vr0 = mean + (mr - mean) * 1.6, vr = (vr0 > 0 ? vr0 : 0) * invTop
  const vg0 = mean + (mg - mean) * 1.6, vg = (vg0 > 0 ? vg0 : 0) * invTop
  const vb0 = mean + (mb - mean) * 1.6, vb = (vb0 > 0 ? vb0 : 0) * invTop
  let lift = vr > vg ? vr : vg
  if (vb > lift) lift = vb
  if (lift < 1e-3) lift = 1e-3
  const k = 0.85 / lift
  const or = vr * k + 0.15, og = vg * k + 0.15, ob = vb * k + 0.15
  return [or > 1 ? 1 : or, og > 1 ? 1 : og, ob > 1 ? 1 : ob]
}

/**
 * GLSL for the galaxy's fragment shader, before main: the glow's uniforms and planetGlow, the
 * glow at a pixel (colour, and how much: the caller lays it over what is there and adds a
 * little, so it reads against the sun's shafts as well as dark space) at a pixel whose ray passes `index`'s world, just outside its disc, unless a
 * nearer world is in the way (`nearest`, `found`). uGlow: strength, speed, steadiness (1 still:
 * reduced motion; part way for the chosen world), intensity (with the chosen world's boost).
 */
export const GLOW_GLSL = `
uniform int uGlowIndex; uniform vec4 uGlow; uniform vec3 uGlowColour; uniform float uGlowTime;
// The aura round world \`index\` at this pixel, before its colour and strength. Shared by the
// hover glow and the lobby's resting pulses (idlePulse.ts), so the two are one effect.
float glowAura(int index, vec3 ray, float nearest, int found, float steady, float speed) {
  vec4 w = uWorld[index];
  vec3 oc = uEye - w.xyz; float along = -dot(oc, ray);
  if (along <= 0.0 || (found >= 0 && found != index && nearest < along)) return 0.0;
  vec3 off = oc + ray * along;                                   // from the centre to the ray's closest pass
  float offSq = dot(off, off);
  float r = w.w;
  float maxR = r * 2.05;
  if (offSq <= r * r || offSq >= maxR * maxR) return 0.0;
  float invR = 1.0 / r;
  float missOverR = sqrt(offSq) * invR - 1.0;
  // Round the limb, in screen terms, so the tongues stay put as the world turns.
  vec2 plane = vec2(dot(off, uRight), dot(off, uUp));
  vec2 round = plane * inversesqrt(max(1e-8, dot(plane, plane)));
  // Its own clock, so it dances even while the orbits are held still.
  float oneMinusSteady = 1.0 - steady;
  float t = uGlowTime * speed * oneMinusSteady;
  // Tongues of light: two layers of noise flowing round the limb at different speeds.
  float tongues = noise(vec3(round * 2.3, t * 0.9)) * 0.62 + noise(vec3(round * 5.5 + 7.0, t * 1.8)) * 0.38;
  tongues = mix(tongues, 0.55, steady * 0.7);
  float flicker = oneMinusSteady > 0.001 ? 1.0 + 0.18 * sin(t * 6.0 + atan(plane.y, plane.x) * 5.0) * oneMinusSteady : 1.0;
  // Gone well before the edge of the search, so that edge never shows as a ring.
  // Rise [0, 0.02] and fall [0.55, 1.05] never overlap: evaluate only the active ramp.
  float env = 1.0;
  if (missOverR < 0.02) {
    float inT = missOverR * 50.0;
    env = inT * inT * (3.0 - 2.0 * inT);
  } else if (missOverR > 0.55) {
    float outT = (missOverR - 0.55) * 2.0;
    env = 1.0 - outT * outT * (3.0 - 2.0 * outT);
  }
  return exp(-missOverR / (0.14 + 0.4 * tongues)) * env * (0.5 + tongues) * flicker;
}
vec4 planetGlow(vec3 ray, float nearest, int found) {
  if (uGlowIndex < 0 || uGlow.x <= 0.001) return vec4(0.0);
  return vec4(uGlowColour, glowAura(uGlowIndex, ray, nearest, found, uGlow.z, uGlow.y) * uGlow.x * uGlow.w);
}`
