import { formatInt } from './formatNumber'
/**
 * The lobby's settings: Settings above Welcome in the lower right of the galaxy (the owner, 20
 * November 2026), the running version in the lower left (it opens Updates), and a right-hand settings card that Settings opens. The card is the in-game sidebar's own
 * component (an Inspector showing only the sections added here), so its rows, switches, sliders
 * and quality controls are the in-game ones and cannot drift. It holds only what acts in the
 * lobby, or what a player sets before entering a world:
 *
 *   Graphics  the quality level, Auto and the render resolution (pixel density): the galaxy is
 *             drawn at this level, so a change shows at once. Frame diagnostics describe a world
 *             in play and are left out.
 *   Sound     music and master volume and mute: the lobby has its own music and click cues. The
 *             other audio settings (engines, wind, ground, other vehicles) act only in a world.
 *   Play      "Bots may play with me": personal, and sent to a room as you join it.
 *   Room      the host's lock and reset, only while there is a room to act on.
 *   Scene     advanced groups for the galaxy, the Mira name, the opening and lobby music.
 *
 * Left out, because they act only in a world and the in-game panel has them: touch hand, look
 * sensitivity, daydream, units, presentation mode, the advanced audio mix, name and colours.
 *
 * The card is one glass surface: `#lobby-settings` carries .liquid-glass and nothing inside it
 * does; its sections are plain rows. Tap outside or Escape closes it; focus stays inside while it
 * is open and returns to Settings. Closed, it is detached from the page, so the in-game rail stays
 * the only `.world-inspector` element there.
 */
import { glassStyleChoice, LIQUID_TUNING_GROUPS } from './glassMaterial'
import { MAX_NAME_LENGTH } from '../../shared/protocol'
import { canShowProjectSetting } from '../vehicles/available'
import { bindPortalHeading, openPortal } from './creatorReveal'
import { ACCORDION_ARROW } from './accordionArrow'
import { params, type LobbySettingsGroup } from '../../shared/params'
import type { QualitySource } from '../core/quality'
import { createFrozenResourceResolver } from '../core/frozenResources'
import { LazyInspector } from './inspector/lazyInspector'
import type { PropertyDef } from './inspector/model'
import type { SpotlightResult } from './galaxy/LobbySpotlight'
import { PerformancePanel } from './PerformancePanel'
import { playWithMe } from '../bots/play/PlayDirector'
import { SOUND_STARTED, soundWaiting } from '../audio/unlock'
import './lobby-settings.css'
import { CARD_CLOSE } from './cardClose'
import { channel, type Channel } from '../core/channel'
import { communityNav } from './communityLinks'
import { PLACEMENTS, placementOf } from './brand/wordmarkScene'
import { introMode } from './galaxy/opening'
import { fullscreenButton } from './fullscreen'
import { bindMuteButton } from './muteToggle'
import { SEARCH_ARIA_SHORTCUTS, SEARCH_SHORTCUTS_TEXT } from './searchShortcut'
import { SEARCH_TOOLS, bindSearchClear } from './searchField'

const SCENE_GROUPS = ['Sun', 'Planets', 'Orbits', 'Camera', 'Mira name', 'Opening', 'Lobby music'] as const satisfies readonly LobbySettingsGroup[]

/** Sound settings shown before the Advanced fold, in this order. */
export const SOUND_MAIN = ['audio.music', 'audio.master', 'audio.muted'] as const
/** The lobby's sound rows: music, master and mute, in that order, from the Audio group. */
export function soundRows(defs: readonly PropertyDef[]): PropertyDef[] {
  const audio = defs.filter(def => def.group === 'Audio')
  return SOUND_MAIN.map(id => audio.find(def => def.id === id)).filter((def): def is PropertyDef => !!def)
}

/**
 * The version to show: a pinned page (?v= or /v/<version>/) shows the version it pins;
 * otherwise the build's own label, with a leading v when it is a bare release number.
 */
export function versionLabel(build: string | undefined, href: string): string {
  let pinned: string | null = null
  try { pinned = createFrozenResourceResolver(href).version } catch { /* An invalid pin is the server's to refuse. */ }
  if (pinned) return `v${pinned}`
  if (!build) return 'browser edition'
  return /^\d+\.\d+\.\d+$/.test(build) ? `v${build}` : build
}

/** The version as shown: on the beta channel (core/channel.ts) a quiet " · beta" after it, else unchanged. */
export function versionText(label: string, ch: Channel): string { return ch === 'beta' ? `${label} · beta` : label }

/** Where Tab (or Shift+Tab) goes next among the panel's controls, wrapping at either end. */
export function cycleFocus<T>(focusable: readonly T[], current: T | null, back: boolean): T | null {
  if (!focusable.length) return null
  const at = current === null ? -1 : focusable.indexOf(current)
  if (at < 0) return back ? focusable[focusable.length - 1]! : focusable[0]!
  return focusable[(at + (back ? -1 : 1) + focusable.length) % focusable.length]!
}


