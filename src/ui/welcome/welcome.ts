/** Welcome shares its guide between the lobby and play. Clips receive their sources on deliberate entry. */
import { licencesHtml, welcomeActionsHtml } from '../data/credits'
import { NEWSLETTER_URL } from '../newsletter'
import { ACCORDION_ARROW } from '../accordionArrow'
import { frozenResourceURL } from '../../core/frozenResources'
import { GEAR_DESCRIPTIONS, GEAR_LABELS } from '../../gear/Gear'
import { gatewayGunOffered } from '../../gear/portal/params'
import { params } from '../../../shared/params'
import { VEHICLE_GLYPHS } from '../VehicleChoice'
import { WELCOME_SHOTS } from './shots.generated'
import { ringHtml, wireRing, type RingShot } from './ring'
import './welcome.css'
import { keyFor } from '../help/bindings'
import { keycapHtml } from '../keycap'

export type WelcomeWhere = 'lobby' | 'play'
/** `where`: the host (the lobby or play). Nothing in the guide differs by it now; kept so the hosts need not change. */
export interface WelcomeOptions { signal?: AbortSignal; where?: WelcomeWhere; labelledBy?: string }
export interface Welcome { opened(): void }

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
export const WELCOME_WIDTH = 780
const shotById = new Map(WELCOME_SHOTS.map((shot) => [shot.id, shot]))
const RING_SHOTS: (RingShot & { id: string })[] = [
  { id: 'jet-formation-anim', title: 'Wingtip formation', caption: 'Four jets carving toward the horizon with streaming plasma.' },
  { id: 'grapple-zorb-anim', title: 'Grapple tow', caption: 'Latching an energy tether onto a hovercraft from inside a rolling Zorb.' },
  { id: 'water-splash-anim', title: 'Across the lagoon', caption: 'Skipping tires and hovercraft wakes over synchronized Archipelago swells.' },
  { id: 'lava-splash-anim', title: 'Night volcanic shore', caption: 'Rushing molten surf as embers and splashes light the dark shoreline.' },
]
/** A key as the interface's one keycap (keycap.ts); a mouse click is not a key and stays a word. */
const k = (key: string) => key === 'click' ? 'click' : keycapHtml(key)

const machineGlyph = (id: 'buggy-syn3h' | 'jet' | 'hovercraft') => {
  const glyph = VEHICLE_GLYPHS.find((v) => v.id === id)?.glyph
  return glyph ? `<svg class="welcome-machine-glyph" viewBox="0 0 24 14" aria-hidden="true" focusable="false"><path d="${glyph}"/></svg>` : ''
}

/** The pieces of gear, each with a mark drawn in SVG. Order as the gear rack shows them. */
const GEAR_MARKS: Record<keyof typeof GEAR_LABELS, string> = {
  beam: '<path d="M3 12h11"/><path d="M14 8l6 4-6 4"/><circle cx="3" cy="12" r="1.6"/>',
  bungee: '<circle cx="18" cy="6" r="2.4"/><path d="M16.3 7.7C12 12 9 9 6 14s1 7 3 4"/>',
  yoink: '<path d="M12 3v7"/><path d="M8 7l4 3 4-3"/><rect x="6" y="14" width="12" height="6" rx="2"/>',
  red: '<circle cx="12" cy="12" r="2.5"/><circle cx="12" cy="12" r="6" opacity=".6"/><circle cx="12" cy="12" r="9.5" opacity=".3"/>',
  pester: '<circle cx="7" cy="9" r="1.8"/><circle cx="11" cy="6" r="1.3"/><circle cx="10" cy="12" r="1.5"/><path d="M13 12h4"/><path d="M15 9l4 3-4 3"/>',
  portal: '<ellipse cx="8" cy="12" rx="4.2" ry="7.2" fill="none" stroke="currentColor" stroke-width="2"/><ellipse cx="16" cy="12" rx="4.2" ry="7.2" fill="none" stroke="currentColor" stroke-width="2" opacity=".7"/>',
}
const gearList = (Object.keys(GEAR_LABELS) as (keyof typeof GEAR_LABELS)[]).map(id => `<li data-gear="${id}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${GEAR_MARKS[id]}</svg><div><strong>${escape(GEAR_LABELS[id])}</strong><span>${escape(GEAR_DESCRIPTIONS[id])}</span></div></li>`).join('')

/**
 * A phone on its side with the touch controls where the game puts them (TouchControls.ts and
 * touch-stick.css, as of v26.11.1712): the gear rack top left, the minimap lower left, the
 * stick wherever the left thumb lands, the four buttons lower right and the Panels tab on the
 * right edge. Drawn in SVG at the phone's own 844 x 390 points, the buttons a little larger.
 */
