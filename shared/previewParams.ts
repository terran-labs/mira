/** Runtime settings shared by the game and the room, without renderer dependencies. */
import { defineParam } from './params'
import './hoverSubParams'
import './padParams'
import './water/surfParams'

export const underwaterReachScale = defineParam<number>({
  id: 'light.underwaterReachScale', label: 'Underwater headlight range multiplier', group: 'Vehicle looks', scope: 'world',
  default: 2.5, min: 1, max: 4, step: .1,
})

/**
 * New trucks in preview (issues 450 and 451): offered in the vehicle picker while this is on.
 * Client scoped: it decides what this player may pick, and a truck already in a room is drawn
 * for everyone the preview is on for. The one declaration both trucks share.
 */
export const newTrucks = defineParam<number>({
  id: 'vehicles.newTrucks', label: 'New trucks (preview)', group: 'Vehicle looks', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})

export const jetHoverBrakeTurn = defineParam<number>({
  id: 'jet.hoverBrakeTurn', label: 'Hover brake turn multiplier (0 classic)', group: 'Jet', scope: 'world',
  default: 1.45, min: 0, max: 2, step: 0.05,
})
export const fogDayDensity = defineParam<number>({
  id: 'weather.fogDayDensity', label: 'Daytime haze density', group: 'Weather', scope: 'world',
  default: 0.32, min: 0, max: 3, step: 0.01,
})
export const fogNightDensity = defineParam<number>({
  id: 'weather.fogNightDensity', label: 'Nighttime haze density', group: 'Weather', scope: 'world',
  default: 0.9, min: 0, max: 3, step: 0.01,
})
export const fogNightLight = defineParam<number>({
  id: 'weather.fogNightLight', label: 'Night mist radiance', group: 'Weather', scope: 'world',
  default: 0.024, min: 0, max: 0.12, step: 0.001,
})
export const fogNightBankShare = defineParam<number>({
  id: 'weather.fogNightBankShare', label: 'Night bank share of dawn peak', group: 'Weather', scope: 'world',
  default: 0.5, min: 0, max: 1, step: 0.01,
})
export const fogValleyFalloff = defineParam<number>({
  id: 'weather.fogValleyFalloff', label: 'Valley mist falloff (m)', group: 'Weather', scope: 'world',
  default: 28, min: 1, max: 80, step: 1,
})
export const weatherAlpineValleyMist = defineParam<number>({
  id: 'weather.alpineValleyMist', label: 'Alpine valley mist strength', group: 'Weather', scope: 'world',
  default: 0, min: 0, max: 2, step: 0.05,
})
export const fogLavaCoast = defineParam<boolean>({
  id: 'weather.fogLavaCoast', label: 'Mist over lava coastlines', group: 'Weather', scope: 'world',
  default: false,
})

export const buggySkipCoastDrag = defineParam<number>({
  id: 'water.buggy.skipCoastDrag', label: 'Buggy: off-throttle planing drag (1/s)', group: 'Water', scope: 'world',
  default: 0.16, min: 0, max: 1, step: 0.01,
})

export const waterDepthZones = defineParam<number>({
  id: 'water.depthZones', label: 'Depth-stratified water colour', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.05,
})
export const underwaterAmbience = defineParam<number>({
  id: 'audio.underwaterAmbience', label: 'Underwater ambience gain', group: 'Audio', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.05,
})

export const terrainClipmap = defineParam<number>({
  id: 'terrain.clipmap', label: 'Camera-centred terrain rings', group: 'Terrain', scope: 'client',
  default: 1, min: 0, max: 1, step: 1, deferred: true,
})
export const clipmapSpacing = defineParam<number>({
  id: 'terrain.clipmapSpacing', label: 'Finest terrain grid target (m)', group: 'Terrain', scope: 'client',
  default: 2, min: 0.5, max: 4, step: 0.5,
})
/**
 * Physical heightfield grid spacing in metres (#1352 Phase 4): 4 is the standard 513x513 grid for
 * a 2048 m world (default for saved worlds, phones, and low-RAM devices); 2 doubles linear
 * resolution to 1025x1025 across terrain generation, Rapier collision, clipmap atlas, and RTIN
 * chunks so visual and physical ground agree on finer ridges, crests, and dunes.
 */
export const terrainGridStep = defineParam<number>({
  id: 'terrain.gridStep', label: 'Heightfield cell spacing (m): 4 standard, 2 high detail', group: 'Terrain', scope: 'world', deferred: true,
  default: 4, min: 2, max: 4, step: 2,
})
export const microDisplacement = defineParam<number>({
  id: 'terrain.microDisplacement', label: 'Close terrain relief', group: 'Terrain', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})
export const microDisplacementScale = defineParam<number>({
  id: 'terrain.microDisplacementScale', label: 'Close terrain relief strength', group: 'Terrain', scope: 'client',
  default: 0, min: 0, max: 1, step: 0.05,
})

/**
 * The owner, 12 December 2026: "this atmospheric glow feels very intense. Can you make the atmospheric
 * glow adjustable". Scales the sky's own light (the air's glow round the planet seen from high up and
 * from orbit), fading in with the camera's height from a quarter of the air shell to its top, so the
 * sky seen from the ground is unchanged (planetaryAtmo.ts orbitGlowScale). 1 is the look as shipped.
 * Lighting of the land is untouched: only the sky's drawn colour scales.
 */
export const skyOrbitGlow = defineParam<number>({
  id: 'sky.orbitGlow', label: 'Atmosphere glow seen from high up (1 = as now)', group: 'Sky', scope: 'client',
  default: 1, min: 0, max: 2, step: 0.05,
})
/**
 * The owner, 12 December 2026: "perhaps we could just have a bit of a glow, perhaps a slightly different
 * color on the night side of the planet". A faint airglow in the planet's air seen from high up and from
 * orbit, strongest at the limb, showing where the sun's own light in the air is dim (planetaryAtmo.ts
 * nightGlowColour). Fades in with height as sky.orbitGlow does, so the night sky from the ground is unchanged.
 * Beta starts at 0.5 (analytically calibrated through AgX and ACESFilmic with fixed-reference sunlit
 * suppression, #607); production stays at 0 (zero shader cost).
 */
export const skyNightGlow = defineParam<number>({
  id: 'sky.nightGlow', label: 'Night-side glow seen from high up (0 off)', group: 'Sky', scope: 'client',
  default: 0.5, min: 0, max: 3, step: 0.05,
})
/**
 * The night-side glow's airglow colour: -1 (the default) takes it from the world's own air (oxygen's green
 * leaned toward the sky's colour, planetaryAtmo.ts airglowTint), 0 to 360 overrides it with that hue.
 */
export const skyNightGlowHue = defineParam<number>({
  id: 'sky.nightGlowHue', label: 'Night-side glow colour (hue in degrees; -1 from the world\'s air)', group: 'Sky', scope: 'client',
  default: -1, min: -1, max: 360, step: 1,
})
/** How much light from neighbouring worlds and moons above the horizon adds to the night-side glow (planetshine). */
export const skyNightGlowPlanetshine = defineParam<number>({
  id: 'sky.nightGlowPlanetshine', label: 'Night-side glow: light from neighbouring worlds and moons', group: 'Sky', scope: 'client',
  default: 1, min: 0, max: 3, step: 0.05,
})
/**
 * Issue 607. From high over a small planet, the land near the limb is drawn eased toward the
 * sphere, so the outline meets the sky's smooth ground instead of a ring of crags standing proud of
 * it (src/world/terrain/limbEase.ts), and everything standing on the land with it (curve.ts). Drawn only:
 * physics is untouched. Exactly 0 below an altitude
 * derived from the tile, the radius and the highest relief, so nothing changes on or near the ground.
 * The owner, 12 December 2026, on 1: "rounding it too much ... split the difference between on and off
 * or make this adjustable". Both channels use 0.5. The shadow
 * lowering in the sky's shafts and the fog follows the same strength (curve.ts limbEasedHeight).
 */
export const terrainLimbEase = defineParam<number>({
  id: 'terrain.limbEase', label: 'Planet outline from above: rounding (0 off, 1 full)', group: 'Terrain', scope: 'client',
  default: 0.5, min: 0, max: 1, step: 0.05,
})
/** How far before the limb (degrees round the planet) the ease begins. 60 cleared Desert 2's crag ring in the #607 sweep (25, 45 and a grazing band did not). */
export const terrainLimbEaseStart = defineParam<number>({
  id: 'terrain.limbEaseStart', label: 'Planet outline from above: how far in from the edge rounding begins (degrees)', group: 'Terrain', scope: 'client',
  default: 60, min: 2, max: 80, step: 1,
})

export const rigidCurve = defineParam<number>({
  id: 'world.rigidCurve', label: 'Rigid objects and true chase distance', group: 'World',
  scope: 'client', default: 1, min: 0, max: 1, step: 1,
})

export const monumentPhenomena = defineParam<number>({
  id: 'world.monumentPhenomena', label: 'Monument sanctuary phenomena', group: 'World',
  scope: 'world', default: 1, min: 0, max: 1, step: 1,
})
/**
 * Chorus at the landmark (#939). On: each extra person gathered at the world's landmark adds
 * struck notes to one shared tune and a step of light to its inlay, which pulses with every note,
 * the same for everyone in the room, worked out on each client from positions it already holds and
 * the room's clock. Off: the landmark is exactly as before.
 * World scoped so a whole room has it or does not.
 */
export const landmarkChorus = defineParam<number>({
  id: 'world.landmarkChorus', label: 'Landmark chorus: more people, more notes and light', group: 'World',
  scope: 'world', default: 0, min: 0, max: 1, step: 1,
})
export const phenomenaDelay = defineParam<number>({
  id: 'monument.phenomenaDelay', label: 'Sanctuary charge time (s)', group: 'World',
  scope: 'world', default: 6, min: 0.25, max: 60, step: 0.25,
})
export const phenomenaSelector = defineParam<number>({
  id: 'monument.phenomenaSelector', label: 'Sanctuary phenomenon (-1 shuffle, 0 float, 1 colour, 2 X-ray, 3 storm, 4 soar, 5 pillar)', group: 'World',
  scope: 'world', default: -1, min: -1, max: 5, step: 1,
})

export const lobbyCelestial = defineParam<number>({
  id: 'sky.lobbyCelestial', label: 'Show celestial bodies from the lobby solar system',
  group: 'Sky', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})

/**
 * The sky as the planet's own shell of air (src/world/sky/planetaryAtmo.ts, issue #284): a sky
 * from the ground, a glowing rim round the planet from high up, space above it. 0 is the
 * flat-world sky, clouds and fog as shipped.
 */
/**
 * Issue 387, Orbital Sky Phase 2. Three previews, each 0 in production and on in the beta.
 *
 * sky.neighbourWorlds: every world's sky carries its near neighbours in the lobby's solar system
 * and, where it has no moon of its own in the lobby, one or two small moons
 * (src/world/sky/ephemeris.ts). Off, a world sees only its own moon or the planet it circles, as
 * shipped. A world setting: everyone in a room sees the same sky.
 */
/**
 * Issue 421 (resonant chain; Trojan companion spheres removed 8 December 2026 in #467). The
 * lobby's planets go round in whole-number turns of one repeating pattern, on the orbits Kepler's
 * law gives those periods, with phases that keep them spread (src/ui/galaxy/resonance.ts): the
 * shipped worlds never have more than six of their eight planets in one quarter of the sky. 0 is
 * the system as shipped. A world setting: it moves the planets, so everyone in a room must agree
 * on it.
 */
export const lobbyResonantOrbits = defineParam<number>({
  id: 'lobby.resonantOrbits', label: 'Resonant orbits (preview)',
  group: 'Sky', scope: 'world', default: 1, min: 0, max: 1, step: 1, hidden: true,
})
export const skyNeighbourWorlds = defineParam<number>({
  id: 'sky.neighbourWorlds', label: 'Neighbour planets and small moons in every sky (preview)',
  group: 'Sky', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})
/**
 * sky.limbShafts: the land's shadow and the clouds' shade the sunlight in the planet's air
 * (src/world/sky/atmoNodes.ts), so light grazing past mountains and cloud shows as shafts in the
 * sky, from low flight and from orbit. The strength of the shade, 0 none. Levels own where it
 * runs (PRESET_TABLE): none at Minimal, Low and Medium. A client setting: it is a look.
 */
export const skyLimbShafts = defineParam<number>({
  id: 'sky.limbShafts', label: 'Shafts in the planet\'s air from mountains and cloud (preview)',
  group: 'Sky', scope: 'client', default: 1, min: 0, max: 1, step: 0.05,
})
/**
 * sky.shaftSkyFloor: the sky light that stays inside a shaft's shadow, a share of the sun there (#556).
 * Without it the blue sky behind bright cloud at a low sun went grey; 0.38 is the value ported from the
 * unshipped fix and lifts about 40 percent of that grey. A beta preview (the verifier, #556: it changes the
 * look at every sun height): production 0 is the shafts exactly as shipped. A client setting: it is a look.
 */
