import { copyLabVisitSwitches } from './visitURL'
import { sectionFromQuery } from './routes'

const ENTRY_PATH = /^(?:\/v\/v?\d+\.\d+\.\d+)?\/(forge(?:\.html)?\/?|index\.html)?$/
const PRIVATE_KEYS = new Set(['room', 'invite', 'private', 'token', 'creator', 'autoplay', 'portal', 'studio', 'ref'])

export function isStandaloneForgeEntry(entry: URL): boolean {
  const match = ENTRY_PATH.exec(entry.pathname)
  return Boolean(match && (match[1]?.startsWith('forge') || entry.searchParams.has('forge')))
}

/** Legacy selectors have passed through forgeRoute. Native links keep exhibit-specific settings. */
export function standaloneForgeURL(entry: URL, legacyQuery?: URLSearchParams, dev = false): URL {
  const url = new URL('/forge', entry)
  const settings = legacyQuery ?? entry.searchParams
  const audio = sectionFromQuery(settings) === 'Audio'
  for (const [key, value] of settings) {
    if (PRIVATE_KEYS.has(key.toLowerCase()) || ['v', 'gfx', 'webgl', 'forge'].includes(key)) continue
    // The Audio bench uses "world" for a biome name. A game world's encoded settings stay out.
    if (key.toLowerCase() === 'world' && !(key === 'world' && audio && /^[a-z-]+$/.test(value))) continue
    url.searchParams.append(key, value)
  }
  if (/^#[a-z][\w-]*$/i.test(entry.hash)) url.hash = entry.hash
  try {
    return copyLabVisitSwitches(entry, url)
  } catch (error) {
    if (!dev) throw error
    // The dev server can open the local Forge even when a pasted version selector is mistyped.
    const local = new URL(entry.href)
    local.searchParams.delete('v')
    return copyLabVisitSwitches(local, url)
  }
}

export function forgeGalaxyURL(entry: URL): URL {
  return copyLabVisitSwitches(entry, new URL('/', entry))
}

export function forgeVehicleURL(entry: URL, query: URLSearchParams, creationDirectory?: string): URL {
  const url = new URL('vehicle-lab.html', entry)
  if (creationDirectory) {
    const version = entry.searchParams.get('v')
    url.pathname = `${version ? `/v/${version}` : ''}${creationDirectory}/vehicle-lab.html`
  }
  url.search = query.toString()
  return url
}
