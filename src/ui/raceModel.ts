import { formatInt } from './formatNumber'
import type { RaceState } from '../../shared/protocol'
import { wrapDelta } from '../../shared/wrap'

export interface RaceRole { id: number; host: boolean; connected: boolean }
export interface RacePosition { x: number; z: number; heading: number }

const RAD_TO_DEG = 180 / Math.PI

/** Room timestamps use seconds; wire durations use milliseconds. Never infer a new phase. */
export function raceSeconds(race: Readonly<RaceState>, roomNow: number): number {
  const elapsed = roomNow - race.updatedAt
  const rem = race.remainingMs - (Number.isFinite(elapsed) && elapsed > 0 ? elapsed * 1000 : 0)
  return Number.isFinite(rem) && rem > 0 ? Math.ceil(rem * 0.001) : 0
}
export function raceView(race: Readonly<RaceState>, role: Readonly<RaceRole>, roomNow: number) {
  const active = race.phase === 'countdown' || race.phase === 'running'
  const participants = race.participants
  let participantStatus: string | undefined
  for (let i = 0; i < participants.length; i++) {
    if (participants[i].id === role.id) { participantStatus = participants[i].status; break }
  }
  const seconds = raceSeconds(race, roomNow)
  const status = race.phase === 'countdown' ? (seconds ? `Starts in ${formatInt(seconds)}` : 'Waiting for start')
    : race.phase === 'running' ? (seconds ? `${formatInt(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')} left` : 'Waiting for result')
    : race.phase === 'finished' ? (race.winnerName ? `${race.winnerName} wins` : 'Race finished')
    : `Race cancelled${race.reason ? `: ${race.reason}` : ''}`
  return { status, active, leave: role.connected && active && participantStatus === 'racing',
    cancel: role.connected && active && role.host,
    role: raceRole(participantStatus, active, race.winnerId === role.id) }
}
/**
 * The player's own line under the race. Once it is over, nobody is still "Racing": an entrant
 * who did not reach the finish before the winner did not finish.
 */
function raceRole(status: string | undefined, active: boolean, won: boolean): string {
  if (!status) return 'Watching'
  if (status === 'withdrawn') return 'You left'
  if (active) return 'Racing'
  if (won) return 'You won'
  return status === 'finished' ? 'You finished' : 'Did not finish'
}
/** Nearest wrapped destination, relative to the same heading used by the minimap. */
export function raceDirection(race: Readonly<RaceState>, self: RacePosition, size: number) {
  if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(self.x) || !Number.isFinite(self.z) || !Number.isFinite(self.heading)
    || !Number.isFinite(race.destination.x) || !Number.isFinite(race.destination.z)) {
    return { metres: 0, degrees: 0 }
  }
  const dx = wrapDelta(self.x, race.destination.x, size), dz = wrapDelta(self.z, race.destination.z, size)
  return { metres: Math.round(Math.sqrt(dx * dx + dz * dz)), degrees: (Math.atan2(dx, -dz) + self.heading) * RAD_TO_DEG }
}