export const skyShaftSkyFloor = defineParam<number>({
  id: 'sky.shaftSkyFloor', label: 'Sky light kept inside cloud and mountain shadows (preview)',
  group: 'Sky', scope: 'client', default: 0.38, min: 0, max: 1, step: 0.01,
})
/**
 * sky.shaftSkyFloorLow: the same share with the sun low, where one mountain's shadow fills the whole dusk
 * sky (#823). At 0.38 that sky kept about a third of its light; at 0.75 it keeps about two thirds and the
 * shadow still reads as a soft wedge. The day's value takes over as the sun climbs (atmoNodes.ts shaftSkyFloorAt).
 */
export const skyShaftSkyFloorLow = defineParam<number>({
  id: 'sky.shaftSkyFloorLow', label: 'Sky light kept inside those shadows at a low sun',
  group: 'Sky', scope: 'client', default: 0.75, min: 0, max: 1, step: 0.01,
})
/**
 * sky.shaftCloudShade: the most of the sun a cloud takes from the air in its shadow (#556). Production 0.7
 * is the shafts as shipped; the beta's 0.45, ported with the sky floor, keeps the sky behind cloud from
 * going grey. A client setting: it is a look.
 */
export const skyShaftCloudShade = defineParam<number>({
  id: 'sky.shaftCloudShade', label: 'How deep cloud shadows are in the air (preview)',
  group: 'Sky', scope: 'client', default: 0.45, min: 0, max: 1, step: 0.01,
})
/**
 * sky.spaceSun: the sun sharpens as the air thins with height: a harder disc, a tighter corona,
 * less haze round it and fine diffraction spikes (src/world/sky/AlienSkyMesh.ts). 0 is the sun
 * as shipped at every height. A client setting: it is a look.
 */
export const skySpaceSun = defineParam<number>({
  id: 'sky.spaceSun', label: 'Crisp sun above the air (preview)',
  group: 'Sky', scope: 'client', default: 1, min: 0, max: 1, step: 0.05,
})
export const skyAtmoOptics = defineParam<number>({
  id: 'sky.atmoOptics', label: 'Atmospheric optics', group: 'Sky', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})
export const skyOrbitalStars = defineParam<number>({
  id: 'sky.orbitalStars', label: 'Spectral stars above the atmosphere', group: 'Sky', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})
/**
 * Issue 613. How bright the Milky Way is wherever it shows: from the ground at night and by day,
 * at altitude and from orbit. Every part of the galaxy (glow, dust clouds, its star clusters) is
 * multiplied by it after the exposure and the star boosts, so 0 removes it and 1 is the look as
 * shipped. The owner, 12 December 2026: "It's still annoyingly bright." Beta starts dimmer.
 */
export const skyMilkyWay = defineParam<number>({
  id: 'sky.milkyWay', label: 'Milky Way brightness', group: 'Sky', scope: 'client',
  default: 0.4, min: 0, max: 2, step: 0.05,
})
/**
 * Issue 556. The Milky Way's glow by day, as a share of its night strength. The band is drawn at a
 * night's exposure whatever the sun, so from orbit over the sunlit side it showed as broad grey
 * smears with dark dust lanes behind a bright planet. Stars are not changed. 1 is as shipped.
 */
export const skyMilkyWayByDay = defineParam<number>({
  id: 'sky.milkyWayByDay', label: 'Milky Way by day (preview)', group: 'Sky', scope: 'client',
  default: 0.1, min: 0, max: 1, step: 0.05,
})
export const skyOrbitalStarBoost = defineParam<number>({
  id: 'sky.orbitalStarBoost', label: 'Orbital star brightness', group: 'Sky', scope: 'client',
  default: 2.2, min: 0.5, max: 4, step: 0.1,
})
export const skyPlanetaryAtmo = defineParam<number>({
  id: 'sky.planetaryAtmo', label: 'Planetary atmosphere (curved sky, clouds and haze)',
  group: 'Sky', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})
/**
 * Issue 649. Earth-like optical air path for sunlight in the planetary atmosphere: a 770 m planet
 * with a 120 m scale height crosses only about 3 zenith columns at the horizon against Earth's 38,
 * so a low sunrise barely reddens. 0 (production default) uses the drawn planet's own shell;
 * 1 uses Earth's radius-to-air ratio for sunlight transmittance while keeping the small planet's
 * geometry, horizon dip, view transmittance and day-night line intact.
 */
export const skyAtmoSunPath = defineParam<number>({
  id: 'sky.atmoSunPath', label: 'Planetary sky: Earth-like sunrise air path (preview)',
  group: 'Sky', scope: 'client', default: 1, min: 0, max: 1.5, step: 0.05,
})
/**
 * Issue 556. The day sky stays blue for a flight over the cloud deck (planetaryAtmo.upperDaylightLift):
 * thin sight lines are lit as if the camera were no higher than `sky.upperDaylightFrom` of the air's
 * height, and let go to the black of space between `sky.upperDaylightTo` of it and its top. 0 is the
 * shipped sky, black with stars by day from about 420 m on a 720 m shell. From 0.2 the zenith over
 * the cloud deck stays about as blue as a 140 m hover's (0.4 still left it navy at 520 m, issue 556).
 */
export const skyUpperDaylight = defineParam<number>({
  id: 'sky.upperDaylight', label: 'Blue day sky over the clouds (preview)', group: 'Sky', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.05,
})
export const skyUpperDaylightFrom = defineParam<number>({
  id: 'sky.upperDaylightFrom', label: 'Blue day sky: held from (share of air height)', group: 'Sky', scope: 'client',
  default: 0.2, min: 0, max: 0.9, step: 0.01,
})
export const skyUpperDaylightTo = defineParam<number>({
  id: 'sky.upperDaylightTo', label: 'Blue day sky: space begins (share of air height)', group: 'Sky', scope: 'client',
  // Calibrated to 0.6 (issue 649, 12 December 2026): on a 720 m air the 0.8 release let the sky go from day blue to
  // black over 144 m, 42 percent of its light in one 7.5 m climb step; 0.6 halves that and keeps about
  // 80 percent of the held light at 470 m. The owner's standard: "extremely smooth and gradual".
  default: 0.6, min: 0.3, max: 0.99, step: 0.01,
})
/**
 * How much of the sun's own colour grade, warm at sunrise and sunset, the sky keeps under the upper
 * air's daylight hold (issue 649). 1 is the sun's own; 0 the above-the-air grade the sky had before.
 */
export const skyUpperDaylightSunrise = defineParam<number>({
  id: 'sky.upperDaylightSunrise', label: 'Blue day sky: keeps the sunrise colour', group: 'Sky', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.01,
})
/**
 * The day's stars follow the light the sky draws overhead (issues 645, 654), as a share of this planet's
 * zenith seen from the ground at noon: all of them at or below `From`, none at or above `To`. In a real sky
 * stars show once it is about a thousandth of noon or less, and not at a hundredth (a sun 1.5 degrees up).
 */
export const skyUpperDaylightStarsFrom = defineParam<number>({
  id: 'sky.upperDaylightStarsFrom', label: 'Stars: all show below this share of noon sky light overhead', group: 'Sky', scope: 'client',
  default: 0.0005, min: 0, max: 0.2, step: 0.0005,
})
export const skyUpperDaylightStarsTo = defineParam<number>({
  id: 'sky.upperDaylightStarsTo', label: 'Stars: none show above this share of noon sky light overhead', group: 'Sky', scope: 'client',
  default: 0.005, min: 0.0005, max: 1, step: 0.0005,
})

/**
 * Issue 327. The volumetric clouds as strata with sunlit scattering (src/fx/post/cloudStrata.ts):
 * a low deck of cumulus or stratus shaped by planet, a mid layer of rippled rows or lens bands and
 * a high veil of cirrus; a silver lining toward the sun, depth in the cloud bodies, sky and ground
 * fill, sunset colours that reach the cirrus last, and the march's stripes filtered out. 0 is the
 * one flat layer as shipped. A client setting: it is a look, drawn only where a quality level
 * draws the volumetric clouds.
 *
 * Issue 384. 2 is the same strata with the low deck drawn from baked 3D noise
 * (src/fx/post/cloudAtlas.ts) and the world's weather map (src/world/weather/weatherMap.ts), and
 * lit by light scattered many times; 1 stays as it was, for comparing the two.
 */
export const postCloudLook = defineParam<number>({
  id: 'post.cloudLook', label: 'Cloud look: 0 one layer, 1 strata, 2 strata from baked noise and weather (preview)',
  group: 'Post', scope: 'client', default: 2, min: 0, max: 2, step: 1, deferred: true,
})

/**
 * Issue 386. Shadows of the low cloud deck on the ground and the sea: 0 none, 1 full. They are
 * drawn only under cloud look 2 (post.cloudLook), whose weather map and noise they are cut from,
 * and only where a quality level draws the volumetric clouds (PRESET_TABLE).
 */
export const weatherCloudShadows = defineParam<number>({
  id: 'weather.cloudShadows', label: 'Cloud shadows on the ground and sea (preview)',
  group: 'Weather', scope: 'client', default: 1, min: 0, max: 1, step: 0.05,
})

export const skyAuroraStyle = defineParam<number>({
  id: 'sky.auroraStyle', label: 'Aurora look: 0 curtains, 1 low arc, 2 tall curtains, 3 glow, 4 alternate low arc and tall curtains',
  group: 'Sky', scope: 'world', default: 4, min: 0, max: 4, step: 1,
})

/**
 * Issue 345. The aurora as light in a shell of the planet's upper air (src/world/sky/ionosphere.ts)
 * that a jet can climb into, through and above, in place of curtains painted on the sky's dome.
 * Read only with sky.planetaryAtmo on; 0 is the dome's auroras as shipped. A world setting:
 * everyone in a room flies through the same curtains.
 */
export const skyIonosphereAurora = defineParam<number>({
  id: 'sky.ionosphereAurora', label: 'Aurora in the ionosphere (fly into, through and above it)',
  group: 'Sky', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})
/** The shell's lower edge above the ground, metres: the curtains' hem, above the cloud layer. */
export const skyIonosphereBase = defineParam<number>({
  id: 'sky.ionosphereBase', label: 'Ionosphere base (m)', group: 'Sky', scope: 'world',
  default: 450, min: 200, max: 2000, step: 10,
})
/** The shell's top above the ground, metres: where the tallest rays end. */
export const skyIonosphereTop = defineParam<number>({
  id: 'sky.ionosphereTop', label: 'Ionosphere top (m)', group: 'Sky', scope: 'world',
  default: 830, min: 300, max: 4000, step: 10,
})

export const skyAuroraConfluence = defineParam<number>({
  id: 'sky.auroraConfluence', label: 'Planetary aurora substorms', group: 'Sky', scope: 'world',
  default: 1, min: 0, max: 1, step: 1,
})
export const skyAuroraActivity = defineParam<number>({
  id: 'sky.auroraActivity', label: 'Aurora storm activity (-1 natural, 0 quiet, 1 extreme)', group: 'Sky', scope: 'world',
  default: -1, min: -1, max: 1, step: 0.01,
})

export const auroraFrequency = defineParam<number>({
  id: 'weather.auroraFrequency', label: 'Aurora rarity (0 off, 0.06 rare, 1 always)',
  group: 'Weather', scope: 'world', default: 0.5, min: 0, max: 1, step: 0.01,
})

export const sunDogFrequency = defineParam<number>({
  id: 'weather.sunDogFrequency', label: 'Sun Dog rarity (0 off, 0.5 natural, 1 always)',
  group: 'Weather', scope: 'world', default: 0.5, min: 0, max: 1, step: 0.01,
})

export const wingScan = defineParam<number>({
  id: 'buggy.wingScan', label: 'Horizontal wing lattice scan',
  group: 'Buggy', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})

export const zorbMorph = defineParam<number>({
  id: 'zorb.morph', label: 'Open and close style (0 classic, 1 meridian fold, 2 lattice bloom, 3 petal unfurl)',
  group: 'Zorb', scope: 'world', default: 2, min: 0, max: 3, step: 1,
})

export const zorbConstantOpening = defineParam<boolean>({
  id: 'zorb.constantOpening', label: 'Constant Zorb opening speed', group: 'Zorb',
  scope: 'world', default: true,
})

