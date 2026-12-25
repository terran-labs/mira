import { defineParam } from '../../shared/params'
const number = (id: string, label: string, value: number, min: number, max: number, step = 0.1) => defineParam({ id: `bots.${id}`, label, group: 'Bots', scope: 'world', default: value, min, max, step })
export { botCount } from '../../shared/params'
/**
 * Keep the host's bot count whatever the frame rate: arrivals are still spaced, but no bot is
 * judged away for performance, the quality governor sheds none, and the quality level's bot
 * budget is ignored (a host who asks for four at any cost should not lose two to automatic
 * quality dropping a level). Off by default.
 */
export const botsKeepCount = defineParam({ id: 'bots.keepCount', label: 'Keep this many bots whatever the frame rate', group: 'Bots', scope: 'world', default: false })
/** Off: bots materialize at the planet's designated pad and stack vertically. On: near the player. */
export const botsSpawnNearPlayer = defineParam({ id: 'bots.spawnNearPlayer', label: 'Materialize bots near player', group: 'Bots', scope: 'world', default: false })
/**
 * How hard a chasing bot drives at its target: steering gain, throttle and how far it leads
 * a moving target. At or below RAM_AGGRESSION a bot never drives into anyone on purpose: it
 * catches up, matches speed and keeps a small gap. Above it, the original pursuit rams.
 */
export const aggression = number('aggression', 'Aggression', 1, 0, 2)
/** Aggression above this, and only above it, lets a chasing bot ram. Default 1 is below it. */
export const RAM_AGGRESSION = 1.5
export const topThrottle = number('topThrottle', 'Top throttle', 1, 0, 1)
/**
 * Whether bots use their gear on other vehicles: Plasma Tag (the tag beam), and Grapple
 * (bungee), Yoink, Plasma Thunder (big red) and Chaser (pesters) when the room allows them.
 * Off by default: bots are playful company, and dropping into a world where they open fire
 * at once felt hostile.
 *
 * The id was 'bots.canFire' while the default was true. The registry keeps no record of
 * whether a value was chosen or merely the default, so saved worlds, room snapshots and a
 * host's hello all carry 'bots.canFire: true' explicitly, and applying them would turn firing
 * back on. Under a new id those old values are unknown and ignored (params.set returns false
 * for an unknown id), so only a deliberate choice made from now on enables it.
 */
export const canFire = defineParam({ id: 'bots.tagBeams', label: 'Bots use Plasma Tag and gear', group: 'Bots', scope: 'world', default: false })
export const canDrive = defineParam({ id: 'bots.canDrive', label: 'Can drive', group: 'Bots', scope: 'world', default: true })
/** Registry has no enum type: 0 is local player, 1 is nearest supplied vehicle. */
export const targetMode = number('targetMode', 'Target: 0 player, 1 nearest', 0, 0, 1, 1)
export const strategyInterval = number('strategyInterval', 'Stuck check interval', 1.5, 0.5, 5)
export const stuckDistance = number('stuckDistance', 'Stuck minimum movement', 1, 0.1, 5)
export const recoveryTime = number('recoveryTime', 'Rescue after seconds', 8, 3, 30)
export const fireInterval = number('fireInterval', 'Plasma Tag interval', 1, 0.1, 5)
export const spawnRadius = number('spawnRadius', 'Spawn radius', 24, 10, 100)

export const approachSpread = number('approachSpread', 'Approach spread', 8, 0, 20)
export const cornerSpeed = number('cornerSpeed', 'Corner speed', 12, 4, 30)

export const roadSpeed = number('roadSpeed', 'Road speed (m/s)', 10, 6, 25)
export const reverseBrakeTime = number('reverseBrakeTime', 'Brake before reverse (s)', 0.35, 0, 2, 0.05)
export const roadCornerSpeed = number('roadCornerSpeed', 'Road corner speed (m/s)', 6, 2, 20)

/**
 * How much of the time a bot follows its own agenda (exploring, cruising roads, climbing,
 * tailing, showing off) instead of chasing. 0 is the original relentless pursuit.
 */
export const freeSpirit = number('freeSpirit', 'Own agenda (0 always chases)', 0.6, 0, 1, 0.05)

/**
 * Baby duck mode (see duck.ts). How much of the time a bot with its own mind spends trailing
 * after you, in a loose line that bends where you turn and gathers behind you when you stop.
 * The rest is short distractions: a landmark, another bot. 0 turns it off and brings back the
 * old split set by `bots.freeSpirit`. The ends of freeSpirit still win: 0 always chases, 1
 * never does. Only while aggression is at or below RAM_AGGRESSION; above it bots hunt.
 */
export const followYou = number('followYou', 'Bots follow you', 0.8, 0, 1, 0.05)
/**
 * How much feeling a following bot shows: how loose the line is, how often it wiggles, nods
 * or spins with joy on arriving, and how long a distraction lasts. 0 is a sober convoy.
 */
export const playfulness = number('playfulness', 'Playfulness', 0.7, 0, 1, 0.05)

