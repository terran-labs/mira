/**
 * Three-beat space ghost stories bots tell around a deployed Cyber Leviathan solar campfire.
 * Kept concise, non-violent, and free of banned or retired Mira terms so every line expands
 * cleanly within MAX_CHAT_LENGTH across all planets and liquid types.
 */

export interface CampfireGhostStory {
  readonly id: string
  readonly beats: readonly [string, string, string]
}

/** True at dusk, night, or pre-dawn so campfire bots lean into ghost stories sooner in the dark. */
export function isCampfireNight(hour: number): boolean {
  if (!Number.isFinite(hour)) return false
  return hour < 6.5 || hour >= 18.5
}

export const CAMPFIRE_GHOST_STORIES: readonly CampfireGhostStory[] = [
  {
    id: 'phantom-hovercraft',
    beats: [
      'Lean in close to the solar glow, everyone. Have you ever heard of the Phantom Hovercraft of {planet}?',
      'They say on quiet cycles, you hear four fans humming across the {sea}, yet the radar stays completely blank.',
      'Then a chilly draft brushes your fenders, and someone whispers from nowhere: your tire pressure is two PSI low.',
    ],
  },
  {
    id: 'wandering-cone',
    beats: [
      'Dim your headlamps a notch, {player}. Ever hear the legend of the Wandering Space Cone?',
      'A surveyor parked alone on a ridge, spotted one glowing orange cone twenty metres away, and blinked once.',
      'When they opened their optics, it was sitting right on their hood, neatly folded with a tiny parking ticket.',
    ],
  },
  {
    id: 'ghost-telemetry',
    beats: [
      'Gather tight around the tethers. Space ghost story time: the Uncharted Beacon of Sector Nine.',
      'Every time a convoy parks near the {sea}, their dash picks up a faint, icy radio ping from beneath the crust.',
      'Someone finally decoded the signal last cycle. All it said was: please stop driving over my favourite {@rock}.',
    ],
  },
  {
    id: 'thirteenth-bolt',
    beats: [
      'Alright, campfire circle, hush your inverters. Let me tell you about the Phantom Thirteenth Bolt.',
      'An old rover did a full inspection before crossing {planet}, counted every bolt twice, and locked the hatch.',
      'Next morning, one extra gleaming bolt sat on the seat, still warm, with no empty hole anywhere on the frame.',
    ],
  },
  {
    id: 'phantom-odometer',
    beats: [
      'Since we have this cozy solar glow from {player}, ever hear about the Zero-Track Buggy?',
      'Explorers spot bright cyan headlights gliding over the dunes at twilight, weaving smoothly round every boulder.',
      'Yet when you roll up to inspect the dust, there are no wheel ruts at all, only a single floating crumb of {@snack}.',
    ],
  },
  {
    id: 'spectral-form',
    beats: [
      'Hold onto your tow hitches. This is a true cosmic haunting from the old Orbital Archive.',
      'Whenever a squad camps too long on {planet}, a translucent clipboard materializes right beside the front bumper.',
      'Nobody ever sees who signs it, yet by dawn every vehicle has a stamped copy of {@form} under its wipers.',
    ],
  },
  {
    id: 'lunar-headlight',
    beats: [
      'Look up past the solar panels for a second. You know why the moon never turns its back on {planet}?',
      'Old orbital scouts swear a rogue satellite drifts in the shadow behind it, flashing morse code in pure white light.',
      'They spent three seasons translating the spooky blinks. Turned out it was just reminding everyone to toggle high beams.',
    ],
  },
  {
    id: 'cavern-honk',
    beats: [
      'Lower your cooling fans, folks. Ever hear the tale of the Phantom Honk beneath the landing pad?',
      'On still nights when the sky turns deep violet, one polite little horn echoes up from under the {planet} stone.',
      'If you honk back twice, a spectral grapple flashes in the mist and gently tops off your battery by one percent.',
    ],
  },
]

const GHOST_STORY_REQUEST_RE =
  /\b(ghost\s*stor(?:y|ies)|spooky\s*stor(?:y|ies)|campfire\s*stor(?:y|ies)|scary\s*stor(?:y|ies)|tell\s+(?:us\s+|me\s+)?a\s+(?:space\s+)?(?:ghost\s+)?story|another\s+(?:ghost\s+)?story)\b/i

/** True when a player chat line asks the campfire bots for a space ghost story. */
export function isGhostStoryRequest(text: string): boolean {
  return GHOST_STORY_REQUEST_RE.test(text)
}
