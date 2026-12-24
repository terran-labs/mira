/**
 * The Field guide's pages (issue #885): for each animal a name, a line about what it is doing
 * when you find it, and one true fact about the real animal its behaviour was drawn from.
 *
 * Every fact was checked against the source in the comment above it (23 December 2026). Keep
 * that habit: one sentence, checkable, with its source beside it. An invented animal's fact
 * names the real one it borrows from.
 *
 * Pages are found by the id an animal's family gives the wildlife registry
 * (`world/wildlifeRegistry.ts`). A family that registers an id with no page here still gets a
 * page: `pageFor` makes a plain one from the registry's own name for it, so nothing in this
 * folder has to change for a new family to appear in the guide. Writing it a proper page is
 * one entry below.
 */

export interface GuidePage {
  /** Stable key, saved in the player's guide. Never rename one that has shipped. */
  readonly key: string
  readonly name: string
  /** What it is doing when you find it. */
  readonly doing: string
  /** One true fact about the real animal. */
  readonly fact: string
  /** Which generated outline to draw (silhouettes.ts). */
  readonly shape: string
  /** Registry ids that open this page. An id ending in `:n` matches on the part before it.
   *  The sky and drylands pages list a species id first and the older per-animal ids after it,
   *  so the page opens on either side of those families' id change. */
  readonly ids: readonly string[]
}

export interface GuideGroup {
  readonly title: string
  readonly pages: readonly GuidePage[]
}

