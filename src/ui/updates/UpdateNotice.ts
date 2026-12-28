import { noticeIcon } from '../../core/noticeAction'
/**
 * Tells the player a newer version is live. In the lobby: a banner in the build banner's style
 * with Reload and a dismiss button. In play it never covers the world: a small
 * chip in the sidebar, seen only when the panels are open. Nothing here reloads on its own.
 * Dismissing hides both for this version for the rest of the session.
 *
 * On the dev server the existing detector (tools/manual-reload.mjs) announces a rebuilt
 * bundle with a "mira:new-build" event; that shows the same banner without a version, and
 * the stylesheet hides the detector's own pill in the lobby so only this banner shows there.
 */
import { NEWER_WORLD_EVENT, newerLinkHref, newerWorldSeen } from '../../core/newerLink'
import { liveVersion, loadFeedInfo, pinnedVersion, runningVersion, watchForUpdates } from './feed'
import { reloadForUpdate } from './updateReload'
import { isNewer } from './version'

const DISMISSED = 'mira.update.dismissed'

export class UpdateNotice {
  readonly banner = document.createElement('div')
  readonly chip = document.createElement('button')
  private readonly labelEl: HTMLElement
  private readonly versionEl: HTMLElement
  private readonly summaryEl: HTMLElement
  private readonly chipVersionEl: HTMLElement
  private readonly chipLabelEl: HTMLElement
  private readonly reloadEl: HTMLElement
  /** The newer version, '' for a dev rebuild with no version, null before anything is found. */
  version: string | null = null
  /**
   * `place` positions the banner; it runs whenever the banner appears. `onApart` hears that the
   * room server seated this build apart (#902), with the current release and this page's pin if
   * it has one, so the shell can say it once in a world, where the banner is not shown. `rejoin`
   * is what the button does once seated apart: the shell knows the room, which the lobby's
   * address bar no longer shows.
   */
  constructor(private readonly signal: AbortSignal, private readonly place: () => void = () => {}, reload = () => location.reload(),
    onApart: (current: string, pinned: string | null) => void = () => {}, rejoin?: () => void) {
    // The house card face and buttons (glass.css .liquid-glass), not the build pill's outline (the
    // owner, 26 November 2026: "Remove the border. Use normal card styling").
    this.banner.className = 'build-banner update-banner liquid-glass'
    this.banner.setAttribute('role', 'status')
    this.banner.hidden = true
    this.banner.innerHTML = '<span class="update-banner-text"><strong><span class="update-banner-label"></span><span class="update-banner-version"></span></strong><span class="update-banner-summary"></span></span><span class="update-banner-actions"><button type="button" class="update-reload liquid-glass is-primary">' + noticeIcon('reload') + 'Reload</button><button type="button" class="update-dismiss" aria-label="Dismiss for now">' + noticeIcon('cancel') + '</button></span>'
    this.labelEl = this.banner.querySelector<HTMLElement>('.update-banner-label')!
    this.versionEl = this.banner.querySelector<HTMLElement>('.update-banner-version')!
    this.summaryEl = this.banner.querySelector<HTMLElement>('.update-banner-summary')!
    const update = () => {
      // A refused link is reloaded at the address it arrived on: the lobby has since cleared the
      // bar's query, and a reload of the bare address would lose the world the player asked for
      // (#1036). That holds whatever the notice says by now: the version that can open the link is
      // often found only after the refusal, by a later check or by the room server.
      const href = newerLinkHref()
      if (href) {
        const target = this.pinned ? unpinnedHref(href) : href
        if (target !== location.href) { location.assign(target); return }
      }
      // Seated apart: go straight back to the room, not to the Updates page (#902). A pinned page
      // leaves its pin, or a reload changes nothing.
      if (this.apart && rejoin) rejoin()
      else if (this.pinned) leavePin()
      // Updates does not open over a refused world or an apart room: the player asked for a world, not for the news.
      else if (!this.version || this.refused || this.apart) reload()
      else reloadForUpdate(reload)
    }
    this.reloadEl = this.banner.querySelector<HTMLElement>('.update-reload')!
    this.reloadEl.addEventListener('click', update, { signal })
    this.banner.querySelector('.update-dismiss')!.addEventListener('click', () => this.dismiss(), { signal })
    this.chip.type = 'button'; this.chip.className = 'rail-update liquid-glass'; this.chip.hidden = true
    this.chip.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="m10 4 2.2 6.2L18 13l-5.8 2.3L10 22l-2.3-6.7L2 13l5.7-2.8Z M19 2l1 3 3 1-3 1-1 3-1-3-3-1 3-1Z"/></svg> <span class="rail-update-label">Reload to update</span> <span class="rail-update-version"></span>'
    this.chipVersionEl = this.chip.querySelector<HTMLElement>('.rail-update-version')!
    this.chipLabelEl = this.chip.querySelector<HTMLElement>('.rail-update-label')!
    this.chip.addEventListener('click', update, { signal })
    watchForUpdates(version => { void this.show(version) }, signal)
    // A rebuilt bundle is other news: it takes the notice over from a refused world.
    window.addEventListener('mira:new-build', () => { if (!this.version) { this.refused = null; void this.show('') } }, { signal })
    // The room server seated this build apart from the current release (#836, net/index.ts).
    // Say it now, not at the next ten minute check, and say what it costs: a dismissed notice
    // comes back for this, because the player may be waiting for a friend who cannot arrive.
    window.addEventListener('mira:off-release', event => {
      const current = (event as CustomEvent<{ current?: unknown }>).detail?.current
      if (typeof current !== 'string' || !current) return
      this.apart = true
      this.pinned = pinnedVersion()
      this.refused = null
      onApart(current, this.pinned)
      try { sessionStorage.removeItem(DISMISSED) } catch { /* Nothing was stored. */ }
      void this.show(current)
    }, { signal })
    // A link or saved world from a newer Mira was turned away at start or just now (#1036, core/newerLink.ts).
    // Say so at once. A dismissed notice comes back for this: the player asked for a world and
    // did not get it. Reload is offered only when it can help: a version newer than this one is
    // live and this page is not pinned to an old one. Otherwise Reload would load this same build
    // and the same refusal (a link from the beta opened on production, before that version is out).
    const newerWorld = () => {
      try { sessionStorage.removeItem(DISMISSED) } catch { /* Nothing was stored. */ }
      void liveVersion().then(found => {
        if (signal.aborted) return
        // This check can fail on a weak connection after another has already found the version.
        const live = found ?? this.version
        const running = runningVersion()
        const reload = !!live && !pinnedVersion() && (!running || isNewer(live, running))
        this.refused = { version: reload ? live! : '', reload }
        void this.show(this.refused.version)
      })
    }
    window.addEventListener(NEWER_WORLD_EVENT, newerWorld, { signal })
    if (newerWorldSeen()) newerWorld()
  }

