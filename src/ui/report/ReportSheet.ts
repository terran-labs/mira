/**
 * Report a bug: a sheet over the pause screen (the owner, 25 November 2026, for the fans
 * arriving in Discord). The picture is the Screenshot button's own (Shell.captureShot), the
 * report is Copy diagnostics' own, cleaned (reportText.ts). Nothing leaves the page unless the
 * player presses a button, and then only by their own paste or GitHub's Submit.
 *
 * Two steps, because a share sheet uses up the tap that opened it and a browser then refuses
 * to open Discord in the same tap: Save picture first (the share sheet on a touch screen, a
 * download elsewhere), then Post in Discord, which copies the message and opens the invite.
 * On a desktop Post in Discord also saves the picture if it has not been saved yet.
 *
 * Appears by fading only. It is a modal dialog, so the pause screen behind it is inert and
 * nothing on it moves; Escape and the X close it and focus returns to the opener.
 */
import './report-sheet.css'
import { withDeadline } from '../../core/renderOptions'
import { appearModal, cancelModalDissolve, dissolveModalOut } from '../hudScan'
import { copyShotToClipboard, deliverShotFromGesture, downloadShot, hasNativeExternalOpen, openExternalUrl, saveShotNatively, shareShot, shotDeliveryMessage } from '../screenshot'
import { DISCORD_BUG_CHANNEL, DISCORD_INVITE } from './links'
import { VEHICLE_GLYPHS } from '../VehicleChoice'
import { discordMessage, displayVehicles, githubIssueUrl, sanitizeReport, type ReportSecrets } from './reportText'
import { reportSheetHtml } from './sheetHtml'

export interface ReportSources {
  /** The Screenshot button's picture of the paused view, encoded, or null if it failed. */
  capture(): Promise<Blob | null>
  /** Copy diagnostics' report, as it would be copied now. */
  report(): string | undefined
  /** What must not appear in the report: the room, names and chat. */
  secrets(): ReportSecrets
  /** The Screenshot button's file name for this world and moment. */
  fileName(): string
  /** A touch screen: share the picture rather than download it. */
  touch(): boolean
  /** Called once the sheet has closed. */
  closed(): void
}

/** "the Mira Discord", or its bug channel once the owner names one (links.ts). */
const where = DISCORD_BUG_CHANNEL ? `#${DISCORD_BUG_CHANNEL} in the Mira Discord` : 'the Mira Discord'

/** Each vehicle kind's display name, as the vehicle picker shows it ("Buggy", not "buggy-syn3h"). */
const VEHICLE_NAMES: Readonly<Record<string, string>> = Object.fromEntries(VEHICLE_GLYPHS.map(vehicle => [vehicle.id, vehicle.label]))

/** Chat lines and names on the page right now (src/ui/chat/ChatCard.ts), for sanitizeReport. */
export function chatOnPage(root: ParentNode = document): Pick<ReportSecrets, 'chat' | 'names'> {
  const chat: string[] = []
  const chatEls = root.querySelectorAll<HTMLElement>('.chat-text')
  for (let i = 0; i < chatEls.length; i++) {
    const t = chatEls[i].textContent
    if (t) chat.push(t)
  }
  const names: string[] = []
  const nameEls = root.querySelectorAll<HTMLElement>('.chat-name')
  for (let i = 0; i < nameEls.length; i++) {
    const n = nameEls[i].dataset.name
    if (n) names.push(n)
  }
  return { chat, names }
}

export class ReportSheet {
  readonly element = document.createElement('dialog')
  private readonly whatEl: HTMLInputElement
  private readonly textEl: HTMLElement
  private readonly statusEl: HTMLElement
  private readonly howEl: HTMLElement
  private readonly bodyEl: HTMLElement
  private readonly headingEl: HTMLElement
  private readonly thumbEl: HTMLImageElement
  private blob: Blob | null = null
  private thumbUrl = ''
  private fileOutcome: 'saved' | 'download-requested' | null = null
  private sharing: { file: File; copied: boolean } | null = null
  private saving = false
  private posting = false
  private report = ''
  private opener?: HTMLElement
  private opened = false
  private generation = 0

