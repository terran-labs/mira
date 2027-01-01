import { params } from '../../shared/params'
import { worldIdForLook } from '../../shared/recipes'
import { DEFAULT_TRIM, type BotVehicleKind } from '../../shared/protocol'
import { CYBER_CONFIG } from '../vehicles/cyber/params'

const mixed = ['buggy', 'hovercraft', 'buggy', 'jet'] as const
// Keep a gas truck in the first slot even on the smallest quality budget.
// The other two builds carry the climbing tyres and the six-wheel solar bed.
const builds = [CYBER_CONFIG.standard, CYBER_CONFIG.knobby, CYBER_CONFIG.leviathan, CYBER_CONFIG.standard]
export const onRift = () => worldIdForLook(params.get('terrain.look')?.value) === 'ares'

export function fleetKind(index: number, mixedFleet: boolean): BotVehicleKind {
  if (!mixedFleet) return 'buggy'
  return onRift() ? 'cyber' : mixed[index % mixed.length]
}

export function fleetBuild(index: number, kind: string) {
  return kind === 'cyber' && onRift() ? builds[index % builds.length] : 0
}

/** Slot colours are shared by host and guests. Advance the hue even on repeat builds. */
export function fleetPaint(index: number, kind: string): [string, string, string] {
  const hue = (index * 137.508 + 15) % 360
  if (kind !== 'cyber' || !onRift()) return [`hsl(${hue}, 85%, 55%)`, '#ffffff', DEFAULT_TRIM]
  const light = index % 2 === 0
  return [`hsl(${hue}, ${light ? 85 : 64}%, ${light ? 56 : 36}%)`,
    `hsl(${(hue + 178) % 360}, 96%, 68%)`, light ? '#172338' : '#e5dbbd']
}