  /**
   * Set while the notice is about a world from a newer version that was turned away: the version
   * it is shown with, and whether Reload can help. A later notice for anything else replaces it
   * (show), so an unrelated update never carries the refused world's sentence.
   */
  private refused: { version: string; reload: boolean } | null = null
  /** Why the world the player asked for did not open, in the place of the release's summary. */
  static readonly NEWER_WORLD = 'That world is from a newer version of Mira, so it was not opened.'
  /** The same, when no newer version is live to reload into. */
  static readonly NEWER_NOT_OUT = 'That world was made on a newer version of Mira that is not out here yet.'
  /** The same, on a page pinned to an old version with ?v=. */
  static readonly NEWER_PINNED = 'That world needs a newer version of Mira than this one.'

  /** True once the server has said this build plays apart from the current release. */
  private apart = false
  /** The version this page is pinned to with ?v=, once it has been seated apart (#902). */
  private pinned: string | null = null
  /** In a world, what being seated apart costs and what to do about it, as the notice and the side panel's row say it. */
  static readonly APART_PLAY = 'A new Mira is out. Reload to play with everyone on it.'
  /** The same on a page a reload would not update. */
  static readonly APART_PLAY_PINNED = 'This page is pinned to an older Mira. Open the new one to play with everyone on it.'
  /** The side panel's row once seated apart: the consequence, not only that an update exists. */
  static readonly APART_CHIP = 'Reload to play with everyone'
  static readonly APART_CHIP_PINNED = 'Open the new Mira to play with everyone'
  /** What playing on an older build costs, in the place of the release's summary. */
  static readonly APART = 'Players on the new version are in other rooms.'
  /** The same, for a page that a reload would not update: it names the release to open. */
  static apartPinned(current: string): string { return `Players on v${current} are in other rooms.` }

