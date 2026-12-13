// The cloud decks as the game sets them for a world (cloudStrata.ts): base, thickness, the slab the
// spread lets clouds fill, and the mid and cirrus layer heights.
import { loadWorld } from './world'
import { params } from '../../shared/params'
import { strataFor, deckThickness, strataAltitudes } from '../../src/fx/post/cloudLook'
import { deckSlab } from '../../src/fx/post/cloudColumns'
for (const kind of process.argv.slice(2)) {
  const w = loadWorld({ kind, seed: 7, channel: 'beta' })
  const v = (id: string) => Number(params.get(id)?.value)
  const look = w.data.settings.look, atmosphere = v('world.atmosphere')
  const strata = strataFor(look, atmosphere)
  const base = v('post.cloudBase') * (0.5 + v('weather.cloudElevation'))
  const thick = deckThickness(v('post.cloudDepth'), strata, v('post.cloudBillow'))
  const spread = v('post.cloudBaseSpread'), slab = deckSlab(spread)
  const alt = { mid: 0, cirrus: 0 }
  try { strataAltitudes(base + thick, v('post.cloudMidHeight'), v('post.cloudCirrusHeight'), alt) } catch {}
  console.log(kind, JSON.stringify({ look, atmosphere, cloudElevation: v('weather.cloudElevation'), coverage: v('weather.cloudCoverage'), postCloudBase: v('post.cloudBase'), postCloudDepth: v('post.cloudDepth'), billow: v('post.cloudBillow'),
    deckBase: Math.round(base), deckThickness: Math.round(thick), deckTop: Math.round(base + thick), spread, slab, slabBase: Math.round(base + slab[0] * thick), slabTop: Math.round(base + slab[1] * thick), strata, altitudes: alt }))
}