const touchDiagram = `<svg class="welcome-touch" viewBox="0 0 844 390" role="img"><title>A phone on its side. Top left: the gear rack. Lower left: the minimap. Anywhere on the left half: put your thumb down to drive. Right half: drag to look round. Lower right: TAG and WINGS above ZORB and BRAKE. Right edge: the Panels tab.</title>
  <rect x="3" y="3" width="838" height="384" rx="48" class="wt-frame"/>
  <rect x="34" y="22" width="190" height="64" rx="14" class="wt-tab"/><text x="129" y="54" class="wt-name">GEAR RACK</text>
  <circle cx="82" cy="318" r="46" class="wt-tab"/><text x="82" y="318" class="wt-name">MAP</text>
  <circle cx="290" cy="250" r="66" class="wt-stick"/><circle cx="310" cy="232" r="28" class="wt-knob"/>
  <text x="250" y="160" class="wt-note">left half: drive</text>
  <text x="610" y="160" class="wt-note">right half: look</text>
  <g class="wt-buttons"><circle cx="672" cy="250" r="34" class="wt-tag"/><circle cx="752" cy="250" r="34"/><circle cx="672" cy="330" r="34"/><circle cx="752" cy="330" r="34"/></g>
  <g class="wt-labels"><text x="672" y="250">TAG</text><text x="752" y="250">WINGS</text><text x="672" y="330">ZORB</text><text x="752" y="330">BRAKE</text></g>
  <rect x="800" y="120" width="26" height="100" rx="13" class="wt-tab"/>
</svg>`

// Welcome leads with the vehicles. Search puts the same key map first and skips the photo ring.
const machinesAndModes = `<h3>Three machines</h3>
<ul class="welcome-cards">
  <li>${machineGlyph('buggy-syn3h')}<strong>Buggy</strong><span>Grips rough ground and climbs anything sensible. At a crest, ${k('Space')} unfolds force-field wings and the drop becomes a glide.</span></li>
  <li>${machineGlyph('jet')}<strong>Jet</strong><span>Lifts off on its own thrust and climbs until the whole planet curls up beneath you. ${k('Space')} switches it between hover and cruise.</span></li>
  <li>${machineGlyph('hovercraft')}<strong>Hovercraft</strong><span>Rides a cushion of air over sand, water and lava alike. The shortest way across a lagoon.</span></li>
</ul>
<p>Switch machines from the panels whenever you like. On any of them, ${k('Z')} closes a Zorb ball around you: roll it, bounce it, shove your friends with it.</p>
<h3>Gear</h3>
<p><span data-gear-count>Five</span> tools ride in the rack on the left. Pick one with the number keys, or click or tap it in the rack. ${k('L')} or a click in the world uses it; on a phone, <strong>TAG</strong> does. In Explore they are toys. In a match they are tactics.</p>
<ul class="welcome-gear">${gearList}</ul>
<h3>Ways to play</h3>
<dl class="welcome-modes">
  <div><dt><span aria-hidden="true">✧</span>Explore</dt><dd>The default. No score, no hill, nobody is it. Find a route, try the absurd jump, park on a ridge and watch the weather.</dd></div>
  <div><dt><span aria-hidden="true">◎</span>Tag</dt><dd>Tag whoever is it to take the role. While you are it, every tag scores; a ram passes it on. Use the land to get away.</dd></div>
  <div><dt><span aria-hidden="true">△</span>King of the Hill</dt><dd>Hold the marked zone alone to score. Share it and the clock stops until someone wins it back.</dd></div>
</dl>
<p class="welcome-note">Choose the mode in the Game panel. The whole room plays the same one.</p>
`
const controls = `<h3>Controls</h3>
<div class="welcome-controls">
  <section aria-label="Keyboard and mouse">
    <h4 class="welcome-kicker">Keyboard and mouse</h4>
    <div class="welcome-drive"><div class="welcome-wasd"><span></span>${k('W')}<span></span>${k('A')}${k('S')}${k('D')}</div><p>Drive and steer. The arrow keys work too.</p></div>
    <ul class="welcome-keys">
      <li><span>${k('Shift')}</span>brake</li>
      <li><span>${k('Space')}</span>wings; in the jet, switch between hover and cruise</li>
      <li><span>${k('E')}${k('Q')}</span>jet: climb, descend</li>
      <li><span>${k('L')}<i>or</i>${k('click')}</span>use gear</li>
      <li><span>${k('1')}<i>to</i>${k('5')}</span>choose gear</li>
      <li><span>${k('Z')}</span>Zorb ball</li>
      <li><span>${k('U')}</span>flip upright, when nearly stopped</li>
      <li><span>${k(keyFor('horn'))}</span>horn, for as long as you hold it</li>
      <li><span>${k('click')}</span>capture the mouse to look round</li>
      <li><span>${k('C')}</span>camera views</li>
      <li><span>${k('T')}</span>hold for Quick Ride Scope and scroll to zoom</li>
      <li><span>${k('/')}</span>search for settings, actions and help</li>
      <li><span>${k('?')}</span>this vehicle’s controls</li>
      <li><span>${k('J')}</span>invite players</li>
      <li><span>${k('Y')}</span>chat</li>
      <li><span>${k('I')}</span>interface: full, driving, hidden</li>
      <li><span>${k('X')}</span>pause and resume</li>
      <li><span>${k('Esc')}</span>free the mouse, open the panels</li>
    </ul>
  </section>
  <section aria-label="Touch">
    <h4 class="welcome-kicker">Touch</h4>
    ${touchDiagram}
    <ul class="welcome-keys">
      <li><span>Left half</span>drive: put your thumb down anywhere and push</li>
      <li><span>Right half</span>drag to look round</li>
      <li><span>Gear rack</span>tap a gear to choose it</li>
      <li><span><b class="welcome-pill">TAG</b></span>use it: hold, and drag to aim</li>
      <li><span><b class="welcome-pill">WINGS</b></span>open or fold the buggy’s wings</li>
      <li><span><b class="welcome-pill">MODE</b></span>switch the jet between hover and cruise</li>
      <li><span><b class="welcome-pill">FLIP</b></span>on your side or roof: back onto your wheels</li>
      <li><span>Your vehicle</span>touch it to sound the horn, hold it to keep it sounding; from inside, the middle of the view</li>
      <li><span><b class="welcome-pill">Controls</b></span>vehicle, game mode, world and chat</li>
    </ul>
  </section>
</div>
`
const playTips = `<h3>Share a room</h3>
<p>Every room has its own link. ${k('J')} or <em>Invite players</em> in <em>Players</em> shows it with a QR code a phone can scan from across the sofa. Everyone in a room shares one world: the same terrain, the same weather, the same waves.</p>
<h3>Settings worth knowing</h3>
<ul class="welcome-settings">
  <li><strong>Units.</strong> Metric or imperial, for speed, height and distance. In a world: Panels, then Me, then Interface.</li>
  <li><strong>Sound on silent.</strong> Mira asks an iPhone to play its sound even with the silent switch on. To make it obey the switch, in a world: Panels, then Me, then Audio, and turn off <em>Play when the phone is on silent</em>.</li>
  <li><strong>Quality.</strong> The game picks a level for your device and adjusts as you play. Set it yourself in Settings, then Graphics.</li>
  <li><strong>Left-handed touch.</strong> Swaps the driving thumb to the right. In a world: Panels, then Me, then Input.</li>
</ul>
`

