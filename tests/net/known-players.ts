import type { PlayerInfo, ServerMessage } from '../../shared/protocol'

/**
 * The players a client knows after its newest welcome, from any delivery. A welcome over
 * MAX_JSON_BYTES sent to a plain hello carries only the joiner, and the room follows it with the
 * others as profile messages (Room.welcome); a largeWelcome hello gets them all in one welcome.
 * Later join, profile and leave messages update the list. Sorted by id, so a test reads the same
 * roster whichever delivery it got, and a new world setting that grows the welcome (issue 625:
 * `world.mushroomWheelGive` took one fixture past the limit) does not change what it sees.
 */
export function knownPlayers(messages: readonly ServerMessage[]): PlayerInfo[] {
  let from = -1
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].type === 'welcome') { from = i; break }
  if (from < 0) return []
  const players = new Map<number, PlayerInfo>()
  for (const p of (messages[from] as Extract<ServerMessage, { type: 'welcome' }>).players) players.set(p.id, p)
  for (let i = from + 1; i < messages.length; i++) {
    const m = messages[i]
    if (m.type === 'join' || m.type === 'profile') players.set(m.player.id, m.player)
    else if (m.type === 'leave') players.delete(m.id)
  }
  return [...players.values()].sort((a, b) => a.id - b.id)
}