/** A volume: an audio setting from 0 to 1, shown as a percentage like the card's summary. */
export const isVolume = (def: PropertyDef) => def.group === 'Audio' && def.min === 0 && def.max === 1

/** A gear outline drawn as one path: `teeth` square teeth around a ring, and a hub circle. */
export function gearPath(teeth = 8, outer = 10.5, inner = 8, hub = 3.4): string {
  const points: string[] = [], step = (Math.PI * 2) / teeth, half = step * 0.22
  for (let i = 0; i < teeth; i++) {
    const a = i * step - Math.PI / 2
    for (const [angle, r] of [[a - step / 2 + half, inner], [a - half, inner], [a - half * 0.7, outer], [a + half * 0.7, outer], [a + half, inner]] as const) {
      points.push(`${(12 + r * Math.cos(angle)).toFixed(2)} ${(12 + r * Math.sin(angle)).toFixed(2)}`)
    }
  }
  return `M${points.join('L')}Z M${12 + hub} 12a${hub} ${hub} 0 1 0 ${-2 * hub} 0a${hub} ${hub} 0 1 0 ${2 * hub} 0Z`
}

/** Welcome: an open book, a guide to the game. */
export const WELCOME_ICON = 'M12 6.6C10 5.3 7 4.9 3.6 5.3V18.4C7 18 10 18.4 12 19.7C14 18.4 17 18 20.4 18.4V5.3C17 4.9 14 5.3 12 6.6ZM12 6.6V19.7'
/** Keep Mira: an outline heart for pinning the app and joining the newsletter. */
export const HEART_ICON = 'M12 20.3C11.6 20.3 4 15.1 4 9.2C4 6.5 6.1 4.5 8.6 4.5C10.2 4.5 11.4 5.3 12 6.5C12.6 5.3 13.8 4.5 15.4 4.5C17.9 4.5 20 6.5 20 9.2C20 15.1 12.4 20.3 12 20.3Z'
export { SPEAKER_ICON, SPEAKER_MUTED_ICON, muteButtonState } from './muteToggle'

/**
 * One of the lobby's three buttons: a small icon at its left edge and its word, in the game's
 * one glass button style (.liquid-glass, glass.css). Its layout is lobby-settings.css.
 */
function controlButton(button: HTMLButtonElement, className: string, word: string, icon: string): void {
  button.type = 'button'; button.className = `lobby-control liquid-glass ${className}`; button.title = word
  button.innerHTML = `<svg class="lobby-control-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${icon}"/></svg><span class="lobby-control-word"></span>`
  button.querySelector('.lobby-control-word')!.textContent = word
}

export interface LobbySettingsOptions {
  playerName?(): string
  rename?(name: string): void
  quality?: QualitySource
  /** The host fieldset the shell already wires, moved into the Room section. */
  host?: HTMLElement
  hostSummary?(): string
  /** Whether there is a room with something to act on (host, or open sliders); the Room card shows only then. */
  inRoom?(): boolean
  /** The build constant; see versionLabel. */
  build?: string
  /** A click cue. */
  cue?(): void
  /** The compact menu takes over the same space as the biome banner. */
  menuOpening?(): void
  /** Called as the card opens: the shell closes any lobby sheet. */
  opening?(): void
  /** Called right before the Dimensional portal modal opens so open lobby UI closes cleanly. */
  onPortalOpen?(): void
  /** Called when the Dimensional portal modal closes. */
  onPortalClose?(): void
  canReplayOpening?(): boolean
  replayOpening?(mode: number): void
  /**
   * The in-game world inspector, whose Glass group the card borrows while it is open. A closed
   * inspector is out of the page (Inspector.park), so a search of the page would not find it.
   */
  gameInspector?(): HTMLElement
}


/** The card's one motion, shown to hidden reversed: a fade and a scale about the Settings button. */
const CARD_HIDDEN_TO_SHOWN: Keyframe[] = [{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'none' }]
const CARD_SHOWN_TO_HIDDEN: Keyframe[] = [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.9)' }]

const COMPACT_LANDSCAPE = '(orientation: landscape) and (max-height: 480px) and (max-width: 900px), ' +
  '(orientation: landscape) and (max-height: 480px) and (max-width: 1024px) and (pointer: coarse)'

