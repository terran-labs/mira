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
          : 'When supported, the one-tap Add Mira to Home Screen button above opens this prompt directly.',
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
 * The preview stage: a phone home screen with Mira in the spotlight, drawn as one inline SVG.
 * Five designs are on offer for the owner's choice (#206); `?keepPreview=1`..`5` picks one for
 * this visit and 1 is the default. Everything is vector: no image requests, no motion.
 */
export type KeepPreviewVariant = 1 | 2 | 3 | 4 | 5

/** The design named by `?keepPreview=N` in an address; anything else, or no switch, gives 1. */
export function keepPreviewVariant(search: string = globalThis.location?.search ?? ''): KeepPreviewVariant {
  try {
    const raw = new URLSearchParams(search).get('keepPreview')
    const n = Number(raw)
    if (raw && Number.isInteger(n) && n >= 1 && n <= 5) return n as KeepPreviewVariant
  } catch {
    // No usable address (tests, odd embeds): fall through to the default design.
  }
  return 1
}

// Read once at start, as every link switch is: the lobby tidies the address before this sheet
// is first opened, so a read at mount would always find the switch gone.
const START_PREVIEW_VARIANT = keepPreviewVariant()

/** App glyphs drawn in a 24 unit box, stroked by the tile that holds them. */
const GLYPHS = {
  camera: '<rect x="4" y="7.5" width="16" height="11" rx="2.5"/><circle cx="12" cy="13" r="3.2"/><path d="M9 7.5l1.2-2h3.6l1.2 2"/>',
  chat: '<path d="M5 6h14a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 19 16h-7l-4 3.2V16H5a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 5 6z"/>',
  music: '<path d="M9.5 17V6.5l8-1.8V15"/><circle cx="7.5" cy="17" r="2"/><circle cx="15.5" cy="15" r="2"/>',
  compass: '<circle cx="12" cy="12" r="8"/><path d="M15.2 8.8l-1.9 4.5-4.5 1.9 1.9-4.5z"/>',
  sun: '<circle cx="12" cy="12" r="3.6"/><path d="M12 3.8v2M12 18.2v2M3.8 12h2M18.2 12h2M6.2 6.2l1.4 1.4M16.4 16.4l1.4 1.4M6.2 17.8l1.4-1.4M16.4 7.6l1.4-1.4"/>',
  mail: '<rect x="3.8" y="6.5" width="16.4" height="11" rx="2"/><path d="M4.5 8l7.5 5.5L19.5 8"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/>',
  calendar: '<rect x="4.5" y="6" width="15" height="13.5" rx="2.5"/><path d="M4.5 10h15M8.5 4.2v3M15.5 4.2v3"/>',
  photo: '<rect x="4" y="5.5" width="16" height="13" rx="2.5"/><path d="M4.5 16l4.5-4.5 3.5 3.5 2.5-2.5 4.5 4"/><circle cx="15.5" cy="9.5" r="1.3"/>',
  phone: '<path d="M7.2 4.5h2.6l1.2 3.6-1.8 1.4a9.5 9.5 0 0 0 5.3 5.3l1.4-1.8 3.6 1.2v2.6a1.7 1.7 0 0 1-1.9 1.7C11.3 17.9 6.1 12.7 5.5 6.4a1.7 1.7 0 0 1 1.7-1.9z"/>',
  pin: '<path d="M12 20.5s6-5.6 6-10.2a6 6 0 0 0-12 0c0 4.6 6 10.2 6 10.2z"/><circle cx="12" cy="10.2" r="2.2"/>',
  globe: '<circle cx="12" cy="12" r="8"/><ellipse cx="12" cy="12" rx="3.4" ry="8"/><path d="M4 12h16"/>',
} as const
type Glyph = keyof typeof GLYPHS

// Muted tile colours, so the neighbours read as apps without competing with Mira.
const BLUE = '#3f5f9a', PLUM = '#6a4c93', TEAL = '#2f7f7a', ROSE = '#9a4f62'
const AMBER = '#a8743a', GREEN = '#3f8a5a', SLATE = '#4a5568', INDIGO = '#4b4fa8'
/** A dock tile of frosted glass instead of a colour. */
const GLASS = 'glass'

