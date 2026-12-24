/**
 * Weather you can drive into (#871).
 *
 * The weather map already says where the thick cloud is, and the cloud march draws it there. The light and
 * the air on the ground did not ask: under a storm cell the shade was as blue and the far ridge as clear as
 * under open sky. This reads the cover above the camera (the same sum the march and the cloud shadows use,
 * cloudLook.localCover) and turns it into one share, 0 under open sky to 1 under the heart of a cell, eased
 * over a few seconds so a gap in the cloud never snaps the light. Environment feeds that share to the
 * cloud-lit shade (#861) and to the haze. A few numbers a frame on the CPU: no pass, target or texture.
 */
import { COVER_MOST, localCover } from '../../fx/post/cloudLook'
import { sampleWeatherMap, type WeatherMapData, type WeatherSample } from './weatherMap'

/** Local cover, as a share of the most a place takes, where a cell starts to count and where it is full. */
export const CELL_FROM = 0.45, CELL_FULL = 0.9
/** Seconds for the share to close most of the way to what is overhead. Driving speed crosses a cell edge in about this. */
export const CELL_EASE_SECONDS = 2.5
/** How much thicker the haze is under the heart of a cell: the far ridge goes, the near ground stays. */
export const CELL_HAZE_MORE = 2

const _sample: WeatherSample = { coverage: 0, kind: 0, moisture: 0, lift: 0 }

/** 0 under open sky to 1 under the heart of a cell, from the cover above a place. Smooth at both ends. */
export function cellShare(local: number): number {
  if (!Number.isFinite(local)) return 0
  const t = Math.min(1, Math.max(0, (local / COVER_MOST - CELL_FROM) / (CELL_FULL - CELL_FROM)))
  return t * t * (3 - 2 * t)
}

/** The cell share above a world position: the weather map there, shaped as the cloud march shapes it. */
export function cellShareAt(map: WeatherMapData, x: number, z: number, deckCover: number, planetCover: number): number {
  sampleWeatherMap(map, x, z, _sample)
  return cellShare(localCover(deckCover, planetCover, _sample.coverage, _sample.lift))
}

/** Ease `now` toward `target` over `dt` seconds. A long frame lands on the target; it never overshoots. */
export function easeCell(now: number, target: number, dt: number): number {
  if (!Number.isFinite(now)) return Number.isFinite(target) ? target : 0
  if (!Number.isFinite(target) || !(dt > 0)) return now
  return now + (target - now) * (1 - Math.exp(-dt / CELL_EASE_SECONDS * 2.3))
}

/** What the haze's density is multiplied by under a cell of `share`, with the setting at `amount`. 1 when off. */
export function cellHaze(share: number, amount: number): number {
  const k = Math.min(1, Math.max(0, amount)) * Math.min(1, Math.max(0, share))
  return Number.isFinite(k) ? 1 + CELL_HAZE_MORE * k : 1
}