  constructor(parent: HTMLElement, private readonly sources: ReportSources, signal: AbortSignal) {
    const sheet = this.element
    sheet.className = 'report-sheet'
    sheet.setAttribute('aria-labelledby', 'report-title')
    sheet.innerHTML = reportSheetHtml()
    if (signal.aborted) {
      this.whatEl = sheet.querySelector<HTMLInputElement>('.report-what')!
      this.textEl = sheet.querySelector<HTMLElement>('.report-text')!
      this.statusEl = sheet.querySelector<HTMLElement>('.report-status')!
      this.howEl = sheet.querySelector<HTMLElement>('.report-how')!
      this.bodyEl = sheet.querySelector<HTMLElement>('.report-body')!
      this.headingEl = sheet.querySelector<HTMLElement>('h2')!
      this.thumbEl = sheet.querySelector<HTMLImageElement>('.report-thumb')!
      return
    }
    parent.append(sheet)
    this.whatEl = sheet.querySelector<HTMLInputElement>('.report-what')!
    this.textEl = sheet.querySelector<HTMLElement>('.report-text')!
    this.statusEl = sheet.querySelector<HTMLElement>('.report-status')!
    this.howEl = sheet.querySelector<HTMLElement>('.report-how')!
    this.bodyEl = sheet.querySelector<HTMLElement>('.report-body')!
    this.headingEl = sheet.querySelector<HTMLElement>('h2')!
    this.thumbEl = sheet.querySelector<HTMLImageElement>('.report-thumb')!
    const discordBtn = sheet.querySelector<HTMLButtonElement>('.report-discord')!
    sheet.querySelector('.report-close')!.addEventListener('click', () => this.close(), { signal })
    sheet.querySelector('.report-save')!.addEventListener('click', () => { void this.savePicture() }, { signal })
    discordBtn.addEventListener('click', () => { void this.post('Discord') }, { signal })
    sheet.querySelector('.report-github')!.addEventListener('click', () => { void this.post('GitHub') }, { signal })
    this.whatEl.addEventListener('input', () => this.render(), { signal })
    // Enter in the field is "done", not a submit: it leaves the text as it is and moves focus
    // to the primary action. Listen on window capture so this runs before Shell's capture gate.
    const onWhatEnter = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Enter') return
      event.preventDefault()
      discordBtn.focus()
    }
    this.whatEl.addEventListener('keydown', onWhatEnter, { signal })
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('keydown', event => {
        if (!this.isOpen || event.target !== this.whatEl) return
        onWhatEnter(event)
      }, { capture: true, signal })
    }
    // The dialog's own Escape (cancel) and any other close go through close().
    sheet.addEventListener('cancel', event => { event.preventDefault(); this.close() }, { signal })
    sheet.addEventListener('close', () => { if (!sheet.open) this.close() }, { signal })
    signal.addEventListener('abort', () => {
      this.generation++
      this.opened = false
      cancelModalDissolve(this.element, 'report-sheet')
      if (this.element.open) this.element.close()
      this.element.parentElement?.classList.remove('is-reporting')
      this.release()
      this.element.remove()
    }, { once: true })
  }

  get isOpen(): boolean { return this.element.open }
  private say(text: string): void { this.statusEl.textContent = text }

  /** Open over the pause screen, capturing the view as it is now. */
  async open(): Promise<void> {
    if (this.isOpen) return
    const generation = ++this.generation
    this.opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    this.opened = true
    this.release(); this.fileOutcome = null; this.posting = false; this.whatEl.value = ''; this.say('')
    this.report = displayVehicles(sanitizeReport(this.sources.report() ?? 'Diagnostics were not ready.', this.sources.secrets()), VEHICLE_NAMES)
    const touch = this.sources.touch()
    this.howEl.textContent = touch
      ? `Paste the picture into your GitHub issue, or use Save picture and attach it. Post in Discord copies the message and opens ${where}.`
      : 'Paste the picture into your GitHub issue or attach the downloaded PNG. For Discord, paste the message and attach the PNG.'
    this.element.classList.add('is-capturing')
    this.render()
    this.element.showModal()
    this.bodyEl.scrollTop = 0
    // Everything else on screen fades out while the sheet is open (report-sheet.css).
    this.element.parentElement?.classList.add('is-reporting')
    appearModal(this.element, { shell: this.element.closest?.<HTMLElement>('.mira-shell') ?? null, key: 'report-sheet' })
    this.headingEl.focus({ preventScroll: true })
    const capture = await withDeadline(this.sources.capture(), 10000)
    const blob = capture.ok ? capture.value : null
    if (generation !== this.generation || !this.isOpen) return
    this.element.classList.remove('is-capturing')
    if (!blob) { this.say('The view could not be captured. The message can still be posted.'); return }
    this.blob = blob
    this.thumbUrl = URL.createObjectURL(blob)
    this.thumbEl.src = this.thumbUrl
  }

  close(): void {
    if (!this.element.open && !this.opened) return
    this.opened = false
    this.generation++
    if (this.element.open) {
      dissolveModalOut(this.element, { shell: this.element.closest?.<HTMLElement>('.mira-shell') ?? null, key: 'report-sheet' })
      this.element.close()
    }
    this.element.parentElement?.classList.remove('is-reporting')
    this.release()
    const opener = this.opener; this.opener = undefined
    this.sources.closed()
    if (opener?.isConnected && !opener.closest('[hidden], [inert]')) opener.focus({ preventScroll: true })
  }

  private release(): void {
    if (this.thumbUrl) URL.revokeObjectURL(this.thumbUrl)
    this.thumbUrl = ''; this.blob = null
    this.sharing = null; this.saving = false
    this.thumbEl.removeAttribute('src')
  }

  private input() { return { sentence: this.whatEl.value, report: this.report, host: location.hostname } }
  private render(): void { this.textEl.textContent = discordMessage(this.input()) }

  /** Use the same save and image clipboard paths as the ordinary Screenshot button. */
  private async savePicture(): Promise<void> {
    if (!this.blob) { this.say('There is no picture to save.'); return }
    if (this.saving || this.posting) return
    this.saving = true
    const generation = this.generation
    const ready = this.sharing
    this.sharing = null
    try {
      const result = ready
        ? { outcome: await shareShot(ready.file), ...ready }
        : await deliverShotFromGesture(Promise.resolve(this.blob), this.sources.fileName(), this.sources.touch())
      if (!result || generation !== this.generation || !this.isOpen) return
      if (result.outcome === 'saved' || result.outcome === 'download-requested') this.fileOutcome = result.outcome
      if (result.outcome === 'blocked' && result.file) this.sharing = { file: result.file, copied: result.copied }
      this.say(shotDeliveryMessage(result.outcome, result.copied))
    } finally {
      if (generation === this.generation) this.saving = false
    }
  }

  private async copyMessage(): Promise<boolean> {
    try { await navigator.clipboard.writeText(this.textEl.textContent ?? ''); return true }
    catch { return false }
  }

  private async post(destination: 'GitHub' | 'Discord'): Promise<void> {
    if (!this.isOpen || this.posting || this.saving) return
    if (this.element.classList.contains('is-capturing')) { this.say('Capturing the picture. Tap again when it is ready.'); return }
    this.posting = true
    const generation = this.generation
    const current = () => this.isOpen && generation === this.generation
    const github = destination === 'GitHub'
    const native = hasNativeExternalOpen()
    const url = github ? githubIssueUrl(this.input()) : DISCORD_INVITE
    const blob = this.blob
    try {
      // Start the clipboard request in the original gesture, before opening a new window.
      const copy = github ? (blob ? copyShotToClipboard(blob) : Promise.resolve(false)) : this.copyMessage()
      let copied = false
      const clipboard = copy.then(ok => { copied = ok })
      let saving: Promise<void> | undefined
      if (blob && !this.fileOutcome) {
        const name = this.sources.fileName()
        if (native) {
          saving = saveShotNatively(blob, name).then(ok => { if (ok && current()) this.fileOutcome = 'saved' })
        } else if (!this.sources.touch()) {
          downloadShot(blob, name)
          this.fileOutcome = 'download-requested'
        }
      }
      // Android may background the WebView when it launches the browser. Elsewhere open
      // the tab before the first await so Safari and popup blockers retain the gesture.
      const attachments = withDeadline(Promise.all([clipboard, saving]), 600)
      if (native) await attachments
      if (!current()) return
      const opened = await openExternalUrl(url)
      await attachments
      if (!current()) return
      if (github) {
        if (!blob) this.say('Check the issue, then Submit.')
        else if (copied) this.say('Picture copied. Paste it into the issue, then Submit.')
        else if (this.fileOutcome === 'saved') this.say('Attach or drag the saved picture into the issue, then Submit.')
        else if (this.fileOutcome === 'download-requested') this.say('Attach the picture from Downloads when it finishes, then Submit.')
        else this.say('Save the picture, then attach it to the issue.')
      } else if (copied) {
        this.say(`Message copied. Paste it in ${where}${blob ? ' and attach the picture' : ''}.`)
      } else {
        this.textEl.focus()
        const range = document.createRange(); range.selectNodeContents(this.textEl)
        getSelection()?.removeAllRanges(); getSelection()?.addRange(range)
        this.say('Copy the message above, then paste it in Discord.')
      }
      if (!opened) {
        const link = document.createElement('a')
        link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'
        link.textContent = 'Open ' + destination
        this.statusEl.textContent += ' '
        this.statusEl.append(link)
      }
    } finally {
      if (current()) this.posting = false
    }
  }
}
