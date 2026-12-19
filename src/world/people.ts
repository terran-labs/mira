/**
 * Who is in the world: the vehicles of this player and of every other person in the room, as
 * every client already knows them. Anything that wants to treat all players alike (an animal
 * choosing whom to notice) reads this one list, so every client makes the same choice from the
 * same people. Bots are not people.
 */
export interface WorldPerson { id: number; x: number; y: number; z: number }

let source: () => readonly WorldPerson[] = () => []

/** Called once at start-up by whoever knows the vehicles and the room. */
export function setWorldPeople(list: () => readonly WorldPerson[]): void { source = list }

export function worldPeople(): readonly WorldPerson[] { return source() }
