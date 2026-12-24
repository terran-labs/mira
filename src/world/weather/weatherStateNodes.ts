/**
 * The one weather (weatherState.ts) in a shader (#954): the same formula over nodes, and the uniforms that
 * carry the deck and the clock's drift. No texture of its own: the caller reads the weather map.
 *
 *   weatherColumnNode   the shared answer: for the ground, the light map, and whatever must match them
 *   viewColumnNode      the same column under this player's own five sliders: for the deck as it is drawn
 *
 * To put a cloud noise on the room's clock, wrap the product it already has:
 *
 *   const evolve: N = sharedTurn(time.mul(speed).mul(300))          // cloudStrata.ts, AlienSkyMesh.ts (both places)
 *   u.slice.add(sharedTurn((time as N).mul(uSpeedRate), 0.004))     // cloudShadow.ts, whose rate holds the 0.004
 *
 * With `weather.shared` off that is the product passed in, untouched.
 */
import { Vector4 } from 'three/webgpu'
import { clamp, float, max, min, mix, renderGroup, smoothstep, uniform } from 'three/tsl'
import { type Arithmetic, type WeatherColumn, type WeatherDeck, type WeatherState, cloudBodyForGraph, column } from './weatherState'

type N = any // TSL node

const NODES: Arithmetic<N> = {
  of: v => float(v),
  add: (a, b) => a.add(b),
  sub: (a, b) => a.sub(b),
  mul: (a, b) => a.mul(b),
  min: (a, b) => min(a, b),
  clamp: (v, lo, hi) => clamp(v, lo, hi),
  mix: (a, b, k) => mix(a, b, k),
  smooth: (lo, hi, v) => smoothstep(float(lo), float(hi), v),
  body: (cover, kind, moisture) => cloudBodyForGraph().node(cover, kind, moisture),
}

const shared4 = () => uniform(new Vector4()).setGroup(renderGroup) as N
const deckA = shared4(), deckB = shared4(), view = shared4()
/** The cloud noise's drift in lattice cells (x, y) and how far it has turned over (z), from the room's clock; w is 1 with weather.shared on. */
export const weatherMotion = shared4()

const SHARED: WeatherDeck<N> = {
  cover: deckA.x, planetCover: deckA.y, amount: deckA.z, usualKind: deckA.w,
  spread: deckB.x, base: deckB.y, thickness: deckB.z,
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

/** weatherState.ts wetnessUnder in a shader. */
export function wetnessNode(rain: N): N {
  const dry = max(float(1).sub(rain), 0).toVar()
  return float(1).sub(dry.mul(dry).mul(dry))
}

/**
 * How far cloud noise has turned over: the room clock's, times `scale`, with weather.shared on, and with it
 * off `today`, the product of page time the caller has always used, untouched (mixed in by exactly 0). A
 * plain expression, not a branch: a node read in several shader functions must declare nothing in one of
 * them. See the recipe at the top.
 */
export function sharedTurn(today: N, scale = 1): N {
  return mix(today, weatherMotion.z.mul(scale), weatherMotion.w)
}

/** Hand the shaders this frame's deck and drift, and the deck as this player's own sliders have it. Null when the world is gone. */
export function showWeather(state: WeatherState | null, own?: Pick<WeatherDeck, 'amount' | 'spread' | 'base' | 'thickness'>): void {
  if (!state) { (weatherMotion.value as Vector4).set(0, 0, 0, 0); return }
  const d = state.frame.deck, sky = state.frame.air > 0 ? 1 : 0, mine = own ?? d
  ;(deckA.value as Vector4).set(d.cover * sky, d.planetCover * sky, d.amount, d.usualKind)
  ;(deckB.value as Vector4).set(d.spread, d.base, d.thickness, 0)
  ;(view.value as Vector4).set(mine.amount, mine.spread, mine.base, mine.thickness)
  ;(weatherMotion.value as Vector4).set(state.drift.x, state.drift.z, state.turn, state.shared ? 1 : 0)
}
