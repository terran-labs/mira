/** Runtime preview settings shared by the game and the room, without renderer dependencies. */
import { defineParam } from './params'
import './hoverSubParams'

export const jetHoverBrakeTurn = defineParam<number>({
  id: 'jet.hoverBrakeTurn', label: 'Hover brake turn multiplier (0 classic)', group: 'Jet', scope: 'world',
  default: 0, betaDefault: 1.45, min: 0, max: 2, step: 0.05,
})
export const fogDayDensity = defineParam<number>({
  id: 'weather.fogDayDensity', label: 'Daytime haze density', group: 'Weather', scope: 'world',
  default: 1, betaDefault: 0.32, min: 0, max: 3, step: 0.01,
})
export const fogNightDensity = defineParam<number>({
  id: 'weather.fogNightDensity', label: 'Nighttime haze density', group: 'Weather', scope: 'world',
  default: 1, betaDefault: 1.65, min: 0, max: 3, step: 0.01,
})
export const fogNightLight = defineParam<number>({
  id: 'weather.fogNightLight', label: 'Night mist radiance', group: 'Weather', scope: 'world',
  default: 0, betaDefault: 0.024, min: 0, max: 0.12, step: 0.001,
})
export const fogNightBankShare = defineParam<number>({
  id: 'weather.fogNightBankShare', label: 'Night bank share of dawn peak', group: 'Weather', scope: 'world',
  default: 0.35, betaDefault: 0.95, min: 0, max: 1, step: 0.01,
})
export const fogValleyFalloff = defineParam<number>({
  id: 'weather.fogValleyFalloff', label: 'Valley mist falloff (m)', group: 'Weather', scope: 'world',
  default: 12, betaDefault: 28, min: 1, max: 80, step: 1,
})
export const fogLavaCoast = defineParam<boolean>({
  id: 'weather.fogLavaCoast', label: 'Mist over lava coastlines', group: 'Weather', scope: 'world',
  default: false, betaDefault: true,
})

export const waterDepthZones = defineParam<number>({
  id: 'water.depthZones', label: 'Depth-stratified water colour', group: 'Water', scope: 'client',
  default: 0, betaDefault: 1, min: 0, max: 1, step: 0.05,
})
export const underwaterAmbience = defineParam<number>({
  id: 'audio.underwaterAmbience', label: 'Underwater ambience gain', group: 'Audio', scope: 'client',
  default: 0, betaDefault: 1, min: 0, max: 1, step: 0.05,
})

export const terrainClipmap = defineParam<number>({
  id: 'terrain.clipmap', label: 'Camera-centred terrain rings', group: 'Terrain', scope: 'client',
  default: 0, betaDefault: 1, min: 0, max: 1, step: 1, deferred: true,
})
export const clipmapSpacing = defineParam<number>({
  id: 'terrain.clipmapSpacing', label: 'Finest terrain grid target (m)', group: 'Terrain', scope: 'client',
  default: 2, min: 0.5, max: 4, step: 0.5,
})
export const microDisplacement = defineParam<number>({
  id: 'terrain.microDisplacement', label: 'Close terrain relief', group: 'Terrain', scope: 'client',
  default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})
export const microDisplacementScale = defineParam<number>({
  id: 'terrain.microDisplacementScale', label: 'Close terrain relief strength', group: 'Terrain', scope: 'client',
  default: 0, min: 0, max: 1, step: 0.05,
})

