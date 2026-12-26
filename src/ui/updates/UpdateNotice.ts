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
  private readonly reloadEl: HTMLElement
  /** The newer version, '' for a dev rebuild with no version, null before anything is found. */
  version: string | null = null
  /** `place` positions the banner; it runs whenever the banner appears. */
  constructor(private readonly signal: AbortSignal, private readonly place: () => void = () => {}, reload = () => location.reload()) {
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
      if (href && href !== location.href) location.assign(href)
      // Updates does not open over a refused world: the player asked for a world, not for the news.
      else if (!this.version || this.refused) reload()
      else reloadForUpdate(reload)
    }
    this.reloadEl = this.banner.querySelector<HTMLElement>('.update-reload')!
    this.reloadEl.addEventListener('click', update, { signal })
    this.banner.querySelector('.update-dismiss')!.addEventListener('click', () => this.dismiss(), { signal })
    this.chip.type = 'button'; this.chip.className = 'rail-update liquid-glass'; this.chip.hidden = true
    this.chip.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="m10 4 2.2 6.2L18 13l-5.8 2.3L10 22l-2.3-6.7L2 13l5.7-2.8Z M19 2l1 3 3 1-3 1-1 3-1-3-3-1 3-1Z"/></svg> <span>Reload to update</span> <span class="rail-update-version"></span>'
    this.chipVersionEl = this.chip.querySelector<HTMLElement>('.rail-update-version')!
    this.chip.addEventListener('click', update, { signal })
    watchForUpdates(version => { void this.show(version) }, signal)
    // A rebuilt bundle is other news: it takes the notice over from a refused world.
    window.addEventListener('mira:new-build', () => { if (!this.version) { this.refused = null; void this.show('') } }, { signal })
    // The room server seated this build apart from the current release (#836, net/index.ts).
    // Say it now, not at the next ten minute check, and say what it costs: a dismissed notice
    // comes back for this, because the player may be waiting for a friend who cannot arrive.
    window.addEventListener('mira:off-release', event => {
      const current = (event as CustomEvent<{ current?: unknown }>).detail?.current
      if (typeof current !== 'string' || !current || pinnedVersion()) return
      this.apart = true
      this.refused = null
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
  /** What playing on an older build costs, in the place of the release's summary. */
  static readonly APART = 'Players on the new version are in other rooms.'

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
    this.labelEl.textContent = version ? 'Update available · ' : refused ? 'Newer world' : 'New build available'
    this.versionEl.textContent = versionText
    this.chipVersionEl.textContent = versionText
    this.summaryEl.textContent = refused
      ? refused.reload ? UpdateNotice.NEWER_WORLD : pinnedVersion() ? UpdateNotice.NEWER_PINNED : UpdateNotice.NEWER_NOT_OUT
      : this.apart ? UpdateNotice.APART : ''
    // `data-apart` asks the stylesheet to keep the sentence at every size on a line of its own.
    // A refused world needs that as much as playing apart does: on a phone "Newer world" beside
    // Reload, with the reason hidden, tells the player nothing (#1036).
    this.banner.setAttribute('data-apart', String(this.apart || !!refused))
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
