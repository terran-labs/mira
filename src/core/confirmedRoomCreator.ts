/** Only the connected room's roster can grant creator controls. Saved settings cannot. */
export function confirmedRoomCreator(): boolean {
  type Room = { connected: boolean; id: number; players?: ReadonlyMap<number, { role?: string }> }
  const room = (globalThis as { window?: { miraNet?: Room } }).window?.miraNet
  return room?.connected === true && room.players?.get(room.id)?.role === 'creator'
}
