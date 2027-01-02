import { WORLD_NAMES, type RecipeId, type WorldId } from './recipes'

/**
 * Curated case-insensitive vanity URL aliases (`mira.cc/<alias>` and `beta.mira.cc/<alias>`).
 *
 * Pure shared data with zero renderer, Three.js, or DOM imports so Cloudflare Worker routing,
 * Open Graph preview injection, Vite dev/preview middleware, stable snapshot serving, client
 * startup, LobbyAddress cleanup, and SolarForge's Shareable Links directory all read one table.
 */
export interface VanityAliasEntry {
  /** Canonical primary lowercase slug without leading slash (e.g. `'yeti'`). */
  readonly slug: string
  /** Optional secondary lowercase slugs that resolve to this same destination (e.g. `['yetis']`). */
  readonly aliases?: readonly string[]
  /** Target planet recipe id (always a public lobby world). */
  readonly planet: WorldId
  /** Optional MEET destination (`MeetAnimal`, `'cyber'`, or `'spaceport'`). Omit for planet-level scenic arrival. */
  readonly meet?: string
  /** When true, skips the lobby and drops straight into the live destination (#2154). */
  readonly direct?: boolean
  /** Optional vehicle kind for direct jump destinations (e.g. `'cyber'`). */
  readonly vehicle?: 'cyber'
  /** Optional vehicle configuration index (e.g. `1` for Cyber Behemoth). */
  readonly vehicleConfig?: number
  /** Human-readable card title for SolarForge and Open Graph cards. */
  readonly title: string
  /** Short description shown in SolarForge Shareable Links. */
  readonly description: string
  /** One-line arrival note shown inside the expanded lobby BiomeBanner. */
  readonly guestLine: string
  /** Primary CTA label inside BiomeBanner (defaults to `'Start Beside Them'` for creature meets). */
  readonly ctaLabel?: string
  /** Open Graph / Twitter share-card title (without trailing `| Mira`, added by linkPreview). */
  readonly ogTitle: string
  /** Open Graph / Twitter share-card description. */
  readonly ogDescription: string
}

export interface ResolvedVanityAlias extends VanityAliasEntry {
  /** The exact lowercase slug that matched the requested pathname. */
  readonly matchedSlug: string
  /** Canonical leading-slash pathname for the primary alias (e.g. `'/yeti'`). */
  readonly canonicalPath: string
}

export interface VanityAliasGroup {
  readonly planet: WorldId
  readonly worldName: string
  readonly entries: readonly VanityAliasEntry[]
}

/**
 * Paths reserved by the Worker, static assets, legal documents, and SolarForge.
 * Single-segment vanity resolution refuses every name here so aliases can never shadow routes.
 */
export const RESERVED_VANITY_SLUGS: ReadonlySet<string> = new Set([
  'about',
  'api',
  'assets',
  'brand',
  'conduct',
  'e',
  'fonts',
  'forge',
  'help',
  'index',
  'join',
  'lab',
  'models',
  'overflow',
  'play',
  'presence',
  'privacy',
  'public-rooms',
  'public-worlds',
  'robots',
  'sitemap',
  'status',
  'terms',
  'v',
  'vehicle-lab',
  'welcome',
  'ws',
])

const PLANET_ORDER: readonly WorldId[] = [
  'ice',
  'swamp',
  'archipelago',
  'alpine',
  'desert',
  'volcanic',
  'moon',
  'ares',
]