/** Full open or close duration. A reversal uses the remaining share, with a 30 percent minimum. */
export const zorbMorphTime = defineParam<number>({
  id: 'zorb.morphTime', label: 'Open and close time (s), styles 1 to 3',
  group: 'Zorb', scope: 'world', default: 0.60, min: 0.1, max: 1.5, step: 0.01,
})

/**
 * The springy Zorb (#483, preview). The owner, 9 December 2026: "Use some kind of easing
 * transition when zorbs open so it looks less like a linear scan and more like a force field
 * being deployed... make the vehicle bounce just a little bit when the zorb is deployed,
 * especially over water... Vehicle also falls too slowly when the zorb is retracted."
 * On: with `zorb.morph` 1 to 3 the ball bursts open on an ease-out (`zorb.openEase`), lets the
 * vehicle pop off what it stands on (`zorb.deployBounce`, more over liquid with
 * `zorb.waterPop`), and on closing collapses in `zorb.collapseTime` and leaves the vehicle to
 * gravity at once. Off: the shipped opening and the carried set-down. World scope, because
 * all of it is physics every copy of a ball must agree on (src/vehicles/zorb.ts).
 */
export const zorbLively = defineParam<boolean>({
  id: 'zorb.lively', label: 'Springy Zorb open and quick drop (preview)', group: 'Zorb',
  scope: 'world', default: true,
})
/** How sharply the springy opening starts and slows: 1 is a steady speed, higher bursts out faster and slows more into its end. */
export const zorbOpenEase = defineParam<number>({
  id: 'zorb.openEase', label: 'Springy opening burst (1 steady, higher snappier)', group: 'Zorb',
  scope: 'world', default: 3, min: 1, max: 5, step: 0.1,
})
/** Height (m) the springy opening lets the vehicle pop off the ground, at any mass and gravity. */
export const zorbDeployBounce = defineParam<number>({
  id: 'zorb.deployBounce', label: 'Bounce when the Zorb opens (m)', group: 'Zorb',
  scope: 'world', default: 0.8, min: 0, max: 2, step: 0.05,
})
/** Extra height (m) of that pop when the ball opens on water or lava. */
export const zorbWaterPop = defineParam<number>({
  id: 'zorb.waterPop', label: 'Extra bounce on water (m)', group: 'Zorb',
  scope: 'world', default: 1.2, min: 0, max: 3, step: 0.05,
})
/** Seconds the springy Zorb takes to collapse when it closes; the vehicle falls freely meanwhile. */
export const zorbCollapseTime = defineParam<number>({
  id: 'zorb.collapseTime', label: 'Zorb collapse time (s)', group: 'Zorb',
  scope: 'world', default: 0.16, min: 0.05, max: 0.6, step: 0.01,
})

export const macroShapes = defineParam<number>({
  id: 'terrain.macroShapes', label: 'Rounded terrain and shallow summit outlets',
  group: 'Terrain', scope: 'world', deferred: true, default: 1, min: 0, max: 1, step: 1,
})

export const massifStyle = defineParam<number>({
  id: 'terrain.massifStyle', label: 'Central mountain: 0 classic, 1 by biome, 2 breached caldera, 3 twin peaks, 4 rift mesa',
  group: 'Terrain', scope: 'world', deferred: true, default: 1, min: 0, max: 4, step: 1,
})

export const marsButtes = defineParam<number>({
  id: 'terrain.marsButtes', label: 'Mars buttes and yardangs',
  group: 'Terrain', scope: 'world', deferred: true, default: 1, min: 0, max: 1, step: 1,
})

export const alpineGranite = defineParam<number>({
  id: 'terrain.alpineGranite', label: 'Alpine granite cliffs and benches',
  group: 'Terrain', scope: 'world', deferred: true, default: 1, min: 0, max: 1, step: 1,
})

export const alpineIceLine = defineParam<number>({
  id: 'terrain.alpineIceLine', label: 'Freeze Alpine inland water above the snow line',
  group: 'Terrain', scope: 'world', deferred: true, default: 1, min: 0, max: 1, step: 1,
})

export const alpineValleyPilot = defineParam<number>({
  id: 'terrain.alpineValleyPilot', label: 'Treeless Alpine valley and lookout on seed 373048',
  group: 'Terrain', scope: 'world', deferred: true, default: 1, min: 0, max: 1, step: 1,
})

export const alpineAscent = defineParam<number>({
  id: 'terrain.alpineAscent', label: 'Alpine Ascent landscape',
  group: 'Terrain', scope: 'world', deferred: true, default: 0, min: 0, max: 1, step: 1,
})

/**
 * The Alpine world revision (#762). Stamped at creation (shared/alpineSierra.ts), so a saved world keeps the
 * revision it was made with and its ground, trees and collision stay as they were: 0 is every world made before
 * this setting, 1 adds elevation zones (zoned forest) and the other collision-changing work gated with it.
 * Test it with alpineRevision(settings) (src/world/terrain/settings.ts).
 */
export const alpineRevisionParam = defineParam<number>({
  id: 'terrain.alpineRevision', label: 'Alpine world revision',
  group: 'Terrain', scope: 'world', deferred: true, default: 0, min: 0, max: 2, step: 1,
})

/**
 * Alpine geomorphology (#807). 1 reshapes a revision 2 Alpine world's mountains after the shape pass:
 * the crag field is taken as uplift and carved by stream-power erosion into dendritic ridges, couloirs
 * and arêtes, glaciated above the snowline into troughs and cirques, with scree aprons at the foot.
 * Fresh Alpine worlds stamp this on. Missing values in old saves retain the original ground.
 */
export const alpineGeomorph = defineParam<number>({
  id: 'terrain.alpineGeomorph', label: 'Alpine geomorphology (#807)',
  group: 'Terrain', scope: 'world', deferred: true, default: 0, min: 0, max: 1, step: 1,
})

/**
 * Granite shelves (#820). 1 carves drivable shelves into a revision 2 Alpine world's ordinary granite
 * hillsides, each with an approach a vehicle can climb and leave by (src/world/terrain/alpineGeo/shelves.ts).
 * Better in every way, so it carries no link row (#1054): every revision 2 Alpine world, saved or new,
 * opens with it on, and the pass gates on biome and revision. 0 is kept for tuning only.
 * The same default on beta and production (#680).
 */
export const alpineShelves = defineParam<number>({
  id: 'terrain.alpineShelves', label: 'Granite shelves (#820)',
  group: 'Terrain', scope: 'world', deferred: true, default: 1, min: 0, max: 1, step: 1,
})

/**
 * Alpine river banks (#816). 1 cuts a revision 2 Alpine world's steep river reaches deeper and gives
 * them shoulders, so cascades sit in the rock instead of on it. It moves the ground beside rivers by
 * metres, so fresh Alpine worlds stamp it on and every world made before it stays at 0.
 */
export const alpineRiverBanks = defineParam<number>({
  id: 'terrain.alpineRiverBanks', label: 'Alpine river banks (#816)',
  group: 'Terrain', scope: 'world', deferred: true, default: 0, min: 0, max: 1, step: 1,
})

/**
 * Curvature- and slope-aware heightfield ridge/Nyquist smoothing (#1352).
 * Removes sub-4 m sawtooth aliasing on steep ridges and peaks right after landform evaluation
 * while preserving shorelines, spawn pads, roads, caves, and space bases. Default 1 so improved
 * terrain reaches every world per #819; legacy Alpine Ascent saves (alpineRelief < 4) stay
 * bit-for-bit untouched.
 */
export const terrainRidgeSmooth = defineParam<number>({
  id: 'terrain.ridgeSmooth', label: 'Steep ridge Nyquist smoothing (#1352)',
  group: 'Terrain', scope: 'world', deferred: true, default: 1, min: 0, max: 1, step: 1,
})

/** Saved vehicles rely on the original ground. 0 keeps the stock terrain,
 * 1 and 2 retain the Ascent valleys, 3 the original Sierra and 4 its glacial basin. */
export const alpineRelief = defineParam<number>({
  id: 'terrain.alpineRelief', label: 'Sculpted Alpine valley',
  group: 'Terrain', scope: 'world', deferred: true, default: 0, min: 0, max: 4, step: 1,
})

/**
 * Issue 289. Rivers, lava and water, lie in the ground under them and run into the lake, pool or
 * sea they reach without a seam. On: a lava river is draped onto its carved bed like a water river
 * (it hung in the air wherever the ground fell away faster than its planned line), no river stands
 * more than its own depth above the ground across its width, drawn or floated on, and a river
 * takes on the look of the still liquid it meets. It changes where liquid is, so it is a world
 * setting and the room knows it.
 */
export const riverSeating = defineParam<number>({
  id: 'terrain.riverSeating', label: 'Rivers seated in their channels and blended into pools',
  group: 'Terrain', scope: 'world', deferred: true, default: 1, min: 0, max: 1, step: 1,
})

/**
 * Issue 569. First-principles waterways redesign: dual-bank river containment with tucked edges
 * (zero open-air water slabs), enlarged vaulted spring caverns encircling a calm central spring
 * pool with dry rocky shore ledges, and watershed/saddle-breaching routing into the sea or broad
 * natural terminal lakes (zero dead-end box canyons). Production stays bit-for-bit unchanged (0)
 * until signed off; beta enables it (1).
 */
export const terrainWaterwaysV2 = defineParam<number>({
  id: 'terrain.waterwaysV2', label: 'Bank-seated waterways, vaulted spring caverns, and watershed routing (preview)',
  group: 'Terrain', scope: 'world', deferred: true, default: 1, min: 0, max: 1, step: 1,
})

/**
 * Issue 288. The cave foundation: spring cave hoods and natural arch feet are welded into the
 * slope they stand on (ground-snapped skirts, the ground's own normals and shading at the join),
 * and rocky worlds get one prototype cavern cut into a hillside, with a tunnel and a chamber
 * meshed from a rock field. It changes the ground and its colliders, so it is a world setting
 * and the room knows it.
 */
export const terrainCaves = defineParam<number>({
  id: 'terrain.caves', label: 'Caves grown out of the slope, and a prototype cavern',
  group: 'Terrain', scope: 'world', deferred: true, default: 1, min: 0, max: 1, step: 1,
})

/** A shared world setting because the monolith approach changes the driven terrain. */
export const planetRouteStyles = defineParam<number>({
  id: 'terrain.planetRouteStyles', label: 'Planet route network: 0 classic, 1 planet routes',
  group: 'Terrain', scope: 'world', deferred: true, default: 1, min: 0, max: 1, step: 1,
})

export const alpineRoadLook = defineParam<number>({
  id: 'terrain.alpineRoadLook', label: 'Alpine roads: 0 slate composite, 1 by route, 2 stone causeway, 3 basalt decking, 4 granite pass',
  group: 'Terrain', scope: 'client', default: 1, min: 0, max: 4, step: 1,
})

export const worldGrottos = defineParam<number>({
  id: 'world.grottos', label: 'Mushroom grottos: 0 none, 1 mixed formations and species, 2 fairy rings, 3 table stands, 4 elder groves',
  group: 'World', scope: 'world', default: 1, min: 0, max: 4, step: 1,
})

export const reactiveFauna = defineParam<number>({
  id: 'water.reactiveFauna', label: 'Parting shoals and luminous wakes', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})

export const thermalVents = defineParam<number>({
  id: 'water.thermalVents', label: 'Hydrothermal chimneys and rising water', group: 'Water', scope: 'world',
  default: 1, min: 0, max: 1, step: 1,
})

export const waterChimneyContact = defineParam<number>({
  id: 'water.chimneyContact', label: 'Solid mineral chimney walls', group: 'Water', scope: 'world',
  default: 1, min: 0, max: 1, step: 1,
})

/**
 * Beads of water on the camera lens after it comes up out of the sea. Off, in production and in the beta
 * (the owner, 8 December 2026, issue 457: "I don't like these water drops on the camera lens. Turn them
 * off again."). The waterline's own meniscus is drawn either way. A player can still turn the beads on.
 */
export const surfacingDrops = defineParam<number>({
  id: 'water.surfacingDrops', label: 'Water beads after surfacing', group: 'Water', scope: 'client',
  default: 0, min: 0, max: 1, step: 1,
})

export const scenerySpringPhysics = defineParam<number>({
  id: 'world.scenerySpringPhysics', label: 'Spring stems and resistant underwater brush',
  group: 'World', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})

export const mushroomSpringUpgrade = defineParam<number>({
  id: 'world.mushroomSpringUpgrade', label: 'Flexing mushroom stems and spring caps',
  group: 'World', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})