  /** Show the notice for `version`. Public so a check can drive it without a live site. */
  async show(version: string): Promise<void> {
    if (this.refused && this.refused.version !== version) this.refused = null
    const refused = this.refused
    this.version = version
    let dismissed: string | null = null
    try { dismissed = sessionStorage.getItem(DISMISSED) } catch { /* No storage: show it. */ }
    if (dismissed === version) return
    // On a phone the label is read but not shown: the line is the version and its controls.
    const versionText = version ? `v${version}` : ''
    const pinnedApart = !refused && this.apart && !!this.pinned
    this.labelEl.textContent = pinnedApart ? 'This page is pinned to ' : version ? 'Update available · ' : refused ? 'Newer world' : 'New build available'
    this.versionEl.textContent = pinnedApart ? `v${this.pinned}` : versionText
    this.chipVersionEl.textContent = versionText
    const chipLabel = (refused || !this.apart) ? 'Reload to update' : this.pinned ? UpdateNotice.APART_CHIP_PINNED : UpdateNotice.APART_CHIP
    if (this.chipLabelEl.textContent !== chipLabel) this.chipLabelEl.textContent = chipLabel
    this.summaryEl.textContent = refused
      ? refused.reload ? UpdateNotice.NEWER_WORLD : pinnedVersion() ? UpdateNotice.NEWER_PINNED : UpdateNotice.NEWER_NOT_OUT
      : this.apart ? apartText(version, this.pinned) : ''
    const action = pinnedApart ? `Open ${versionText}` : 'Reload'
    if (this.reloadEl.textContent !== action) this.reloadEl.textContent = action
    // `data-apart` asks the stylesheet to keep the sentence at every size on a line of its own.
    // A refused world needs that as much as playing apart does: on a phone "Newer world" beside
    // Reload, with the reason hidden, tells the player nothing (#1036).
    this.banner.setAttribute('data-apart', String(this.apart || !!refused))
    this.chip.setAttribute('data-apart', String(this.apart && !refused))
    // No Reload, here or on the chip in play, when it would only load this build again.
    const noReload = !!refused && !refused.reload
    this.reloadEl.hidden = noReload
    this.chip.hidden = noReload
    this.banner.hidden = false; this.place()
    if (!version) return
    // The summary is a bonus: the notes for the newest release may not be in the feed yet.
    const release = await loadFeedInfo(true).then(feed => feed.releases.find(r => r.version === version), () => undefined)
    if (!this.signal.aborted && release && this.version === version && !this.banner.hidden) {
      if (!this.apart && !this.refused) this.summaryEl.textContent = release.summary
      this.place()
    }
  }

  private dismiss(): void {
    this.banner.hidden = true; this.chip.hidden = true
    try { if (this.version) sessionStorage.setItem(DISMISSED, this.version) } catch { /* Hidden for this page only. */ }
  }
}

function apartText(current: string, pinned: string | null): string {
  return pinned ? UpdateNotice.apartPinned(current) : UpdateNotice.APART
}

/** This address without its ?v= pin: the release being served, in the same room. */
export function unpinnedHref(href: string): string {
  const url = new URL(href)
  url.searchParams.delete('v')
  return url.href
}
function leavePin(): void { location.assign(unpinnedHref(location.href)) }

/**
 * How a player seated apart gets back to the same room on the release being served (#902).
 * In a world the address bar holds the room (or the tab's saved session does, for a public
 * planet), and only a reload resumes the saved place (main.ts reads the session on a reload
 * alone): so the pin is taken off the bar and the page reloaded. In the lobby the bar has been
 * cleaned of its query (LobbyAddress.showLobby), so the room and planet come from `entry`, which
 * the shell builds from the room it is joined to, and the page is opened there.
 */
export function rejoinPlan(playing: boolean, href: string, entry: string): { href: string; reload: boolean } {
  const to = unpinnedHref(playing ? href : entry)
  return { href: to, reload: playing || to === href }
}
