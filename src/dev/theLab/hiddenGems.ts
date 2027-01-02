import type { RecipeId } from '../../../shared/recipes'
import { biomeGlyph } from '../../ui/galaxy/biomeGlyphs'
import { CYBER_MEET, MEET, MEET_LINKS, SPACEPORT_MEET } from '../../world/meetLinks'
import { copyText } from './clipboard'

interface Gem {
  title: string
  description: string
  path: string
  planet?: RecipeId
}

const visits = {
  cyber: ['Cybertruck on Mars', 'Fire the cold-gas thrusters on a Martian plain.'],
  spaceport: ['Rift Spaceport', 'Drop straight into a Cyber Behemoth beside a rocket on its launch pad on Rift.'],
  'rust-tumbler': ['Rust Tumblers', 'Follow five tumblers as they curl up and roll across Mars.'],
  'desert-lizard': ['Desert Lizards', 'Watch the lizards race, bowl and sunbathe on Desert.'],
  'lizard-surf': ['Leaf Surfers', 'Watch Desert lizards ride fallen leaves down the sand.'],
  yeti: ['The Yeti Family', 'Visit the family at their camp on Glacial.'],
  'yeti-harp': ['The Ice Harp', 'Roll past five blades of ice on Glacial and each one rings. After dark a Yeti plays them.'],
  goat: ['Mountain Goats', 'Follow a family along the granite ledges of Alpine.'],
  bigfoot: ['Bigfoot', 'Track down Alpine’s elusive forest giant.'],
  'bigfoot-home': ['Bigfoot’s home', 'Visit his clearing in the redwoods by daylight.'],
  elk: ['Elk Herd', 'Watch the calves follow their mother across an Alpine meadow.'],
  'black-bear': ['Black Bears', 'Watch two Alpine cubs take turns climbing onto their mother’s back.'],
  'golden-trout': ['Golden Trout', 'Watch the rings spread as trout rise in the last light on Alpine’s lake.'],
  'polar-bear': ['Polar Bears', 'Meet a polar bear on the ice of Glacial.'],
  walrus: ['Walruses', 'Watch for a calf riding on its mother’s back at the ice edge.'],
  tortoise: ['Fire Tortoises', 'Catch up with the slowest locals on Fire.'],
  flamingos: ['The Flamingo Salute', 'Watch two flamingos lead a dozen into a dance at a Desert salt pool.'],
  glasswing: ['Glasswings', 'Watch the low sun shine through a flock of Glasswings on Fire.'],
  emberling: ['Emberlings', 'Join the Emberlings warming their feathers on Fire’s glass banks.'],
  chime: ['The Chime', 'Listen for a reply from the singing Chime on Fire.'],
  capybara: ['Capybaras', 'Join the capybaras in the wetlands of Mire.'],
  harvestman: ['Mire Harvestmen', 'Park by the root and watch the smallest harvestman answer with two dips.'],
  manatee: ['Mire Manatees', 'Look under the water for a calf tucked beneath its mother’s flipper.'],
  'mire-gecko': ['Gecko Rave', 'Watch the crowd copy the bass geckos on a moonlit bank.'],
  'glow-shrimp': ['Glow Shrimp', 'Look through a shell at the little lamp inside. Stir the water and watch the ripple travel through the cloud.'],
  archerfish: ['Archerfish', 'Three silver fish take turns watering a blossom. Park beside them and one might water your bonnet.'],
  waft: ['The Waft Garden', 'Watch two Wafts tend their garden on Mire.'],
  'monk-seals': ['Monk Seals', 'Watch a dark pup copy its mother’s roll on a Tropic beach.'],
  'garden-eel': ['Garden Eels', 'Park on the turquoise sand beside a swaying colony of spotted garden eels on Tropic.'],
  octopus: ['Day Octopus', 'Watch a day octopus beside its cobble den on the reef floor of Tropic.'],
  pufferfish: ['Pufferfish Sand Circle', 'Watch a white-spotted pufferfish rake its geometric sand mandala on Tropic.'],
  'whale-shark': ['Whale Sharks', 'Glide alongside a 14-metre spotted whale shark cruising the deep turquoise ocean of Tropic.'],
  'great-whale': ['Great Whales', 'Rest on the dark water of Tropic as a great whale rises to watch the stars.'],
  dolphin: ['Spinner Dolphins', 'Keep pace with a pod of spinner dolphins off Tropic.'],
  turtle: ['Green Sea Turtles', 'Swim beside a green sea turtle in Tropic’s lagoon.'],
  'golden-eagle': ['Golden Eagles', 'Soar beside a golden eagle over the crags of Alpine.'],
  beluga: ['Belugas', 'Swim with a beluga mother and her calf under Glacial’s ice.'],
  booby: ['Blue-Footed Boobies', 'Watch a pair dance on the beach of Tropic, blue feet first.'],
  frigatebird: ['Frigatebirds', 'Hang in the wind as three frigatebirds bank over Tropic.'],
  manta: ['Manta Rays', 'Swim beside a manta ray on its rounds of Tropic’s deep water.'],
  otter: ['River Otters', 'Follow a river otter through its barrel rolls in an Alpine lake.'],
} satisfies Record<typeof MEET_LINKS[number], [string, string]>