export const mushroomSpringResistance = defineParam<number>({
  id: 'world.mushroomSpringResistance', label: 'Medium mushroom stiffness multiplier',
  group: 'World', scope: 'world', default: 2.5, min: 1, max: 5, step: 0.1,
})
/**
 * How far a giant mushroom's cap gives under wheels resting or landing on it (issue 625): its
 * weight on the cap's off-centre side tips the cap that way and a landing sets it swaying. Read
 * through every vehicle's wheel contract (`Vehicle.getWaterWheels`), never by vehicle kind.
 * 0 keeps caps rigid under wheels, as before; on in beta for the owner to judge.
 */
export const mushroomWheelGive = defineParam<number>({
  id: 'world.mushroomWheelGive', label: 'Mushroom cap give under wheels',
  group: 'World', scope: 'world', default: 0.5, min: 0, max: 2, step: 0.05,
})
export const ripplePadBend = defineParam<number>({
  id: 'world.ripplePadBend', label: 'Ripple Pad fork travel (radians)', group: 'World', scope: 'world',
  default: 0.28, min: 0.05, max: 0.4, step: 0.01,
})
export const rainCatcherBend = defineParam<number>({
  id: 'world.rainCatcherBend', label: 'Rain Catcher fork travel (radians)', group: 'World', scope: 'world',
  default: 0.48, min: 0.05, max: 0.8, step: 0.01,
})
export const mushroomSpringPop = defineParam<number>({
  id: 'world.mushroomSpringPop', label: 'Small mushroom lift multiplier',
  group: 'World', scope: 'world', default: 1.2, min: 0, max: 2, step: 0.05,
})

/**
 * The largest mushroom draws a duration uniformly between these limits (#999).
 * Smaller mushrooms scale the same roll by their relative size (#1300).
 * A trip is drawn and played on each player's own
 * screen and is never sent to the room. If the minimum is set above the maximum the two swap.
 */
export const mushroomTripMin = defineParam<number>({
  id: 'world.mushroomTripMin', label: 'Largest mushroom trip minimum (s)',
  group: 'World', scope: 'client', default: 20, min: 1, max: 600, step: 1,
})
export const mushroomTripMax = defineParam<number>({
  id: 'world.mushroomTripMax', label: 'Largest mushroom trip maximum (s)',
  group: 'World', scope: 'client', default: 90, min: 1, max: 600, step: 1,
})
/**
 * How round or sharp a mushroom trip's rise and fall is (issue 999). Strength follows one curve
 * over the whole trip, zero at both ends and full at the middle: sin squared at 1, a broader
 * crest below 1, a narrower one above. The peak stays at the middle at any value.
 */
export const mushroomTripShape = defineParam<number>({
  id: 'world.mushroomTripShape', label: 'Mushroom trip curve (below 1 broad, above 1 sharp)',
  group: 'World', scope: 'client', default: 1, min: 0.6, max: 3, step: 0.05,
})

export const floraBend = defineParam<number>({
  id: 'world.floraBend', label: 'Plant bend limit (radians)', group: 'World', scope: 'world',
  default: 1.2, min: 0.1, max: 1.45, step: 0.05,
})
export const floraLaunch = defineParam<number>({
  id: 'world.floraLaunch', label: 'Plant rebound lift', group: 'World', scope: 'world',
  default: 0.45, min: 0, max: 1, step: 0.05,
})
export const floraFlip = defineParam<number>({
  id: 'world.floraFlip', label: 'Plant rebound leverage', group: 'World', scope: 'world',
  default: 0.8, min: 0, max: 1, step: 0.05,
})
export const floraWakeStrength = defineParam<number>({
  id: 'world.floraWakeStrength', label: 'Plant flyby wake sway', group: 'World', scope: 'world',
  default: 1, min: 0, max: 3, step: 0.05,
})
export const floraGearForce = defineParam<number>({
  id: 'world.floraWeaponForce', label: 'Gear push on plants', group: 'World', scope: 'world',
  default: 1, min: 0, max: 3, step: 0.05,
})
export const sceneryStemStrength = defineParam<number>({
  id: 'world.sceneryStemStrength', label: 'Mushroom stem pushback', group: 'World', scope: 'world',
  default: 1, min: 0, max: 2, step: 0.05,
})
/**
 * Issue 417. The sea's tall plants (kelp, seaweed, lantern plumes) have flexible shafts
 * (src/world/terrain/seaShaft.ts): a vehicle that brushes one at any height is pushed off it
 * softly and slowed a little, more near the root and less near the top, and the plant is drawn
 * curving aside at the height it was touched. 0 is the sea as shipped: kelp's own resistance at
 * its root line and plants that lean from the root. A world setting: it is a force on vehicles,
 * the same for everyone in a room.
 */
export const waterShaftContact = defineParam<number>({
  id: 'water.shaftContact', label: 'Sea plants: flexible shafts (preview)', group: 'Water', scope: 'world',
  default: 1, min: 0, max: 2, step: 0.05,
})
/** Solid kelp holdfasts with flexible growth above them (#566). */
export const waterRootedContact = defineParam<number>({
  id: 'water.rootedContact', label: 'Sea kelp: solid cone bases (preview)', group: 'Water', scope: 'world',
  default: 1, min: 0, max: 1, step: 1,
})
/**
 * Sea plants that remember (issue 465, owner 8 December 2026: "I just want to be able to make the vegetation
 * dance more"): kelp, seaweed, plumes and seagrass part round whole hulls and sway back from a wake with
 * memory (src/world/terrain/seaWake.ts), tall kelp bows on an arc, soft corals flex, and every stony coral is
 * a firm obstacle. A preview: on in the beta, off in production until the owner signs it off. World-scoped
 * because it decides which corals are solid, which every player in a room must agree on.
 */
export const waterPlantWake = defineParam<number>({
  id: 'water.plantWake', label: 'Sea plants: wake, dance and soft corals (preview)', group: 'Water', scope: 'world',
  default: 1, min: 0, max: 1, step: 1,
})
export const sceneryBrushStrength = defineParam<number>({
  id: 'world.sceneryBrushStrength', label: 'Coral and kelp resistance', group: 'World', scope: 'world',
  default: 1, min: 0, max: 2, step: 0.05,
})

/**
 * Issue 314. The seabed's crystal spires as slightly translucent stone with light drifting slowly
 * inside them (`crystalGlow` in src/world/terrain/bioGlow.ts, drawn by BenthicReef.ts).
 * Their shape, colliders and colours do not change, and the host rock stays solid. 0 is the
 * opaque crystal as shipped. A world setting: everyone in a room sees the same reef.
 */
export const crystalTranslucency = defineParam<number>({
  id: 'water.crystalTranslucency', label: 'Translucent seabed crystals with drifting inner light',
  group: 'Water', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})
/** Share of what is behind a crystal that shows through the middle of a flat face. Edges, ridges and the foot stay solid. Used when crystal translucency is enabled. */
export const crystalClarity = defineParam<number>({
  id: 'water.crystalClarity', label: 'Crystal see-through on flat faces', group: 'Water', scope: 'client',
  default: 0.3, min: 0, max: 0.7, step: 0.01,
})
/** Brightness of the light inside a translucent crystal. Used when crystal translucency is enabled. */
export const crystalLight = defineParam<number>({
  id: 'water.crystalLight', label: 'Crystal inner light brightness', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 2.5, step: 0.05,
})
/** How fast the inner light climbs a crystal, as a multiple of its slow default. 0 holds it still. Used when crystal translucency is enabled. */
export const crystalDrift = defineParam<number>({
  id: 'water.crystalDrift', label: 'Crystal inner light drift speed', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 4, step: 0.05,
})

export const waterKelpMorph = defineParam<number>({
  id: 'water.kelpMorph', label: 'Kelp grows into its full form over, metres (0 changes at once)',
  group: 'Water', scope: 'client', default: 14, min: 0, max: 40, step: 1,
})

export const waterWakeLook = defineParam<number>({
  id: 'water.wakeLook', label: 'Driving wake (0 original, 1 restrained)',
  group: 'Water', scope: 'client', default: 0, min: 0, max: 1, step: 1,
})

export const zorbGroundExposure = defineParam<number>({
  id: 'zorb.groundExposure', label: 'Grounded wind exposure', group: 'Zorb', scope: 'world',
  default: 0.36, min: 0, max: 1, step: 0.01,
})
export const zorbSailTime = defineParam<number>({
  id: 'zorb.sailTime', label: 'Wind sail transition (s)', group: 'Zorb', scope: 'world',
  default: 0.4, min: 0.05, max: 2, step: 0.05,
})
export const zorbAnchor = defineParam<number>({
  id: 'zorb.anchor', label: 'Ground brake grip (tenths of g)', group: 'Zorb', scope: 'world',
  default: 12, min: 0, max: 25, step: 1,
})

/**
 * Next-gen steering limit at speed, as a multiple of what the tyres can hold. Up to half the
 * grip fade speed full lock asks for 1.1 times the grip, so it corners without sliding. From
 * there to the fade speed that loosens to this value: 1 grips, higher breaks into a drift. The
 * classic Mira angles are always the ceiling.
 */
export const buggySteerLimit = defineParam({
  id: 'buggy.steerLimit', label: 'Steering at speed (x grip)', group: 'Buggy', scope: 'world',
  default: 4, min: 0.5, max: 4, step: 0.05,
})

/**
 * Friction coefficient at the grip fade speed and above. Classic Mira friction had no ceiling,
 * so it could change direction at speed far harder than a real tyre; this is what lets next-gen
 * do the same. (The id is from when this was the sliding coefficient.)
 */
export const buggySlide = defineParam({
  id: 'buggy.slide', label: 'Grip at high speed', group: 'Buggy', scope: 'world',
  default: 4.6, min: 0.2, max: 5, step: 0.01,
})

/** Most the counter-steer assist may swing the front wheels, degrees. Was a fixed 45. */
export const buggyFollowMax = defineParam({
  id: 'buggy.followMax', label: 'Counter-steer limit (deg)', group: 'Buggy', scope: 'world',
  default: 22, min: 5, max: 45, step: 1,
})

/**
 * Seconds the counter-steer assist takes to follow the slide angle. Instant, it chased every
 * bounce over rough ground and steered hard while a wheel was in the air, which threw the buggy
 * into spins (owner, 30 November 2026). It also weakens with each wheel off the ground.
 */
export const buggyFollowSmoothing = defineParam({
  id: 'buggy.followSmoothing', label: 'Counter-steer smoothing (s)', group: 'Buggy', scope: 'world',
  default: 0.18, min: 0, max: 1, step: 0.01,
})

/** Additional grounded downforce under full steering input, in g at 40 m/s. */
export const buggyCornerDownforce = defineParam({
  id: 'buggy.cornerDownforce', label: 'Downforce while steering (g)', group: 'Buggy', scope: 'world',
  default: 0.2, min: 0, max: 1, step: 0.05,
})

/**
 * Issue 311. The lava sea seen from far off (src/fx/material.ts): past the distance where its
 * near pattern is smaller than a pixel it was one flat orange. 1 to 3 give it a pattern hundreds
 * of metres across instead: 1 dark plates parted by glowing rifts, 2 slow convection bands and
 * upwellings, 3 a dark crust laced with thin bright veins. 0 is the flat glow as shipped. A world
 * setting like the other lava looks: everyone in a room sees the same sea.
 */
export const lavaFarTexture = defineParam<number>({
  id: 'lava.farTexture', label: 'Distant lava: 0 flat glow, 1 tectonic rifts, 2 convection swirls, 3 ash-veined crust',
  group: 'Lava', scope: 'world', default: 1, min: 0, max: 3, step: 1,
})

export const fireflyGlades = defineParam<number>({
  id: 'terrain.fireflyGlades', label: 'Firefly swarm glades', group: 'Terrain', scope: 'world',
  default: 1, min: 0, max: 1, step: 1,
})

/**
 * Issue 313. Alpine and Archipelago meadows grow several kinds of wildflower (daisy tufts,
 * buttercups, nodding bellflowers, umbels, speedwell spires) gathered into pockets and bouquets
 * with open grass between them, each plant with its own height, lean and shade. 0 is the one
 * daisy per cell as shipped. A world setting: everyone in a room sees the same meadow.
 */
export const wildflowers = defineParam<number>({
  id: 'terrain.wildflowers', label: 'Wildflower varieties in drifts', group: 'Terrain', scope: 'world',
  default: 1, min: 0, max: 1, step: 1,
})

/**
 * Issue 330. Plants grow out of the ground instead of sitting on it: a root is exactly the
 * ground's colour and sheen where it meets the soil, each plant is seated on the slope under
 * it, sparse plants leave a soft shade on the ground at their foot, tips let low light
 * through, and seagrass, kelp, seaweed and plumes take the seabed's colour at their holdfasts
 * (src/world/terrain/vegBlend.ts). 0 is the cover as shipped. A world setting: everyone in a
 * room sees the same meadow. The four below tune it and do nothing while it is off.
 */
