import { policyLinks } from '../data/credits'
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
import { miraAppIconSvg } from './mobileNudge'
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
const SHARE_ICON = '<svg class="keep-inline-icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><circle cx="14.5" cy="4.5" r="2"/><circle cx="5.5" cy="10" r="2"/><circle cx="14.5" cy="15.5" r="2"/><path d="M7.3 9l5.4-3.4"/><path d="M7.3 11l5.4 3.4"/></svg>'
const DOWN_ARROW_CUE = '<svg class="keep-cue" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M10 3.5v12"/><path d="M6 11.5L10 15.5l4-4"/></svg>'

const TABS: readonly { id: PwaGuideTab; label: string }[] = [
  { id: 'ios', label: 'iPhone & iPad' },
  { id: 'android', label: 'Android' },
  { id: 'macos', label: 'Mac Safari' },
  { id: 'desktop', label: 'Desktop' },
]

const IOS_STEPS: readonly StepItem[] = [
  { icon: IOS_SHARE_CUE, html: 'Tap <strong>Share</strong> in the browser toolbar.' },
  { icon: ADD_SQUARE_CUE, html: 'Scroll down and tap <strong>Add to Home Screen</strong>.' },
  { icon: CHECK_ICON, html: 'Tap <strong>Add</strong> to launch Mira full screen from your Home Screen.' },
]
const ANDROID_STEPS: readonly StepItem[] = [
  { icon: DOTS_MENU_CUE, html: 'Tap the browser <strong>Menu</strong> button.' },
  { icon: INSTALL_CUE, html: 'Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.' },
  { icon: CHECK_ICON, html: 'Confirm <strong>Install</strong> to pin Mira beside your apps.' },
]
const MACOS_STEPS: readonly StepItem[] = [
  { icon: DOCK_CUE, html: 'In Safari, open <strong>File</strong> in the menu bar and choose <strong>Add to Dock</strong> (or use the toolbar <strong>Share</strong> button).' },
  { icon: CHECK_ICON, html: 'Click <strong>Add</strong> to launch Mira in its own macOS Dock window.' },
]
const DESKTOP_STEPS: readonly StepItem[] = [
  { icon: INSTALL_CUE, html: 'Click the <strong>Install</strong> icon at the right edge of the address bar.' },
  { icon: DOTS_MENU_CUE, html: 'Or open the browser menu and select <strong>Cast, save, and share</strong> then <strong>Install page as app</strong> (Edge: <strong>Apps</strong> then <strong>Install this site as an app</strong>).' },
  { icon: CHECK_ICON, html: 'Click <strong>Install</strong> to pin Mira to your Dock, taskbar, or Start menu.' },
]

