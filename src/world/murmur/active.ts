/** Where the Murmur is in the world in play, for the map and Search, which load none of its drawing. */
export type MurmurPlace = () => Readonly<{ x: number; y: number; z: number }> | null

export let activeMurmur: MurmurPlace | null = null

export function setActiveMurmur(place: MurmurPlace | null): void { activeMurmur = place }