export const vegBlend = defineParam<number>({
  id: 'terrain.vegBlend', label: 'Plants blended into the ground', group: 'Terrain', scope: 'world',
  default: 1, min: 0, max: 1, step: 1,
})
/** How far up a plant the ground's colour reaches before its own takes over: higher is a longer, softer root. */
export const vegRootBlend = defineParam<number>({
  id: 'terrain.vegRootBlend', label: 'Plant roots: soil colour reach', group: 'Terrain', scope: 'world',
  default: 1, min: 0.1, max: 3, step: 0.05,
})
/** How high the ground's colour reaches up a trunk half a metre thick (#1067). A stem takes less, a root flare more. */
export const vegFootHeight = defineParam<number>({
  id: 'terrain.vegFootHeight', label: 'Tree feet: ground colour reach (m)', group: 'Terrain', scope: 'world',
  default: 0.25, min: 0.05, max: 1.5, step: 0.05,
})
/** How much of the grain of the Mire's photographed moss goes on over the broad feet that stand in it (#1067). 0 leaves them the generated ground's. */
export const vegFootPhoto = defineParam<number>({
  id: 'terrain.vegFootPhoto', label: 'Tree feet: photographed ground', group: 'Terrain', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.05,
})
/** The shade just above the root in dense growth, where a trunk meets the ground, and the soft shade on the ground under a lone plant. */
export const vegContactShade = defineParam<number>({
  id: 'terrain.vegContactShade', label: 'Plant roots: contact shade', group: 'Terrain', scope: 'world',
  default: 1, min: 0, max: 2, step: 0.05,
})
/** Low sun, headlights and aurora coming through the tips of leaves and blades. */
export const vegBacklight = defineParam<number>({
  id: 'terrain.vegBacklight', label: 'Plant tips: light through leaves', group: 'Terrain', scope: 'world',
  default: 1, min: 0, max: 2, step: 0.05,
})
/** How deep every plant is sunk into the ground, so no root edge shows on a slope. */
export const vegSeat = defineParam<number>({
  id: 'terrain.vegSeat', label: 'Plant roots: sunk into the ground (cm)', group: 'Terrain', scope: 'world',
  default: 2, min: 0, max: 6, step: 0.5,
})

/**
 * Issue 304. Physical headlamps on every vehicle (src/vehicles/effects/headlampOptics.ts): a
 * chrome bezel and fluted reflector under a domed lens when off, a lit projector that the bloom
 * picks up and a soft glare at the lens when on. 0 is the lamp faces as shipped. A world setting:
 * how vehicles look to everyone, and with it on the Jet's beams leave its wing-root ribbon.
 */
export const headlampOptics = defineParam<number>({
  id: 'light.headlampOptics', label: 'Chrome headlamps with lenses and glare',
  group: 'Vehicle looks', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})
/** How bright a lit lamp's lens and bowl are. The beam on the ground is separate and unchanged. */
export const headlampGlow = defineParam<number>({
  id: 'light.headlampGlow', label: 'Headlamp lens brightness', group: 'Vehicle looks', scope: 'world',
  default: 1, min: 0, max: 3, step: 0.05,
})
/** The soft glare and streak at a lit lens, seen from in front. 0 removes it. */
export const headlampGlare = defineParam<number>({
  id: 'light.headlampGlare', label: 'Headlamp glare', group: 'Vehicle looks', scope: 'world',
  default: 1, min: 0, max: 3, step: 0.05,
})
/** Depth of the reflector's flutes: how much the chrome bowl breaks the sky and sun into glints. */
export const headlampScintillation = defineParam<number>({
  id: 'light.headlampScintillation', label: 'Headlamp reflector sparkle', group: 'Vehicle looks', scope: 'world',
  default: 1, min: 0, max: 2, step: 0.05,
})

/**
 * Issue 287. The jet's six-sided tail ring folds away for hover and landing, the counter-slide
 * retract the owner approved in the vehicle lab on 5 December 2026 (src/vehicles/jetgen/TailFold.ts):
 * the arms, the side columns and the top and bottom torpedoes draw into the four corner torpedoes,
 * which stay on the fin tips, and it all comes back out as the jet takes to forward flight. The
 * fins start on the booms' skin, so the boom thrusters' throats are hollow. 0 is the jet as
 * shipped. A look only: the jet's colliders, forces and handling are the same either way. A world
 * setting: how jets look to everyone. It applies to jets built after it is turned on; turning it
 * off unfolds a folding jet at once.
 */
export const jetTailFold = defineParam<number>({
  id: 'jet.tailFold', label: 'Tail ring folds away for hover', group: 'Jet',
  scope: 'world', default: 1, min: 0, max: 1, step: 1,
})
/** Seconds for the whole fold, flight to hover or back. A fold that turns back takes the share it had covered. */
export const jetTailFoldTime = defineParam<number>({
  id: 'jet.tailFoldTime', label: 'Tail fold time (s)', group: 'Jet', scope: 'world',
  default: 1.2, min: 0.3, max: 4, step: 0.05,
})

/**
 * Issue 402. The Mire's water by night: a glowing murk, algal bands and a mist over the bed,
 * biofilm mats, plankton veils, gas-vent wisps and a sheen under the surface
 * (src/world/water/mireGlow.ts). 0 is the dark water as shipped, 1 the full glow. It shows only
 * in the Mire, by night, from under water; a quality level may hold it at 0 (PRESET_TABLE).
 */
export const waterMireNightGlow = defineParam<number>({
  id: 'water.mireNightGlow', label: 'Mire night glow under water (preview)', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.05,
})

export const planktonWake = defineParam<number>({
  id: 'water.planktonWake', label: 'Headlight plankton and wake', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})

export const underwaterOptics = defineParam<number>({
  id: 'post.underwaterOptics', label: 'Underwater lens dispersion and vignette', group: 'Post', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})

export const hoverJumpFeedback = defineParam<boolean>({
  id: 'hover.jumpFeedback', label: 'Jump sound and grass wash', group: 'Hovercraft',
  scope: 'client', default: true,
})
/**
 * A hovercraft coming down on its cushion after a real drop is heard, and felt on a phone that vibrates (#1159).
 * The least fall is counted in its own hops, so an ordinary jump on level ground stays quiet at any gravity.
 */
export const hoverLandingDrop = defineParam<number>({
  id: 'hover.landingDrop', label: 'Landing heard above (its own hops, 0 is never)', group: 'Hovercraft',
  scope: 'client', default: 1.2, min: 0, max: 3, step: 0.05,
})
export const hoverJumpGrassRadius = defineParam<number>({
  id: 'hover.jumpGrassRadius', label: 'Jump wash extra grass radius (m)', group: 'Hovercraft',
  scope: 'client', default: 4.5, min: 0, max: 12, step: 0.5,
})

export const hoverStunts = defineParam<number>({
  id: 'hover.stunts', label: 'Cliff air control', group: 'Hovercraft',
  scope: 'world', default: 1, min: 0, max: 1, step: 1,
})

/**
 * Issue 409. The hovercraft leans into its turns (src/vehicles/Hovercraft.ts): degrees of bank
 * at a full steady turn, and the further degrees a brake turn at full spin adds. 0 and 0 is the
 * flat-turning craft as shipped. World settings: the lean is physics, the same for everyone in
 * a room. Whatever they are set to, the bank asked for never passes HOVER_BANK_MOST.
 */
export const hoverTurnBank = defineParam<number>({
  id: 'hover.turnBank', label: 'Lean into a turn (deg at full turn)', group: 'Hovercraft',
  scope: 'world', default: 13, min: 0, max: 25, step: 0.5,
})
export const hoverBrakeTurnBank = defineParam<number>({
  id: 'hover.brakeTurnBank', label: 'Further lean in a brake turn (deg at full spin)', group: 'Hovercraft',
  scope: 'world', default: 15, min: 0, max: 25, step: 0.5,
})

/**
 * Issue 411. A holographic card beside the planet under the pointer in the lobby
 * (src/ui/galaxy/PlanetTooltip.ts): a short history and its facts (src/world/planetFacts.ts).
 * Off, the lobby is as shipped. A client setting: it is a piece of interface.
 */
export const lobbyPlanetCards = defineParam<boolean>({
  id: 'lobby.planetCards', label: 'Planet cards in the lobby (preview)', group: 'Interface', lobbyGroup: 'Planets', scope: 'client',
  default: true,
})

export const skyPlanetTooltips = defineParam<number>({
  id: 'sky.planetTooltips', label: 'Planet cards in the sky', group: 'Interface', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})

export const hoverStrafeThrust = defineParam<number>({
  id: 'hover.strafeThrust', label: 'Side thrust (N)', group: 'Hovercraft', scope: 'world',
  default: 90, min: 0, max: 300, step: 1,
})

export const hoverSubMode = defineParam<number>({
  id: 'hover.subMode', label: 'Submarine mode', group: 'Hovercraft',
  scope: 'world', default: 1, min: 0, max: 1, step: 1,
})

export const hoverSubMorphTime = defineParam<number>({
  id: 'hover.subMorphTime', label: 'Submarine transition time (s)', group: 'Hovercraft',
  scope: 'world', default: 2.4, min: 0.1, max: 4, step: 0.05,
})

/**
 * Lava round a vehicle (issue 335, the owner's choice of 5 December 2026). On: no glowing
 * collar round the hull; a vehicle moving through lava parts the crust along the surface's own
 * seams in its wake, and at rest nothing marks it. Off: the shipped collar (lava.contactGlow).
 */
export const lavaCrustCracks = defineParam<number>({
  id: 'lava.crustCracks', label: 'Crust parts in a vehicle wake (no contact ring)', group: 'Lava',
  scope: 'world', default: 1, min: 0, max: 1, step: 1,
})

/**
 * Issue 358 (the owner, 5 December 2026). Day and night as the round planet has them
 * (src/world/sky/terminator.ts): every point of the land, sea, clouds and air is lit by the sun's
 * height over that point, so from high up a curved terminator rolls across the globe; the sun,
 * moons, companion planets and stars are hidden by the planet's sphere and by nothing else; and
 * the sun is drawn with a corona and rays. 0 is one sun height for the whole world, as shipped.
 * Read only with sky.planetaryAtmo on. A world setting: everyone in a room sees the same day.
 */
export const skyOrbitalTerminator = defineParam<number>({
  id: 'sky.orbitalTerminator', label: 'Round-planet day and night, and true eclipses (preview)',
  group: 'Sky', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})
/** Width of the twilight belt between day and night, as a multiple of the ground's own dusk. */
export const skyTerminatorSoftness = defineParam<number>({
  id: 'sky.terminatorSoftness', label: 'Terminator: twilight belt width', group: 'Sky', scope: 'world',
  default: 1, min: 0.4, max: 3, step: 0.05,
})
/**
 * How many times wider than the drawn sphere the round planet's day and night fall off near the
 * ground (issue 640): surfaces, sea and lakes, fog, clouds, the sky and its stars alike. On a
 * 770 m planet the drawn sphere put night a few hundred metres from a 5 PM camera. Eased back to 1
 * between sky.terminatorScaleFrom of the air's height and its top, so from orbit the line between
 * day and night lies on the drawn globe. The owner chose 8 on 12 December 2026 ("8 times gentler
 * looks wonderful"): a beta preview until he signs it off; production keeps the drawn sphere's own (1).
 */
export const skyTerminatorScale = defineParam<number>({
  id: 'sky.terminatorScale', label: 'Terminator: day and night spread near the ground', group: 'Sky', scope: 'world',
  default: 8, min: 1, max: 16, step: 0.1,
})
/**
 * The other worlds and moons drawn in the sky (issue 640, owner 12 December 2026: "let's make the gradient
 * transition from day to night of the other planets in the sky, 8 times smoother as well ... make it
 * adjustable, and have their night side be slightly lighter"): how many times softer the day-to-night band
 * across their faces is than plain Lambert light. 1 is the shipped look. A slider read into one uniform.
 */
export const skyBodyTerminatorSoftness = defineParam<number>({
  id: 'sky.bodyTerminatorSoftness', label: 'Other worlds: day to night softness (times)', group: 'Sky', scope: 'client',
  // Calibrated to 4 (12 December 2026): his "8 times smoother as well ... or at least 4 times smoother, make it adjustable";
  // at 8 a mostly lit moon's night side all but disappears, losing the shape he asked to keep. The slider reaches 8.
  default: 4, min: 1, max: 8, step: 0.1,
})
/** The other worlds' night side, lifted by this share of their day light (issue 640). 0 is the shipped look. */
export const skyBodyNightLift = defineParam<number>({
  id: 'sky.bodyNightLift', label: 'Other worlds: night side lift', group: 'Sky', scope: 'client',
  default: 0.03, min: 0, max: 0.2, step: 0.005,
})
/**
 * Issue 654, the owner's tuning control: lifts the sky's light on the side away from a low sun, at
 * dawn and dusk, where a small planet's sunset sky went near-black over sunlit land. Weighted by how
 * low the camera's sun is (nothing at midday or in deep night) and by the angle from the sun (nothing
 * toward it). 0 is the shipped sky; 1 doubles the light straight away from a setting sun; the top of
 * the range (10) reaches a clear twilight blue at a small planet's dusk, for the owner to tune by hand.
 */
