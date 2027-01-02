import { foldPublicSearch } from '../../shared/publicSearch'
import { phoneHome } from '../world/ufo/phoneHome'

/**
 * Keep names in the owning registries (vehicles, builds, accessories, gear, modes and params).
 * Keep input phrases separate from displayed labels. A multiword phrase is one intent, so "truck"
 * alone never picks a monster truck. Creatures and terrain own their names in guide/worldIndex.
 */
const aliases: Record<string, readonly string[]> = {
  'phone-home': [
    'ufo', 'ufos', 'uap', 'alien', 'aliens', 'saucer', 'flying saucer', 'mothership', 'mother ship', 'abduct',
    'abduction', 'phone home', 'phonehome', 'friends', 'call friends', 'summon', 'summon friends',
    'summon aliens', 'summon ufo', 'et', 'e t', 'extraterrestrial', 'extra terrestrial', 'spaceship',
    'space ship', 'beam', 'beam me up', 'visitors', 'first contact',
  ],
  vehicles: [
    'switch vehicle', 'change vehicle', 'vehicles', 'garage', 'car', 'truck', 'switch car', 'vehicle picker',
    'vehicle switcher',
  ],
  'buggy-syn3h': ['dune buggy', 'buggy', 'dune', 'roadster'],
  jet: ['plane', 'airplane', 'aeroplane', 'fly', 'aircraft', 'fighter', 'wings', 'aviation'],
  hovercraft: ['ufo', 'hover', 'hover craft', 'glide', 'float', 'boat', 'submarine', 'sub', 'amphibious'],
  cyber: ['cybertruck', 'cyber truck', 'pickup', 'pick up', 'ev', 'beast', 'tracks', 'electric truck'],
  omega: ['suv', 'hummer', '4x4', 'offroad', 'off road', 'four wheel drive'],
  rey: ['space gecko', 'gecko', 'lizard', 'on foot', 'walk'],
  tank: ['treads', 'caterpillar'],
  behemoth: ['monster truck', 'monstertruck', 'lifted', 'big wheels', 'knobby', 'monster'],
  leviathan: ['6x6', 'six wheel', 'six wheels', 'six wheeler', '6 wheel', '6 wheels', 'three axles'],
  standard: ['stock', 'original build', 'default build'],
  rocketman: ['rocket man', 'rocket', 'cold gas', 'thrusters', 'standard', 'stock', 'original build', 'default build'],
  palette: [
    'paint', 'color', 'colors', 'colour', 'colours', 'livery', 'skin', 'skins', 'body color', 'accent',
    'trim', 'repaint', 'saved colors',
  ],
  randomize: ['randomize', 'randomise', 'random colours', 'random colors', 'random paint', 'shuffle', 'reroll colors'],
  flip: ['flip', 'unstuck', 'upside down', 'rollover', 'recover', 'right vehicle', 'stuck', 'upright'],
  zorb: ['bubble', 'hamster ball', 'sphere', 'shield', 'ball', 'rescue ball'],
  horn: ['h', 'honk', 'beep', 'toot', 'h horn', 'horn key'],
  scope: ['t', 'scope', 'quick ride', 'ride scope', 'snipe', 'sniping', 'snipe zoom', 'scope zoom', 'hold t', 't scope'],
  roof: ['convertible', 'top', 'sunroof', 'sky roof', 'open roof', 'close roof'],
  crab: ['crab', 'sideways', 'diagonal', 'crab steer', 'strafe'],
  wings: ['open wings', 'close wings', 'glider'],
  flight: ['jet mode', 'hover mode', 'flight mode'],
  thrusters: ['cold gas', 'boost', 'vtol'],
  hoverboard: ['board', 'surf'],
  wave: ['greet', 'hello'],
  bungee: ['grapple', 'grappling hook', 'tow', 'rope', 'hook', 'pull', 'bungee', 'tether', 'winch', 'reel', 'hitch'],
  yoink: ['lift', 'carry', 'fling', 'grab', 'tractor beam'],
  red: ['thunder', 'pulse', 'push', 'shockwave'],
  pester: ['homing', 'tracker'],
  'portal-gun': ['equip portal', 'portal gear', 'portal gun'],
  daydream: ['autopilot', 'cinematic', 'screensaver', 'screen saver', 'cruise', 'auto drive', 'self driving'],
  pause: ['menu', 'pause menu', 'game menu'],
  photo: ['photo', 'camera', 'free cam', 'freecam', 'drone', 'selfie', 'live photo', 'photo mode', 'free camera'],
  shot: ['snap', 'picture', 'capture', 'screen shot', 'save photo'],
  ultrashot: ['4k', 'ultra shot', 'high res', 'high resolution', 'hd photo'],
  bugshot: ['bug shot', 'report bug', 'bug', 'feedback', 'issue', 'bug screenshot'],
  report: ['report a bug', 'send feedback', 'file issue'],
  explore: ['roam', 'free roam', 'chill', 'sandbox', 'exploration', 'freeroam'],
  tag: ['plasma tag', 'laser', 'chase', 'play tag'],
  'king of the hill': ['koth', 'hill', 'crown', 'arena', 'king', 'king of hill'],
  race: ['race', 'races', 'racing', 'time trial', 'landmark race', 'automatic races'],
  fullscreen: ['full screen', 'maximize', 'maximise', 'expand', 'f11', 'exit fullscreen', 'toggle fullscreen'],
  audio: [
    'mute', 'unmute', 'sound', 'audio', 'volume', 'quiet', 'silence', 'toggle audio', 'mute audio',
    'unmute audio',
  ],
  music: ['music', 'soundtrack', 'songs', 'radio', 'toggle music', 'mute music', 'unmute music', 'score'],
  invite: [
    'invite', 'share', 'friends', 'share world', 'qr', 'qr code', 'link', 'multiplayer', 'join', 'coop',
    'co op', 'invite friends', 'copy link',
  ],
  voice: ['voice', 'mic', 'microphone', 'talk out loud', 'push to talk'],
  'view-orbit': ['orbit', 'orbit camera', 'chase camera', 'third person', 'follow camera'],
  'view-ride': ['ride', 'ride camera', 'cockpit', 'first person', 'driver view'],
  'view-stationary': ['stationary', 'fixed camera', 'tripod'],
  'view-roam': ['roam camera', 'roaming camera'],
  chat: ['talk', 'message', 'messages', 'say', 'text', 'send message'],
  players: [
    'roster', 'people', 'session', 'bots', 'bot count', 'mute player', 'eject', 'ban', 'moderation',
    'report player', 'room',
  ],
  leave: ['leave', 'exit', 'lobby', 'galaxy', 'planets', 'home', 'main menu', 'quit', 'return to lobby'],
  about: ['welcome', 'about'],
  help: [
    'help', 'controls', 'keys', 'keybinds', 'key bindings', 'how to play', 'keyboard', 'shortcuts', 'manual', 'guide', 'steer',
    'brake', 'drive', 'gamepad', 'controller', 'tutorial',
  ],
  updates: ['patch notes', 'release notes', 'what s new', 'changelog', 'version'],
  'planet-volcanic': ['fire', 'volcanic', 'volcano', 'lava', 'magma', 'obsidian'],
  'planet-desert': ['desert', 'dunes', 'sand', 'oasis', 'sahara'],
  'planet-alpine': ['alpine', 'mountains', 'forest', 'woods', 'redwoods'],
  'planet-archipelago': ['tropic', 'tropical', 'archipelago', 'islands', 'beach', 'reef', 'ocean'],
  'planet-ice': ['glacial', 'ice', 'arctic', 'antarctic', 'glacier', 'snow', 'frozen'],
  'planet-moon': ['moon', 'luna', 'lunar', 'craters'],
  'planet-swamp': ['mire', 'swamp', 'marsh', 'wetlands', 'bog'],
  'planet-ares': ['mars', 'ares', 'badlands', 'red planet', 'martian'],
  keep: ['install', 'pwa', 'add to home screen', 'newsletter'],
  settings: [
    'preferences', 'options', 'setup', 'configuration', 'copy settings', 'paste settings', 'reset settings',
    'diagnostics', 'hitch log', 'field switches', 'benchmark',
  ],
  save: ['save world', 'save game', 'bookmark', 'save planet'],
  presentation: ['hide hud', 'show hud', 'hide interface', 'clean screen', 'presentation mode'],
  world: ['world settings', 'world editor', 'copy world', 'paste world', 'reset world', 'world json'],
  game: ['my profile', 'change name', 'rename', 'player name', 'identity'],
}