export function fillPlayGuide(body: HTMLElement): void {
  body.innerHTML = controls + machinesAndModes + playTips
  syncGear(body)
}

function syncGear(body: HTMLElement): void {
  body.querySelector<HTMLElement>('[data-gear="portal"]')!.hidden = !gatewayGunOffered.value
  body.querySelector('[data-gear-count]')!.textContent = gatewayGunOffered.value ? 'Six' : 'Five'
}

/** The page. Every top-level element is one row (see the contract above). */
function html(): string {
  return `
<p class="welcome-lede">Welcome to Mira, a sci-fi wonderland of tiny worlds to explore with your friends.</p>
${ringHtml(RING_SHOTS.map(pic => {
  const shot = shotById.get(pic.id)
  const url = frozenResourceURL(shot?.files[0]?.url ?? `/welcome/${pic.id}-1280.webp`)
  const colour = shot?.colour ?? 'rgb(255 255 255 / .06)'
  const alt = escape(shot?.alt ?? pic.title)
  return `<figure class="welcome-shot" style="--shot-colour:${colour}"><img width="1280" height="720" decoding="async" alt="${alt}" data-src="${url}"></figure>`
}), RING_SHOTS)}
${machinesAndModes}${controls}${playTips}
<h3>Synthesized, not shipped</h3>
<p>Almost nothing you see or hear arrived as a file. Every world unfolds live from a single seed, its mountains, rivers, and ancient monuments grown in math and bent around a miniature horizon. Sunlight scatters through a simulated sky, storm fronts gather from wind and pressure, engines howl from live oscillators, and the score writes itself as you drive.</p>
<p class="welcome-close">Drop onto an unfamiliar horizon, learn what your machine can do, and find your own reasons to stay.</p>
${welcomeActionsHtml(NEWSLETTER_URL)}
${licencesHtml.replace('No ads, and your', 'Your')}
`
}

