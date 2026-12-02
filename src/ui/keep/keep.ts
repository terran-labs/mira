/**
 * Keep Mira: the lobby sheet combining PWA installation / pinning guidance with the newsletter
 * signup and community links. All artwork and QR codes are procedurally rendered in HTML/SVG
 * with zero image requests.
 */
import { ACCORDION_ARROW } from '../accordionArrow'
import { DISCORD_ICON, DISCORD_INVITE } from '../communityLinks'
import { DISPATCH_ICON } from '../data/credits'
import { NEWSLETTER_URL } from '../newsletter'
import { qrSvg } from '../QrCode'
import {
  canonicalAppUrl,
  defaultGuideTab,
  pwaInstall,
  type PwaGuideTab,
  type PwaInstallController,
  type PwaPlatform,
} from '../pwa/install'
import './keep.css'

export const KEEP_WIDTH = 720

export interface KeepView {
  refresh(): void
  dispose(): void
}

interface StepItem {
  icon: string
  html: string
}

const IOS_SHARE_CUE = '<svg class="keep-cue" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M10 3v9"/><path d="M6.5 6.5L10 3l3.5 3.5"/><path d="M4.5 10.5v5.5a1.5 1.5 0 0 0 1.5 1.5h8a1.5 1.5 0 0 0 1.5-1.5v-5.5"/></svg>'
const ADD_SQUARE_CUE = '<svg class="keep-cue" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><rect x="3.5" y="3.5" width="13" height="13" rx="3"/><path d="M10 6.5v7"/><path d="M6.5 10h7"/></svg>'
const DOTS_MENU_CUE = '<svg class="keep-cue keep-cue-dots" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><circle cx="10" cy="4.5" r="1.4"/><circle cx="10" cy="10" r="1.4"/><circle cx="10" cy="15.5" r="1.4"/></svg>'
const INSTALL_CUE = '<svg class="keep-cue" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><rect x="3" y="4" width="14" height="10" rx="2"/><path d="M7.5 16.5h5"/><path d="M10 6.5v5"/><path d="M7.8 9.5L10 11.7l2.2-2.2"/></svg>'
const DOCK_CUE = '<svg class="keep-cue" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><rect x="3" y="3.5" width="14" height="13" rx="2.5"/><path d="M5.5 13.5h9"/></svg>'
const CHECK_ICON = '<svg class="keep-badge-icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><circle cx="10" cy="10" r="7.5"/><path d="M6.8 10.2l2.1 2.2 4.4-4.6"/></svg>'
const COPY_ICON = '<svg class="keep-inline-icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><rect x="7" y="7" width="9.5" height="9.5" rx="2"/><path d="M13 7V5.2A1.7 1.7 0 0 0 11.3 3.5H5.2A1.7 1.7 0 0 0 3.5 5.2v6.1A1.7 1.7 0 0 0 5.2 13H7"/></svg>'

const TABS: readonly { id: PwaGuideTab; label: string }[] = [
  { id: 'ios', label: 'iPhone & iPad' },
  { id: 'android', label: 'Android' },
  { id: 'macos', label: 'Mac Safari' },
  { id: 'desktop', label: 'Desktop' },
]

function guideContent(tab: PwaGuideTab, platform: PwaPlatform): { steps: StepItem[]; note: string } {
  switch (tab) {
    case 'ios':
      return {
        steps: [
          { icon: IOS_SHARE_CUE, html: 'Tap <strong>Share</strong> in the browser toolbar.' },
          { icon: ADD_SQUARE_CUE, html: 'Scroll down and tap <strong>Add to Home Screen</strong>.' },
          { icon: CHECK_ICON, html: 'Tap <strong>Add</strong> to launch Mira full screen from your Home Screen.' },
        ],
        note: platform === 'ios-other'
          ? 'In Chrome or Edge on iOS, Share sits in the address bar. Inside an in-app browser like Discord or Messages, choose Open in Safari first.'
          : 'Works in Safari on iPhone and iPad, keeping a dedicated full-screen window with no browser bars.',
      }
    case 'android':
      return {
        steps: [
          { icon: DOTS_MENU_CUE, html: 'Tap the browser <strong>Menu</strong> button.' },
          { icon: INSTALL_CUE, html: 'Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.' },
          { icon: CHECK_ICON, html: 'Confirm <strong>Install</strong> to pin Mira beside your apps.' },
        ],
        note: platform === 'android-firefox'
          ? 'In Firefox for Android, open the three-dot menu and choose Install.'
          : 'When supported, the one-tap Install Mira button above opens this prompt directly.',
      }
    case 'macos':
      return {
        steps: [
          { icon: DOCK_CUE, html: 'In Safari, open <strong>File</strong> in the menu bar and choose <strong>Add to Dock</strong> (or use the toolbar <strong>Share</strong> button).' },
          { icon: CHECK_ICON, html: 'Click <strong>Add</strong> to launch Mira in its own macOS Dock window.' },
        ],
        note: 'Requires Safari on macOS Sonoma or newer.',
      }
    case 'desktop':
      return {
        steps: [
          { icon: INSTALL_CUE, html: 'Click the <strong>Install</strong> icon at the right edge of the address bar.' },
          { icon: DOTS_MENU_CUE, html: 'Or open the browser menu and select <strong>Cast, save, and share</strong> then <strong>Install page as app</strong> (Edge: <strong>Apps</strong> then <strong>Install this site as an app</strong>).' },
          { icon: CHECK_ICON, html: 'Click <strong>Install</strong> to pin Mira to your Dock, taskbar, or Start menu.' },
        ],
        note: platform === 'desktop-firefox'
          ? 'Firefox on desktop does not offer one-click app pinning yet. Bookmark mira.cc with Ctrl/Cmd + D, or open this page in Safari, Chrome, or Edge to pin it.'
          : 'Works in Chrome, Edge, Arc, and Brave on macOS, Windows, Linux, and ChromeOS.',
      }
  }
}