function guideContent(tab: PwaGuideTab, platform: PwaPlatform): { steps: readonly StepItem[]; note: string } {
  switch (tab) {
    case 'ios':
      return {
        steps: IOS_STEPS,
        note: platform === 'ios-other'
          ? 'In Chrome or Edge on iOS, Share sits in the address bar. Inside an in-app browser like Discord or Messages, choose Open in Safari first.'
          : 'Works in Safari on iPhone and iPad, keeping a dedicated full-screen window with no browser bars.',
      }
    case 'android':
      return {
        steps: ANDROID_STEPS,
        note: platform === 'android-firefox'
          ? 'In Firefox for Android, open the three-dot menu and choose Install.'
          : 'When supported, the one-tap Add Mira to Home Screen button above opens this prompt directly.',
      }
    case 'macos':
      return {
        steps: MACOS_STEPS,
        note: 'Requires Safari on macOS Sonoma or newer.',
      }
    case 'desktop':
      return {
        steps: DESKTOP_STEPS,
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

async function copyUrl(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall through to execCommand fallback when Clipboard API is unavailable or denied.
  }
  return copyFallback(text)
}

/*
 * The preview stage: a tilted frosted-glass handset with Mira in the spotlight above a lowered
 * cosmic horizon (#206), drawn as one inline SVG with zero image requests and zero motion.
 */

/** App glyphs drawn in a 24 unit box, stroked by the tile that holds them. */
const GLYPHS = {
  chat: '<path d="M5 6h14a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 19 16h-7l-4 3.2V16H5a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 5 6z"/>',
  music: '<path d="M9.5 17V6.5l8-1.8V15"/><circle cx="7.5" cy="17" r="2"/><circle cx="15.5" cy="15" r="2"/>',
  compass: '<circle cx="12" cy="12" r="8"/><path d="M15.2 8.8l-1.9 4.5-4.5 1.9 1.9-4.5z"/>',
  sun: '<circle cx="12" cy="12" r="3.6"/><path d="M12 3.8v2M12 18.2v2M3.8 12h2M18.2 12h2M6.2 6.2l1.4 1.4M16.4 16.4l1.4 1.4M6.2 17.8l1.4-1.4M16.4 7.6l1.4-1.4"/>',
  mail: '<rect x="3.8" y="6.5" width="16.4" height="11" rx="2"/><path d="M4.5 8l7.5 5.5L19.5 8"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/>',
  photo: '<rect x="4" y="5.5" width="16" height="13" rx="2.5"/><path d="M4.5 16l4.5-4.5 3.5 3.5 2.5-2.5 4.5 4"/><circle cx="15.5" cy="9.5" r="1.3"/>',
  pin: '<path d="M12 20.5s6-5.6 6-10.2a6 6 0 0 0-12 0c0 4.6 6 10.2 6 10.2z"/><circle cx="12" cy="10.2" r="2.2"/>',
} as const
type Glyph = keyof typeof GLYPHS

// Muted tile colours, so the neighbours read as apps without competing with Mira.
const BLUE = '#3f5f9a', PLUM = '#6a4c93', TEAL = '#2f7f7a', ROSE = '#9a4f62'
const AMBER = '#a8743a', GREEN = '#3f8a5a', SLATE = '#4a5568', INDIGO = '#4b4fa8'

/** One app tile: a rounded square, a top sheen and its glyph with a soft cast shadow. */
function appTile(x: number, y: number, size: number, glyph: Glyph, colour: string): string {
  const rx = +(size * 0.25).toFixed(2)
  const inset = +(size * 0.19).toFixed(2)
  const scale = +((size * 0.62) / 24).toFixed(4)
  return `<g transform="translate(${x} ${y})">`
    + `<rect x="2.5" y="3.5" width="${size}" height="${size}" rx="${rx}" fill="#000" fill-opacity=".38"/>`
    + `<rect width="${size}" height="${size}" rx="${rx}" fill="${colour}"/>`
    + `<rect width="${size}" height="${size}" rx="${rx}" fill="url(#kp3-sheen)"/>`
    + `<rect x=".5" y=".5" width="${size - 1}" height="${size - 1}" rx="${rx - 0.5}" fill="none" stroke="#fff" stroke-opacity=".2"/>`
    + `<g transform="translate(${inset} ${inset}) scale(${scale})" fill="none" stroke="#fff" stroke-opacity=".9" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${GLYPHS[glyph]}</g>`
    + '</g>'
}

/** Mira's icon with its warm halo and label beneath. */
function miraSpot(x: number, y: number, size: number, label: number): string {
  const cx = x + size / 2, cy = y + size / 2
  return `<circle cx="${cx}" cy="${cy}" r="${+(size * 1.05).toFixed(1)}" fill="url(#kp3-glow)"/>`
    + `<rect x="${x + 1}" y="${y + 3}" width="${size - 2}" height="${size - 2}" rx="${+(size * 0.23).toFixed(1)}" fill="#000" fill-opacity=".45"/>`
    + `<g transform="translate(${x} ${y})">${miraAppIconSvg(size, 'keep-stage')}</g>`
    + `<text class="keep-phone-label" x="${cx}" y="${+(y + size + label * 1.45).toFixed(1)}" text-anchor="middle" font-size="${label}">Mira</text>`
}

/** Signal bars, their left edge at `x` and their foot at `y`. */
function signalBars(x: number, y: number, k = 1): string {
  let out = ''
  for (let i = 0; i < 4; i++) {
    const h = (3 + i * 2) * k
    out += `<rect x="${+(x + i * 3.6 * k).toFixed(2)}" y="${+(y - h).toFixed(2)}" width="${+(2.5 * k).toFixed(2)}" height="${+h.toFixed(2)}" rx="${+(0.7 * k).toFixed(2)}" fill="#fff" fill-opacity="${i < 3 ? '.92' : '.4'}"/>`
  }
  return out
}

/** A battery, its right edge at `x` and its foot at `y`. */
function battery(x: number, y: number, k = 1): string {
  const w = 20 * k, h = 9.5 * k
  return `<rect x="${+(x - w - 2 * k).toFixed(2)}" y="${+(y - h).toFixed(2)}" width="${+w.toFixed(2)}" height="${+h.toFixed(2)}" rx="${+(2.8 * k).toFixed(2)}" fill="none" stroke="#fff" stroke-opacity=".6" stroke-width="${+(1 * k).toFixed(2)}"/>`
    + `<rect x="${+(x - w - 0.2 * k).toFixed(2)}" y="${+(y - h + 1.8 * k).toFixed(2)}" width="${+(13.5 * k).toFixed(2)}" height="${+(h - 3.6 * k).toFixed(2)}" rx="${+(1.3 * k).toFixed(2)}" fill="#fff" fill-opacity=".92"/>`
    + `<rect x="${+(x - 1.2 * k).toFixed(2)}" y="${+(y - h + 3 * k).toFixed(2)}" width="${+(1.4 * k).toFixed(2)}" height="${+(h - 6 * k).toFixed(2)}" rx="${+(0.7 * k).toFixed(2)}" fill="#fff" fill-opacity=".6"/>`
}

/** The status line: 9:41 at the left, signal and battery at the right. */
function statusLine(left: number, right: number, y: number, k = 1): string {
  return `<text class="keep-phone-time" x="${left}" y="${y}" font-size="${+(11.5 * k).toFixed(1)}">9:41</text>`
    + signalBars(right - 42 * k, y - 0.4 * k, k)
    + battery(right, y - 0.2 * k, k)
}

/** A seeded scatter of stars, so the handset sky is the same on every visit. */
export function starField(seed: number, count: number, x: number, y: number, w: number, h: number): string {
  let s = seed >>> 0
  const rnd = () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  let out = ''
  for (let i = 0; i < count; i++) {
    out += `<circle cx="${(x + rnd() * w).toFixed(1)}" cy="${(y + rnd() * h).toFixed(1)}" r="${(0.3 + rnd() * 0.7).toFixed(2)}" fill="#fff" opacity="${(0.25 + rnd() * 0.6).toFixed(2)}"/>`
  }
  return out
}

/** Tilted frosted-glass handset with Mira centered and the horizon tucked below the third icon row. */
function tiltedGlassArt(): string {
  const defs = '<radialGradient id="kp3-glow"><stop offset="0" stop-color="#f8cfae" stop-opacity=".62"/><stop offset=".45" stop-color="#f3bfa8" stop-opacity=".2"/><stop offset="1" stop-color="#f3bfa8" stop-opacity="0"/></radialGradient>'
    + '<linearGradient id="kp3-sheen" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".26"/><stop offset=".6" stop-color="#fff" stop-opacity="0"/></linearGradient>'
    + '<linearGradient id="kp3-glass" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".8"/><stop offset=".45" stop-color="#fff" stop-opacity=".16"/><stop offset="1" stop-color="#fff" stop-opacity=".5"/></linearGradient>'
    + '<linearGradient id="kp3-wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0d1a2c"/><stop offset=".6" stop-color="#0a1322"/><stop offset="1" stop-color="#060a14"/></linearGradient>'
    + '<radialGradient id="kp3-air" gradientUnits="userSpaceOnUse" cx="75" cy="456" r="264"><stop offset=".93" stop-color="#7fbfff" stop-opacity="0"/><stop offset=".945" stop-color="#9fd0ff" stop-opacity=".55"/><stop offset="1" stop-color="#7fbfff" stop-opacity="0"/></radialGradient>'
    + '<radialGradient id="kp3-floor"><stop offset="0" stop-color="#f3bfa8" stop-opacity=".4"/><stop offset="1" stop-color="#f3bfa8" stop-opacity="0"/></radialGradient>'
    + '<linearGradient id="kp3-fadeg" gradientUnits="userSpaceOnUse" x1="0" y1="218" x2="0" y2="256"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>'
    + '<mask id="kp3-fade" maskUnits="userSpaceOnUse" x="0" y="0" width="300" height="256"><rect width="300" height="256" fill="url(#kp3-fadeg)"/></mask>'
    + '<clipPath id="kp3-screen"><rect x="5" y="5" width="140" height="290" rx="22"/></clipPath>'
  const phone = '<rect width="150" height="300" rx="26" fill="#fff" fill-opacity=".1" stroke="url(#kp3-glass)" stroke-width="1.6"/>'
    + '<rect x="5" y="5" width="140" height="290" rx="22" fill="url(#kp3-wall)" fill-opacity=".9"/>'
    + '<g clip-path="url(#kp3-screen)">'
    + starField(37, 34, 5, 5, 140, 200)
    + '<circle cx="75" cy="456" r="264" fill="url(#kp3-air)"/><circle cx="75" cy="456" r="250" fill="#0b1626"/>'
    + '<ellipse cx="104" cy="207" rx="22" ry="1.6" fill="#dff0ff" fill-opacity=".8"/>'
    + '<path d="M5 5h62L22 295H5z" fill="#fff" fill-opacity=".045"/>'
    + '</g>'
    + '<rect x="58" y="11" width="34" height="9" rx="4.5" fill="#000"/>'
    + statusLine(17, 134, 21, 0.72)
    + appTile(15, 42, 30, 'sun', AMBER) + appTile(60, 42, 30, 'clock', SLATE) + appTile(105, 42, 30, 'photo', TEAL)
    + appTile(15, 96, 30, 'chat', GREEN) + appTile(105, 96, 30, 'compass', BLUE)
    + miraSpot(52, 86, 46, 8.5)
    + appTile(15, 154, 30, 'mail', INDIGO) + appTile(60, 154, 30, 'music', ROSE) + appTile(105, 154, 30, 'pin', PLUM)
  const body = '<ellipse cx="150" cy="250" rx="140" ry="12" fill="url(#kp3-floor)"/>'
    + `<g mask="url(#kp3-fade)"><g transform="translate(86 14) rotate(9 75 150)">${phone}</g></g>`
  return `<svg class="keep-phone-art" viewBox="0 0 300 256" role="img" aria-label="Mira on a phone home screen" focusable="false"><defs>${defs}</defs>${body}</svg>`
}

let cachedPreviewStageHtml: string | null = null

function buildPreviewStage(): HTMLElement {
  if (!cachedPreviewStageHtml) {
    cachedPreviewStageHtml = `${tiltedGlassArt()}<ul class="keep-benefits" aria-label="Home screen benefits"><li>Full screen</li><li>1-tap launch</li><li>Instant updates</li></ul>`
  }
  const stage = document.createElement('div')
  stage.className = 'keep-preview-stage'
  stage.innerHTML = cachedPreviewStageHtml
  return stage
}

export function mountKeep(body: HTMLElement, controller: PwaInstallController = pwaInstall): KeepView {
  body.classList.add('keep-body')

  const pinCard = document.createElement('section')
  pinCard.className = 'keep-card keep-pin-card'
  pinCard.setAttribute('aria-labelledby', 'keep-pin-heading')

  const newsletterCard = document.createElement('section')
  newsletterCard.className = 'keep-card keep-newsletter-card'
  newsletterCard.setAttribute('aria-labelledby', 'keep-news-heading')
  newsletterCard.innerHTML = `
    <h3 id="keep-news-heading">Community</h3>
    <p>Join our newsletter for new worlds, vehicles, and major updates as they ship. Short notes, never spam, unsubscribe anytime.</p>
    <nav class="keep-actions" aria-label="Newsletter and community">
      <a class="keep-pill-btn keep-pill-newsletter is-accent" href="${NEWSLETTER_URL}" target="_blank" rel="noopener noreferrer">${DISPATCH_ICON}<span>Join newsletter</span></a>
      <a class="keep-pill-btn keep-pill-discord" href="${DISCORD_INVITE}" target="_blank" rel="noopener noreferrer">${DISCORD_ICON}<span>Join Discord</span></a>
      <button type="button" class="keep-pill-btn keep-copy-btn keep-pill-share">${SHARE_ICON}<span>Share Mira</span></button>
    </nav>
    ${policyLinks}
  `

  body.replaceChildren(pinCard, newsletterCard)

  const abort = new AbortController()
  let disposed = false
  let activeTab: PwaGuideTab | null = null
  let statusText = ''
  let qrOpened = false
  let manualOpened = false
  let otherOpened = false
  const labelTimers = new Map<HTMLElement, number>()

  const flashLabel = (button: HTMLButtonElement, message: string, fallbackLabel: string) => {
    if (disposed || button.isConnected === false) return
    const word = button.querySelector('span')
    if (!word) return
    word.textContent = message
    const prev = labelTimers.get(button)
    if (prev) clearTimeout(prev)
    const id = Number(setTimeout(() => {
      labelTimers.delete(button)
      if (!disposed) word.textContent = fallbackLabel
    }, 2000))
    labelTimers.set(button, id)
  }

  const wireCopyButton = (button: HTMLButtonElement, url: string, copiedLabel: string, defaultLabel: string) => {
    button.addEventListener('click', async () => {
      const ok = await copyUrl(url)
      if (disposed) return
      flashLabel(button, ok ? copiedLabel : 'Copy unavailable', defaultLabel)
    }, { signal: abort.signal })
  }

  const wireShareButton = (button: HTMLButtonElement, url: string) => {
    button.addEventListener('click', async () => {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
          await navigator.share({
            title: 'Mira',
            text: 'Drive, fly, and explore alien worlds together in your browser.',
            url,
          })
          if (disposed) return
          flashLabel(button, 'Shared', 'Share Mira')
          return
        } catch (error) {
          if (disposed) return
          if (error instanceof Error && error.name === 'AbortError') return
        }
      }
      const ok = await copyUrl(url)
      if (disposed) return
      flashLabel(button, ok ? 'Link copied' : 'Copy unavailable', 'Share Mira')
    }, { signal: abort.signal })
  }

  const newsShareBtn = newsletterCard.querySelector<HTMLButtonElement>('.keep-pill-share')!
  wireShareButton(newsShareBtn, canonicalAppUrl())

  const buildGuideInner = (
    detected: PwaGuideTab,
    platform: PwaPlatform,
    appUrl: string,
    showSafariCue: boolean,
  ): HTMLElement => {
    const currentTab = activeTab ?? detected
    const { steps, note } = guideContent(currentTab, platform)

    const guideInner = document.createElement('div')
    guideInner.className = 'keep-guide-inner'

    const tabs = document.createElement('div')
    tabs.className = 'keep-tabs'
    tabs.setAttribute('role', 'group')
    tabs.setAttribute('aria-label', 'Choose device')
    for (const tab of TABS) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'keep-tab'
      btn.dataset.tab = tab.id
      btn.setAttribute('aria-pressed', String(tab.id === currentTab))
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

    guideInner.append(tabs, list, noteEl)

    if (showSafariCue && currentTab === 'ios') {
      const safariCue = document.createElement('div')
      safariCue.className = 'keep-safari-cue'
      safariCue.innerHTML = `${DOWN_ARROW_CUE}<span>Tap <strong>Share</strong> in Safari's bar below, then <strong>Add to Home Screen</strong></span>`
      guideInner.append(safariCue)
    }

    const cross = document.createElement('div')
    cross.className = 'keep-cross-device'

    const copyBtn = document.createElement('button')
    copyBtn.type = 'button'
    copyBtn.className = 'keep-copy-btn'
    copyBtn.innerHTML = `${COPY_ICON}<span>Copy link</span>`
    wireCopyButton(copyBtn, appUrl, 'Copied', 'Copy link')

    const qrFold = document.createElement('details')
    qrFold.className = 'keep-qr-fold'
    if (qrOpened) qrFold.open = true
    const qrSummary = document.createElement('summary')
    qrSummary.innerHTML = `<span>QR code for phone</span>${ACCORDION_ARROW}`
    const qrWrap = document.createElement('div')
    qrWrap.className = 'keep-qr-wrap'
    const ensureQr = () => {
      if (qrWrap.childElementCount > 0) return
      const hint = document.createElement('p')
      hint.className = 'keep-qr-hint'
      hint.textContent = 'Pin on your phone in 10 seconds: scan with your camera'
      const cap = document.createElement('span')
      cap.className = 'keep-qr-caption'
      cap.textContent = appUrl
      try {
        const svg = qrSvg(appUrl)
        svg.setAttribute('aria-label', 'Scan to open Mira on your phone')
        qrWrap.append(hint, svg, cap)
      } catch {
        qrWrap.append(hint, cap)
      }
    }
    if (qrOpened) ensureQr()
    qrFold.addEventListener('toggle', () => {
      qrOpened = qrFold.open
      if (qrFold.open) ensureQr()
    }, { signal: abort.signal })
    qrFold.append(qrSummary, qrWrap)

    cross.append(copyBtn, qrFold)
    guideInner.append(cross)
    return guideInner
  }

  const buildPinCard = () => {
    if (disposed) return
    for (const [btn, timer] of labelTimers) {
      if (pinCard.contains(btn) || btn.isConnected === false) {
        clearTimeout(timer)
        labelTimers.delete(btn)
      }
    }
    const snap = controller.snapshot()
    const detected = defaultGuideTab(snap.platform)
    if (!activeTab) activeTab = detected
    const installed = snap.standalone || snap.justInstalled
    const appUrl = canonicalAppUrl()
    const guideInner = buildGuideInner(detected, snap.platform, appUrl, !installed && snap.platform === 'ios-safari')

    pinCard.replaceChildren()
    const heading = document.createElement('h3')
    heading.id = 'keep-pin-heading'
    heading.textContent = 'Pin Mira to your device'
    pinCard.append(heading, buildPreviewStage())

    if (installed) {
      const badge = document.createElement('p')
      badge.className = 'keep-installed-badge'
      badge.innerHTML = `${CHECK_ICON}<span>Mira is on your home screen</span>`
      const installedCopy = document.createElement('p')
      installedCopy.className = 'keep-installed-note'
      installedCopy.textContent = 'Mira is running in its own full-screen window with one-tap access from your home screen or dock.'
      const shareWrap = document.createElement('div')
      shareWrap.className = 'keep-prompt-wrap'
      const shareBtn = document.createElement('button')
      shareBtn.type = 'button'
      shareBtn.className = 'keep-action-btn keep-share-btn'
      shareBtn.innerHTML = `${SHARE_ICON}<span>Share Mira</span>`
      wireShareButton(shareBtn, appUrl)
      shareWrap.append(shareBtn)
      const otherFold = document.createElement('details')
      otherFold.className = 'keep-other-devices'
      if (otherOpened) otherFold.open = true
      otherFold.addEventListener('toggle', () => { otherOpened = otherFold.open }, { signal: abort.signal })
      const summary = document.createElement('summary')
      summary.innerHTML = `<span>Pin on another device</span>${ACCORDION_ARROW}`
      otherFold.append(summary, guideInner)
      pinCard.append(badge, installedCopy, shareWrap, otherFold)
      return
    }

    if (snap.inAppIos) {
      const callout = document.createElement('div')
      callout.className = 'keep-callout-inapp'
      callout.innerHTML = '<p class="keep-callout-title">Open in Safari to pin</p><p class="keep-callout-text">In-app browsers block home screen pinning. Tap the browser menu and choose <strong>Open in Safari</strong>, or copy the link below.</p>'
      const copySafariBtn = document.createElement('button')
      copySafariBtn.type = 'button'
      copySafariBtn.className = 'keep-action-btn keep-inapp-copy-btn'
      copySafariBtn.innerHTML = `${COPY_ICON}<span>Copy link for Safari</span>`
      wireCopyButton(copySafariBtn, appUrl, 'Copied for Safari', 'Copy link for Safari')
      callout.append(copySafariBtn)
      pinCard.append(callout, guideInner)
      return
    }

    if (snap.canPrompt) {
      const promptWrap = document.createElement('div')
      promptWrap.className = 'keep-prompt-wrap'
      const installBtn = document.createElement('button')
      installBtn.type = 'button'
      installBtn.className = 'keep-action-btn keep-install-btn'
      installBtn.innerHTML = `${INSTALL_CUE}<span>Add Mira to Home Screen</span>`
      const statusEl = document.createElement('p')
      statusEl.className = 'keep-status'
      statusEl.setAttribute('role', 'status')
      statusEl.setAttribute('aria-live', 'polite')
      statusEl.textContent = statusText
      installBtn.addEventListener('click', async () => {
        if (disposed) return
        installBtn.disabled = true
        statusText = 'Opening install prompt...'
        statusEl.textContent = statusText
        let outcome: 'accepted' | 'dismissed' | 'unavailable' = 'unavailable'
        try {
          outcome = await controller.prompt()
        } catch {
          outcome = 'unavailable'
        }
        if (disposed) return
        installBtn.disabled = false
        statusText = outcome === 'accepted' ? 'Pinned on this device.' : ''
        buildPinCard()
      }, { signal: abort.signal })
      promptWrap.append(installBtn)
      if (statusText) promptWrap.append(statusEl)

      const manualFold = document.createElement('details')
      manualFold.className = 'keep-manual-fold'
      if (manualOpened) manualFold.open = true
      manualFold.addEventListener('toggle', () => { manualOpened = manualFold.open }, { signal: abort.signal })
      const manualSummary = document.createElement('summary')
      manualSummary.innerHTML = `<span>Manual steps or another device</span>${ACCORDION_ARROW}`
      manualFold.append(manualSummary, guideInner)
      pinCard.append(promptWrap, manualFold)
      return
    }

    pinCard.append(guideInner)
  }

  buildPinCard()
  const unsub = controller.subscribe(() => buildPinCard())

  return {
    refresh: () => buildPinCard(),
    dispose: () => {
      if (disposed) return
      disposed = true
      for (const timer of labelTimers.values()) clearTimeout(timer)
      labelTimers.clear()
      unsub()
      abort.abort()
    },
  }
}