export class LobbySettings {
  /** Settings, Welcome and Updates, for the lobby to place in its lower right. */
  readonly dock = document.createElement('div')
  readonly menuPanel = document.createElement('div')
  private readonly menu = document.createElement('button')
  private readonly foot = document.createElement('button')
  readonly gear = document.createElement('button')
  /** The version's own corner, the lower left, for the lobby to place beside the dock. */
  readonly versionDock = document.createElement('div')
  /**
   * The running version, plain text in the lower left. A stable hook for the Updates view: find
   * it by `[data-lobby-version]` and listen for its click. It does nothing until something does.
   */
  readonly version = document.createElement('button')
  /** Welcome, under Settings. The shell wires its click to its sheet. */
  readonly about = document.createElement('button')
  /** Keep Mira, under Welcome. The shell wires its click to the install and newsletter sheet. */
  readonly keep = document.createElement('button')
  /**
   * Mute, above Settings (the owner, 15 December 2026, #739): a round ghost button with a speaker,
   * no background. It drives the one mute setting (audio.muted), which also survives a reload.
   * Hidden, keeping its place, while Settings is open (lobby-settings.css), so nothing moves.
   */
  readonly mute = document.createElement('button')
  readonly search = document.createElement('button')
  /** Holds the panel and its tooltip; attached to the page only while open. */
  private readonly host = document.createElement('div')
  private readonly inspector: LazyInspector
  private readonly performance: PerformancePanel
  private readonly abort = new AbortController()
  // The game inspector stays mounted in the lobby. Park its Me > Glass group
  // while Settings owns those controls, then restore the same live rows.
  private gameGlass?: { group: HTMLElement; slot: Comment }
  private shown = false
  private openingQuery: string | null = null
  private closing?: Animation
  private readonly nameInput = document.createElement('input')
  private roomCard?: HTMLElement
  private readonly replay = document.createElement('button')
  private readonly closeBtn: HTMLButtonElement
  private spotlightSettingsCount = -1
  private readonly glassParam = params.get('hud.glass')
  private readonly reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  private readonly compactMenu = matchMedia(`(max-width: 640px), ${COMPACT_LANDSCAPE}`)
  private readonly compactLinks = matchMedia(`(max-width: 540px), ${COMPACT_LANDSCAPE}`)

