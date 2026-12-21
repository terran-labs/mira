import { defineParam, type Param } from '../../shared/params'
import type { LandmarkKind } from '../../shared/mapParams'
import type { NetClient } from '../net'
import type { TerrainLandmark } from '../world/Terrain'
import type { MapSurface } from '../world/terrain/mapColours'

function layer(group: string, key: string, label: string, enabled = true): Param<boolean> {
  return defineParam<boolean>({ id: 'hud.map' + key, label, group, scope: 'client', default: enabled })
}

const nav = 'Map navigation'
const vehicles = 'Map vehicles'
const places = 'Map places'
const caves = 'Map entrances'
const surface = 'Map surface'

export const mapVisible = layer(nav, 'Visible', 'Show minimap')
export const mapNorthUp = layer(nav, 'NorthUp', 'North up', false)
export const mapRing = layer(nav, 'Ring', 'Compass ring and ticks')
export const mapNorth = layer(nav, 'North', 'North label')
export const mapPole = layer(nav, 'Pole', 'North Pole')
export const mapRim = layer(nav, 'Rim', 'Off-map players and bots')

export const mapSelf = layer(vehicles, 'Self', 'My vehicle')
export const mapPlayers = layer(vehicles, 'Players', 'Other players')
export const mapBots = layer(vehicles, 'Bots', 'Bots')
export const mapZorb = layer(vehicles, 'Zorb', 'Zorb circles')
export const mapTag = layer(vehicles, 'Tag', 'Tag indicator')
export const mapHill = layer(vehicles, 'Hill', 'King of the Hill zone')
export const mapFlares = layer(vehicles, 'Flares', 'Plasma Thunder flares')

export const mapWhaleSharks = layer(places, 'WhaleSharks', 'Whale sharks')
export const mapWildlife = layer(places, 'Wildlife', 'Wildlife')
export const mapSurfBreaks = layer(places, 'SurfBreaks', 'Surf breaks', false)

/** Only the current room's own roster can grant access. A local key or saved switch cannot. */
export function confirmedMapAdmin(): boolean {
  const room = (globalThis.window as { miraNet?: NetClient } | undefined)?.miraNet
  return room?.connected === true && room.players?.get(room.id)?.role === 'creator'
}

export const mapCutaway = layer(caves, 'Cutaway', 'Cave cutaway')
export const mapUnderground = layer(caves, 'Underground', 'Underground vehicle cue')
export const mapSanctums = defineParam<boolean>({
  id: 'hud.mapSanctums', group: caves, scope: 'client', label: 'Grotto sanctums', default: true,
  get hidden() { return !confirmedMapAdmin() },
})

export const mapLandmarks = {
  base: layer(places, 'Bases', 'Space bases'),
  sanctuary: layer(places, 'Sanctuaries', 'Desert sanctuaries'),
  shipwreck: layer(places, 'Wrecks', 'Shipwrecks'),
  monument: layer(places, 'Monuments', 'Monuments'),
  arch: layer(places, 'Arches', 'Arches'),
  grove: layer(places, 'Groves', 'Groves'),
  spring: layer(places, 'Springs', 'Hot springs'),
  ramp: layer(places, 'Ramps', 'Launch ramps'),
  minor: layer(places, 'Structures', 'Other structures'),
  inland: layer(caves, 'Inland', 'Inland caves'),
  'through-tunnel': layer(caves, 'Tunnels', 'Through tunnels'),
  burrow: layer(caves, 'Burrows', 'Hillside burrows'),
  sea: layer(caves, 'SeaCaves', 'Sea caves'),
  grotto: layer(caves, 'Grottos', 'Coastal grottos'),
  'spring-cave': layer(caves, 'SpringCaves', 'Spring caves'),
  'spring-outlet': layer(caves, 'Outlets', 'Spring outlets'),
  'volcano-chamber': layer(caves, 'Chambers', 'Volcano chambers'),
  'lava-tube': layer(caves, 'Tubes', 'Lava tubes'),
} satisfies Record<Exclude<LandmarkKind, 'cavern'> | NonNullable<TerrainLandmark['feature']>, Param<boolean>>

export function showLandmark(kind: LandmarkKind, feature?: TerrainLandmark['feature']): boolean {
  // Only the cutaway shows passages. Never reserve space for an entrance or rim arrow.
  if (kind === 'cavern') return false
  return mapLandmarks[feature ?? kind].value
}

export const mapSurface = {
  terrain: layer(surface, 'Terrain', 'Terrain and relief'),
  snow: layer(surface, 'Snow', 'Snow'),
  shore: layer(surface, 'Shore', 'Shoreline'),
  roads: layer(surface, 'Roads', 'Roads'),
  sea: layer(surface, 'Sea', 'Sea'),
  ice: layer(surface, 'Ice', 'Sea ice'),
  rivers: layer(surface, 'Rivers', 'Rivers'),
  lakes: layer(surface, 'Lakes', 'Lakes'),
  pools: layer(surface, 'Pools', 'Pools'),
  lava: layer(surface, 'Lava', 'Lava'),
} satisfies Record<keyof MapSurface, Param<boolean>>

const surfaceKeys = Object.keys(mapSurface) as (keyof MapSurface)[]
export const surfaceIds = new Set(surfaceKeys.map(k => mapSurface[k].def.id))

/** Read once per bake. The default palette stays shared with the globe. */
export function surfaceSelection(): MapSurface | undefined {
  if (surfaceKeys.every(k => mapSurface[k].value)) return undefined
  const selection = {} as Record<keyof MapSurface, boolean>
  for (const k of surfaceKeys) selection[k] = mapSurface[k].value
  return selection
}