function copyFallback(text: string): boolean {
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.cssText = 'position:fixed;opacity:0;pointer-events:none'
    document.body.append(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

export function mountKeep(body: HTMLElement, controller: PwaInstallController = pwaInstall): KeepView {
  body.classList.add('keep-body')

  const lede = document.createElement('p')
  lede.className = 'keep-lede'
  lede.textContent = 'Keep Mira close. Pin it to your home screen or desktop for one-tap launch, and join the newsletter for new worlds and releases.'

  const pinCard = document.createElement('section')
  pinCard.className = 'keep-card keep-pin-card'
  pinCard.setAttribute('aria-labelledby', 'keep-pin-heading')

  const newsletterCard = document.createElement('section')
  newsletterCard.className = 'keep-card keep-newsletter-card'
  newsletterCard.setAttribute('aria-labelledby', 'keep-news-heading')
  newsletterCard.innerHTML = `
    <h3 id="keep-news-heading">Newsletter</h3>
    <p>Occasional dispatches from Terran Labs when new worlds, vehicles, and major updates land. Unsubscribe anytime.</p>
    <nav class="keep-actions" aria-label="Newsletter and community">
      <a class="keep-pill-btn keep-pill-newsletter" href="${NEWSLETTER_URL}" target="_blank" rel="noopener noreferrer">${DISPATCH_ICON}<span>Join the newsletter</span></a>
      <a class="keep-pill-btn keep-pill-discord" href="${DISCORD_INVITE}" target="_blank" rel="noopener noreferrer">${DISCORD_ICON}<span>Join Discord</span></a>
    </nav>
  `

  body.replaceChildren(lede, pinCard, newsletterCard)

  const abort = new AbortController()
  let activeTab: PwaGuideTab | null = null
  let statusText = ''
  let copyTimer = 0
  let qrOpened = false

  const buildPinCard = () => {
    const snap = controller.snapshot()
    const detected = defaultGuideTab(snap.platform)
    if (!activeTab) activeTab = detected
    const installed = snap.standalone || snap.justInstalled
    const appUrl = canonicalAppUrl()
    const { steps, note } = guideContent(activeTab, snap.platform)

    const guideInner = document.createElement('div')
    guideInner.className = 'keep-guide-inner'

    if (!installed && snap.canPrompt) {
      const promptWrap = document.createElement('div')
      promptWrap.className = 'keep-prompt-wrap'
      const installBtn = document.createElement('button')
      installBtn.type = 'button'
      installBtn.className = 'keep-action-btn keep-install-btn'
      installBtn.innerHTML = `${INSTALL_CUE}<span>Install Mira</span>`
      const statusEl = document.createElement('p')
      statusEl.className = 'keep-status'
      statusEl.setAttribute('role', 'status')
      statusEl.setAttribute('aria-live', 'polite')
      statusEl.textContent = statusText
      installBtn.addEventListener('click', async () => {
        installBtn.disabled = true
        statusText = 'Opening install prompt...'
        statusEl.textContent = statusText
        const outcome = await controller.prompt()
        installBtn.disabled = false
        statusText = outcome === 'accepted' ? 'Pinned on this device.' : ''
        buildPinCard()
      }, { signal: abort.signal })
      const orLabel = document.createElement('p')
      orLabel.className = 'keep-or'
      orLabel.textContent = 'Or pin manually:'
      promptWrap.append(installBtn)
      if (statusText) promptWrap.append(statusEl)
      promptWrap.append(orLabel)
      guideInner.append(promptWrap)
    }

    const tabs = document.createElement('div')
    tabs.className = 'keep-tabs'
    tabs.setAttribute('role', 'group')
    tabs.setAttribute('aria-label', 'Choose device')
    for (const tab of TABS) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'keep-tab'
      btn.dataset.tab = tab.id
      btn.setAttribute('aria-pressed', String(tab.id === activeTab))
      if (tab.id === detected) btn.dataset.detected = 'true'
      btn.textContent = tab.label
      btn.addEventListener('click', () => {
        activeTab = tab.id
        buildPinCard()
      }, { signal: abort.signal })
      tabs.append(btn)
    }

    const list = document.createElement('ol')
    list.className = 'keep-steps'
    steps.forEach((step, idx) => {
      const li = document.createElement('li')
      li.innerHTML = `<span class="keep-step-num" aria-hidden="true">${idx + 1}</span><span class="keep-step-icon" aria-hidden="true">${step.icon}</span><span class="keep-step-text">${step.html}</span>`
      list.append(li)
    })

    const noteEl = document.createElement('p')
    noteEl.className = 'keep-platform-note'
    noteEl.textContent = note

    const cross = document.createElement('div')
    cross.className = 'keep-cross-device'

    const copyBtn = document.createElement('button')
    copyBtn.type = 'button'
    copyBtn.className = 'keep-copy-btn'
    copyBtn.innerHTML = `${COPY_ICON}<span>Copy link</span>`
    copyBtn.addEventListener('click', async () => {
      let ok = false
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(appUrl)
          ok = true
        }
      } catch {
        ok = false
      }
      if (!ok) ok = copyFallback(appUrl)
      const word = copyBtn.querySelector('span')!
      word.textContent = ok ? 'Copied' : 'Copy unavailable'
      clearTimeout(copyTimer)
      copyTimer = window.setTimeout(() => { word.textContent = 'Copy link' }, 2000)
    }, { signal: abort.signal })

    const qrFold = document.createElement('details')
    qrFold.className = 'keep-qr-fold'
    if (qrOpened) qrFold.open = true
    const qrSummary = document.createElement('summary')
    qrSummary.innerHTML = `<span>QR code for phone</span>${ACCORDION_ARROW}`
    const qrWrap = document.createElement('div')
    qrWrap.className = 'keep-qr-wrap'
    const ensureQr = () => {
      if (qrWrap.childElementCount > 0) return
      const svg = qrSvg(appUrl)
      svg.setAttribute('aria-label', 'Scan to open Mira on your phone')
      const cap = document.createElement('span')
      cap.className = 'keep-qr-caption'
      cap.textContent = appUrl
      qrWrap.append(svg, cap)
    }
    if (qrOpened) ensureQr()
    qrFold.addEventListener('toggle', () => {
      qrOpened = qrFold.open
      if (qrFold.open) ensureQr()
    }, { signal: abort.signal })
    qrFold.append(qrSummary, qrWrap)

    cross.append(copyBtn, qrFold)
    guideInner.append(tabs, list, noteEl, cross)

    pinCard.replaceChildren()
    const heading = document.createElement('h3')
    heading.id = 'keep-pin-heading'
    heading.textContent = 'Pin Mira to your device'
    pinCard.append(heading)

    if (installed) {
      const badge = document.createElement('p')
      badge.className = 'keep-installed-badge'
      badge.innerHTML = `${CHECK_ICON}<span>Pinned on this device</span>`
      const installedCopy = document.createElement('p')
      installedCopy.className = 'keep-installed-note'
      installedCopy.textContent = 'Mira is running as an installed app window with one-tap access from your dock or home screen.'
      const otherFold = document.createElement('details')
      otherFold.className = 'keep-other-devices'
      const summary = document.createElement('summary')
      summary.innerHTML = `<span>Pin on another device</span>${ACCORDION_ARROW}`
      otherFold.append(summary, guideInner)
      pinCard.append(badge, installedCopy, otherFold)
    } else {
      pinCard.append(guideInner)
    }
  }

  buildPinCard()
  const unsub = controller.subscribe(() => buildPinCard())

  return {
    refresh: () => buildPinCard(),
    dispose: () => {
      clearTimeout(copyTimer)
      unsub()
      abort.abort()
    },
  }
}