/**
 * Which vehicles bots drive. 0: buggies only. 1: mixed, every fourth bot a hovercraft and
 * every fourth a jet. Guests receive each bot's type, including after host takeover.
 */
export const fleet = number('fleet', 'Fleet: 0 buggies, 1 mixed', 1, 0, 1, 1)

/**
 * Let a self-flying jet open its wings on long straight legs. The pilot keeps hover mode
 * for nearby turns and obstacles.
 */
export const jetForwardFlight = defineParam({ id: 'bots.jetForwardFlight', label: 'Self-flying jets use forward flight', group: 'Bots', scope: 'world', default: true })

/** Whether bots react with banter and an energetic maneuver when grappled by a player. */
export const botsGrappleRide = defineParam({ id: 'bots.grappleRide', label: 'Bots give a wild ride when grappled', group: 'Bots', scope: 'world', default: true })

/** Preferred cruise speed when bot jets open their wings for forward flight, m/s. */
export const jetCruiseSpeed = number('jetCruiseSpeed', 'Bot jet cruise speed (m/s)', 44, 24, 90, 2)
/**
 * Least height bot jets keep above the ground along their path ahead, m (issue 525). They slow,
 * stop short and climb rather than fly into a slope they cannot yet clear.
 */
export const jetTerrainClearance = number('jetTerrainClearance', 'Bot jet terrain clearance (m)', 8, 3, 40, 1)
/** Extra clearance a bot jet keeps while it tows a grappled vehicle, which hangs below it, m. */
export const jetTowClearance = number('jetTowClearance', 'Bot jet extra clearance when towing (m)', 18, 0, 60, 1)
/** Distance within which bot jets join wingtip formation alongside a flying player jet, m. */
export const jetFormationDist = number('jetFormationDist', 'Bot jet formation range (m)', 260, 0, 600, 10)

/** Whether playful bots occasionally pop into Zorb mode on steep slopes or water approaches. */
export const botsPlayfulZorb = defineParam({ id: 'bots.playfulZorb', label: 'Playful bots use Zorb mode', group: 'Bots', scope: 'world', default: true })
/** Whether hovercraft bots in deep water now and then form up under the sea and breach together (issue 455). */
export const botsPodBreach = defineParam({ id: 'bots.podBreach', label: 'Hovercraft bots breach together', group: 'Bots', scope: 'world', default: true })
/** Whether feisty jet bots occasionally hoist other bots into the sky with Grapple. */
export const botsSkyTow = defineParam({ id: 'bots.skyTow', label: 'Feisty bots hoist other bots with Grapple', group: 'Bots', scope: 'world', default: true })

/**
 * Daydream: seconds without touching the controls before the player's own vehicle starts
 * driving itself. 0 turns it off. Personal, never sent to the room. The settings slider maps
 * its travel onto 10 seconds to 5 minutes with "off" at the far right (see daydreamControl.ts).
 */
export const daydreamSeconds = defineParam({ id: 'daydream.seconds', label: 'Daydream after idle (s, 0 is off)', group: 'Daydream', scope: 'client', default: 15, min: 0, max: 300, step: 1 })

export const structureRange = number('structureRange', 'Bot structure play range (m, 0 turns it off)', 125, 0, 350, 5)
export const structureRest = number('structureRest', 'Seconds between structure visits', 35, 5, 180, 1)
export const structureClearance = number('structureClearance', 'Space around people during bot stunts (m)', 18, 12, 50, 1)
export const monumentPace = number('monumentPace', 'Bot monument circling speed (m/s)', 8, 3, 16)
export const monumentPause = number('monumentPause', 'Bot landmark viewing time (s)', 3, 1, 12)
export const rampRunUp = number('rampRunUp', 'Bot ramp run-up (m)', 65, 38, 90, 1)
export const rampPace = number('rampPace', 'Bot ramp launch speed (m/s)', 32, 15, 50, 1)
export const rampReleaseOffset = number('rampReleaseOffset', 'Bot release past ramp lip (m)', 1.4, 0, 3, 0.1)
export const rampLiftLoss = number('rampLiftLoss', 'Bot ramp upward speed loss (m/s)', 2, 0, 6, 0.1)
export const rampClimbLoss = number('rampClimbLoss', 'Bot ramp climb speed allowance (m/s)', 1.2, 0, 4, 0.1)
/** Periodic multi-bot cavern hangouts (#516). */
export const botsCavernHangout = defineParam({ id: 'bots.cavernHangout', label: 'Bots gather inside caverns', group: 'Bots', scope: 'world', default: true })
export const botsCavernInterval = number('cavernInterval', 'Seconds between bot cavern hangouts', 150, 20, 600, 5)
/** Bots now and then play a tune on their horns while they follow each other or fool about (issue 1023, HornBand.ts). */
export const botsTuneEvery = number('tuneEvery', 'Seconds between bot horn tunes (0 is never)', 150, 0, 900, 5)
/** Whether bots gather in a campfire circle and plug in when a Cyber Leviathan deploys its solar array. */
export const botsSolarCampfire = defineParam({ id: 'bots.solarCampfire', label: 'Bots gather around solar Leviathan', group: 'Bots', scope: 'world', default: true })
