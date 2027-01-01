import { GITHUB_ICON } from '../communityLinks'

/** Reviewed public copy: ops/ABOUT-EDITORIAL.md. Keep complete licence disclosures below. */

export const DISPATCH_ICON = '<svg class="welcome-btn-icon welcome-btn-dispatch" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M21 3L10 14"/><path d="M21 3L14.5 21L10 14L3 9.5Z"/></svg>'
const AUTHOR_ICON = '<svg class="welcome-btn-icon welcome-btn-star" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 2.5L14.3 9.7L21.5 12L14.3 14.3L12 21.5L9.7 14.3L2.5 12L9.7 9.7Z"/></svg>'
const STUDIO_ICON = '<svg class="welcome-btn-icon welcome-btn-orbit" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="4.2"/><ellipse cx="12" cy="12" rx="10" ry="3.8" transform="rotate(-24 12 12)"/></svg>'

/** The outside links: the author, the studio, and the GitHub repository/releases button. */
export const aboutLinksHtml = `<nav class="welcome-actions about-links" aria-label="About links"><a class="welcome-pill-btn" href="https://aubreyfalconer.com" target="_blank" rel="noopener">${AUTHOR_ICON}<span>Aubrey Falconer</span></a><a class="welcome-pill-btn" href="https://terranlabs.com/" target="_blank" rel="noopener">${STUDIO_ICON}<span>Terran Labs</span></a><a class="welcome-pill-btn welcome-pill-icon" href="https://github.com/terran-labs/mira" target="_blank" rel="noopener" aria-label="Source code and release history on GitHub" data-tip="Source and releases on GitHub">${GITHUB_ICON}</a></nav>`

/** Centered action pill row combining newsletter signup with author, studio, and GitHub links. */
export function welcomeActionsHtml(newsletterUrl: string): string {
  return `<nav class="welcome-actions about-links" aria-label="Links and community"><a class="welcome-pill-btn welcome-pill-newsletter" href="${newsletterUrl}" target="_blank" rel="noopener noreferrer">${DISPATCH_ICON}<span>Join the newsletter</span></a><a class="welcome-pill-btn" href="https://aubreyfalconer.com" target="_blank" rel="noopener">${AUTHOR_ICON}<span>Aubrey Falconer</span></a><a class="welcome-pill-btn" href="https://terranlabs.com/" target="_blank" rel="noopener">${STUDIO_ICON}<span>Terran Labs</span></a><a class="welcome-pill-btn welcome-pill-icon" href="https://github.com/terran-labs/mira" target="_blank" rel="noopener" aria-label="Source code and release history on GitHub" data-tip="Source and releases on GitHub">${GITHUB_ICON}</a></nav>`
}

/**
 * Credits, licensing, and terms: every bundled licence is linked (tests/core/frozen-resources.test.ts).
 * One card that opens in place, its contents inside its own border; a <details>, so keyboard and
 * screen readers have a disclosure. Welcome adds the accordion arrow.
 */
export const policyLinks = '<nav class="policy-links" aria-label="Policies"><a href="/privacy/" target="_blank" rel="noopener">Privacy</a><a href="/terms/" target="_blank" rel="noopener">Terms</a><a href="/conduct/" target="_blank" rel="noopener">Conduct</a></nav>'

export const licencesHtml = `<details class="welcome-credits"><summary><span>Credits, Licensing, and Terms of Service</span></summary><div class="welcome-credits-body">
<p>Original Syn3h and Mars Explorer game, logos and vehicle assets: Aubrey Falconer. Original assets are used with the owner's permission.</p>
<p>With warm thanks to our friend Michael.</p>
<ul><li>Three.js authors: rendering and model loaders, <a href="/brand/licenses/three.txt" target="_blank" rel="noopener">MIT</a>.</li>
<li>norio and Mirko Salm: GT-VBAO ambient occlusion math reference, <a href="/brand/licenses/three-gtvbao.txt" target="_blank" rel="noopener">MIT</a>.</li>
<li>Project Nayuki: QR format reference and test vectors, <a href="/brand/licenses/qr.txt" target="_blank" rel="noopener">MIT</a>.</li>
<li>Dimforge contributors: Rapier physics, <a href="/brand/licenses/rapier.txt" target="_blank" rel="noopener">Apache 2.0</a>.</li>
<li>cocopon: Tweakpane controls, <a href="/brand/licenses/tweakpane.txt" target="_blank" rel="noopener">MIT</a>.</li>
<li>Łukasz Dziedzic: Lato Thin, <a href="/brand/licenses/lato.txt" target="_blank" rel="noopener">SIL OFL 1.1</a>.</li>
<li>Google: Roboto Thin, <a href="/brand/licenses/roboto-apache.txt" target="_blank" rel="noopener">Apache 2.0</a>, <a href="/brand/licenses/roboto-notice.txt" target="_blank" rel="noopener">font notice</a>.</li>
<li>Barlow Project Authors: Barlow type used in the share artwork, <a href="/brand/licenses/barlow.txt" target="_blank" rel="noopener">SIL OFL 1.1</a>.</li>
<li>Marked contributors: dashboard Markdown, <a href="/brand/licenses/marked.txt" target="_blank" rel="noopener">MIT notices</a>.</li>
<li>ws contributors: development room server, <a href="/brand/licenses/ws.txt" target="_blank" rel="noopener">MIT</a>.</li></ul>
<p>All the music and sound is synthesized in your browser as you play; there are no recordings.</p>
<p>Mira records usage metrics such as which worlds and vehicles are played, device and graphics capabilities, and crash reports to help improve the game. No ads, and your data is never sold. Other players in your world can see your device type and your state or country, never closer. To hide your location, in a world: Panels, then Game, then Player & Audio, and turn off <em>Show my location to other players</em>.</p>${policyLinks}</div></details>`
/** Everything About carried that the Welcome guide still shows: the links, then credits and licences. */
export const creditsHtml = `${aboutLinksHtml}
${licencesHtml}`