/** One app tile: a rounded square, a top sheen and its glyph. `lift` adds a cast shadow. */
function appTile(n: number, x: number, y: number, size: number, glyph: Glyph, colour: string, lift = false): string {
  const rx = +(size * 0.25).toFixed(2)
  const inset = +(size * 0.19).toFixed(2)
  const scale = +((size * 0.62) / 24).toFixed(4)
  const fill = colour === GLASS ? 'fill="#fff" fill-opacity=".14"' : `fill="${colour}"`
  return `<g transform="translate(${x} ${y})">`
    + (lift ? `<rect x="2.5" y="3.5" width="${size}" height="${size}" rx="${rx}" fill="#000" fill-opacity=".38"/>` : '')
    + `<rect width="${size}" height="${size}" rx="${rx}" ${fill}/>`
    + `<rect width="${size}" height="${size}" rx="${rx}" fill="url(#kp${n}-sheen)"/>`
    + `<rect x=".5" y=".5" width="${size - 1}" height="${size - 1}" rx="${rx - 0.5}" fill="none" stroke="#fff" stroke-opacity=".2"/>`
    + `<g transform="translate(${inset} ${inset}) scale(${scale})" fill="none" stroke="#fff" stroke-opacity=".9" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${GLYPHS[glyph]}</g>`
    + '</g>'
}