export const VANITY_ALIASES: readonly VanityAliasEntry[] = [
  // Glacial (ice)
  {
    slug: 'yeti',
    aliases: ['yetis'],
    planet: 'ice',
    meet: 'yeti',
    title: 'Yeti Village',
    description: 'Arrive on the snow trail outside the Yeti outdoor camp and glowing hearth on Glacial.',
    guestLine: 'A Yeti family lives by the hearth here.',
    ogTitle: 'Meet the Yeti Family on Glacial',
    ogDescription: 'Drop onto the snow trail outside the Yeti outdoor village and glowing hearth on Glacial in Mira.',
  },
  {
    slug: 'iceharp',
    planet: 'ice',
    meet: 'yeti-harp',
    title: 'The Ice Harp',
    description: 'Roll past five singing ice blades on Glacial; after dark a Yeti plays them.',
    guestLine: 'An ice harp sings here.',
    ogTitle: 'The Ice Harp on Glacial',
    ogDescription: 'Hear five glacial ice blades ring in the snow on Glacial in Mira.',
  },
  {
    slug: 'polarbear',
    planet: 'ice',
    meet: 'polar-bear',
    title: 'Polar Bears',
    description: 'Meet polar bears roaming the pack ice and snowy coast of Glacial.',
    guestLine: 'Polar bears live here.',
    ogTitle: 'Polar Bears on Glacial',
    ogDescription: 'Drive out across the sea ice to meet polar bears on Glacial in Mira.',
  },
  {
    slug: 'beluga',
    planet: 'ice',
    meet: 'beluga',
    title: 'Beluga Whales',
    description: 'Swim beside a beluga mother and her calf beneath Glacial’s turquoise sea ice.',
    guestLine: 'A beluga family lives here.',
    ogTitle: 'Beluga Whales on Glacial',
    ogDescription: 'Glide beside a beluga mother and calf along Glacial’s icy coast in Mira.',
  },

  // Mire (swamp)
  {
    slug: 'geckos',
    aliases: ['rave', 'cathedral'],
    planet: 'swamp',
    meet: 'mire-gecko',
    title: 'Gecko Rave & Tidal Cathedral',
    description: 'Park on the lagoon shore right outside the vaulted Tidal Cathedral sea-cave arch where the geckos play Swamp Strut.',
    guestLine: 'The geckos play Swamp Strut inside the Tidal Cathedral here.',
    ogTitle: 'Gecko Rave at the Tidal Cathedral on Mire',
    ogDescription: 'Arrive on the coastline facing the vaulted glowing Tidal Cathedral arch where Mire’s geckos play Swamp Strut.',
  },
  {
    slug: 'capybara',
    planet: 'swamp',
    meet: 'capybara',
    title: 'Mire Capybaras',
    description: 'Join capybaras lounging along the warm emerald wetlands of Mire.',
    guestLine: 'Capybaras live here.',
    ogTitle: 'Capybaras on Mire',
    ogDescription: 'Visit relaxed capybaras in the misty wetlands of Mire in Mira.',
  },
  {
    slug: 'manatee',
    planet: 'swamp',
    meet: 'manatee',
    title: 'Mire Manatees',
    description: 'Look beneath the calm lagoon for a manatee calf tucked beside its mother.',
    guestLine: 'Manatees live here.',
    ogTitle: 'Manatees on Mire',
    ogDescription: 'Glide over Mire’s calm lagoons beside gentle manatees in Mira.',
  },

  // Tropic (archipelago)
  {
    slug: 'whalesharks',
    planet: 'archipelago',
    meet: 'whale-shark',
    title: 'Whale Sharks',
    description: 'Glide beside a 14-metre spotted whale shark cruising Tropic’s deep turquoise sea.',
    guestLine: 'Whale sharks cruise the deep water here.',
    ogTitle: 'Whale Sharks of Tropic',
    ogDescription: 'Dive into Tropic’s turquoise ocean alongside giant spotted whale sharks in Mira.',
  },
  {
    slug: 'whales',
    planet: 'archipelago',
    meet: 'great-whale',
    title: 'Great Whales',
    description: 'Float on Tropic’s open ocean as a great whale rises beneath the stars.',
    guestLine: 'Great whales watch the stars here.',
    ogTitle: 'Great Whales on Tropic',
    ogDescription: 'Float out on Tropic’s open water as great whales surface under the stars in Mira.',
  },
  {
    slug: 'dolphins',
    planet: 'archipelago',
    meet: 'dolphin',
    title: 'Spinner Dolphins',
    description: 'Race alongside a playful pod of spinner dolphins off Tropic’s islands.',
    guestLine: 'Spinner dolphins live here.',
    ogTitle: 'Spinner Dolphins on Tropic',
    ogDescription: 'Keep pace with a leaping pod of spinner dolphins off Tropic in Mira.',
  },
  {
    slug: 'reef',
    planet: 'archipelago',
    meet: 'octopus',
    title: 'Tropic Coral Reef',
    description: 'Drop onto Tropic’s sunlit reef floor beside a day octopus and its cobble den.',
    guestLine: 'A day octopus lives on the reef here.',
    ogTitle: 'Tropic Coral Reef',
    ogDescription: 'Explore Tropic’s sunlit coral reef floor and its day octopus den in Mira.',
  },
  {
    slug: 'booby',
    planet: 'archipelago',
    meet: 'booby',
    title: 'Blue-Footed Boobies',
    description: 'Watch blue-footed boobies dance along a sunlit sandy beach on Tropic.',
    guestLine: 'Blue-footed boobies dance here.',
    ogTitle: 'Blue-Footed Boobies on Tropic',
    ogDescription: 'Watch blue-footed boobies dance on a warm sandy beach on Tropic in Mira.',
  },
  {
    slug: 'manta',
    planet: 'archipelago',
    meet: 'manta',
    title: 'Manta Rays',
    description: 'Swim beside a gliding manta ray sweeping through Tropic’s deep blue water.',
    guestLine: 'Manta rays live here.',
    ogTitle: 'Manta Rays on Tropic',
    ogDescription: 'Glide alongside manta rays sweeping across Tropic’s deep water in Mira.',
  },

  // Alpine (alpine)
  {
    slug: 'bigfoot',
    planet: 'alpine',
    meet: 'bigfoot',
    title: 'Bigfoot',
    description: 'Track Alpine’s elusive forest giant striding among sunlit redwoods.',
    guestLine: 'Bigfoot lives here.',
    ogTitle: 'Find Bigfoot on Alpine',
    ogDescription: 'Track Alpine’s elusive forest giant through towering redwood valleys in Mira.',
  },
  {
    slug: 'goats',
    planet: 'alpine',
    meet: 'goat',
    title: 'Mountain Goats',
    description: 'Follow a family of mountain goats climbing Alpine’s high granite ledges.',
    guestLine: 'Mountain goats live here.',
    ogTitle: 'Mountain Goats on Alpine',
    ogDescription: 'Follow agile mountain goats along Alpine’s high granite ridges in Mira.',
  },
  {
    slug: 'eagles',
    planet: 'alpine',
    meet: 'golden-eagle',
    title: 'Golden Eagles',
    description: 'Soar beside a pair of golden eagles circling above Alpine’s granite crags.',
    guestLine: 'A pair of golden eagles lives here.',
    ogTitle: 'Golden Eagles on Alpine',
    ogDescription: 'Watch a pair of golden eagles soar over Alpine’s peaks and valleys in Mira.',
  },
  {
    slug: 'trout',
    planet: 'alpine',
    meet: 'golden-trout',
    title: 'Golden Trout',
    description: 'Watch silver rings spread across Alpine’s high mountain lake as golden trout rise.',
    guestLine: 'Golden trout rise here.',
    ogTitle: 'Golden Trout on Alpine',
    ogDescription: 'Visit Alpine’s mountain lake as golden trout rise in the evening light in Mira.',
  },
  {
    slug: 'otters',
    planet: 'alpine',
    meet: 'otter',
    title: 'River Otters',
    description: 'Follow playful river otters barrel-rolling through an Alpine lake.',
    guestLine: 'River otters live here.',
    ogTitle: 'River Otters on Alpine',
    ogDescription: 'Watch playful river otters swim and roll in an Alpine lake in Mira.',
  },

  // Desert (desert)
  {
    slug: 'flamingos',
    planet: 'desert',
    meet: 'flamingos',
    title: 'The Flamingo Salute',
    description: 'Watch flamingos march and salute in unison at a bright Desert salt pool.',
    guestLine: 'Flamingos dance here.',
    ogTitle: 'Flamingo Salute on Desert',
    ogDescription: 'Watch flamingos lead a synchronized dance at a shimmering Desert salt pool in Mira.',
  },
  {
    slug: 'lizards',
    planet: 'desert',
    meet: 'desert-lizard',
    title: 'Desert Lizards',
    description: 'Watch desert lizards race, bowl, and sunbathe across warm sandstone dunes.',
    guestLine: 'Desert lizards play here.',
    ogTitle: 'Desert Lizards on Desert',
    ogDescription: 'Visit desert lizards racing and sunbathing across golden dunes in Mira.',
  },
  {
    slug: 'surf',
    planet: 'desert',
    meet: 'lizard-surf',
    title: 'Leaf Surfers',
    description: 'Watch desert lizards ride fallen leaves down sweeping sandstone dunes.',
    guestLine: 'Lizards ride fallen leaves here.',
    ogTitle: 'Leaf-Surfing Lizards on Desert',
    ogDescription: 'Watch desert lizards surf fallen leaves down golden dunes on Desert in Mira.',
  },

  // Fire (volcanic)
  {
    slug: 'volcano',
    aliases: ['lava'],
    planet: 'volcanic',
    title: 'Volcanic Caldera & Lava Seas',
    description: 'Explore obsidian spirefields, glowing magma rivers, and a live volcano on Fire.',
    guestLine: 'A live volcano and glowing lava seas await here.',
    ctaLabel: 'Explore Volcano',
    ogTitle: 'Explore Fire & Its Live Volcano',
    ogDescription: 'Drive across obsidian spires and glowing lava seas on the volcanic world of Fire in Mira.',
  },
  {
    slug: 'tortoise',
    planet: 'volcanic',
    meet: 'tortoise',
    title: 'Volcanic Tortoises',
    description: 'Catch up with armored tortoises wandering the warm basalt ridges of Fire.',
    guestLine: 'Tortoises live here.',
    ogTitle: 'Tortoises on Fire',
    ogDescription: 'Meet resilient volcanic tortoises roaming basalt ridges on Fire in Mira.',
  },
  {
    slug: 'chime',
    planet: 'volcanic',
    meet: 'chime',
    title: 'The Singing Chime',
    description: 'Listen for a resonant musical reply from the singing Chime on Fire.',
    guestLine: 'A Chime sings here.',
    ogTitle: 'The Singing Chime on Fire',
    ogDescription: 'Discover the resonant singing Chime standing over volcanic stone on Fire in Mira.',
  },
  {
    slug: 'glasswing',
    planet: 'volcanic',
    meet: 'glasswing',
    title: 'Glasswings',
    description: 'Watch low volcanic light shine through translucent Glasswing flocks on Fire.',
    guestLine: 'Glasswings roost here.',
    ogTitle: 'Glasswings on Fire',
    ogDescription: 'Watch luminous Glasswing flocks glide across volcanic ridges on Fire in Mira.',
  },

  // Moon (moon)
  {
    slug: 'lunar-raceway',
    planet: 'moon',
    title: 'Lunar Raceway',
    description: 'Start in a Buggy at the ground entrance beside the Moon base.',
    guestLine: 'Your Buggy is on the starting line.',
    ctaLabel: 'Drive the Raceway',
    ogTitle: 'Lunar Raceway on the Moon',
    ogDescription: 'Race friends in either direction. Carve the high banks, clear the gaps and time your run past the rotating arm.',
  },
  {
    slug: 'moon',
    aliases: ['aliens', 'ufo'],
    planet: 'moon',
    title: 'Lunar Craters & Visitors',
    description: 'Launch over low-gravity crater rims and watch the dark lunar sky for mysterious visitors.',
    guestLine: 'Low-gravity craters and strange visitors await on Moon.',
    ctaLabel: 'Land on Moon',
    ogTitle: 'Explore Moon & Lunar Visitors',
    ogDescription: 'Drive across low-gravity crater fields and watch for UFOs on Moon in Mira.',
  },

  // Rift / Mars (ares)
  {
    slug: 'rift',
    aliases: ['mars'],
    planet: 'ares',
    title: 'Rift Canyons & Blue Sunsets',
    description: 'Cruise rust canyons, old impact craters, and a vast shield caldera beneath thin butterscotch skies.',
    guestLine: 'Rust canyons and blue sunsets stretch across Rift.',
    ctaLabel: 'Enter Rift',
    ogTitle: 'Explore Rift (Mars)',
    ogDescription: 'Explore rust canyons, shield volcanoes, and blue sunsets on Rift in Mira.',
  },
  {
    slug: 'cyber',
    planet: 'ares',
    meet: 'cyber',
    title: 'Cybertruck on Rift',
    description: 'Ignite the cold-gas thrusters in a Cybertruck across Rift’s wide rust plains.',
    guestLine: 'A Cybertruck with cold-gas thrusters waits on Rift.',
    ctaLabel: 'Start in Cybertruck',
    ogTitle: 'Cybertruck on Rift',
    ogDescription: 'Drive a Cybertruck with cold-gas thrusters across rust plains and blue sunsets in Mira.',
  },
  {
    slug: 'spaceport',
    planet: 'ares',
    meet: 'spaceport',
    direct: true,
    vehicle: 'cyber',
    vehicleConfig: 1,
    title: 'Rift Spaceport',
    description: 'Drop straight into a Cyber Behemoth beside a rocket on its launch pad on Rift.',
    guestLine: 'Rockets launch and land at the Rift Spaceport here.',
    ctaLabel: 'Launch at Spaceport',
    ogTitle: 'Mira Spaceport: Drive a Cyber Behemoth beside a launching rocket on Rift',
    ogDescription: 'Drop straight into a Cyber Behemoth beside a rocket on its launch pad on Rift.',
  },
] as const