export const skyDuskSkyLift = defineParam<number>({
  // A look, not a shared rule, so client-scoped like sky.upperDaylight. Calibrated to 4: at 1 the sky away from the sun
  // still read as starless night (12 December 2026 frames, #654).
  id: 'sky.duskSkyLift', label: 'Sky: dusk and dawn brightness away from the sun', group: 'Sky', scope: 'client',
  default: 4, min: 0, max: 10, step: 0.1,
})
/**
 * Issue 659 (owner direction locked 12 December 2026): uniform starlight at night with a smooth,
 * monotonic dusk and dawn handover. 0 restores the legacy variable moonlight and twilight handover;
 * 1 replaces moon-count variance with steady shadowless starlight from a gentle fixed key plus
 * smooth twilight-to-starlight hemisphere fill.
 */
export const skyStarlightNight = defineParam<number>({
  id: 'sky.starlightNight', label: 'Uniform starlight night and smooth twilight (preview)', group: 'Sky', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})
/**
 * Night level (#659, #715): with sky.starlightNight on, scales the night's ambient on every surface
 * family together: the starlight key and fill, the sky's own night light on the ground, the night
 * mist and the fog banks' night colour. Emissives, headlights, lamps, lava, crystals, glowing life,
 * aurora, stars and the sky itself are not on it. The owner chooses the level from frames (#715).
 */
export const skyStarlightBrightness = defineParam<number>({
  id: 'sky.starlightBrightness', label: 'Night level (starlight night brightness)', group: 'Sky', scope: 'client',
  // The owner, 15 December 2026, on the night level card (#715): "0.25, moody".
  default: 0.25, min: 0.05, max: 3, step: 0.01,
})
/**
 * Moonlight (#1844): how many times the plain starlight key the night's directional light is. The sky's own fill
 * stays as dark as `sky.starlightBrightness` sets it, so this is how hard the night is lit, not how bright its shade is.
 */
export const skyMoonlight = defineParam<number>({
  id: 'sky.moonlight', label: 'Moonlight: how strongly it lights the land and casts shadows', group: 'Sky', scope: 'client',
  // The owner, 31 December 2026, on the moonlight card (#1844): "Soft".
  default: 3.5, min: 1, max: 14, step: 0.5,
})
/** The share of the air's height at which sky.terminatorScale starts easing back to 1 (issue 640). */
export const skyTerminatorScaleFrom = defineParam<number>({
  id: 'sky.terminatorScaleFrom', label: 'Terminator: spread eases out from (share of the air)', group: 'Sky', scope: 'world',
  default: 0.5, min: 0, max: 1, step: 0.05,
})
/** How far the twilight belt's light leans to the planet's sunset colour. 1 is the ground's own low sun. */
export const skyTerminatorWarmth = defineParam<number>({
  id: 'sky.terminatorWarmth', label: 'Terminator: twilight warmth', group: 'Sky', scope: 'world',
  default: 1, min: 0, max: 2, step: 0.05,
})
/** Moonlight and sky light on the far night side, as a multiple of the ground's own night. */
export const skyTerminatorNight = defineParam<number>({
  id: 'sky.terminatorNight', label: 'Terminator: night side light', group: 'Sky', scope: 'world',
  default: 1, min: 0, max: 3, step: 0.05,
})
/**
 * The sun's look with the preview on: 0 the plain disc, 1 the lobby's sun (core, bloom, haze and
 * moving shafts), 2 an eclipse corona of streamers, 3 a starburst of fine spikes, 4 the physical
 * sun (issue 470, the owner's choice on 8 December 2026): a clean aureole where there is no air,
 * and where there is, a smooth corona, occlusion shafts and ice halos from the world's live air
 * (src/world/sky/sunOptics.ts). 4 also sets the reworked post shafts by the same air. The
 * planet's edge cuts across all of it. A client setting: it is a look.
 */
export const skySunLook = defineParam<number>({
  id: 'sky.sunLook', label: 'Sun look (preview): 0 disc, 1 lobby sun, 2 corona streamers, 3 starburst, 4 physical (from the air)',
  group: 'Sky', scope: 'client', default: 4, min: 0, max: 4, step: 1,
})
/** The physical sun's corona in air (sky.sunLook 4), as a multiple of what the air gives. */
export const skySunAureole = defineParam<number>({
  id: 'sky.sunAureole', label: 'Sun: corona in air (physical look)', group: 'Sky', scope: 'client',
  default: 1, min: 0, max: 3, step: 0.05,
})
/** The physical sun's 22 degree ice halo, parhelic band and sundogs (sky.sunLook 4), as a multiple of what the air gives. */
export const skySunHalo = defineParam<number>({
  id: 'sky.sunHalo', label: 'Sun: ice halo and sundogs (physical look)', group: 'Sky', scope: 'client',
  default: 1, min: 0, max: 3, step: 0.05,
})
export const skySunGlow = defineParam<number>({
  id: 'sky.sunGlow', label: 'Sun: corona brightness', group: 'Sky', scope: 'client',
  default: 1, min: 0, max: 3, step: 0.05,
})
export const skySunRays = defineParam<number>({
  id: 'sky.sunRays', label: 'Sun: ray strength', group: 'Sky', scope: 'client',
  default: 1, min: 0, max: 3, step: 0.05,
})
export const skySunSize = defineParam<number>({
  id: 'sky.sunSize', label: 'Sun: corona size', group: 'Sky', scope: 'client',
  default: 1, min: 0.3, max: 3, step: 0.05,
})

/**
 * Issue 401 (the owner, 6 December 2026: all six techniques). How a lava river, pool or lake
 * meets the ground (src/world/terrain/lavaBanks.ts). 0 is the shipped bank: a bright thread of
 * melt lapping at the contact and untouched ground beside it. 1 to 3 cool the lava's edge to
 * dark crust cut by ember fissures, scorch the ground beside it to basalt, light slopes that face
 * the lava with its glow, set cooled lobes and clinker along the bank, clear plants from the hot
 * margin and raise sparse embers and fumes:
 *   1 Pahoehoe Crust: balanced ropy crust, amber fissures, natural levees.
 *   2 Obsidian Scorch: glassy black crust, sharp bright veins, stronger glow on the banks.
 *   3 Smoldering Caldera: wide ember banks, denser clinker, more fumes and shimmer.
 * A look and nothing else: colliders, the ground's heights and where lava burns are unchanged.
 * A client setting, and the three looks differ by uniforms alone.
 */