export const encounters: Gem[] = MEET_LINKS.map(name => {
  const [title, description] = visits[name]
  const planet = name === 'cyber' ? CYBER_MEET.planet : name === 'spaceport' ? SPACEPORT_MEET.planet : MEET[name].planet
  return { title, description, path: '/?meet=' + name, planet }
})

export const discoveries: Gem[] = [
  { title: 'Moon Buggy', description: 'Take a buggy across the Moon’s crater fields.', path: '/?planet=moon&vehicle=buggy&autoplay=1', planet: 'moon' },
  { title: 'Tropic by Sea', description: 'Skim the islands of Tropic in a hovercraft.', path: '/?planet=archipelago&vehicle=hovercraft&autoplay=1', planet: 'archipelago' },
  { title: 'Christmas at Camp', description: 'See the Yeti camp dressed for Christmas at dusk.', path: '/?meet=yeti&celebration=christmas', planet: 'ice' },
  { title: 'Galaxy in Reverse', description: 'Watch the galaxy pull back from the Mira name.', path: '/?wordmark=3&intro=1' },
  { title: 'Lettering Studio', description: 'Tune the shape and light of the lobby wordmark.', path: '/?tune=1' },
]

export const studies: Gem[] = [
  { title: 'Vehicle Lab', description: 'Inspect the Cybertruck from every angle.', path: '/forge?section=vehicles&vehicle=game-cyber' },
  { title: 'Planet Lab', description: 'Sculpt the slopes and craters of Mars.', path: '/forge?section=planets&planet=ares', planet: 'ares' },
  { title: 'UFO Studies', description: 'Try different hulls and finishes for a flying saucer.', path: '/forge?section=ufo+studies' },
  { title: 'Space Bases', description: 'Drive around a space base under Martian skies.', path: '/forge?section=space+bases&biome=ares&mode=drive', planet: 'ares' },
  { title: 'Obsidian Skies', description: 'Change the light over black volcanic glass.', path: '/forge?section=atmosphere&planet=obsidian', planet: 'obsidian' },
  { title: 'Soundscapes', description: 'Play with the music of Mire.', path: '/forge?section=audio&world=swamp', planet: 'swamp' },
  { title: 'Underwater Transformation', description: 'Watch the hovercraft fold into a submarine.', path: '/forge?section=vehicles&vehicle=hover-sub-morph' },
  { title: 'Splash Lab', description: 'Replay a plunge in slow motion.', path: '/forge?section=effects&item=water-splashes&slow=1' },
  { title: 'Scenes', description: 'Orbit a miniature Yeti camp and look inside.', path: '/forge?section=scenes&item=yeti-camp', planet: 'ice' },
]

const groups = [['Meet on a World', encounters], ['Secrets and Side Trips', discoveries], ['Inside SolarForge', studies]] as const
const copyIcon = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="3"/><path d="M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2"/></svg>'
const gemIcon = '<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M2 9l5-6h10l5 6-10 12L2 9h20M12 3 8 9l4 12 4-12-4-6"/></svg>'

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = '') {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}

function card(gem: Gem, signal: AbortSignal) {
  const article = element('article', 'feature-card gem')
  const info = element('div', 'feature-info')
  const title = element('h4', 'gem-title', gem.title)
  const mark = element('span', 'gem-mark')
  mark.innerHTML = gem.planet ? biomeGlyph(gem.planet) : gemIcon
  title.prepend(mark)
  const actions = element('div', 'feature-actions')
  const open = element('a', 'feature-action', 'Open')
  // Build from the origin alone, even inside the Sun's embedded Forge. No private query or fragment travels.
  open.href = new URL(gem.path, globalThis.location?.origin ?? 'https://mira.cc').href
  open.target = '_top'
  open.setAttribute('aria-label', 'Open ' + gem.title)
  const copy = element('button', 'feature-action gem-copy')
  copy.type = 'button'
  copy.innerHTML = copyIcon
  const label = element('span', '', 'Copy Invite Link')
  label.setAttribute('aria-live', 'polite')
  copy.append(label)
  let reset: ReturnType<typeof setTimeout>
  copy.addEventListener('click', async () => {
    const copied = await copyText(open.href)
    if (signal.aborted) return
    clearTimeout(reset)
    label.textContent = copied ? 'Copied' : 'Copy failed'
    reset = setTimeout(() => { label.textContent = 'Copy Invite Link' }, 1800)
  }, { signal })
  signal.addEventListener('abort', () => clearTimeout(reset), { once: true })
  actions.append(open, copy)
  info.append(title, element('p', '', gem.description), element('code', '', gem.path), actions)
  article.append(info)
  return article
}

export function mountHiddenGems(main: HTMLElement, signal: AbortSignal) {
  const panel = element('section', '')
  panel.id = 'hidden-gems'
  panel.setAttribute('aria-labelledby', 'gems-title')
  const header = element('div', 'showcase-head')
  const title = element('h2', '', 'Hidden Gems')
  title.id = 'gems-title'
  header.append(element('p', '', 'SolarForge'), title)
  const grid = element('div', 'build-cards')
  for (const [name, gems] of groups) {
    grid.append(element('h3', 'cards-title', name))
    for (const gem of gems) grid.append(card(gem, signal))
  }
  panel.append(header, grid)
  main.prepend(panel)
}
