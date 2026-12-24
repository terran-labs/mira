/**
 * Apply only at creation. An older Alpine room or world code may omit the relief
 * entirely and still describe valid ground under a saved player.
 */
export const ALPINE_SIERRA_SETTINGS: Readonly<Record<string, number>> = Object.freeze({
  'terrain.alpineAscent': 1,
  'terrain.alpineRelief': 4,
  // The Alpine world revision (#762): new worlds run the unified core generator, landlocked,
  // with distributed lakes and tarns (revision 2); saved rev-0 and rev-1 worlds keep their revision.
  'terrain.alpineRevision': 2,
  'terrain.alpineGeomorph': 1,
  // #816: older worlds stay at 0 through its row in worldLinkVersion.ts.
  'terrain.alpineRiverBanks': 1,
  // #820: drivable granite shelves on the ordinary hillsides, fresh worlds only.
  'terrain.alpineShelves': 1,
  // #820: walk-in clefts behind the shelves and joint gullies down the hillsides, fresh worlds only.
  'terrain.alpineFissures': 1,
  'terrain.treeCover': 0.7,
  'terrain.nightLife': 0,
  'world.grottos': 0,
  'water.thermalVents': 0,
  'terrain.snowLine': 0.64,
  'sun.timeOfDay': 9.2,
  'sun.ambient': 0.48,
  // #762: at 0.26 sunlit granite sat in the AgX tone map's shoulder and bleached
  // to white whatever its albedo. 0.20 keeps lit faces in range against a deeper sky.
  'sky.exposure': 0.2,
  // #762: shade is cooler than sun, not saturated zenith blue.
  'sky.fillSaturation': 0.45,
  // Keep Alpine's own moon and occasional aurora over the divide.
  'sky.neighbourWorlds': 0,
  'weather.auroraFrequency': 0.06,
  'sky.meteors': 0.2,
  'weather.cloudCoverage': 0.15,
  'weather.cloudDensity': 0.16,
  'weather.cloudElevation': 0.8,
  'weather.cloudScale': 0.00017,
  // The atmospheric sky supplies both aerial extinction and the horizon veil.
  // Keep most of the visible moisture down on the lake instead.
  // #762: the planet's air is scaled to a few hundred metre planet, so the full share
  // veiled walls 500 to 900 m away in pale sky colour.
  // #815: 0.03 / 0.02 / 0.00015 went too far the other way: ridges at every distance
  // read the same grey, with no aerial depth. These (the owner's choice, "Rich Blue Depth",
  // 23 December 2026) turn far granite slate blue and step the ridges back, while lit
  // granite near the lake keeps its warm grey.
  'weather.aerialRayleigh': 0.15,
  'weather.aerialMie': 0.045,
  'weather.fogDensity': 0.0001,
  'weather.hazeDensity': 0.00042,
  'weather.hazeHeight': 13,
  'weather.fogBanks': 0.1,
  'weather.fogBankHeight': 9,
  'weather.fogCoast': 0.65,
  'weather.fogValley': 0.2,
  'weather.fogAllDay': 0.2,
  // #762: analytic height-banded pale blue-grey valley mist over the lakeside forest.
  'weather.alpineValleyMist': 1,
  'water.reflection': 0.6,
  'water.waveHeight': 0.15,
  'water.waveLength': 13,
  'water.chop': 0.25,
  'water.ripple': 0.8,
  'water.shoreFoam': 0.04,
  'water.shoreFade': 0.45,
  'water.clarity': 19,
  'water.scatter': 0.21,
})