export const settingsTerms = ['settings', ...aliases.settings!]

export interface SearchAction {
  id: string
  label: string
  detail?: string
  match(query: string): boolean
  activate(query?: string): void
  disabled?(): boolean
  /** A mounted result can change while the query stays the same. */
  watch?(sync: () => void): () => void
  pending?(): string | undefined
}

export const searchText = (s: string) => foldPublicSearch(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export function command(id: string, label: string, activate: (query?: string) => void, detail = '', disabled?: () => boolean, key = id): SearchAction {
  const title = searchText(label)
  const terms = aliases[key] ?? []
  return {
    id, label, detail, disabled,
    match(raw) {
      const q = searchText(raw)
      if (!q) return false
      // Deliberate abbreviations (ET, EV, QR, 4K) are exact only.
      if (title === q || terms.includes(q)) return true
      if (q.length < 3) return false
      // "fly" calls for a Jet. Wait for "flying s" before suggesting a flying saucer.
      return title.startsWith(q) || terms.some(term =>
        term.startsWith(q) && (!term.includes(' ') || q.includes(' ') || term.startsWith(q + ' ')))
    },
    activate(query) { if (!disabled?.()) activate(query) },
  }
}

export const PHONE_HOME_BUSY = 'Friends are on their way.'
export const callFriends: SearchAction = {
  ...command('phone-home', 'Phone Home', () => phoneHome.call(), '', () => !phoneHome.available || phoneHome.busy),
  watch: phoneHome.subscribe,
  pending: () => phoneHome.busy ? PHONE_HOME_BUSY : undefined,
}

export function bindSearchState(action: SearchAction, button: HTMLButtonElement, label: HTMLElement, signal: AbortSignal): void {
  const sync = () => {
    const pending = action.pending?.()
    label.textContent = pending ?? action.label
    button.disabled = !!action.disabled?.()
    if (action.pending) button.setAttribute('aria-busy', String(!!pending))
  }
  sync()
  if (action.watch) signal.addEventListener('abort', action.watch(sync), { once: true })
}

export function rankedActions(actions: readonly SearchAction[], query: string): SearchAction[] {
  const q = searchText(query)
  const rank = (a: SearchAction) => {
    const title = searchText(a.label)
    return title === q ? 0 : title.startsWith(q) ? 1 : 2
  }
  return !q ? [] : actions.filter(a => a.match(query)).sort((a, b) => rank(a) - rank(b))
}

// Hand-built controls use stable IDs too. Keep aliases narrow: one "night" result can
// change the clock, while adding "night" to the entire Sky group buries that control.
const performanceWords = 'fps framerate frame rate lag performance stutter slow graphics quality'
const settings: Record<string, string> = {
  quality: performanceWords, 'frame-cap': performanceWords,
  resolution: 'resolution sharpness blurry pixel density render scale',
  'hud.glass': 'holodeck glass blur frosted transparent transparency opaque flat liquid style theme',
  'hud.mode': 'hud interface minimalist hide panels fullscreen',
  'hud.units': 'mph kph kmh metric imperial miles kilometers feet meters',
  'hud.reticle': 'crosshair target aiming',
  'hud.guideArrow': 'waypoint directions compass navigation marker',
  'hud.nameplates': 'labels player names tags',
  'sky.aurora': 'aurora borealis northern lights southern lights polar lights',
  'sky.meteors': 'shooting stars shooting star meteor shower falling stars',
  'sun.timeOfDay': 'night day sunset sunrise noon clock dawn dusk midnight evening morning local time pause time',
  'sun.dayLength': 'time speed day cycle time lapse',
  'weather.storminess': 'weather rain snow storm thunder lightning blizzard rainfall downpour',
  'weather.fogDensity': 'fog mist haze visibility',
  'weather.cloudCoverage': 'clouds cloudy overcast clear skies',
  'terrain.treeCover': 'forest woods redwoods trees woodland conifers pines',
  'world.grottos': 'cave tunnel cavern grotto underground',
  'world.spaceBases': 'station outpost ramps bridge jumps',
  'world.gravity': 'weight moon gravity floating fall',
  'world.atmosphere': 'air density vacuum mars earth thick wings lift drag flight',
  'world.seed': 'generate terrain random world generation',
  'world.seaKind': 'water lava magma ocean',
  'map.show': 'radar minimap mini map navigation gps',
  'map.landmarks': 'points of interest poi markers',
  'camera.mode': 'orbit stationary roam first person third person cockpit chase cam behind front rear view ride perspective',
  'camera.autoFollow': 'follow vehicle recenter orbit',
  'touch.leftHanded': 'lefty southpaw swap hands joystick thumb',
  'touch.pinchSpeed': 'zoom sensitivity pinch',
  'bots.difficulty': 'opponents challenge skill ai robots',
  'bots.playWithMe': 'robot interactions grab friendly bots',
  'bots.chatter': 'banter bot messages robot chat',
  'chat.hideBots': 'hide robot messages silence bots',
  'help.tips': 'key hints how to drive controls tutorial tooltips',
  'help.disableContextTips': 'hints advice prompts',
  'jet.doubleTap': 'throttle lock cruise control',
  'touch.cameraGestures': 'swipe fingers zoom pan rotate gestures',
  'touch.aimRadius': 'joystick range thumbstick distance',
  'touch.aimCurve': 'joystick sensitivity response',
  'gfx.frameCap': performanceWords, 'gfx.quality': performanceWords,
  'gfx.shadowQuality': 'shadows shade shadow detail',
  'post.aaMode': 'anti aliasing antialiasing jagged edges smoothing taa',
  'post.bloom': 'glow halo glare brightness',
  'post.ao': 'ambient occlusion contact shading',
  'audio.voice': 'speech player chat volume',
  'audio.hrtf': 'headphones spatial sound stereo surround binaural',
  'audio.hornLevel': 'honk beep volume',
  'audio.wildlife': 'creatures animals sounds volume',
  'audio.musicMuted': 'mute songs soundtrack silence radio',
  'audio.muted': 'silence sound quiet unmute',
  'map.bases': 'outpost station landing pads',
  'map.players': 'drivers friends icons radar',
  'map.minorFeatures': 'small landmarks sights',
  'net.interpDelay': 'latency lag jitter buffering multiplayer',
  'net.sendRate': 'bandwidth packets network multiplayer',
  'touch.aimSpeed': 'look sensitivity thumb stick',
  'chat.on': 'messages text talk',
  'chat.show': 'hide messages conversation',
  'voice.on': 'mic microphone voice chat speak talk push to talk',
  'audio.master': 'sound volume loudness gain',
  'audio.music': 'soundtrack songs radio score volume',
  'audio.vibrate': 'vibration haptics rumble',
  'net.shareLocation': 'privacy location coordinates',
  'daydream.seconds': 'autopilot idle screensaver timeout',
  'game.mode': 'koth hill crown tag explore sandbox free roam',
  'race.auto': 'racing race time trial',
}

export function settingWords(id: string): string { return settings[id] ?? '' }