export const rigidCurve = defineParam<number>({
  id: 'world.rigidCurve', label: 'Rigid objects and true chase distance', group: 'World',
  scope: 'client', default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

export const monumentPhenomena = defineParam<number>({
  id: 'world.monumentPhenomena', label: 'Monument sanctuary phenomena', group: 'World',
  scope: 'world', default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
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
  group: 'Sky', scope: 'world', default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

/**
 * The sky as the planet's own shell of air (src/world/sky/planetaryAtmo.ts, issue #284): a sky
 * from the ground, a glowing rim round the planet from high up, space above it. 0 is the
 * flat-world sky, clouds and fog as shipped.
 */
export const skyPlanetaryAtmo = defineParam<number>({
  id: 'sky.planetaryAtmo', label: 'Planetary atmosphere (curved sky, clouds and haze)',
  group: 'Sky', scope: 'world', default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

/**
 * Issue 327. The volumetric clouds as strata with sunlit scattering (src/fx/post/cloudStrata.ts):
 * a low deck of cumulus or stratus shaped by planet, a mid layer of rippled rows or lens bands and
 * a high veil of cirrus; a silver lining toward the sun, depth in the cloud bodies, sky and ground
 * fill, sunset colours that reach the cirrus last, and the march's stripes filtered out. 0 is the
 * one flat layer as shipped. A client setting: it is a look, drawn only where a quality level
 * draws the volumetric clouds.
 */
export const postCloudLook = defineParam<number>({
  id: 'post.cloudLook', label: 'Cloud strata and sunlit scattering (preview)',
  group: 'Post', scope: 'client', default: 0, betaDefault: 1, min: 0, max: 1, step: 1, deferred: true,
})

export const skyAuroraStyle = defineParam<number>({
  id: 'sky.auroraStyle', label: 'Aurora look: 0 curtains, 1 low arc, 2 tall curtains, 3 glow, 4 alternate low arc and tall curtains',
  group: 'Sky', scope: 'world', default: 0, betaDefault: 4, min: 0, max: 4, step: 1,
})

/**
 * Issue 345. The aurora as light in a shell of the planet's upper air (src/world/sky/ionosphere.ts)
 * that a jet can climb into, through and above, in place of curtains painted on the sky's dome.
 * Read only with sky.planetaryAtmo on; 0 is the dome's auroras as shipped. A world setting:
 * everyone in a room flies through the same curtains.
 */
export const skyIonosphereAurora = defineParam<number>({
  id: 'sky.ionosphereAurora', label: 'Aurora in the ionosphere (fly into, through and above it)',
  group: 'Sky', scope: 'world', default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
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
  default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})
export const skyAuroraActivity = defineParam<number>({
  id: 'sky.auroraActivity', label: 'Aurora storm activity (-1 natural, 0 quiet, 1 extreme)', group: 'Sky', scope: 'world',
  default: -1, min: -1, max: 1, step: 0.01,
})

export const auroraFrequency = defineParam<number>({
  id: 'weather.auroraFrequency', label: 'Aurora rarity (0 off, 0.06 rare, 1 always)',
  group: 'Weather', scope: 'world', default: 0.06, betaDefault: 0.5, min: 0, max: 1, step: 0.01,
})

export const wingScan = defineParam<number>({
  id: 'buggy.wingScan', label: 'Horizontal wing lattice scan',
  group: 'Buggy', scope: 'world', default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

export const zorbMorph = defineParam<number>({
  id: 'zorb.morph', label: 'Open and close style (0 classic, 1 meridian fold, 2 lattice bloom, 3 petal unfurl)',
  group: 'Zorb', scope: 'world', default: 0, betaDefault: 2, min: 0, max: 3, step: 1,
})

/** Full open or close duration. A reversal uses the remaining share, with a 30 percent minimum. */
export const zorbMorphTime = defineParam<number>({
  id: 'zorb.morphTime', label: 'Open and close time (s), styles 1 to 3',
  group: 'Zorb', scope: 'world', default: 0.25, betaDefault: 0.60, min: 0.1, max: 1.5, step: 0.01,
})

export const macroShapes = defineParam<number>({
  id: 'terrain.macroShapes', label: 'Rounded terrain and shallow summit outlets',
  group: 'Terrain', scope: 'world', deferred: true, default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

export const massifStyle = defineParam<number>({
  id: 'terrain.massifStyle', label: 'Central mountain: 0 classic, 1 by biome, 2 breached caldera, 3 twin peaks, 4 rift mesa',
  group: 'Terrain', scope: 'world', deferred: true, default: 0, betaDefault: 1, min: 0, max: 4, step: 1,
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
  group: 'Terrain', scope: 'world', deferred: true, default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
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
  group: 'Terrain', scope: 'world', deferred: true, default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

/** A shared world setting because the monolith approach changes the driven terrain. */
export const planetRouteStyles = defineParam<number>({
  id: 'terrain.planetRouteStyles', label: 'Planet route network: 0 classic, 1 planet routes',
  group: 'Terrain', scope: 'world', deferred: true, default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

export const alpineRoadLook = defineParam<number>({
  id: 'terrain.alpineRoadLook', label: 'Alpine roads (preview): 0 slate composite, 1 by route, 2 stone causeway, 3 basalt decking, 4 granite pass',
  group: 'Terrain', scope: 'client', default: 0, betaDefault: 1, min: 0, max: 4, step: 1,
})

export const worldGrottos = defineParam<number>({
  id: 'world.grottos', label: 'Mushroom grottos (preview): 0 none, 1 mixed formations and species, 2 fairy rings, 3 table stands, 4 elder groves',
  group: 'World', scope: 'world', default: 0, betaDefault: 1, min: 0, max: 4, step: 1,
})

export const reactiveFauna = defineParam<number>({
  id: 'water.reactiveFauna', label: 'Parting shoals and luminous wakes', group: 'Water', scope: 'client',
  default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

export const thermalVents = defineParam<number>({
  id: 'water.thermalVents', label: 'Hydrothermal chimneys and rising water', group: 'Water', scope: 'world',
  default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

export const surfacingDrops = defineParam<number>({
  id: 'water.surfacingDrops', label: 'Water beads after surfacing', group: 'Water', scope: 'client',
  default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

export const scenerySpringPhysics = defineParam<number>({
  id: 'world.scenerySpringPhysics', label: 'Spring stems and resistant underwater brush',
  group: 'World', scope: 'world', default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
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
export const sceneryStemStrength = defineParam<number>({
  id: 'world.sceneryStemStrength', label: 'Mushroom stem pushback', group: 'World', scope: 'world',
  default: 1, min: 0, max: 2, step: 0.05,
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
  id: 'water.crystalTranslucency', label: 'Translucent seabed crystals with drifting inner light (preview)',
  group: 'Water', scope: 'world', default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})
/** Share of what is behind a crystal that shows through the middle of a flat face. Edges, ridges and the foot stay solid. Read only with the preview on. */
export const crystalClarity = defineParam<number>({
  id: 'water.crystalClarity', label: 'Crystal see-through on flat faces', group: 'Water', scope: 'client',
  default: 0.3, min: 0, max: 0.7, step: 0.01,
})
/** Brightness of the light inside a translucent crystal. Read only with the preview on. */
export const crystalLight = defineParam<number>({
  id: 'water.crystalLight', label: 'Crystal inner light brightness', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 2.5, step: 0.05,
})
/** How fast the inner light climbs a crystal, as a multiple of its slow default. 0 holds it still. Read only with the preview on. */
export const crystalDrift = defineParam<number>({
  id: 'water.crystalDrift', label: 'Crystal inner light drift speed', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 4, step: 0.05,
})

export const waterKelpMorph = defineParam<number>({
  id: 'water.kelpMorph', label: 'Kelp grows into its full form over, metres (0 changes at once)',
  group: 'Water', scope: 'client', default: 0, betaDefault: 14, min: 0, max: 40, step: 1,
})

export const waterWakeLook = defineParam<number>({
  id: 'water.wakeLook', label: 'Driving wake (0 original, 1 restrained)',
  group: 'Water', scope: 'client', default: 0, min: 0, max: 1, step: 1,
})

export const zorbGroundExposure = defineParam<number>({
  id: 'zorb.groundExposure', label: 'Grounded wind exposure', group: 'Zorb', scope: 'world',
  default: 1, betaDefault: 0.36, min: 0, max: 1, step: 0.01,
})
export const zorbSailTime = defineParam<number>({
  id: 'zorb.sailTime', label: 'Wind sail transition (s)', group: 'Zorb', scope: 'world',
  default: 0.4, min: 0.05, max: 2, step: 0.05,
})
export const zorbAnchor = defineParam<number>({
  id: 'zorb.anchor', label: 'Ground brake grip (tenths of g)', group: 'Zorb', scope: 'world',
  default: 0, betaDefault: 12, min: 0, max: 25, step: 1,
})

/**
 * Next-gen steering limit at speed, as a multiple of what the tyres can hold. Up to half the
 * grip fade speed full lock asks for 1.1 times the grip, so it corners without sliding. From
 * there to the fade speed that loosens to this value: 1 grips, higher breaks into a drift. The
 * classic Mira angles are always the ceiling.
 */
export const buggySteerLimit = defineParam({
  id: 'buggy.steerLimit', label: 'Steering at speed (x grip)', group: 'Buggy', scope: 'world',
  default: 2, betaDefault: 4, min: 0.5, max: 4, step: 0.05,
})

/**
 * Friction coefficient at the grip fade speed and above. Classic Mira friction had no ceiling,
 * so it could change direction at speed far harder than a real tyre; this is what lets next-gen
 * do the same. (The id is from when this was the sliding coefficient.)
 */
export const buggySlide = defineParam({
  id: 'buggy.slide', label: 'Grip at high speed', group: 'Buggy', scope: 'world',
  default: 3.3, betaDefault: 4.6, min: 0.2, max: 5, step: 0.01,
})

/** Most the counter-steer assist may swing the front wheels, degrees. Was a fixed 45. */
export const buggyFollowMax = defineParam({
  id: 'buggy.followMax', label: 'Counter-steer limit (deg)', group: 'Buggy', scope: 'world',
  default: 30, betaDefault: 22, min: 5, max: 45, step: 1,
})

/**
 * Seconds the counter-steer assist takes to follow the slide angle. Instant, it chased every
 * bounce over rough ground and steered hard while a wheel was in the air, which threw the buggy
 * into spins (owner, 30 November 2026). It also weakens with each wheel off the ground.
 */
export const buggyFollowSmoothing = defineParam({
  id: 'buggy.followSmoothing', label: 'Counter-steer smoothing (s)', group: 'Buggy', scope: 'world',
  default: 0, betaDefault: 0.18, min: 0, max: 1, step: 0.01,
})

/** Additional grounded downforce under full steering input, in g at 40 m/s. */
export const buggyCornerDownforce = defineParam({
  id: 'buggy.cornerDownforce', label: 'Downforce while steering (g)', group: 'Buggy', scope: 'world',
  default: 0, betaDefault: 0.2, min: 0, max: 1, step: 0.05,
})

/**
 * Issue 311. The lava sea seen from far off (src/fx/material.ts): past the distance where its
 * near pattern is smaller than a pixel it was one flat orange. 1 to 3 give it a pattern hundreds
 * of metres across instead: 1 dark plates parted by glowing rifts, 2 slow convection bands and
 * upwellings, 3 a dark crust laced with thin bright veins. 0 is the flat glow as shipped. A world
 * setting like the other lava looks: everyone in a room sees the same sea.
 */
export const lavaFarTexture = defineParam<number>({
  id: 'lava.farTexture', label: 'Distant lava (preview): 0 flat glow, 1 tectonic rifts, 2 convection swirls, 3 ash-veined crust',
  group: 'Lava', scope: 'world', default: 0, betaDefault: 1, min: 0, max: 3, step: 1,
})

export const fireflyGlades = defineParam<number>({
  id: 'terrain.fireflyGlades', label: 'Firefly swarm glades', group: 'Terrain', scope: 'world',
  default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

/**
 * Issue 313. Alpine and Archipelago meadows grow several kinds of wildflower (daisy tufts,
 * buttercups, nodding bellflowers, umbels, speedwell spires) gathered into pockets and bouquets
 * with open grass between them, each plant with its own height, lean and shade. 0 is the one
 * daisy per cell as shipped. A world setting: everyone in a room sees the same meadow.
 */
export const wildflowers = defineParam<number>({
  id: 'terrain.wildflowers', label: 'Wildflower varieties in drifts (preview)', group: 'Terrain', scope: 'world',
  default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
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
  id: 'terrain.vegBlend', label: 'Plants blended into the ground (preview)', group: 'Terrain', scope: 'world',
  default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})
/** How far up a plant the ground's colour reaches before its own takes over: higher is a longer, softer root. */
export const vegRootBlend = defineParam<number>({
  id: 'terrain.vegRootBlend', label: 'Plant roots: soil colour reach', group: 'Terrain', scope: 'world',
  default: 1, min: 0.1, max: 3, step: 0.05,
})
/** The shade just above the root in dense growth, and the soft shade on the ground under a lone plant. */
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
 * how vehicles look to everyone, and with it on the jet's beam leaves its new lamp pods.
 */
export const headlampOptics = defineParam<number>({
  id: 'light.headlampOptics', label: 'Chrome headlamps with lenses and glare (preview)',
  group: 'Vehicle looks', scope: 'world', default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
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
  id: 'jet.tailFold', label: 'Tail ring folds away for hover (preview)', group: 'Jet',
  scope: 'world', default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})
/** Seconds for the whole fold, flight to hover or back. A fold that turns back takes the share it had covered. */
export const jetTailFoldTime = defineParam<number>({
  id: 'jet.tailFoldTime', label: 'Tail fold time (s)', group: 'Jet', scope: 'world',
  default: 1.2, min: 0.3, max: 4, step: 0.05,
})

export const planktonWake = defineParam<number>({
  id: 'water.planktonWake', label: 'Headlight plankton and wake', group: 'Water', scope: 'client',
  default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

export const voronoiCaustics = defineParam<number>({
  id: 'water.voronoiCaustics', label: 'Cellular sun caustics', group: 'Water', scope: 'client',
  default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

export const underwaterOptics = defineParam<number>({
  id: 'post.underwaterOptics', label: 'Underwater lens dispersion and vignette', group: 'Post', scope: 'client',
  default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

export const hoverStunts = defineParam<number>({
  id: 'hover.stunts', label: 'Cliff air control', group: 'Hovercraft',
  scope: 'world', default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

export const hoverSubMode = defineParam<number>({
  id: 'hover.subMode', label: 'Submarine mode', group: 'Hovercraft',
  scope: 'world', default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

export const hoverSubMorphTime = defineParam<number>({
  id: 'hover.subMorphTime', label: 'Submarine transition time (s)', group: 'Hovercraft',
  scope: 'world', default: 1.5, min: 0.1, max: 4, step: 0.05,
})

/**
 * Lava round a vehicle (issue 335, the owner's choice of 5 December 2026). On: no glowing
 * collar round the hull; a vehicle moving through lava parts the crust along the surface's own
 * seams in its wake, and at rest nothing marks it. Off: the shipped collar (lava.contactGlow).
 */
export const lavaCrustCracks = defineParam<number>({
  id: 'lava.crustCracks', label: 'Crust parts in a vehicle wake (no contact ring)', group: 'Lava',
  scope: 'world', default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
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
  group: 'Lava', scope: 'client', default: 0, betaDefault: 1, min: 0, max: 3, step: 1,
})
/** Scales on the chosen look (1 is the look's own). */
export const lavaBankCrust = defineParam<number>({ id: 'lava.bankCrust', label: 'Lava banks: chilled crust width', group: 'Lava', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
export const lavaBankScorch = defineParam<number>({ id: 'lava.bankScorch', label: 'Lava banks: scorched ground', group: 'Lava', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
export const lavaBankBounce = defineParam<number>({ id: 'lava.bankBounce', label: 'Lava banks: glow on facing slopes', group: 'Lava', scope: 'client', default: 1, min: 0, max: 3, step: 0.05 })
export const lavaBankMargin = defineParam<number>({ id: 'lava.bankMargin', label: 'Lava banks: plant-free margin', group: 'Lava', scope: 'client', default: 1, min: 0, max: 2, step: 0.05, deferred: true })
/** Cooled lobes and clinker along the banks: 0 none. The level's row in PRESET_TABLE scales it. */
export const lavaBankRocks = defineParam<number>({ id: 'lava.bankRocks', label: 'Lava banks: levee lobes and clinker', group: 'Lava', scope: 'client', default: 1, min: 0, max: 1, step: 0.05, deferred: true })
/** Embers and fumes along the banks: 0 none. The level's row in PRESET_TABLE scales it. */
export const lavaBankEmbers = defineParam<number>({ id: 'lava.bankEmbers', label: 'Lava banks: embers and fumes', group: 'Lava', scope: 'client', default: 1, min: 0, max: 1, step: 0.05 })