export const GUIDE_GROUPS: readonly GuideGroup[] = [
  {
    title: 'Alpine valley',
    pages: [
      {
        key: 'mule-deer', name: 'Mule deer', shape: 'deer', ids: ['sierra-deer'],
        doing: 'Grazing the meadow with the herd, walking its rounds between the trees and the water.',
        // https://en.wikipedia.org/wiki/Mule_deer
        fact: 'When a mule deer wants to cover ground it stots, springing off all four feet at once.',
      },
      {
        key: 'cottontail', name: 'Cottontail', shape: 'rabbit', ids: ['sierra-small:0'],
        doing: 'Out in a pair, bounding a little way and sitting up to look about.',
        // https://www.nps.gov/deto/learn/nature/rabbits.htm
        fact: 'A cottontail is named for its short, bright white tail, about two inches long.',
      },
      {
        key: 'chipmunk', name: 'Chipmunk', shape: 'chipmunk', ids: ['sierra-small:1'],
        doing: 'Busy on its own errands, in short dashes with its tail up.',
        // https://en.wikipedia.org/wiki/Cheek_pouch
        fact: 'A chipmunk\'s cheek pouches can swell to almost the size of its head when it is carrying food home.',
      },
      {
        key: 'beaver', name: 'Beaver', shape: 'beaver', ids: ['sierra-small:2', 'sierra-beaver-swim'],
        doing: 'Waddling the bank, or swimming the lake with only its head showing.',
        // https://nationalzoo.si.edu/animals/news/8-facts-celebrate-international-beaver-day
        fact: 'A beaver\'s front teeth never stop growing, and gnawing wood every day is what keeps them the right length.',
      },
      {
        key: 'river-otter', name: 'River otter', shape: 'otter', ids: ['alpine-river-otter'],
        doing: 'Playing in and out of the water with the rest of its family.',
        // https://www.mass.gov/news/channel-your-inner-otter
        fact: 'A river otter closes its nostrils and ears under water and can hold its breath for up to eight minutes.',
      },
      {
        key: 'pond-turtle', name: 'Pond turtle', shape: 'turtle', ids: ['alpine-pond-turtle'],
        doing: 'Basking at the water\'s edge, in no hurry at all.',
        // https://www.fws.gov/species/western-pond-turtle-actinemys-marmorata
        fact: 'A western pond turtle can live for about fifty years.',
      },
      {
        key: 'common-loon', name: 'Common loon', shape: 'loon', ids: ['alpine-common-loon'],
        doing: 'Riding low on the lake, and now and then slipping under it.',
        // https://www.nps.gov/gaar/learn/nature/common-loon-3.htm
        fact: 'Many of a loon\'s bones are solid instead of hollow, which helps it dive at least 200 feet down.',
      },
      {
        key: 'black-bear', name: 'Black bear', shape: 'bear', ids: ['black-bear'],
        doing: 'Sniffing along, digging, rubbing its back on a tree, or sitting down to watch the cub play.',
        // https://blog.nature.org/2017/02/07/when-black-bear-actually-blue-bear-color-phases-grizzly-identification/
        fact: 'The black bear is poorly named: its coat comes in more colours than almost any other North American mammal\'s, cinnamon and blond among them.',
      },
      {
        key: 'elk', name: 'Elk', shape: 'elk', ids: ['elk'],
        doing: 'Grazing with the herd, and walking down to the water together toward sunset.',
        // https://www.nps.gov/romo/learn/nature/elk.htm
        fact: 'A bull elk\'s growing antlers can add as much as an inch a day.',
      },
    ],
  },
  {
    title: 'Alpine sky',
    pages: [
      {
        key: 'golden-eagle', name: 'Golden eagle', shape: 'eagle', ids: ['alpine-golden-eagle', 'Golden eagle', 'Golden eagle mate'],
        doing: 'Circling the warm air off the granite with its mate, then crossing the valley in long swoops.',
        // https://www.allaboutbirds.org/guide/Golden_Eagle/lifehistory
        fact: 'A golden eagle\'s sky-dance can be up to twenty steep dives and upward swoops in a row, with a few wingbeats at the top of each.',
      },
      {
        key: 'red-tailed-hawk', name: 'Red-tailed hawk', shape: 'hawk', ids: ['alpine-red-tailed-hawk', 'Red-tailed hawk'],
        doing: 'Working low over the open ground, and stopping to hang still on the wind.',
        // https://www.nps.gov/cabr/learn/nature/red-tailed-hawk.htm
        fact: 'The wild scream that films give to eagles is nearly always the call of a red-tailed hawk.',
      },
      {
        key: 'peregrine', name: 'Peregrine falcon', shape: 'falcon', ids: ['alpine-peregrine', 'Peregrine'],
        doing: 'Climbing high and diving through empty air for the speed of it.',
        // https://www.livescience.com/fastest-flying-animal
        fact: 'In a dive, called a stoop, a peregrine can reach about 200 miles an hour, faster than any other animal.',
      },
      {
        key: 'raven', name: 'Raven', shape: 'raven', ids: ['alpine-raven', 'Raven', 'Raven second', 'Raven third'],
        doing: 'Going about in a gang of three between favourite seats, rolling over in the air for no reason.',
        // https://tucsonbirds.org/?p=20342
        fact: 'Ravens barrel roll, somersault and fly upside down, sometimes for as far as half a mile.',
      },
    ],
  },
  {
    title: 'Tropic lagoon',
    pages: [
      {
        key: 'spinner-dolphin', name: 'Spinner dolphin', shape: 'dolphin', ids: ['spinner-dolphins'],
        doing: 'Travelling with its pod, and happy to ride the bow of anything going steadily along.',
        // https://www.fisheries.noaa.gov/species/spinner-dolphin
        fact: 'A spinner dolphin can turn as many as seven times in the air in a single leap.',
      },
      {
        key: 'green-turtle', name: 'Green sea turtle', shape: 'seaTurtle', ids: ['green-turtles'],
        doing: 'Rowing slowly over the reef, and coming round for a look at anyone who waits.',
        // https://oceanservice.noaa.gov/facts/green-turtle.html
        fact: 'The green turtle is named for the colour of its fat, thought to come from its diet of seagrass and algae.',
      },
      {
        key: 'day-octopus', name: 'Day octopus', shape: 'octopus', ids: ['day-octopus'],
        doing: 'At home on the reef, watching the world go past its doorstep.',
        // https://en.wikipedia.org/wiki/Octopus_cyanea
        fact: 'Most octopuses come out at night, but the day octopus is about in daylight, changing its colour, pattern and skin texture as it goes.',
      },
      {
        key: 'pufferfish', name: 'Pufferfish', shape: 'puffer', ids: ['pufferfish'],
        doing: 'Tending its circle in the sand, one careful pass at a time.',
        // https://en.wikipedia.org/wiki/Torquigener_albomaculosus
        fact: 'A male white-spotted pufferfish shapes a sand circle about two metres across with his fins to invite a mate.',
      },
    ],
  },
  {
    title: 'Desert sea',
    pages: [
      {
        key: 'sand-grazer', name: 'Sand grazer', shape: 'grazer', ids: ['sand-grazers'],
        doing: 'Grazing the bed nose down with her calf at her flipper, and rising with it for one slow breath.',
        // https://animaldiversity.org/accounts/dugong_dugon
        fact: 'Her manners are a dugong\'s: a dugong calf stays close to its mother for about eighteen months while she shows it how to feed on seagrass.',
      },
      {
        key: 'sand-ray', name: 'Sand ray', shape: 'ray', ids: ['sand-rays'],
        doing: 'Lying under a dusting of sand, or gliding one slow round before it settles back in.',
        // https://www.floridamuseum.ufl.edu/discover-fish/skates-rays/biology/
        fact: 'A ray lying buried in sand breathes through openings on top of its head, close behind its eyes.',
      },
    ],
  },
  {
    title: 'Mire shallows',
    pages: [
      {
        key: 'mire-walker', name: 'Mire walker', shape: 'walker', ids: ['mire-walkers'],
        doing: 'Walking the bed on four legs, floating up for a gulp of air and drifting back down.',
        // https://en.wikipedia.org/wiki/Axolotl
        fact: 'It takes after the axolotl, a salamander that keeps its feathery gills all its life and still swims up to gulp air.',
      },
      {
        key: 'mud-hopper', name: 'Mud hopper', shape: 'hopper', ids: ['mud-hoppers'],
        doing: 'Sitting in a hand\'s depth of water with only its eyes out, then hopping to the next perch.',
        // https://www.discovermagazine.com/meet-the-mudskipper-the-fish-that-walks-on-land-44915
        fact: 'It takes after the mudskipper, a fish that spends most of its time out of the water and breathes through its wet skin.',
      },
    ],
  },
  {
    title: 'Badlands sea',
    pages: [
      {
        key: 'shell-drifter', name: 'Shell drifter', shape: 'shell', ids: ['shell-drifters'],
        doing: 'Hanging deep with its group by day, and rising to drift under the surface for the night.',
        // https://www.aquariumofpacific.org/onlinelearningcenter/species/chambered_nautilus
        fact: 'It keeps the hours of the chambered nautilus, which in most seas spends the day deep on the reef slope and rises hundreds of metres at night.',
      },
    ],
  },
  {
    title: 'Glacial ice',
    pages: [
      {
        key: 'adelie-penguin', name: 'Adelie penguin', shape: 'penguin', ids: ['penguins'],
        doing: 'Waddling up the slope in single file, dithering at the top and tobogganing down.',
        // https://coolantarctica.com/gallery/penguins/penguin7a.php
        fact: 'A tobogganing Adelie penguin lies on its front and pushes itself along with its feet, using its flippers for balance.',
      },
      {
        key: 'weddell-seal', name: 'Weddell seal', shape: 'seal', ids: ['weddell-seals'],
        doing: 'Lounging on the ice: rolling over, scratching, yawning.',
        // https://www.antarctica.gov.au/about-antarctica/animals/seals/weddell-seal/
        fact: 'A Weddell seal keeps its breathing holes open through the winter by rasping away the new ice with its teeth.',
      },
      {
        key: 'arctic-fox', name: 'Arctic fox', shape: 'fox', ids: ['arctic-foxes'],
        doing: 'Trotting its round near the shore, tilting its head at the snow and leaping into it for fun.',
        // https://www.pbs.org/wnet/nature/arctic-fox-dive-bombs-lemmings-hidden-snow/14872
        fact: 'An arctic fox can hear a lemming moving under several inches of snow, and leaps high to dive in after the sound.',
      },
      {
        key: 'narwhal', name: 'Narwhal', shape: 'narwhal', ids: ['narwhals'],
        doing: 'Surfacing in a crack in the sea ice, tusk first, with a calf close by.',
        // https://www.fisheries.noaa.gov/species/narwhal
        fact: 'A narwhal\'s tusk is not a horn but a tooth, which grows out through its upper lip in a spiral.',
      },
    ],
  },
  {
    title: 'Volcanic',
    pages: [
      {
        key: 'basalt-tortoise', name: 'Basalt tortoise', shape: 'tortoise', ids: ['basalt-tortoise'],
        doing: 'Basking on a warm bank, and stretching its neck out for a better look at you.',
        // https://www.nationalgeographic.com/animals/reptiles/facts/galapagos-tortoise
        fact: 'Its cousins the Galapagos giant tortoises live on volcanic islands and are among the longest lived of all land animals, averaging more than a hundred years.',
      },
      {
        key: 'cinder-moth', name: 'Cinder moth', shape: 'moth', ids: ['cinder-moth'],
        doing: 'Fluttering along the warm bank, glowing a little as it goes.',
        // https://pmc.ncbi.nlm.nih.gov/articles/PMC3368620
        fact: 'Many real moths shiver their flight muscles to warm them up before they can take off.',
      },
    ],
  },
  {
    title: 'Obsidian',
    pages: [
      {
        key: 'emberling', name: 'Emberling', shape: 'emberling', ids: ['obsidian-emberling'],
        doing: 'Walking in file with the pack, the smallest one late and running to catch up.',
        // https://www.livescience.com/why-pigeons-bob-heads.html
        fact: 'It walks as a bird does: a walking pigeon is not nodding, it thrusts its head forward and then holds it perfectly still while its body catches up.',
      },
      {
        key: 'glasswing', name: 'Glasswing', shape: 'glasswing', ids: ['obsidian-glasswing'],
        doing: 'Circling up on warm air and crossing the glass in long, shallow glides.',
        // https://www.nhm.ac.uk/discover/news/2021/december/largest-ever-flying-animal-behaved-like-giant-heron.html
        fact: 'Its shape is a pterosaur\'s, and one pterosaur, Quetzalcoatlus, was the largest animal ever to fly, with the wingspan of a small aeroplane.',
      },
    ],
  },
  {
    title: 'Drylands',
    pages: [
      {
        key: 'prairie-dog', name: 'Prairie dog', shape: 'prairieDog', ids: ['dryland-prairie-dog', 'sentinel', 'west', 'east'],
        doing: 'Standing watch on its mound, or popping up to see what the neighbours are looking at.',
        // https://pmc.ncbi.nlm.nih.gov/articles/PMC3896008
        fact: 'When one prairie dog throws itself upright with a yip its neighbours copy it, and the jump-yip travels through the town like a stadium wave.',
      },
      {
        key: 'burrowing-owl', name: 'Burrowing owl', shape: 'owl', ids: ['dryland-burrowing-owl', 'owl'],
        doing: 'Standing at a burrow among the prairie dogs, bobbing for a better look.',
        // https://cpw.state.co.us/species/burrowing-owl
        fact: 'Burrowing owls are out in daylight and nest underground, in burrows that prairie dogs dug.',
      },
      {
        key: 'fennec-fox', name: 'Fennec fox', shape: 'fennec', ids: ['dryland-fennec-fox', 'fox'],
        doing: 'Padding over the sand with its ears turned to whatever is going on.',
        // https://nationalzoo.si.edu/animals/fennec-fox
        fact: 'A fennec fox\'s ears can be six inches long, and it uses them to listen for what is moving under the sand.',
      },
      {
        key: 'jerboa', name: 'Jerboa', shape: 'jerboa', ids: ['dryland-jerboa', 'jerboa'],
        doing: 'Hopping about the sand on two long legs, tail streaming behind.',
        // https://en.wikipedia.org/wiki/Jerboa
        fact: 'A jerboa uses its long tail to balance as it hops, and as a prop when it sits upright.',
      },
    ],
  },
  {
    title: 'Mire bank',
    pages: [
      {
        key: 'capybara', name: 'Capybara', shape: 'capybara', ids: ['mire-capybara'],
        doing: 'Sitting about on the bank with its family, entirely at ease.',
        // https://animals.sandiegozoo.org/animals/capybara
        fact: 'The capybara is the largest rodent alive, and it can stay under water for up to five minutes.',
      },
      {
        key: 'great-blue-heron', name: 'Great blue heron', shape: 'heron', ids: ['mire-heron'],
        doing: 'Standing in the shallows, perfectly still, for as long as it likes.',
        // https://www.allaboutbirds.org/guide/Great_Blue_Heron
        fact: 'For all its height, a great blue heron weighs only five or six pounds.',
      },
      {
        key: 'tree-frog', name: 'Tree frog', shape: 'frog', ids: ['mire-frog'],
        doing: 'Singing in the chorus, each one taking its turn.',
        // https://frontiersinzoology.biomedcentral.com/articles/10.1186/s12983-018-0273-x
        fact: 'A tree frog\'s toe pads are always wet with mucus, and that thin film is how it clings to a leaf or a pane of glass.',
      },
    ],
  },
  {
    title: 'Ares',
    pages: [
      {
        key: 'rust-tumbler', name: 'Rust tumbler', shape: 'tumbler', ids: ['ares-tumbler'],
        doing: 'Standing to look about, then furling into a ball and rolling down the dune with the others.',
        // https://www.nationalzoo.si.edu/animals/la-plata-three-banded-armadillo
        fact: 'Its trick belongs to the three-banded armadillos, the only armadillos that can roll themselves into a complete ball.',
      },
      {
        key: 'dust-skimmer', name: 'Dust skimmer', shape: 'skimmer', ids: ['ares-skimmer'],
        doing: 'Flying long arcs a hand\'s height over the sand, weaving behind the tumblers when they roll.',
        // https://pmc.ncbi.nlm.nih.gov/articles/PMC7983403
        fact: 'Brown pelicans fly the same way, gliding just above the water where the air under their wings carries them for less effort.',
      },
    ],
  },
  {
    title: 'Beaches',
    pages: [
      {
        key: 'beach-crab', name: 'Beach crab', shape: 'crab', ids: ['space-crab'],
        doing: 'Ambling the sand sideways with its colony, and now and then joining a dance.',
        // https://utmsi.utexas.edu/science-and-the-sea/print-article/why-crabs-scuttle-sideways/
        fact: 'A crab\'s leg joints are simple hinges that bend sideways, which is why sideways is its fastest way to go.',
      },
    ],
  },
]