const ALIAS_MAP = new Map<string, VanityAliasEntry>()
for (const entry of VANITY_ALIASES) {
  for (const slug of [entry.slug, ...(entry.aliases ?? [])]) {
    const normalized = slug.toLowerCase()
    if (RESERVED_VANITY_SLUGS.has(normalized)) {
      throw new Error(`Vanity alias "${normalized}" collides with a reserved route`)
    }
    if (ALIAS_MAP.has(normalized)) {
      throw new Error(`Duplicate vanity alias "${normalized}"`)
    }
    ALIAS_MAP.set(normalized, entry)
  }
}

/** Curated alias entries grouped by world in canonical display order for SolarForge. */
export const VANITY_GROUPS: readonly VanityAliasGroup[] = PLANET_ORDER.map(planet => ({
  planet,
  worldName: WORLD_NAMES[planet],
  entries: VANITY_ALIASES.filter(entry => entry.planet === planet),
})).filter(group => group.entries.length > 0)

/** All accepted lowercase vanity slugs (primary plus secondary aliases). */
export const ALL_VANITY_SLUGS: readonly string[] = [...ALIAS_MAP.keys()]

const SINGLE_SEGMENT = /^\/([a-z0-9-]+)\/?$/i
const VERSIONED_SEGMENT = /^(\/v\/\d+\.\d+\.\d+)\/([a-z0-9-]+)\/?$/i