export const lavaBankStyle = defineParam<number>({
  id: 'lava.bankStyle', label: 'Lava banks (preview): 0 shipped edge, 1 pahoehoe crust, 2 obsidian scorch, 3 smoldering caldera',
  group: 'Lava', scope: 'client', default: 1, min: 0, max: 3, step: 1,
})
/** Scales on the chosen look (1 is the look's own). */
export const lavaBankCrust = defineParam<number>({ id: 'lava.bankCrust', label: 'Lava banks: chilled crust width', group: 'Lava', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
export const lavaBankScorch = defineParam<number>({ id: 'lava.bankScorch', label: 'Lava banks: scorched ground', group: 'Lava', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
export const lavaBankBounce = defineParam<number>({ id: 'lava.bankBounce', label: 'Lava banks: glow on facing slopes', group: 'Lava', scope: 'client', default: 1, min: 0, max: 3, step: 0.05 })
export const lavaBankMargin = defineParam<number>({ id: 'lava.bankMargin', label: 'Lava banks: plant-free margin', group: 'Lava', scope: 'client', default: 1, min: 0, max: 2, step: 0.05, deferred: true })
/** Cooled lobes and clinker along the banks: 0 none. The level's row in PRESET_TABLE scales it. */
export const lavaBankRocks = defineParam<number>({ id: 'lava.bankRocks', label: 'Lava banks: levee lobes and clinker', group: 'Lava', scope: 'client', default: 1, min: 0, max: 1, step: 0.05, deferred: true })
/** Thin the ground cover along granite shelves and goat ledges (#820). */
export const terrainBenchGround = defineParam<number>({ id: 'terrain.benchGround', label: 'Alpine shelves and ledges: bench ground', group: 'Terrain', scope: 'client', default: 1, min: 0, max: 1, step: 0.05 })
/**
 * Alpine lake shore granite (issue 762): the share of cobbles, wading stones and small boulders
 * that draw, 0..1. Solid boulders always draw. The level's row in PRESET_TABLE scales it.
 */
export const terrainSierraShoreStones = defineParam<number>({ id: 'terrain.sierraShoreStones', label: 'Alpine lake: shore boulders and cobbles', group: 'Terrain', scope: 'client', default: 1, min: 0, max: 1, step: 0.05 })
/**
 * Alpine lake shore granite: metres from the camera within which a boulder uses its fine
 * 320-triangle form; beyond, the 80-triangle form. The level's row in PRESET_TABLE sets it.
 */
export const terrainSierraShoreNear = defineParam<number>({ id: 'terrain.sierraShoreNear', label: 'Alpine lake: fine boulder reach (m)', group: 'Terrain', scope: 'client', default: 60, min: 0, max: 120, step: 5 })
/** Embers and fumes along the banks: 0 none. The level's row in PRESET_TABLE scales it. */
export const lavaBankEmbers = defineParam<number>({ id: 'lava.bankEmbers', label: 'Lava banks: embers and fumes', group: 'Lava', scope: 'client', default: 1, min: 0, max: 1, step: 0.05 })

/**
 * One fog for land, sea and sky (issue 389, phase 1). The scene's fog banks lay on the land,
 * the sea and the vehicles and not on the sky, so a hill in a bank stood out against a clear
 * horizon beside it (the owner, v26.12.644). On, a depth-driven pass in the post chain gives
 * the sky's pixels the banks by the same sums as the land's (src/world/weather/unifiedFog.ts).
 * Off, the picture is as shipped. A client setting: it is how this device draws the same fog.
 */
export const weatherUnifiedFog = defineParam<number>({
  id: 'weather.unifiedFog', label: 'One fog for land, sea and sky (preview)',
  group: 'Weather', scope: 'client', default: 1, min: 0, max: 1, step: 1,
})

/**
 * Aerial perspective from the planet's own air (issue 427). 1 gives far land the blue of
 * Rayleigh scattering and the sunward glow of Mie, from each planet's own sky settings, along
 * the curved sight line (src/world/sky/aerialPerspective.ts). 0 is the shipped thin aerial layer
 * (weather.aerial), exactly. A world setting: everyone in a room sees the same distance.
 */
export const aerialScattering = defineParam<number>({
  id: 'weather.aerialScattering', label: 'Aerial perspective from the planet\'s air (preview)',
  group: 'Weather', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})
/** Share of the sky's own Rayleigh air that stands between the camera and the land. Read only with weather.aerialScattering on. */
export const aerialRayleigh = defineParam<number>({
  id: 'weather.aerialRayleigh', label: 'Aerial perspective: blue air', group: 'Weather', scope: 'world',
  default: 0.5, min: 0, max: 2, step: 0.05,
})
/**
 * How much of the sky's colour its fill light keeps in the shade (#762). The sky light that
 * reaches a face the sun misses was the zenith's own saturated blue, so shaded rock read cold
 * blue-teal, worst on phones. Clear-day shade is cooler than sunlight but not saturated blue:
 * below 1 the fill moves toward its own brightness, leaning a little warm. 1 is the light as it
 * was; a world setting, so everyone in a room sees the same shade.
 */
export const skyFillSaturation = defineParam<number>({
  id: 'sky.fillSaturation', label: 'Sky fill colour in shade', group: 'Sky', scope: 'world',
  default: 1, min: 0, max: 1, step: 0.05,
})
/** Share of the sky's own Mie haze (dust, vapour) that stands between the camera and the land. */
export const aerialMie = defineParam<number>({
  id: 'weather.aerialMie', label: 'Aerial perspective: sunward haze', group: 'Weather', scope: 'world',
  default: 0.9, min: 0, max: 3, step: 0.05,
})

/**
 * Baked cavity light on the land (issue 428, src/world/terrain/cavity.ts). 1 darkens hollows,
 * canyon floors and crater bowls by an occlusion baked from the heights, on every graphics
 * level, and lets crevices hold a little shade while crests wear paler. 0 is the shipped land,
 * exactly. Each player's own: it changes only the picture.
 */
export const terrainCavityAO = defineParam<number>({
  id: 'terrain.cavityAO', label: 'Baked shade in the land\'s hollows (preview)',
  group: 'Terrain', scope: 'client', default: 1, min: 0, max: 1, step: 1,
})

/**
 * Synoptic weather (issue 438): a world's cloud cover is laid out as weather systems, not as an
 * even scatter. Lows with spiral arms, frontal bands, and highs that carve whole basins of clear
 * sky, in a mix that is each planet's own (src/world/weather/synoptic.ts). The cloud volume reads
 * the same four channels as before, so this changes where the cloud is and what kind, not how it
 * is drawn. A world setting: it is the world's weather, and its cloud shadows fall on the ground.
 */
export const weatherSynoptic = defineParam<number>({
  id: 'weather.synoptic', label: 'Weather systems: lows, fronts and clear highs (preview)',
  group: 'Weather', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})

/**
 * One weather for every player and every graphics level (#954, src/world/weather/weatherState.ts): the weather map is one
 * size whatever the level draws, a change in play is built a slice a frame, and cloud drifts on the
 * room's clock. 0 is the weather as it was.
 *
 * Hidden until it is finished: cloud shadows leave their clouds and the dome's clouds jump now and then. A world
 * link still sets it (?world=alpine.7~weather.shared=1), and so does params.set, so it can be worked on and filmed.
 */
export const weatherShared = defineParam<number>({
  id: 'weather.shared', label: 'Clouds drift on the room\'s clock (host only, preview)', group: 'Weather', scope: 'world',
  default: 0, min: 0, max: 1, step: 1, hidden: true,
})

/**
 * The land's weather follows this world's own wind (#954): cloud builds on the slopes that face it, the
 * lee dries, streets and a volcano's plume run down it, and a hollow open to it holds less fog. 0 keeps
 * the old set, always toward +x.
 */
export const weatherWindTerrain = defineParam<number>({
  id: 'weather.windTerrain', label: 'Mountain cloud and valley fog follow the wind (host only, preview)', group: 'Weather', scope: 'world',
  default: 0, min: 0, max: 1, step: 1,
})

/**
 * Weather systems travel (#954, src/world/weather/movingWeather.ts): lows, fronts and storm cells go downwind at this many
 * metres a second on the room's clock, over mountains that keep their own cloud. 0 they stand still, as they did.
 * Hidden with weather.shared, and for as long.
 */
export const weatherSystemSpeed = defineParam<number>({
  id: 'weather.systemSpeed', label: 'Weather systems travel (m/s, host only, preview)', group: 'Weather', scope: 'world',
  default: 0, min: 0, max: 8, step: 0.25, hidden: true,
})
/**
 * How often the picture of weather that travels (#954, src/world/weather/weatherPass.ts) is drawn: this many times for each cell
 * of the map its systems cross, 8 m on a planet of the usual size. At 64 it is every step they take. At 16 the clouds, their
 * shade and the air's shafts hold the last one for up to four times as long. Each player's own, for it is how the sky is drawn and
 * not what the weather is: mist, rain and wet ground do not come from the picture. Hidden with weather.systemSpeed, without which it
 * does nothing.
 */
export const weatherPictureSteps = defineParam<number>({
  id: 'weather.pictureSteps', label: 'Travelling weather drawn (times a cell, preview)', group: 'Weather', scope: 'client',
  default: 64, min: 16, max: 64, step: 48, choices: [16, 64], hidden: true,
})
/**
 * While systems travel: seconds for the ground to take up most of the rain that falls on it, and to dry of it.
 * Hidden until wet ground is something a player can see.
 */
export const weatherWetting = defineParam<number>({
  id: 'weather.wetting', label: 'Ground wets in (s, host only, preview)', group: 'Weather', scope: 'world',
  default: 45, min: 5, max: 600, step: 5, hidden: true,
})
export const weatherDrying = defineParam<number>({
  id: 'weather.drying', label: 'Ground dries in (s, host only, preview)', group: 'Weather', scope: 'world',
  default: 240, min: 10, max: 1200, step: 10, hidden: true,
})
/**
 * Cap cloud (#954): the most cover the low deck gains where the land lifts the air, however little the planet has of
 * its own. Over 0 rain and snow answer to the cloud over the place (weatherState.ts FALL_COVER) and no longer to the
 * planet's cover, so a fair world has weather on its peaks and none on its flats. It goes with the planet's own low
 * cloud (cloudLook.ts liftShare): Mars and the moon get none, the desert about half. 0 is the sky and the rain as they were.
 * Hidden until snow may fall from inside a cap: a build without that rule must never show one (#954).
 */
export const weatherCapCloud = defineParam<number>({
  id: 'weather.capCloud', label: 'Cap cloud on high ground (cover, host only, preview)', group: 'Weather', scope: 'world',
  default: 0, min: 0, max: 0.6, step: 0.05, hidden: true,
})
/**
 * Storm cloud (#954): while weather systems travel, how much of such a cap a low, a front or a storm cell carries with it, so
 * that its passing is seen and it rains under it on low ground too. Read only with weather.capCloud and weather.systemSpeed over 0,
 * and hidden with them.
 */
export const weatherStormCloud = defineParam<number>({
  id: 'weather.stormCloud', label: 'Passing storms bring cloud (share of a cap, host only, preview)', group: 'Weather', scope: 'world',
  default: 0, min: 0, max: 1, step: 0.05, hidden: true,
})
/** The host's alone (shared/chat.ts): changing one lays the weather out again for everyone in the room. */
export const WEATHER_HOST_ONLY_PARAM_IDS: readonly string[] = [
  weatherShared.def.id, weatherWindTerrain.def.id, weatherSystemSpeed.def.id, weatherWetting.def.id, weatherDrying.def.id,
  weatherCapCloud.def.id, weatherStormCloud.def.id,
]

/**
 * Wet shores (issue 429, src/world/terrain/surfaceLook.ts). 1 darkens and glosses the sand and
 * rock just above a water sea's edge, in a ragged band under a metre high. 0 is the shipped
 * dry beach, exactly. Each player's own: it changes only the picture.
 */
export const terrainWetShores = defineParam<number>({
  id: 'terrain.wetShores', label: 'Wet sand and rock at the water\'s edge (preview)',
  group: 'Terrain', scope: 'client', default: 1, min: 0, max: 1, step: 1,
})
/**
 * Light through thin things (issue 430, src/world/terrain/surfaceLook.ts). 1 lets tree canopies
 * glow with the sun behind them (trunks stay opaque) and gives snow and sea ice a glow where
 * the light skims them. 0 is the shipped trees, snow and ice, exactly. Each player's own.
 */
export const terrainSubsurfaceLook = defineParam<number>({
  id: 'terrain.subsurfaceLook', label: 'Backlit tree canopies and glowing snow and ice (preview)',
  group: 'Terrain', scope: 'client', default: 1, min: 0, max: 1, step: 1,
})

/**
 * Rock that keeps its ledges and crags out to 1,200 m, and glossy ground whose highlights do not
 * sparkle (issue 431, src/world/terrain/macroRelief.ts). 0 is the shipped ground, exactly. One
 * uniform: a change builds nothing.
 */
/**
 * Cliff geology (issue 448, src/world/terrain/cliffGeology.ts): the ground's rock takes the beds,
 * partings, proud ledges and dust of the arches beside it, hard beds break through gentler slopes,
 * and close ground takes its grain in colour and roughness as well as in the normal. 0 is the
 * ground as it was, exactly. One uniform: a change builds nothing.
 */
export const terrainCliffGeology = defineParam<number>({
  id: 'terrain.cliffGeology', label: 'Cliff geology: beds, partings and ledges (preview)',
  group: 'Terrain', scope: 'client', default: 1, min: 0, max: 1, step: 1,
})
/**
 * Bed breakup (issue 898, src/world/terrain/bedBreakup.ts): the rock's beds stop running level
 * from one end of a cliff to the other. Fault blocks drop and tilt them, the stack dips, and
 * joints cut the near beds. 1 does it on the worlds looked at and signed off (BED_LOOKS), 2 on
 * every world, to look at one that is not yet. 0 is the ground with whole beds, exactly: the
 * breakup is compiled out. A level can hold it at 0 (PRESET_TABLE, src/core/quality.ts): a phone does
 * below Cinematic. It changes only the picture, so it is each player's own.
 * Switching it by hand builds the ground's surface once. A level that drops it in play only sets
 * uniforms, and so do the three multipliers.
 */
export const terrainBedBreakup = defineParam<number>({
  id: 'terrain.bedBreakup', label: 'Rock beds: fault blocks, dip and joints (0 off, 1 signed-off worlds, 2 every world)',
  group: 'Terrain', scope: 'client', default: 1, min: 0, max: 2, step: 1,
})
export const terrainBedDip = defineParam<number>({
  id: 'terrain.bedDip', label: 'Rock beds: dip, times the planet\'s own',
  group: 'Terrain', scope: 'client', default: 1, min: 0, max: 3, step: 0.05,
})
export const terrainBedThrow = defineParam<number>({
  id: 'terrain.bedThrow', label: 'Rock beds: fault throw, times the planet\'s own',
  group: 'Terrain', scope: 'client', default: 1, min: 0, max: 3, step: 0.05,
})
export const terrainBedJoints = defineParam<number>({
  id: 'terrain.bedJoints', label: 'Rock beds: joint darkness, times the planet\'s own',
  group: 'Terrain', scope: 'client', default: 1, min: 0, max: 2, step: 0.05,
})
export const terrainMacroNormalsAA = defineParam<number>({
  id: 'terrain.macroNormalsAA', label: 'Far rock relief and steady highlights (preview)',
  group: 'Terrain', scope: 'client', default: 1, min: 0, max: 1, step: 1,
})

/**
 * Water's optics (issue 442, src/world/water/opticalLook.ts). 1 lets wave crests glow with a low
 * sun behind them, and takes the bed's colour away red first with depth where the water draws the
 * bed itself. 0 is the shipped water, exactly. Each player's own: it changes only the picture.
 */
/**
 * Alpine lake (issue 762): fine ripple streaks in the lake's reflections at glancing angles, one
 * more noise per near lake pixel on the desktop path only (surface.ts). 0 off, 1 on. The level's
 * row in PRESET_TABLE sets it; the phone path (mobileSea.ts) never draws them.
 */
export const waterLakeStreaks = defineParam<number>({ id: 'water.lakeStreaks', label: 'Alpine lake: fine ripple streaks in reflections', group: 'Water', scope: 'client', default: 1, min: 0, max: 1, step: 1 })
export const waterOpticalLook = defineParam<number>({
  id: 'water.opticalLook', label: 'Glowing backlit crests and colour lost with depth (preview)',
  group: 'Water', scope: 'client', default: 1, min: 0, max: 1, step: 1,
})

/**
 * Fog and cloud as one body of moist air (issue 438, stage 3; src/world/weather/fogBridge.ts).
 * Foggy valleys carry lower, flatter cloud; mist rises off the banks and up flanks under a front;
 * and the cloud march covers only the heights this world's weather reaches. 0 is stage 2, exactly.
 * A world setting: it changes the weather map, so everyone in a room must lay it out alike.
 */
export const postCloudFogBridge = defineParam<number>({
  id: 'post.cloudFogBridge', label: 'Fog rises into the cloud (preview)',
  group: 'Weather', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})

/**
 * Photorealistic Mars surface (issue 486): directional wind-sculpted aeolian sand ripples and
 * megaripples, exposed layered ochre/hematite/sulfate sedimentary outcrops and fractured dark
 * basalt bedrock, angular dust-mantled basaltic float rocks and crater boulder fields, and
 * calibrated iron-oxide regolith tyre marks and billowing Martian dust plumes. Applies only to
 * Mars (look 9); 0 leaves Mars as shipped. World-scoped because large crater boulders carry
 * solid colliders every player in a room must agree on.
 */
export const terrainMarsRealism = defineParam<number>({
  id: 'terrain.marsRealism', label: 'Photorealistic Mars regolith, outcrops and basalt rocks (preview)',
  group: 'Terrain', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})

/**
 * Drifting dust devils on Mars (issue 486, Phase 2; src/world/weather/dustDevils.ts). 0 leaves
 * Mars as shipped and every other world draws none either way. World-scoped because each devil
 * is placed from the world's seed and the room's clock, so every player in a room sees the same.
 */
export const weatherDustDevils = defineParam<number>({
  id: 'weather.dustDevils', label: 'Drifting dust devils on Mars (preview)',
  group: 'Weather', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})

// Mars Phase 2, close-range pebbles and cobbles (issue 486, src/world/terrain/MarsPebbles.ts).
/**
 * Small basalt stones, 8 to 35 cm, round the camera on Mars only: angular cobbles, ventifact
 * wedges, flat plates and wind-polished pebbles, thick round boulders and along rims, thin on
 * sand and steep slopes. Purely visual (no collider). World-scoped so everyone in a room sees the
 * same stones; 0 leaves Mars as shipped.
 */
export const terrainMarsPebbles = defineParam<number>({
  id: 'terrain.marsPebbles', label: 'Mars pebbles and cobbles near the camera (preview)',
  group: 'Terrain', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})
/** How many stones the Mars ground carries, times the layout's own density. Replants the cells over a few frames. */
export const terrainMarsPebbleDensity = defineParam<number>({
  id: 'terrain.marsPebbleDensity', label: 'Mars pebble density', group: 'Terrain', scope: 'world',
  default: 1, min: 0, max: 3, step: 0.05,
})
/** Stone size, times the layout's 8 to 35 cm. Replants the cells over a few frames. */
export const terrainMarsPebbleSize = defineParam<number>({
  id: 'terrain.marsPebbleSize', label: 'Mars pebble size', group: 'Terrain', scope: 'world',
  default: 1, min: 0.5, max: 2, step: 0.05,
})
/** How much of the ground's dust lies on the stones' upper faces (a uniform: builds nothing). */
export const terrainMarsPebbleDust = defineParam<number>({
  id: 'terrain.marsPebbleDust', label: 'Dust on Mars pebbles', group: 'Terrain', scope: 'world',
  default: 1, min: 0, max: 1, step: 0.05,
})
/** Metres from the camera the stones reach; they shrink away over the outer fifth. Set by the graphics level. */
export const marsPebbleReach = defineParam<number>({
  id: 'terrain.marsPebbleReach', label: 'Mars pebble reach (m)', group: 'Graphics', scope: 'client',
  default: 50, min: 0, max: 80, step: 1,
})
/** Share of the stones drawn, the same ones for everyone at a share. Set by the graphics level. */
export const marsPebbleShare = defineParam<number>({
  id: 'terrain.marsPebbleShare', label: 'Mars pebbles drawn (share)', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.05,
})
/** Most stones drawn at once, nearest first. Set by the graphics level. */
export const marsPebbleBudget = defineParam<number>({
  id: 'terrain.marsPebbleBudget', label: 'Mars pebbles drawn at most', group: 'Graphics', scope: 'client',
  default: 2400, min: 0, max: 4000, step: 100,
})

// Mars sky (issue 486, Phase 2): src/world/sky/marsSky.ts. One block, so three branches merge cleanly.
/**
 * The Martian sky, on Mars only (terrain.look 9, as Phase 1 decides): a sun two thirds the size,
 * butterscotch day air from fine dust that drinks blue light, a cool blue glow round a low sun
 * from the same dust's narrow forward scattering, a dusky brown dusk away from it, and thin high
 * ice wisps instead of any heaped cloud. 0 leaves Mars and every world as shipped. A world
 * setting: everyone in a room sees the same sky.
 */
export const skyMarsRealism = defineParam<number>({
  id: 'sky.marsRealism', label: 'True Martian sky: small sun, dusty day, blue sunset, ice wisps (preview)',
  group: 'Sky', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})
/** The sun's apparent size on Mars as a share of the usual: 0.66 from 1.52 times the distance. */
export const skyMarsSunSize = defineParam<number>({
  id: 'sky.marsSunSize', label: 'Mars: sun size', group: 'Sky', scope: 'world', default: 0.66, min: 0.3, max: 1.2, step: 0.01,
})
/** How much blue the dust drinks: 0 grey dust, 1 the butterscotch of iron oxide. */
export const skyMarsDustWarmth = defineParam<number>({
  id: 'sky.marsDustWarmth', label: 'Mars: dust warmth', group: 'Sky', scope: 'world', default: 1, min: 0, max: 1.5, step: 0.01,
})
/** The blue forward glow round the sun, at noon. */
export const skyMarsBlueNoon = defineParam<number>({
  id: 'sky.marsBlueNoon', label: 'Mars: blue glow round a high sun', group: 'Sky', scope: 'world', default: 0.12, min: 0, max: 2, step: 0.01,
})
/** The blue forward glow round the sun, as it sets. */
export const skyMarsBlueLow = defineParam<number>({
  id: 'sky.marsBlueLow', label: 'Mars: blue glow round a low sun', group: 'Sky', scope: 'world', default: 0.6, min: 0, max: 4, step: 0.01,
})
/** How tight the blue glow is round the sun: the dust's forward asymmetry. */
export const skyMarsBlueTightness = defineParam<number>({
  id: 'sky.marsBlueTightness', label: 'Mars: blue glow tightness', group: 'Sky', scope: 'world', default: 0.85, min: 0.5, max: 0.99, step: 0.005,
})
/** How widely the dust spreads its warm light: low is broad, high crowds it round the sun and hides the blue glow. */
export const skyMarsDustSpread = defineParam<number>({
  id: 'sky.marsDustSpread', label: 'Mars: dust glow spread round the sun', group: 'Sky', scope: 'world', default: 0.45, min: 0, max: 0.9, step: 0.01,
})
/** How far the dusk sky away from the sun goes to dusky brown grey. */
export const skyMarsDusk = defineParam<number>({
  id: 'sky.marsDusk', label: 'Mars: dusky brown dusk', group: 'Sky', scope: 'world', default: 1, min: 0, max: 1, step: 0.01,
})
/**
 * The high ice wisps: how much of the sky they veil. Delicate off-sun Martian water-ice cirrus
 * (issue 493): excluded within 20 degrees of the sun, ~2% sparse sky coverage at 0.5, off at
 * Minimal/Low via sky.marsWispsDrawn.
 */
export const skyMarsCirrus = defineParam<number>({
  id: 'sky.marsCirrus', label: 'Mars: high ice wisps', group: 'Sky', scope: 'world', default: 0.5, min: 0, max: 1, step: 0.01,
})
/** How long and fine the wisps are drawn along the wind. */
export const skyMarsCirrusStreak = defineParam<number>({
  id: 'sky.marsCirrusStreak', label: 'Mars: ice wisp streaking', group: 'Sky', scope: 'world', default: 7, min: 1, max: 16, step: 0.1,
})
/** The dust's optical depth overhead, for the sun's disc alone: a low sun shines through it many times over and dims. */
export const skyMarsSunsetDepth = defineParam<number>({
  id: 'sky.marsSunsetDepth', label: 'Mars: dust dimming the low sun', group: 'Sky', scope: 'world', default: 0.6, min: 0, max: 2, step: 0.01,
})
/** Debug: draw the Martian ice wisps' own opacity alone, on black, for captures that measure it. */
export const skyMarsWispsDebug = defineParam<number>({
  id: 'sky.marsWispsDebug', label: 'Mars: show only the ice wisps (debug)', group: 'Debug', scope: 'client', default: 0, min: 0, max: 1, step: 1,
})
/** How far the horizon haze steps aside inside a low sun's glow, so the dust's blue glow shows. */
export const skyMarsGlowClear = defineParam<number>({
  id: 'sky.marsGlowClear', label: 'Mars: clear haze inside the low sun\'s glow', group: 'Sky', scope: 'world', default: 0.85, min: 0, max: 1, step: 0.01,
})
/**
 * Whether this device draws the Martian ice wisps at all: a graphics level setting (PRESET_TABLE in
 * src/core/quality.ts, off at Minimal and Low). A uniform, so a change of level builds nothing.
 */
export const skyMarsWispsDrawn = defineParam<number>({
  id: 'sky.marsWispsDrawn', label: 'Mars: draw the ice wisps', group: 'Graphics', scope: 'client', default: 1, min: 0, max: 1, step: 1,
})
/** The size of the wisps' pattern. */
export const skyMarsCirrusScale = defineParam<number>({
  id: 'sky.marsCirrusScale', label: 'Mars: ice wisp size', group: 'Sky', scope: 'world', default: 1, min: 0.3, max: 3, step: 0.01,
})

/**
 * Issue 542. On in every new world since the owner's direction of 24 December 2026 ("Please turn
 * them back on and continue improving them"); #665 had paused them. A saved world keeps the value it
 * stored, and a link that does not name one opens with the default.
 * Seed-driven procedural sci-fi space bases with connected multi-structure elevated decks, guard
 * railings, Buckminster Fuller geodesic domes, and living biosphere greenhouse domes (ferns,
 * succulents, swirling interior mist, fluttering butterflies).
 * World-scoped so host and guest share identical placements and terrain plinth grading.
 */
export const worldSpaceBases = defineParam<number>({
  id: 'world.spaceBases', label: 'Space bases (0 off, 1 overlooks, 2 planet arrival)',
  group: 'World', scope: 'world', deferred: true, default: 2, min: 0, max: 2, step: 1,
})

/**
 * Issue 542. Build mode: a player places pieces from a curated library and they become part of
 * the world, saved in the browser per world (src/build/). Off hides the Build panel.
 */
export const buildModeEnabled = defineParam<boolean>({
  id: 'build.enabled', label: 'Build mode', group: 'World', scope: 'client', default: true,
})

/**
 * Issue 877 (the owner chose it from the Factory ideas card, 23 December 2026): a built base
 * as a link. The Build card copies one, and a base that arrives in a link is in the card to be set
 * down (src/build/shareBase.ts).
 */
export const buildShareLinks = defineParam<boolean>({
  id: 'build.shareLinks', label: 'Build mode: share a base as a link', group: 'World', scope: 'client', default: true,
})

/**
 * Issue 559 (Balanced A, owner-selected 10 December 2026). Smooth distant horizon blending and
 * strictly distance-monotonic aerial depth across biomes (src/world/weather/horizonBlend.ts):
 * keeps near water vivid while melting curved oceans into the directional sky horizon color,
 * and adds a distance-monotonic Beer-Lambert terrain aerial veil (1200 m scale height, skyline
 * cap 0.72) while easing shallow near-slope haze so far ridges never read clearer than nearer
 * slopes.
 */
export const weatherHorizonBlend = defineParam<number>({
  id: 'weather.horizonBlend', label: 'Balanced horizon blending and aerial depth (preview)',
  group: 'Weather', scope: 'client', default: 1, min: 0, max: 1, step: 1,
})

/**
 * Build the connected court around the primary arrival pad without moving the pad. Off: planet
 * arrival (`world.spaceBases` 2) lands beside its own base, and a world that has one builds no court.
 */
export const worldArrivalCourt = defineParam<number>({
  id: 'world.arrivalCourt', label: 'Connected arrival base (preview)',
  group: 'World', scope: 'world', deferred: true, default: 0, min: 0, max: 1, step: 1,
})

/**
 * Issue 549 (owner-selected Option B, calibrated for #659 uniform starlight night).
 * Enriches SkyEnvironmentMap lower-hemisphere terrain bounce so metallic vehicle flanks stay
 * readable at twilight/night, activates headlights earlier across golden hour and desert dusk,
 * provides a bounded clear-air cone dust floor, applies exposure-calibrated dusk beam lift, and
 * supplies a zero-SpotLight ground pool for the player on tiers where real-time SpotLights are
 * off (Desktop Medium and Mobile Low..High).
 */
export const lightTwilightReadability = defineParam<number>({
  id: 'light.twilightReadability', label: 'Twilight vehicle readability and dusk headlights (preview)',
  group: 'Light', scope: 'client', default: 1, min: 0, max: 1, step: 0.05,
})

/**
 * Issue 558. Luminous energy FX and force fields: scores a vehicle's full [accent, body, trim]
 * palette to choose the brightest chromatic hue, lifts dark or dull palettes to a glowing energy
 * floor (falling back to electric cyan when achromatic), wires the tint consistently into Zorbs,
 * force fields, wingtip trails, thruster plumes, and materialization FX, and adds selective HDR
 * rim bloom.
 */
export const fxLuminousEnergy = defineParam<number>({
  id: 'fx.luminousEnergy', label: 'Luminous energy FX and force fields (preview)',
  group: 'Vehicle looks', scope: 'client', default: 1, min: 0, max: 1, step: 0.05,
})

/**
 * Issue 1056. Glacial plants gather into groves with open ice between them, their hearts chosen
 * from the ground (src/world/terrain/groves.ts), instead of one plant to a jittered grid cell.
 * World scoped: every player plans the same plants and the trunks' colliders follow the plan.
 * On, the same on beta and production; 0 brings back the scatter it replaces for a comparison.
 */
export const glacialGroves = defineParam<number>({
  id: 'flora.glacialGroves', label: 'Glacial plant layout: 0 scattered, 1 groves',
  group: 'Terrain', scope: 'world', default: 1, min: 0, max: 1, step: 1,
})