const byId = new Map<string, GuidePage>()
const byKey = new Map<string, GuidePage>()
for (const group of GUIDE_GROUPS) {
  for (const page of group.pages) {
    byKey.set(page.key, page)
    for (const id of page.ids) byId.set(id, page)
  }
}

/** Every written page, in the order the card shows them. */
export const GUIDE_PAGE_COUNT = byKey.size

/** Prefix of the saved key of an animal met with no written page. */
export const UNWRITTEN_PREFIX = 'other:'

/** A registry id without its per-animal suffix: `space-crab:3` is a `space-crab`. */
function speciesId(id: string): string {
  const colon = id.indexOf(':')
  return colon > 0 ? id.slice(0, colon) : id
}

/**
 * The saved key for a registry id: a written page's key, or `other:<id>` for an animal nobody
 * has written a page for yet. Allocates only for an unwritten animal.
 */
export function guideKeyFor(id: string): string {
  const page = byId.get(id) ?? byId.get(speciesId(id))
  return page ? page.key : UNWRITTEN_PREFIX + speciesId(id)
}

/** "a sand ray" and "Rust tumblers" both make a fair page title once tidied. */
function titleFromLabel(label: string | undefined): string {
  const text = (label ?? '').trim().replace(/^(an?|the)\s+/i, '')
  return text ? text[0].toUpperCase() + text.slice(1) : 'A new animal'
}

/** The page for a saved key. An unwritten animal gets a plain page under the registry's name for it. */
export function pageFor(key: string, label?: string): GuidePage {
  const written = byKey.get(key)
  if (written) return written
  return {
    key, name: titleFromLabel(label), shape: 'unknown', ids: [],
    doing: 'Going about its day.',
    fact: 'Nobody has written this animal\'s page yet, but you have met it, and that counts.',
  }
}
