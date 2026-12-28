import { keyFor } from './bindings'

const WELCOME_KEY = 'mira.touch.welcome'

/** Called once, after the first world reveal. Don't spend the first visit on autoplay. */
export function welcomeOnEntry(touch: boolean, automatic: boolean, open: () => boolean): void {
  if (!touch || automatic || navigator.webdriver) return
  try {
    if (localStorage.getItem(WELCOME_KEY) || localStorage.getItem('mira.touch.driven')) return
  } catch { /* Private browsing may deny storage. */ }
  if (!open()) return
  try { localStorage.setItem(WELCOME_KEY, '1') } catch { /* Remembered for this session only. */ }
}

const stick = `<svg aria-hidden="true" viewBox="0 0 90 90">
  <defs>
  <radialGradient id="stickFill" cx="50%" cy="50%" r="50%">
  <stop offset="0%" stop-color="rgba(255,255,255,0.03)"/>
  <stop offset="70%" stop-color="rgba(255,255,255,0.06)"/>
  <stop offset="100%" stop-color="rgba(255,255,255,0.12)"/>
  </radialGradient>
  </defs>
  <circle cx="45" cy="45" r="38" fill="url(#stickFill)" stroke="rgba(255,255,255,0.46)" stroke-width="1.35" stroke-dasharray="3.8 3.2"/>
  <circle cx="45" cy="45" r="26" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="1"/>
  <path d="M45 12.5V18M45 72V77.5M12.5 45H18M72 45H77.5" stroke="rgba(255,255,255,0.42)" stroke-width="1.3" stroke-linecap="round"/>
  <circle cx="52.5" cy="37.5" r="13.5" fill="rgba(255,255,255,0.16)" stroke="rgba(255,255,255,0.92)" stroke-width="1.6"/>
  <circle cx="52.5" cy="37.5" r="2.8" fill="rgba(255,255,255,0.92)"/>
  </svg>`
const look = `<svg aria-hidden="true" viewBox="0 0 90 90">
  <ellipse cx="45" cy="48" rx="34.5" ry="18.5" fill="rgba(255,255,255,0.03)" stroke="rgba(255,255,255,0.24)" stroke-width="1.3" stroke-dasharray="3.8 3.2"/>
  <path d="M16 38.5A34.5 18.5 0 0 1 74 38.5" fill="none" stroke="rgba(255,255,255,0.88)" stroke-width="1.75" stroke-linecap="round"/>
  <path d="M68 32.5L75 38.8L66.5 42.2" fill="none" stroke="rgba(255,255,255,0.94)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M22 32.5L15 38.8L23.5 42.2" fill="none" stroke="rgba(255,255,255,0.62)" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="45" cy="48" r="9.5" fill="rgba(255,255,255,0.14)" stroke="rgba(255,255,255,0.86)" stroke-width="1.5"/>
  <circle cx="45" cy="48" r="2.8" fill="#ffffff"/>
  </svg>`
const tap = `<svg aria-hidden="true" viewBox="0 0 20 20">
  <circle cx="10" cy="10" r="7.2" stroke-opacity="0.4"/>
  <circle cx="10" cy="10" r="4.2" stroke-opacity="0.76"/>
  <circle cx="10" cy="10" r="1.5" fill="currentColor" stroke="none"/>
  </svg>`
const zoom = `<svg aria-hidden="true" viewBox="0 0 20 20">
  <path d="M4.5 15.5L8.5 11.5M4.5 15.5H8M4.5 15.5V12"/>
  <path d="M15.5 4.5L11.5 8.5M15.5 4.5H12M15.5 4.5V8"/>
  </svg>`
const horn = `<svg aria-hidden="true" viewBox="0 0 20 20">
  <path d="M4.2 8.4H7.2L11 5.4V14.6L7.2 11.6H4.2A1 1 0 0 1 3.2 10.6V9.4A1 1 0 0 1 4.2 8.4Z"/>
  <path d="M13.6 7.8A3.2 3.2 0 0 1 13.6 12.2"/>
  <path d="M15.8 5.8A5.8 5.8 0 0 1 15.8 14.2" stroke-opacity="0.6"/>
  </svg>`
const wings = `<svg aria-hidden="true" viewBox="0 0 20 20">
  <path d="M2.5 13.5C5.2 8.2 9.8 6.2 17.2 5.8C15.5 9.8 12.2 12.5 7.4 13.4"/>
  <path d="M6.8 13.4C9.5 10.6 12.2 8.9 15.2 7.8" stroke-opacity="0.62"/>
  </svg>`
const jet = `<svg aria-hidden="true" viewBox="0 0 20 20">
  <path d="M10 3.2L13 10.2L17 12.8L12.6 13.3L10 16.2L7.4 13.3L3 12.8L7 10.2Z"/>
  </svg>`

function half(icon: string, action: string, effect: string): string {
  return `<div class="guide-half">${icon}<strong>${action}</strong><span>${effect}</span></div>`
}

function gesture(icon: string, action: string, effect: string, alternate: string): string {
  return `<div><span class="guide-icon">${icon}</span><strong>${action}</strong>${effect}<small>${alternate}</small></div>`
}

function tip(icon: string, lead: string, detail: string): string {
  return `<div><span class="guide-icon">${icon}</span><span><strong>${lead}</strong> · ${detail}</span></div>`
}

export function spatialGuide(touch: boolean, leftHanded: boolean, welcome: boolean): string {
  const driveSide = leftHanded ? 'right' : 'left'
  const lookSide = leftHanded ? 'left' : 'right'
  const drive = half(stick, touch ? `Touch &amp; drag ${driveSide} side` : 'W A S D or arrow keys', touch ? 'to drive' : 'to drive and steer')
  const camera = half(look, touch ? `Drag ${lookSide} side` : 'Click and move the mouse', 'to look around')
  return `<div class="guide-halves">${touch && leftHanded ? camera + drive : drive + camera}</div>
    <div class="guide-cards">
      <section class="guide-camera">
        <h3>${touch ? `On the ${lookSide} side` : 'Camera'}</h3>
        <div>${touch
          ? gesture(tap, 'Double-tap', 'Ride mode', 'or two-finger tap') + gesture(zoom, 'Pinch', 'Zoom camera', 'or two-finger slide')
          : gesture(tap, 'Press C', 'Cycle cameras', 'Right-click for Ride') + gesture(zoom, 'Hold T', 'Quick Ride Scope', 'Scroll to zoom')}
        </div>
      </section>
      <section class="guide-tips">
        <h3>Tips &amp; extras</h3>
        ${tip(horn, touch ? 'Tap your vehicle' : 'Press ' + keyFor('horn'), 'Honk the horn')}
        ${tip(wings, 'Buggy wings', touch ? 'Tap <kbd>WINGS</kbd> to glide off a jump' : 'Press <kbd>Space</kbd> to glide off a jump')}
        ${tip(jet, 'Jet throttle', touch ? 'Hold <kbd>THR +</kbd> to lift, <kbd>MODE</kbd> to cruise' : 'Hold <kbd>E</kbd> to lift, <kbd>Space</kbd> to cruise')}
      </section>
    </div>
    <div class="guide-prompt">${touch ? 'Tap' : 'Click'} anywhere to ${welcome ? 'start driving' : 'return'}</div>`
}