/** Mira's icon with its warm halo, and its name beneath when `label` is a font size. */
function miraSpot(n: number, x: number, y: number, size: number, label = 0): string {
  const cx = x + size / 2, cy = y + size / 2
  return `<circle cx="${cx}" cy="${cy}" r="${+(size * 1.05).toFixed(1)}" fill="url(#kp${n}-glow)"/>`
    + `<rect x="${x + 1}" y="${y + 3}" width="${size - 2}" height="${size - 2}" rx="${+(size * 0.23).toFixed(1)}" fill="#000" fill-opacity=".45"/>`
    + `<g transform="translate(${x} ${y})">${miraAppIconSvg(size, 'keep-stage')}</g>`
    + (label ? `<text class="keep-phone-label" x="${cx}" y="${+(y + size + label * 1.45).toFixed(1)}" text-anchor="middle" font-size="${label}">Mira</text>` : '')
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

/** A seeded scatter of stars, so each design's sky is the same on every visit. */
function starField(seed: number, count: number, x: number, y: number, w: number, h: number): string {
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

/** Gradients every design uses: Mira's halo, the tile sheen and a brushed metal edge. */
function sharedDefs(n: number): string {
  return `<radialGradient id="kp${n}-glow"><stop offset="0" stop-color="#f8cfae" stop-opacity=".62"/><stop offset=".45" stop-color="#f3bfa8" stop-opacity=".2"/><stop offset="1" stop-color="#f3bfa8" stop-opacity="0"/></radialGradient>`
    + `<linearGradient id="kp${n}-sheen" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".26"/><stop offset=".6" stop-color="#fff" stop-opacity="0"/></linearGradient>`
    + `<linearGradient id="kp${n}-metal" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e0dcd4"/><stop offset=".28" stop-color="#77736d"/><stop offset=".52" stop-color="#c2beb6"/><stop offset=".78" stop-color="#5b5854"/><stop offset="1" stop-color="#cfcbc3"/></linearGradient>`
    + `<linearGradient id="kp${n}-glass" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".8"/><stop offset=".45" stop-color="#fff" stop-opacity=".16"/><stop offset="1" stop-color="#fff" stop-opacity=".5"/></linearGradient>`
}

function artSvg(n: KeepPreviewVariant, viewBox: string, defs: string, body: string): string {
  return `<svg class="keep-phone-art" viewBox="${viewBox}" role="img" aria-label="Mira on a phone home screen" focusable="false"><defs>${sharedDefs(n)}${defs}</defs>${body}</svg>`
}

/** 1: the top of a titanium phone, Mira at four tiles' size between four apps. */
function titaniumArt(): string {
  const defs = '<linearGradient id="kp1-wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#171d36"/><stop offset=".5" stop-color="#0b0f1f"/><stop offset="1" stop-color="#05060c"/></linearGradient>'
    + '<linearGradient id="kp1-fadeg" gradientUnits="userSpaceOnUse" x1="0" y1="170" x2="0" y2="224"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>'
    + '<mask id="kp1-fade" maskUnits="userSpaceOnUse" x="0" y="0" width="360" height="224"><rect width="360" height="224" fill="url(#kp1-fadeg)"/></mask>'
    + '<clipPath id="kp1-screen"><rect x="62" y="16" width="236" height="290" rx="37"/></clipPath>'
  const body = '<g mask="url(#kp1-fade)">'
    + '<rect x="50.5" y="86" width="4" height="20" rx="2" fill="#8d8a84"/><rect x="50.5" y="114" width="4" height="32" rx="2" fill="#8d8a84"/><rect x="305.5" y="102" width="4" height="44" rx="2" fill="#8d8a84"/>'
    + '<rect x="54" y="8" width="252" height="300" rx="44" fill="#0b0c10" stroke="url(#kp1-metal)" stroke-width="4"/>'
    + '<rect x="62" y="16" width="236" height="290" rx="37" fill="url(#kp1-wall)"/>'
    + `<g clip-path="url(#kp1-screen)">${starField(11, 46, 62, 16, 236, 200)}</g>`
    + '<rect x="147" y="25" width="66" height="18" rx="9" fill="#000"/><circle cx="199" cy="34" r="3" fill="#141a2a"/>'
    + statusLine(84, 278, 38.5)
    + appTile(1, 76, 64, 40, 'chat', GREEN) + appTile(1, 244, 64, 40, 'camera', SLATE)
    + appTile(1, 76, 120, 40, 'compass', BLUE) + appTile(1, 244, 120, 40, 'music', ROSE)
    + miraSpot(1, 142, 60, 76, 11)
    + '<rect x="74" y="184" width="212" height="72" rx="26" fill="#fff" fill-opacity=".1" stroke="#fff" stroke-opacity=".18"/>'
    + appTile(1, 86, 196, 36, 'phone', GLASS) + appTile(1, 136.7, 196, 36, 'mail', GLASS)
    + appTile(1, 187.3, 196, 36, 'photo', GLASS) + appTile(1, 238, 196, 36, 'globe', GLASS)
    + '</g>'
  return artSvg(1, '40 0 280 224', defs, body)
}

/** 2: a whole small phone, aurora wallpaper, a clock, six icons with Mira in the middle, a dock. */
function silhouetteArt(): string {
  const defs = '<linearGradient id="kp2-wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0a1230"/><stop offset=".55" stop-color="#101538"/><stop offset="1" stop-color="#05060f"/></linearGradient>'
    + '<radialGradient id="kp2-teal"><stop offset="0" stop-color="#3fd6b0" stop-opacity=".6"/><stop offset="1" stop-color="#3fd6b0" stop-opacity="0"/></radialGradient>'
    + '<radialGradient id="kp2-violet"><stop offset="0" stop-color="#8a6cf0" stop-opacity=".58"/><stop offset="1" stop-color="#8a6cf0" stop-opacity="0"/></radialGradient>'
    + '<clipPath id="kp2-screen"><rect x="10" y="10" width="150" height="310" rx="27"/></clipPath>'
  const body = '<rect x="2" y="92" width="3" height="18" rx="1.5" fill="#8d8a84"/><rect x="165" y="104" width="3" height="34" rx="1.5" fill="#8d8a84"/>'
    + '<rect x="4" y="4" width="162" height="322" rx="32" fill="#08090d" stroke="url(#kp2-metal)" stroke-width="3"/>'
    + '<rect x="10" y="10" width="150" height="310" rx="27" fill="url(#kp2-wall)"/>'
    + '<g clip-path="url(#kp2-screen)">'
    + '<ellipse cx="44" cy="106" rx="104" ry="52" fill="url(#kp2-teal)" transform="rotate(-24 44 106)"/>'
    + '<ellipse cx="132" cy="188" rx="96" ry="60" fill="url(#kp2-violet)" transform="rotate(-18 132 188)"/>'
    + '<ellipse cx="60" cy="270" rx="90" ry="40" fill="url(#kp2-teal)" opacity=".5" transform="rotate(-14 60 270)"/>'
    + starField(23, 54, 10, 10, 150, 310)
    + '</g>'
    + '<rect x="65" y="17" width="40" height="11" rx="5.5" fill="#000"/>'
    + signalBars(24, 26.5, 0.72) + battery(147, 26.5, 0.72)
    + '<text class="keep-phone-clock" x="85" y="76" text-anchor="middle" font-size="37">9:41</text>'
    + appTile(2, 19, 98, 32, 'sun', AMBER) + appTile(2, 69, 98, 32, 'calendar', ROSE) + appTile(2, 119, 98, 32, 'photo', TEAL)
    + appTile(2, 19, 152, 32, 'chat', GREEN) + appTile(2, 119, 152, 32, 'pin', INDIGO)
    + miraSpot(2, 64, 146, 42, 8.5)
    + '<circle cx="76" cy="225" r="1.9" fill="#fff" fill-opacity=".4"/><circle cx="85" cy="225" r="1.9" fill="#fff"/><circle cx="94" cy="225" r="1.9" fill="#fff" fill-opacity=".4"/>'
    + '<rect x="20" y="240" width="130" height="50" rx="17" fill="#fff" fill-opacity=".16" stroke="#fff" stroke-opacity=".22"/>'
    + appTile(2, 25.2, 252, 26, 'phone', GREEN) + appTile(2, 56.4, 252, 26, 'mail', BLUE)
    + appTile(2, 87.6, 252, 26, 'music', ROSE) + appTile(2, 118.8, 252, 26, 'camera', SLATE)
    + '<rect x="60" y="303" width="50" height="3.5" rx="1.75" fill="#fff" fill-opacity=".75"/>'
  return artSvg(2, '0 0 170 330', defs, body)
}

/** 3: a frosted glass handset leaning up out of the stage floor, its tiles casting shadows. */
function tiltedGlassArt(): string {
  const defs = '<linearGradient id="kp3-wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0d1a2c"/><stop offset=".6" stop-color="#0a1322"/><stop offset="1" stop-color="#060a14"/></linearGradient>'
    + '<radialGradient id="kp3-air" gradientUnits="userSpaceOnUse" cx="75" cy="440" r="266"><stop offset=".93" stop-color="#7fbfff" stop-opacity="0"/><stop offset=".941" stop-color="#9fd0ff" stop-opacity=".55"/><stop offset="1" stop-color="#7fbfff" stop-opacity="0"/></radialGradient>'
    + '<radialGradient id="kp3-floor"><stop offset="0" stop-color="#f3bfa8" stop-opacity=".4"/><stop offset="1" stop-color="#f3bfa8" stop-opacity="0"/></radialGradient>'
    + '<linearGradient id="kp3-fadeg" gradientUnits="userSpaceOnUse" x1="0" y1="196" x2="0" y2="250"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>'
    + '<mask id="kp3-fade" maskUnits="userSpaceOnUse" x="0" y="0" width="300" height="250"><rect width="300" height="250" fill="url(#kp3-fadeg)"/></mask>'
    + '<clipPath id="kp3-screen"><rect x="5" y="5" width="140" height="290" rx="22"/></clipPath>'
  const phone = '<rect width="150" height="300" rx="26" fill="#fff" fill-opacity=".1" stroke="url(#kp3-glass)" stroke-width="1.6"/>'
    + '<rect x="5" y="5" width="140" height="290" rx="22" fill="url(#kp3-wall)" fill-opacity=".9"/>'
    + '<g clip-path="url(#kp3-screen)">'
    + starField(37, 30, 5, 5, 140, 180)
    + '<circle cx="75" cy="440" r="266" fill="url(#kp3-air)"/><circle cx="75" cy="440" r="250" fill="#0b1626"/>'
    + '<ellipse cx="104" cy="191" rx="22" ry="1.6" fill="#dff0ff" fill-opacity=".8"/>'
    + '<path d="M5 5h62L22 295H5z" fill="#fff" fill-opacity=".045"/>'
    + '</g>'
    + '<rect x="58" y="11" width="34" height="9" rx="4.5" fill="#000"/>'
    + statusLine(17, 134, 21, 0.72)
    + appTile(3, 15, 42, 30, 'sun', AMBER, true) + appTile(3, 60, 42, 30, 'clock', SLATE, true) + appTile(3, 105, 42, 30, 'photo', TEAL, true)
    + appTile(3, 15, 96, 30, 'chat', GREEN, true) + appTile(3, 105, 96, 30, 'compass', BLUE, true)
    + miraSpot(3, 52, 86, 46, 8.5)
    + appTile(3, 15, 158, 30, 'mail', INDIGO, true) + appTile(3, 60, 158, 30, 'music', ROSE, true) + appTile(3, 105, 158, 30, 'pin', PLUM, true)
  const body = '<ellipse cx="150" cy="244" rx="140" ry="12" fill="url(#kp3-floor)"/>'
    + `<g mask="url(#kp3-fade)"><g transform="translate(86 20) rotate(9 75 150)">${phone}</g></g>`
  return artSvg(3, '0 0 300 250', defs, body)
}

/** 4: the lower half of a home screen, Mira enlarged at the centre of a frosted dock. */
function dockArt(): string {
  const defs = '<linearGradient id="kp4-wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#151530"/><stop offset=".6" stop-color="#2a1a3a"/><stop offset="1" stop-color="#3a1e30"/></linearGradient>'
    + '<radialGradient id="kp4-dusk"><stop offset="0" stop-color="#f09a7a" stop-opacity=".5"/><stop offset="1" stop-color="#f09a7a" stop-opacity="0"/></radialGradient>'
    + '<linearGradient id="kp4-fadeg" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="30"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient>'
    + '<mask id="kp4-fade" maskUnits="userSpaceOnUse" x="0" y="0" width="360" height="216"><rect width="360" height="216" fill="url(#kp4-fadeg)"/></mask>'
    + '<clipPath id="kp4-screen"><rect x="48" y="-82" width="264" height="282" rx="37"/></clipPath>'
  const body = '<g mask="url(#kp4-fade)">'
    + '<rect x="40" y="-90" width="280" height="298" rx="44" fill="#0b0c10" stroke="url(#kp4-metal)" stroke-width="4"/>'
    + '<rect x="48" y="-82" width="264" height="282" rx="37" fill="url(#kp4-wall)"/>'
    + '<g clip-path="url(#kp4-screen)"><ellipse cx="180" cy="214" rx="190" ry="96" fill="url(#kp4-dusk)"/>' + starField(41, 34, 48, 0, 264, 100) + '</g>'
    + appTile(4, 69, 28, 40, 'calendar', ROSE) + appTile(4, 130, 28, 40, 'sun', AMBER)
    + appTile(4, 191, 28, 40, 'photo', TEAL) + appTile(4, 252, 28, 40, 'pin', INDIGO)
    + '<circle cx="169" cy="88" r="2.3" fill="#fff" fill-opacity=".4"/><circle cx="180" cy="88" r="2.3" fill="#fff"/><circle cx="191" cy="88" r="2.3" fill="#fff" fill-opacity=".4"/>'
    + '<rect x="60" y="106" width="240" height="70" rx="27" fill="#fff" fill-opacity=".15" stroke="#fff" stroke-opacity=".26"/>'
    + '<rect x="61" y="107" width="238" height="30" rx="26" fill="url(#kp4-sheen)" opacity=".35"/>'
    + appTile(4, 68, 125, 32, 'phone', GLASS) + appTile(4, 110, 125, 32, 'mail', GLASS)
    + appTile(4, 218, 125, 32, 'music', GLASS) + appTile(4, 260, 125, 32, 'compass', GLASS)
    + miraSpot(4, 152, 108, 56)
    + '<rect x="134" y="187" width="92" height="4" rx="2" fill="#fff" fill-opacity=".8"/>'
    + '</g>'
  return artSvg(4, '30 0 300 214', defs, body)
}

/** 5: a wide glass display, a planet's horizon behind a five tile row and a dock. */
function cosmicArt(): string {
  const defs = '<linearGradient id="kp5-space" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#04050d"/><stop offset=".6" stop-color="#0a0e22"/><stop offset="1" stop-color="#101a3a"/></linearGradient>'
    + '<radialGradient id="kp5-nebula"><stop offset="0" stop-color="#7a5cd6" stop-opacity=".42"/><stop offset="1" stop-color="#7a5cd6" stop-opacity="0"/></radialGradient>'
    + '<radialGradient id="kp5-air" gradientUnits="userSpaceOnUse" cx="210" cy="640" r="492"><stop offset=".945" stop-color="#6fb4ff" stop-opacity="0"/><stop offset=".956" stop-color="#a8d6ff" stop-opacity=".7"/><stop offset="1" stop-color="#6fb4ff" stop-opacity="0"/></radialGradient>'
    + '<linearGradient id="kp5-land" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1b2f55"/><stop offset=".12" stop-color="#0c1730"/></linearGradient>'
    + '<radialGradient id="kp5-moon" cx=".35" cy=".35" r=".8"><stop offset="0" stop-color="#f4e6d2"/><stop offset=".6" stop-color="#9a8f86"/><stop offset="1" stop-color="#2a2730"/></radialGradient>'
    + '<clipPath id="kp5-screen"><rect x="4" y="4" width="412" height="206" rx="28"/></clipPath>'
  const body = '<rect x="4" y="4" width="412" height="206" rx="28" fill="url(#kp5-space)"/>'
    + '<g clip-path="url(#kp5-screen)">'
    + '<ellipse cx="70" cy="70" rx="150" ry="90" fill="url(#kp5-nebula)"/>'
    + starField(53, 90, 4, 4, 412, 170)
    + '<circle cx="386" cy="104" r="9" fill="url(#kp5-moon)"/>'
    + '<circle cx="210" cy="640" r="492" fill="url(#kp5-air)"/><circle cx="210" cy="640" r="470" fill="url(#kp5-land)"/>'
    + '</g>'
    + '<rect x="4" y="4" width="412" height="206" rx="28" fill="none" stroke="url(#kp5-glass)" stroke-width="1.6"/>'
    + statusLine(28, 392, 31)
    + appTile(5, 58, 62, 40, 'chat', GREEN) + appTile(5, 122, 62, 40, 'calendar', ROSE)
    + appTile(5, 258, 62, 40, 'photo', TEAL) + appTile(5, 322, 62, 40, 'compass', BLUE)
    + miraSpot(5, 183, 52, 54, 10.5)
    + '<rect x="120" y="140" width="180" height="54" rx="20" fill="#fff" fill-opacity=".15" stroke="#fff" stroke-opacity=".24"/>'
    + appTile(5, 128.8, 150, 34, 'phone', GLASS) + appTile(5, 171.6, 150, 34, 'mail', GLASS)
    + appTile(5, 214.4, 150, 34, 'music', GLASS) + appTile(5, 257.2, 150, 34, 'camera', GLASS)
  return artSvg(5, '0 0 420 214', defs, body)
}

const PREVIEW_ART: Record<KeepPreviewVariant, () => string> = {
  1: titaniumArt,
  2: silhouetteArt,
  3: tiltedGlassArt,
  4: dockArt,
  5: cosmicArt,
}

function buildPreviewStage(variant: KeepPreviewVariant): HTMLElement {
  const stage = document.createElement('div')
  stage.className = 'keep-preview-stage'
  stage.dataset.keepPreview = String(variant)
  stage.innerHTML = `${PREVIEW_ART[variant]()}<ul class="keep-benefits" aria-label="Home screen benefits"><li>Full screen</li><li>1-tap launch</li><li>Instant updates</li></ul>`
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
  `

  body.replaceChildren(pinCard, newsletterCard)

  const abort = new AbortController()
  let activeTab: PwaGuideTab | null = null
  let statusText = ''
  let qrOpened = false
  let manualOpened = false
  let otherOpened = false
  const labelTimers = new Map<HTMLElement, number>()

  const flashLabel = (button: HTMLButtonElement, message: string, fallbackLabel: string) => {
    const word = button.querySelector('span')
    if (!word) return
    word.textContent = message
    const prev = labelTimers.get(button)
    if (prev) clearTimeout(prev)
    const id = Number(setTimeout(() => {
      labelTimers.delete(button)
      word.textContent = fallbackLabel
    }, 2000))
    labelTimers.set(button, id)
  }

  const wireCopyButton = (button: HTMLButtonElement, url: string, copiedLabel: string, defaultLabel: string) => {
    button.addEventListener('click', async () => {
      const ok = await copyUrl(url)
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
          flashLabel(button, 'Shared', 'Share Mira')
          return
        } catch (error) {
          if (error instanceof Error && error.name === 'AbortError') return
        }
      }
      const ok = await copyUrl(url)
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
      const svg = qrSvg(appUrl)
      svg.setAttribute('aria-label', 'Scan to open Mira on your phone')
      const cap = document.createElement('span')
      cap.className = 'keep-qr-caption'
      cap.textContent = appUrl
      qrWrap.append(hint, svg, cap)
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
    pinCard.append(heading, buildPreviewStage(START_PREVIEW_VARIANT))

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
        installBtn.disabled = true
        statusText = 'Opening install prompt...'
        statusEl.textContent = statusText
        const outcome = await controller.prompt()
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
      for (const timer of labelTimers.values()) clearTimeout(timer)
      labelTimers.clear()
      unsub()
      abort.abort()
    },
  }
}
