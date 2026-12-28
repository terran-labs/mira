/**
 * Whose work is whose in a world this player started and friends built in (#542). The owner, asked
 * whether the player's device should keep what friends build in their world: "Yes, keep it all."
 *
 * The pieces, ground, plants and paths are kept where the player's own always were (landStore.ts,
 * scatterStore.ts, pathStore.ts, BuildMode STORE), friends' work among them. This store holds only
 * the friends' names, and for each item of each part whose it is, in the order the items are kept:
 * 0 is the player's own, 1 the first name. A part whose length is not the one stored was changed by
 * something that knew nothing of this, so it is read as all the player's own.
 */
import { BUILD_HALVES, MAX_BUILD_AUTHORS, type BuildHalf } from '../../shared/buildState'
import { MAX_NAME_LENGTH } from '../../shared/protocol'

const STORE = 'mira.makers.v1:'
export type Parts = Readonly<Record<BuildHalf, readonly object[]>>

/** Note whose each item is, for those that are not the player's own. */
export function readMakers(key: string, parts: Parts, into: WeakMap<object, string>): void {
  let raw: Partial<Record<BuildHalf | 'names', unknown>> | null = null
  try { raw = JSON.parse(localStorage.getItem(STORE + key) ?? 'null') } catch { raw = null }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.names)) return
  const names = raw.names.slice(0, MAX_BUILD_AUTHORS).map(name => typeof name === 'string' ? name.slice(0, MAX_NAME_LENGTH) : '')
  for (const half of BUILD_HALVES) {
    const whose = raw[half]
    if (!Array.isArray(whose) || whose.length !== parts[half].length) continue
    parts[half].forEach((item, i) => { const name = names[whose[i] - 1]; if (name) into.set(item, name) })
  }
}

export function keepMakers(key: string, parts: Parts, makers: WeakMap<object, string>): void {
  const names: string[] = []
  const whose = {} as Record<BuildHalf, number[]>
  for (const half of BUILD_HALVES) {
    whose[half] = parts[half].map(item => {
      const name = makers.get(item)
      if (!name) return 0
      const at = names.indexOf(name)
      return at >= 0 ? at + 1 : names.push(name)
    })
  }
  try {
    if (names.length) localStorage.setItem(STORE + key, JSON.stringify({ names, ...whose }))
    else localStorage.removeItem(STORE + key)
  } catch { /* A full or forbidden store loses the names, never the session. */ }
}