  constructor(private readonly parent: HTMLElement, private readonly options: LobbySettingsOptions = {}) {
    const signal = this.abort.signal
    const label = versionText(versionLabel(options.build, location.href), channel())
    this.dock.className = 'lobby-gear-dock'
    // Settings above Welcome, each a labelled glass button. Updates opens from the version in the
    // lower left (the owner, 21 November 2026: a button for it only duplicated the version).
    controlButton(this.gear, 'lobby-gear', 'Settings', gearPath())
    controlButton(this.about, 'lobby-about', 'Welcome', WELCOME_ICON)
    controlButton(this.keep, 'lobby-keep', 'Keep Mira', HEART_ICON)
    this.about.setAttribute('aria-haspopup', 'dialog')
    this.keep.setAttribute('aria-haspopup', 'dialog')
    this.gear.setAttribute('aria-expanded', 'false'); this.gear.setAttribute('aria-controls', 'lobby-settings')
    this.version.type = 'button'; this.version.className = 'lobby-version'; this.version.dataset.lobbyVersion = ''
    this.version.textContent = label; this.version.title = `Version ${label}: what is new`; this.version.setAttribute('aria-label', `Version ${label}, open Updates`); this.version.setAttribute('aria-haspopup', 'dialog')
    this.menu.type = 'button'
    this.menu.className = 'lobby-control lobby-menu-button liquid-glass'
    this.menu.textContent = 'Menu'
    this.menu.setAttribute('aria-expanded', 'false')
    this.menu.setAttribute('aria-controls', 'lobby-menu-panel')
    this.menuPanel.id = 'lobby-menu-panel'
    this.menuPanel.className = 'lobby-menu-panel modal-card liquid-glass'
    this.menuPanel.hidden = true
    // The shared mute toggle (muteToggle.ts): its tooltip says what a press does. The click cue
    // sounds only when sound is coming back on.
    this.mute.className = 'lobby-mute'
    bindMuteButton(this.mute, signal, 'lobby-mute-icon', () => options.cue?.())
    this.search.type = 'button'; this.search.className = 'lobby-search'
    // Its tooltip names the shortcut that opens it from anywhere (searchShortcut.ts).
    this.search.dataset.tip = `Find (${SEARCH_SHORTCUTS_TEXT})`
    this.search.setAttribute('aria-label', 'Find')
    this.search.setAttribute('aria-keyshortcuts', SEARCH_ARIA_SHORTCUTS)
    this.search.setAttribute('aria-haspopup', 'dialog')
    this.search.setAttribute('aria-controls', 'lobby-spotlight')
    this.search.innerHTML = '<svg class="lobby-mute-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M16 16l4.5 4.5 M17.5 10.75a6.75 6.75 0 1 1-13.5 0 6.75 6.75 0 0 1 13.5 0Z"/></svg>'
    const quick = document.createElement('div')
    quick.className = 'lobby-quick-controls'
    quick.append(this.search, this.mute, fullscreenButton('lobby', signal))
    this.dock.append(quick, this.menu, this.menuPanel)

    const nav = communityNav(this.version)
    this.versionDock.className = 'lobby-version-dock'
    const menuLinks = document.createElement('div')
    menuLinks.className = 'lobby-version-dock lobby-menu-links'
    const syncFooter = () => {
      const focused = document.activeElement
      this.closeMenu()
      const host = this.compactMenu.matches ? this.menuPanel : this.dock
      host.append(this.gear, this.about, this.keep)
      if (this.compactLinks.matches) {
        this.menuPanel.append(menuLinks)
        menuLinks.append(nav)
      } else {
        this.versionDock.append(nav)
        menuLinks.remove()
      }
      if (focused instanceof HTMLElement && (this.dock.contains(focused) || this.versionDock.contains(focused))) {
        const target = focused === this.menu && !this.compactMenu.matches ? this.gear : this.footerOpener(focused)
        target.focus({ preventScroll: true })
      }
    }
    syncFooter()
    this.compactMenu.addEventListener('change', syncFooter, { signal })
    this.compactLinks.addEventListener('change', syncFooter, { signal })
    this.menu.addEventListener('click', () => {
      if (!this.menuPanel.hidden) { this.closeMenu(); return }
      options.menuOpening?.()
      this.menuPanel.hidden = false
      this.menu.setAttribute('aria-expanded', 'true')
    }, { signal })
    this.menuPanel.addEventListener('click', event => {
      if (event.target instanceof Element && event.target.closest('a')) this.closeMenu(true)
    }, { signal })
    const dismissMenu = (event: Event) => {
      if (event.target instanceof Node && !this.dock.contains(event.target)) this.closeMenu()
    }
    window.addEventListener('pointerdown', dismissMenu, { capture: true, signal })
    window.addEventListener('focusin', dismissMenu, { signal })
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || this.menuPanel.hidden) return
      event.preventDefault(); event.stopImmediatePropagation()
      this.closeMenu(true)
    }, { capture: true, signal })

    this.host.className = 'lobby-settings-host'
    // One section open at a time, and the card scrolls inside: on a short screen Graphics alone
    // may be taller than the card, and must not close itself to fit.
    this.inspector = new LazyInspector(this.host, { summary: () => '', vehicles: () => ({ options: [], current: '' }), onVehicle() {}, sections: [], percent: isVolume, oneOpen: () => true, deferBuild: true })
    const panel = this.inspector.element
    // One card, one glass surface: the class is on the card and on nothing inside it.
    panel.classList.add('lobby-settings', 'liquid-glass'); panel.id = 'lobby-settings'; panel.tabIndex = -1
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-label', 'Settings')
    const head = document.createElement('header'); head.className = 'lobby-settings-head'; head.dataset.scrollHeaderRule = ''
    head.innerHTML = `<h2>Settings</h2><button type="button" class="lobby-settings-close lobby-close card-close" aria-label="Close" data-tip="Close">${CARD_CLOSE}</button>`
    // Keep the inspector's own filter and listeners when dropping the world tools.
    const filter = document.createElement('div')
    filter.className = 'rail-command'
    const search = panel.querySelector<HTMLInputElement>('.wi-search')!
    search.placeholder = 'Filter settings'
    search.setAttribute('aria-label', search.placeholder)
    filter.append(search)
    search.insertAdjacentHTML('afterend', SEARCH_TOOLS)
    bindSearchClear(filter, search, signal)
    panel.querySelector('.wi-top')?.remove()
    const cards = panel.querySelector<HTMLElement>('.wi-cards')!
    cards.before(head, filter)
    this.closeBtn = head.querySelector<HTMLButtonElement>('.lobby-settings-close')!
    this.closeBtn.addEventListener('click', () => this.close(), { signal })
    // The card grows out of Settings (the owner, 23 November 2026): its lower edge is the button,
    // drawn where the button stands, so the pointer that opened it is inside that edge. The real
    // button hides under it while it is open (the space it holds keeps Welcome still), and a
    // press on the edge closes the card back into the button.
    this.foot.type = 'button'; this.foot.className = 'lobby-settings-foot'
    this.foot.setAttribute('aria-label', 'Close settings'); this.foot.setAttribute('aria-controls', 'lobby-settings'); this.foot.setAttribute('aria-expanded', 'true')
    this.foot.innerHTML = this.gear.innerHTML
    panel.append(this.foot)
    this.foot.addEventListener('click', () => this.close(), { signal })
    addEventListener('resize', () => { if (this.shown) this.anchor() }, { signal })

    const nameRow = document.createElement('div')
    nameRow.className = 'lobby-player-name wi-pill-field'
    const nameLabel = document.createElement('label')
    nameLabel.className = 'wi-pill-label'
    nameLabel.textContent = 'Name'
    const name = this.nameInput
    name.id = 'lobby-player-name'
    name.className = 'wi-pill-input'
    name.type = 'text'
    name.setAttribute('autocomplete', 'nickname')
    name.maxLength = MAX_NAME_LENGTH
    name.value = options.playerName?.() ?? ''
    nameLabel.htmlFor = name.id
    nameRow.append(nameLabel, name)
    filter.after(nameRow)
    cards.dataset.scrollHeaderBody = ''
    const commitName = () => {
      options.rename?.(name.value)
      name.value = options.playerName?.() ?? name.value
    }
    name.addEventListener('blur', commitName, { signal })
    name.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); name.blur() }
    }, { signal })

    // Graphics first: the in-game Performance card on the same quality controller.
    this.performance = new PerformancePanel(this.host, () => {}, options.quality, this.inspector)
    const graphics = panel.querySelector<HTMLElement>(`.wi-card[data-section="${PerformancePanel.CARD}"]`)
    if (graphics) {
      graphics.classList.add('lobby-graphics'); graphics.querySelector('h3')!.textContent = 'Graphics'
      // Frame history and renderer diagnostics describe a world in play: not shown here.
      graphics.querySelector('.performance-diagnostics')?.remove()
    }
    // Sound: the two volumes and mute; the world's own sounds are set in a world.
    const audioMusic = params.get('audio.music')
    const audioMaster = params.get('audio.master')
    const audioMuted = params.get('audio.muted')
    const sound = document.createElement('div')
    this.inspector.addCard('sound', 'Sound', sound, () => `Music ${formatInt(Number(audioMusic?.value ?? 0) * 100)}% · Master ${formatInt(Number(audioMaster?.value ?? 0) * 100)}%${audioMuted?.value ? ' · Muted' : ''}${soundWaiting() ? ' · Tap to start sound' : ''}`, {
      fill: () => {
        const note = document.createElement('p'); note.className = 'wi-blurb'
        note.textContent = 'The music is generated as you play and follows what you do. It starts with your first click or key press.'
        sound.replaceChildren(...soundRows(params.all().map(p => p.def as PropertyDef)).map(def => this.inspector.row(def)), note)
      },
    })
    // The browser holds sound until a first gesture; the summary says so quietly until it starts.
    window.addEventListener(SOUND_STARTED, () => this.inspector.update(), { signal })
    // Glass: Style and Tint, and under them the Liquid style's own tuning in one fold, closed at
    // first, there only while Liquid is the style (the owner, 22 November 2026: "move the
    // top-level glass section ... into an expanding portion ... accessible only when the liquid
    // style is applied"). The fold's rows are every parameter in LIQUID_TUNING_GROUPS.
    const material = params.get('hud.glass')!
    const body = document.createElement('div')
    this.inspector.addCard('glass', 'Glass', body, () => glassStyleChoice(Number(material.value)).label, {
      fill: () => {
        const fold = document.createElement('details'); fold.className = 'lobby-liquid'
        const summary = document.createElement('summary'); summary.innerHTML = `<span>Liquid glass</span>${ACCORDION_ARROW}`
        fold.append(summary)
        // Its rows come from the registry as the fold opens: the Liquid style's code, which
        // defines most of them (fx/post/GlassPost.ts), loads only once Liquid is chosen.
        const rows = () => {
          const defs = params.all().filter(p => LIQUID_TUNING_GROUPS.includes(p.def.group)).map(p => p.def as PropertyDef)
          const shown = [...fold.querySelectorAll<HTMLElement>(':scope > .wi-row')].map(row => row.dataset.id).join()
          if (shown !== defs.map(def => def.id).join()) fold.replaceChildren(summary, ...defs.map(def => this.inspector.row(def)))
        }
        rows(); fold.addEventListener('toggle', () => { if (fold.open) rows() }, { signal })
        this.liquid.className = 'lobby-liquid-wrap'; this.liquid.replaceChildren(fold)
        body.replaceChildren(this.inspector.row(material.def as PropertyDef), this.inspector.row(params.get('hud.surfaceCoverage')!.def as PropertyDef), this.liquid)
        this.syncLiquid(false)
      },
    })
    signal.addEventListener('abort', params.onChange(id => { if (id === material.def.id) this.syncLiquid(true) }))
    // Play: whether the bots may play with you, set before you join a world.
    const play = document.createElement('div')
    this.inspector.addCard('play', 'Play', play, () => `Bots play with me: ${params.get(playWithMe.def.id)?.value ? 'yes' : 'no'}`, {
      fill: () => { play.replaceChildren(this.inspector.row(playWithMe.def as PropertyDef)) },
    })
    if (options.host) {
      const room = document.createElement('div'); room.append(options.host)
      room.dataset.search = 'room lock shared sliders'
      this.roomCard = this.inspector.addCard('room', 'Room', room, () => options.hostSummary?.() ?? '')
    }
    const replayActions = document.createElement('div')
    replayActions.className = 'wi-actions'
    this.replay.type = 'button'
    this.replay.textContent = 'Replay opening'
    this.replay.addEventListener('click', () => {
      if (this.replay.disabled) return
      this.close()
      this.options.replayOpening?.(Math.round(introMode.value))
    }, { signal })
    replayActions.append(this.replay)
    const replayNote = document.createElement('p')
    replayNote.className = 'wi-blurb'
    replayNote.textContent = 'Replay the opening visuals for this visit.'
    const scene = document.createElement('div')
    this.inspector.addCard('lobby-scene', 'Lobby scene', scene, () => '', {
      fill: () => {
        const defs = params.all().map(param => param.def).filter(def => def.scope === 'client' && !def.hidden && canShowProjectSetting(def.id))
        const groups = SCENE_GROUPS.map(group => {
          const rows = defs.filter(def => def.lobbyGroup === group)
          const fold = this.inspector.fold(group, rows.length, false)
          fold.classList.add('lobby-scene-group')
          fold.append(...rows.map(def => this.sceneRow(def)))
          if (group === 'Opening') fold.append(replayNote, replayActions)
          return fold
        })
        scene.replaceChildren(...groups)
      },
    })
    const syncReplay = () => this.syncReplay()
    signal.addEventListener('abort', params.onChange(id => { if (id === introMode.def.id) syncReplay() }), { once: true })
    this.reducedMotion.addEventListener('change', syncReplay, { signal })

    const portalHeading = head.querySelector('h2')!
    bindPortalHeading(portalHeading, signal, () => {
      openPortal(portalHeading, signal, {
        onBeforeOpen: () => {
          this.close(false, true)
          this.options.onPortalOpen?.()
        },
        onClose: () => this.options.onPortalClose?.(),
      })
    })

    this.gear.addEventListener('click', () => { if (this.shown) this.close(); else this.open() }, { signal })
    // Tap outside closes; that tap does nothing else (it does not also pick a planet).
    const outside = (event: Event) => {
      if (!this.shown) return
      const target = event.target as Node
      if (this.host.contains(target) || this.dock.contains(target)) return
      event.preventDefault(); event.stopPropagation()
      if (event.type === 'pointerdown') this.close()
    }
    for (const type of ['pointerdown', 'click'] as const) window.addEventListener(type, outside, { capture: true, signal })
    window.addEventListener('keydown', event => {
      if (!this.shown) return
      if (event.key === 'Escape') {
        const sheet = this.inspector.element.querySelector<HTMLElement>('.wi-sheet')
        if (sheet && !sheet.hidden) {
          sheet.querySelector<HTMLButtonElement>('[data-wi="close"]')?.click()
          event.preventDefault(); event.stopImmediatePropagation(); return
        }
        event.preventDefault(); event.stopImmediatePropagation(); this.close(); return
      }
      if (event.key === 'Tab') {
        // The panel owns Tab while open; the lobby's own trap would pull focus back to the galaxy.
        const next = cycleFocus(this.focusable(), document.activeElement as HTMLElement | null, event.shiftKey)
        event.preventDefault(); event.stopImmediatePropagation(); next?.focus()
      }
    }, { capture: true, signal })
  }

  private sceneRow(def: PropertyDef): HTMLElement {
    const choices = def.id === 'lobby.wordmark' ? {
      name: 'Name placement',
      options: PLACEMENTS.map(([value, label]) => ({ value, label: value === 4 ? 'Distant rays' : label })),
      selected: placementOf,
    } : def.id === introMode.def.id ? {
      name: 'Opening preview',
      options: [{ value: 0, label: 'Off' }, { value: 2, label: 'On' }],
      selected: (value: number) => Math.round(value) > 0 ? 2 : 0,
    } : undefined
    return this.inspector.row(def, { choices })
  }

  private syncReplay(): void {
    this.replay.disabled = this.reducedMotion.matches || introMode.value < 0.5 || !this.options.canReplayOpening?.()
  }

  spotlightSettings(): SpotlightResult[] {
    // The inspector owns the definitions and labels. Build its detached rows once at search
    // entry. Collect only the live controls available for this world and glass style.
    if (this.spotlightSettingsCount !== params.count) {
      this.inspector.rebuild()
      this.spotlightSettingsCount = params.count
    }
    const panel = this.inspector.element
    const settings: SpotlightResult[] = []
    const add = (control: HTMLElement | null, id: string, label: string, detail: string, keywords?: string) => {
      if (!control || control.hidden || control.closest('.is-absent, .lobby-liquid-wrap:is([hidden], [inert])')) return
      settings.push({ id, kind: 'setting', label, detail, keywords, control,
        activate: () => {
          const focusable = 'input:enabled, select:enabled, button:enabled'
          const target = control.matches(focusable) ? control : control.querySelector<HTMLElement>(focusable)
          target?.focus({ preventScroll: true })
        },
      })
    }
    // Borrow the real inputs from the detached panel, including its quality controller,
    // conversion rules, room permissions and reset buttons.
    add(this.nameInput, 'player-name', 'Player Name', 'Settings', 'rename identity')
    add(panel.querySelector('.wi-level-select'), 'quality', 'Quality level', 'Graphics')
    add(panel.querySelector('.wi-framecap-select'), 'frame-cap', 'Frame rate cap', 'Graphics', 'fps')
    add(panel.querySelector('.wi-resolution'), 'resolution', 'Auto resolution', 'Graphics', 'render resolution scale')
    if (this.options.inRoom?.()) add(panel.querySelector('.host-lock'), 'host-lock', 'Lock shared sliders', 'Room')
    for (const row of panel.querySelectorAll<HTMLElement>('.wi-row[data-id]')) {
      const id = row.dataset.id!, def = params.get(id)?.def
      const label = row.querySelector('.wi-label')?.textContent?.trim() || def?.label
      const detail = row.closest('[data-section]')?.querySelector('h3')?.textContent?.trim() || 'Settings'
      if (label && def && !def.hidden) add(row, id, label, detail,
        `${def.group} ${def.lobbyGroup ?? ''} ${this.inspector.describeDef(def as PropertyDef)}`)
    }
    return settings
  }

  preloadInspector(): Promise<void> {
    return this.inspector.load().then(() => {})
  }

  syncSearchControls(): void {
    this.performance.flush()
    this.inspector.refreshResets()
  }

  get isOpen(): boolean { return this.shown }

  closeMenu(returnFocus = false): void {
    if (this.menuPanel.hidden) return
    this.menuPanel.hidden = true
    this.menu.setAttribute('aria-expanded', 'false')
    if (returnFocus) this.menu.focus({ preventScroll: true })
  }

  footerOpener(target: HTMLElement): HTMLElement {
    return this.menuPanel.contains(target) ? this.menu : target
  }

  /** The Liquid glass fold's frame: it opens out under Style and Tint at Liquid (lobby-settings.css). */
  private readonly liquid = document.createElement('div')
  private liquidGone = 0
  /**
   * Liquid glass is there only at Liquid. Choosing Liquid opens its frame from nothing to the
   * fold's height, so the rows below move down smoothly rather than jump; leaving Liquid closes
   * it and then removes it (hidden), so it is out of the tab order, search and screen readers.
   */
  private syncLiquid(animate: boolean): void {
    const on = Number((this.glassParam ?? params.get('hud.glass'))?.value) === 0, frame = this.liquid
    clearTimeout(this.liquidGone)
    frame.inert = !on
    if (on) {
      frame.hidden = false
      if (animate && !this.reducedMotion.matches) { void frame.offsetHeight }
      frame.classList.add('is-present')
      return
    }
    frame.classList.remove('is-present')
    if (!animate || this.reducedMotion.matches) frame.hidden = true
    else this.liquidGone = window.setTimeout(() => { if (!frame.classList.contains('is-present')) frame.hidden = true }, 260)
  }

  /** A quiet mark beside the version while a newer version is out: null or '' is a notice that names none. */
  markUpdate(version: string | null): void {
    const on = !!version, label = this.version.textContent ?? ''
    this.version.classList.toggle('has-update', on)
    this.version.setAttribute('aria-label', on ? `Version ${label}, a newer version is out: open Updates` : `Version ${label}, open Updates`)
    this.version.title = on ? `Version ${label}: a newer version is out` : `Version ${label}: what is new`
  }

  /** Where Settings stands, for the card's foot to sit on it (lobby-settings.css). */
  private anchor(): void {
    const r = this.footerOpener(this.gear).getBoundingClientRect(), root = document.documentElement, s = this.inspector.element.style
    s.setProperty('--gear-bottom', `${root.clientHeight - r.bottom}px`); s.setProperty('--gear-right', `${root.clientWidth - r.right}px`)
    s.setProperty('--gear-width', `${r.width}px`); s.setProperty('--gear-height', `${r.height}px`)
  }

  private focusable(): HTMLElement[] {
    return [...this.inspector.element.querySelectorAll<HTMLElement>('button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])')]
      .filter(el => !(el as HTMLButtonElement).disabled && !el.closest('[hidden], [inert]') && el.getClientRects().length > 0)
  }

  open(query = ''): void {
    if (this.shown) return
    if (!this.inspector.loaded) {
      this.openingQuery = query
      void this.inspector.load().then(() => {
        if (this.abort.signal.aborted || this.openingQuery === null || this.shown) return
        const q = this.openingQuery
        this.openingQuery = null
        this.openLoaded(q)
      })
      return
    }
    this.openLoaded(query)
  }

  private openLoaded(query = ''): void {
    if (this.shown) return
    this.closeMenu()
    this.shown = true; this.closing?.cancel(); this.closing = undefined
    this.options.cue?.(); this.options.opening?.()
    const group = (this.options.gameInspector?.() ?? this.parent).querySelector<HTMLElement>('.world-inspector:not(.lobby-settings) .wi-group[data-group="Glass"]')
    if (group) {
      const slot = document.createComment('Game glass settings')
      group.replaceWith(slot)
      this.gameGlass = { group, slot }
    }
    this.anchor()
    this.parent.append(this.host)
    this.inspector.clearSearch()
    this.inspector.rebuild(); this.update()
    if (query) this.inspector.filterSettings(query)
    // Glass never nests: the card is the one glass surface, so the in-game cards' own glass
    // marks (the phone close x in each card head) are plain here.
    for (const el of this.inspector.element.querySelectorAll('.liquid-glass')) el.classList.remove('liquid-glass', 'glass-round')
    this.gear.setAttribute('aria-expanded', 'true'); this.gear.classList.add('is-current'); this.dock.classList.add('is-open')
    // One eased fade and scale out of Settings (lobby-settings.css sets the origin at its foot), no
    // slide. In Liquid the lobby glass shader drives this animation's clock (GlassMotionClock), so
    // its panel and the card move in the same frame.
    // The button hides once the card stands over it: until then the card's foot fades in on top of
    // the button's own word, so nothing blinks.
    const under = () => { if (this.shown) this.gear.classList.add('is-under-card') }
    if (!this.reducedMotion.matches) {
      this.inspector.element.animate(CARD_HIDDEN_TO_SHOWN, { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' }).finished.then(under, () => {})
    } else under()
    this.inspector.element.focus?.({ preventScroll: true })
  }

  /** `returnFocus` false: something else is taking over (a sheet or modal opening) and owns focus. */
  close(returnFocus = true, immediate = false): void {
    this.openingQuery = null
    if (!this.shown) return
    this.shown = false
    this.closing?.cancel(); this.closing = undefined
    this.inspector.hideTooltip()
    // The button is back under the card at once; the card shrinks and fades into it.
    this.gear.setAttribute('aria-expanded', 'false'); this.gear.classList.remove('is-current', 'is-under-card'); this.dock.classList.remove('is-open')
    if (returnFocus) this.footerOpener(this.gear).focus({ preventScroll: true })
    const detach = () => { if (!this.shown) this.detach() }
    if (immediate || this.reducedMotion.matches) { detach(); return }
    // fill 'forwards': the shader's clock finishes the animation itself, and without a fill the
    // card stood at full opacity again for the frame before it was detached (the owner, 23
    // November 2026: "something of a double bounce effect ... almost like it's flickering").
    this.closing = this.inspector.element.animate(CARD_SHOWN_TO_HIDDEN, { duration: 180, easing: 'cubic-bezier(.4,0,.8,.4)', fill: 'forwards' })
    this.closing.onfinish = detach
  }

  setPlayerName(name: string): void { this.nameInput.value = name }

  /** Refresh summaries while open; call from the shell's update. */
  update(): void {
    if (!this.shown) return
    const name = this.options.playerName?.()
    if (name !== undefined && document.activeElement !== this.nameInput && this.nameInput.value !== name) this.nameInput.value = name
    // Card styles set display, so the attribute alone would not hide it.
    if (this.roomCard) { const hide = !(this.options.inRoom?.() ?? true); if (this.roomCard.hidden !== hide) { this.roomCard.hidden = hide; this.roomCard.style.display = hide ? 'none' : '' } }
    this.syncReplay()
    this.inspector.update()
  }

  private detach(): void {
    this.host.remove()
    if (this.gameGlass) {
      this.gameGlass.slot.replaceWith(this.gameGlass.group)
      this.gameGlass = undefined
    }
  }

  dispose(): void {
    clearTimeout(this.liquidGone); this.liquidGone = 0
    this.closing?.cancel(); this.closing = undefined
    this.abort.abort(); this.performance.dispose(); this.inspector.dispose(); this.detach(); this.dock.remove()
  }
}
