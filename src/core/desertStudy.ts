export const DESERT_STUDY_TERRAIN = 'combined-desert'
export const DESERT_STUDY_RECIPE = 'ares'
export const DESERT_STUDY_GLOBE = 'ares~desert-study'

export interface DesertStudy {
  readonly seed: number
}

interface DesertStudyCapability {
  readonly dev: boolean
  readonly secure: boolean
  readonly origin?: string
}

/** A dedicated preview origin only serves the study. An invalid study URL cannot open normal play. */
export function readDesertStudy(entry: URL, capability: DesertStudyCapability): DesertStudy | null {
  const dedicatedOrigin = Boolean(capability.origin && capability.origin === entry.origin)
  const query = entry.searchParams
  const versions = query.getAll('desertStudy')
  if (!dedicatedOrigin && !versions.length) return null
  if (!dedicatedOrigin || !capability.dev || !capability.secure) {
    throw new Error('The Desert study requires its dedicated offline development preview.')
  }
  if (versions.length !== 1 || versions[0] !== 'v1') {
    throw new Error('Open the Desert study with desertStudy=v1 and an explicit seed.')
  }
  const seeds = query.getAll('seed')
  const seed = Number(seeds[0])
  if (seeds.length !== 1 || !/^[0-9]{1,6}$/.test(seeds[0]) || seed < 1 || seed > 999999) {
    throw new Error('Choose a Desert study seed from 1 to 999999.')
  }
  for (const key of ['room', 'world', 'planet', 'forge', 'v', 'ref']) {
    if (query.has(key)) throw new Error('The Desert study opens locally without a room or shared world link.')
  }
  return { seed }
}
