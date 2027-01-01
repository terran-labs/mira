/**
 * The one weather (weatherState.ts) in a shader (#954): the same formula over nodes, and the uniforms that
 * carry the deck and the clock's drift. No texture of its own: the caller reads the weather map.
 *
 *   weatherColumnNode   the shared answer: for the ground, the light map, and whatever must match them
 *   viewColumnNode      the same column under this player's own five sliders: for the deck as it is drawn
 *
 * To put a cloud noise on the room's clock, wrap the product it already has:
 *
 *   const evolve: N = sharedTurn(time.mul(speed).mul(300))          // cloudStrata.ts, paintedDeck.ts
 *   const evolve: N = sharedDomeTurn(time.mul(speed).mul(300))      // AlienSkyMesh.ts, whose noise repeats nowhere
 *
 * The cloud shadow has its turn in uniforms already and needs none of this (cloudShadow.ts, CloudShadowFrame.turn).
 *
 * WHICH CLOCK IS SETTLED WHEN THE GRAPH IS BUILT. With `weather.shared` off sharedTurn hands back the node it was
 * given and the shader is the one it was. So every graph and material that calls it carries sharedTurnKey() in
 * its build key, or sharedWeather() (params.ts) where the key is a number. Never weatherShared.value: that moves
 * in play, before the settings veil is up, and the graph would be built in view.
 */
import { Vector4 } from 'three/webgpu'
import { atan, clamp, cos, exp, float, max, min, mix, renderGroup, round, sin, smoothstep, sqrt, uniform } from 'three/tsl'
import { sharedWeather } from './params'
import { type Arithmetic, type WeatherColumn, type WeatherDeck, type WeatherState, cloudBodyForGraph, column, soakLet } from './weatherState'

type N = any // TSL node

export const NODES: Arithmetic<N> = {
  of: v => float(v),
  add: (a, b) => a.add(b),
  sub: (a, b) => a.sub(b),
  mul: (a, b) => a.mul(b),
  div: (a, b) => a.div(b),
  min: (a, b) => min(a, b),
  max: (a, b) => max(a, b),
  clamp: (v, lo, hi) => clamp(v, lo, hi),
  mix: (a, b, k) => mix(a, b, k),
  smooth: (lo, hi, v) => smoothstep(float(lo), float(hi), v),
  sqrt: v => sqrt(v),
  sin: v => sin(v),
  cos: v => cos(v),
  exp: v => exp(v),
  // A bearing of nothing is anything at all on a graphics card, a NaN too.
  bearing: (x, z) => atan(z, x.add(1e-9)),
  wrap: v => v.sub(round(v)),
  body: (cover, kind, moisture) => cloudBodyForGraph().node(cover, kind, moisture),
}

const shared4 = () => uniform(new Vector4()).setGroup(renderGroup) as N
const deckA = shared4(), deckB = shared4(), view = shared4()
/** The land's share in the cloud (x), whether rain answers to the cover over the place (y), and the planet's say in the soak (z). w is not used. */
const deckC = shared4()
/** The cloud noise's drift in lattice cells (x, y) and how far it has turned over, the baked clouds' (z) and the dome's (w), from the room's clock. */
export const weatherMotion = shared4()

const SHARED: WeatherDeck<N> = {
  cover: deckA.x, planetCover: deckA.y, amount: deckA.z, usualKind: deckA.w,
  spread: deckB.x, base: deckB.y, thickness: deckB.z,
  liftShare: deckC.x, local: deckC.y,
}
const VIEW: WeatherDeck<N> = { ...SHARED, amount: view.x, spread: view.y, base: view.z, thickness: view.w }

/**
 * The column everyone agrees on, from a texel of the weather map. A place the map calls clear has cover 0
 * whatever its base and top say, and a world with no air has neither cloud nor rain.
 */
export function weatherColumnNode(texel: N): WeatherColumn<N> {
  return column<N>(NODES, texel.r, texel.g, texel.b, texel.a, SHARED)
}

/** That column as this player's own cloud sliders have it: the same until one is moved. */
export function viewColumnNode(texel: N): WeatherColumn<N> {
  return column<N>(NODES, texel.r, texel.g, texel.b, texel.a, VIEW)
}

/**
 * How wet the ground is: `rain` as weatherColumnNode has it there, and `soak` the texel of the weather map's
 * soak() (weatherMap.ts) at the same place. While systems stand still the soak is not read.
 */
export function wetnessNode(rain: N, soak: N): N {
  const held = mix(rain, soak.r.mul(deckC.z), deckB.w)
  const dry = max(float(1).sub(held), 0).toVar()
  return float(1).sub(dry.mul(dry).mul(dry))
}

/**
 * How far cloud noise has turned over: the room clock's, times `scale`, in a graph built with weather.shared
 * on. In one built with it off, `today` itself: the product of page time the caller has always used. Neither
 * declares anything, so it may be read in several shader functions. See the recipe at the top.
 */
export function sharedTurn(today: N, scale = 1): N {
  return sharedWeather() ? weatherMotion.z.mul(scale) : today
}
/** sharedTurn for the dome's own noise, which has a turn of its own (weatherState.ts DOME_TURN_REPEAT). */
export function sharedDomeTurn(today: N): N { return sharedWeather() ? weatherMotion.w : today }
/** What a graph that calls sharedTurn adds to its build key: nothing with the setting off, so today's keys stand. */
export const sharedTurnKey = (): string => sharedWeather() ? '|room' : ''

/** Hand the shaders this frame's deck and drift, and the deck as this player's own sliders have it. Null when the world is gone. */
export function showWeather(state: WeatherState | null, own?: Pick<WeatherDeck, 'amount' | 'spread' | 'base' | 'thickness'>): void {
  if (!state) { (weatherMotion.value as Vector4).set(0, 0, 0, 0); return }
  const d = state.frame.deck, moving = state.frame.moving, sky = state.frame.air > 0 ? 1 : 0, mine = own ?? d
  ;(deckA.value as Vector4).set(d.cover * sky, d.planetCover * sky, d.amount, d.usualKind)
  ;(deckB.value as Vector4).set(d.spread, d.base, d.thickness, moving ? 1 : 0)
  ;(deckC.value as Vector4).set(d.liftShare * sky, d.local, soakLet(moving?.rule ?? null, d.planetCover) * sky, 0)
  ;(view.value as Vector4).set(mine.amount, mine.spread, mine.base, mine.thickness)
  ;(weatherMotion.value as Vector4).set(state.drift.x, state.drift.z, state.turn, state.domeTurn)
}