/** Set every picture's source: the browser fetches them from here on, never before. */
function loadShots(root: HTMLElement): void {
  for (const img of root.querySelectorAll<HTMLImageElement>('img[data-src]')) {
    const figure = img.closest('.welcome-shot')
    img.addEventListener('load', () => figure?.classList.add('is-loaded'), { once: true })
    img.addEventListener('error', () => figure?.classList.add('is-failed'), { once: true })
    img.src = img.dataset.src!
    delete img.dataset.src
    if (img.complete && img.naturalWidth > 0) figure?.classList.add('is-loaded')
  }
}

/** Fill `body` with the guide. Requests nothing; call opened() when the player opens it. */
export function mountWelcome(body: HTMLElement, options: WelcomeOptions = {}): Welcome {
  body.classList.add('welcome-body')
  if (options.labelledBy) body.setAttribute('aria-labelledby', options.labelledBy)
  body.insertAdjacentHTML('beforeend', html())
  // The licence files are frozen resources: a pinned build links its own release's copies.
  body.querySelector('.welcome-credits > summary')?.insertAdjacentHTML('beforeend', ACCORDION_ARROW)
  for (const anchor of body.querySelectorAll<HTMLAnchorElement>('a[href^="/brand/licenses/"]')) anchor.setAttribute('href', frozenResourceURL(anchor.getAttribute('href')!))
  const author = body.querySelector<HTMLAnchorElement>('.welcome-actions a[href="https://aubreyfalconer.com"]')!
  author.querySelector('span')!.textContent = 'An Aubrey Falconer project'
  author.className = 'welcome-author'
  author.closest('nav')!.after(author)
  const credits = body.querySelector<HTMLDetailsElement>('.welcome-credits')!
  const content = credits.querySelector('.welcome-credits-body')!
  for (const [target, title, hash] of [
    ['p:first-child', 'Credits', 'credits'], ['ul', 'Licensing', 'licensing'], ['p:last-of-type', 'Terms of Service', 'TOS'],
  ]) {
    const heading = document.createElement('h4')
    heading.dataset.welcomeAnchor = hash
    heading.textContent = title
    const link = document.createElement('a')
    link.href = '#' + hash
    link.textContent = '⚭'
    link.setAttribute('aria-label', 'Link to ' + title)
    heading.append(link)
    content.querySelector(target)!.before(heading)
  }
  const reveal = () => {
    const heading = [...credits.querySelectorAll<HTMLElement>('[data-welcome-anchor]')].find(el => '#' + el.dataset.welcomeAnchor === location.hash)
    if (!heading) return
    credits.open = true
    requestAnimationFrame(() => {
      if (options.signal?.aborted) return
      if (options.where === 'lobby') {
        const inset = parseFloat(getComputedStyle(body).scrollPaddingTop) || 0
        body.scrollTop += heading.getBoundingClientRect().top - body.getBoundingClientRect().top - inset
      }
      else heading.scrollIntoView({ block: 'start' })
    })
  }
  if (options.where === 'play') {
    const openAnchor = () => {
      if (options.signal?.aborted) return
      if (!['#TOS', '#licensing', '#credits'].includes(location.hash)) return
      const lobby = document.querySelector<HTMLButtonElement>('.lobby-about')
      if (lobby?.getClientRects().length) {
        if (!document.querySelector('.lobby-sheet-about[open]')) lobby.click()
      } else {
        document.querySelector<HTMLButtonElement>('.rail-about')?.click()
        reveal()
      }
    }
    window.addEventListener('hashchange', openAnchor, { signal: options.signal })
    requestAnimationFrame(openAnchor)
  }
  window.addEventListener('hashchange', () => { if (body.getClientRects().length) reveal() }, { signal: options.signal })
  // The portal pair is in the guide only while the player's own setting has it in the rack (#1038).
  syncGear(body)
  const unparam = params.onChange(id => { if (id === gatewayGunOffered.def.id) syncGear(body) })
  options.signal?.addEventListener('abort', unparam, { once: true })
  const ring = wireRing(body.querySelector<HTMLElement>('.welcome-ring')!, RING_SHOTS, options.signal)
  return { opened: () => { loadShots(body); ring.measure(); reveal() } }
}

/** For a host that fills its body on the first deliberate open: mount and load at once. */
export function fillWelcome(body: HTMLElement, options: WelcomeOptions = {}): Welcome {
  const welcome = mountWelcome(body, options)
  welcome.opened()
  return welcome
}