/**
 * Resolve a request pathname (`'/yeti'`, `'/Yeti/'`, `'/GECKOS'`, or `'/v/26.12.3005/yeti'`)
 * to its canonical vanity alias entry, or null when the path is not a registered vanity alias.
 * Never matches paths with dots, subpaths, or reserved routes.
 */
export function resolveVanityAlias(pathname: string | null | undefined): ResolvedVanityAlias | null {
  if (!pathname) return null
  const match = SINGLE_SEGMENT.exec(pathname) ?? VERSIONED_SEGMENT.exec(pathname)
  if (!match) return null
  const slug = (match[2] ?? match[1]).toLowerCase()
  if (RESERVED_VANITY_SLUGS.has(slug)) return null
  const entry = ALIAS_MAP.get(slug)
  if (!entry) return null
  return {
    ...entry,
    matchedSlug: slug,
    canonicalPath: `/${entry.slug}`,
  }
}

/** True when `pathname` is a registered vanity alias route. */
export function isVanityAliasPath(pathname: string | null | undefined): boolean {
  return resolveVanityAlias(pathname) !== null
}

/**
 * Strip a vanity alias suffix back to the root `'/'` (or `'/v/<version>/'` for frozen paths).
 * Non-vanity pathnames pass through untouched.
 */
export function stripVanityPath(pathname: string): string {
  if (!pathname) return pathname
  const versioned = VERSIONED_SEGMENT.exec(pathname)
  if (versioned && resolveVanityAlias(pathname)) return `${versioned[1]}/`
  if (SINGLE_SEGMENT.test(pathname) && resolveVanityAlias(pathname)) return '/'
  return pathname
}

/** Build a clean shareable vanity URL for a given slug and origin. */
export function vanityAliasUrl(slug: string, origin = 'https://mira.cc'): string {
  const clean = slug.replace(/^\/+|\/+$/g, '').toLowerCase()
  return new URL(`/${clean}`, origin).href
}

/** Resolve the target planet recipe id for a vanity pathname, or null if not a vanity route. */
export function vanityPlanetOf(pathname: string | null | undefined): RecipeId | null {
  return resolveVanityAlias(pathname)?.planet ?? null
}
