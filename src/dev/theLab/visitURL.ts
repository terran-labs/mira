import { createFrozenResourceResolver } from '../../core/frozenResources'

/** Keep the frozen build and renderer for the round trip, without carrying a room or private invite. */
export function copyLabVisitSwitches(entry: URL, url: URL): URL {
  const { version } = createFrozenResourceResolver(entry.href)
  if (version) url.searchParams.set('v', version)
  for (const key of ['webgl', 'gfx']) {
    const value = entry.searchParams.get(key)
    if (value !== null) url.searchParams.set(key, value)
  }
  return url
}
