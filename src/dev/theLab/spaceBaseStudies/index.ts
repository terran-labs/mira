import './studies.css'
import { shareStudyURL, STUDY_VIEWS, studyLink, type StudyView } from './links'
import { landingPlate, materialPlate, mountPlates, railPlate } from './plates'

const views: Record<StudyView, { label: string; caption: string; drive: string }> = {
  turn: { label: 'The bend', caption: 'Follow the outer edge through the turn. Look for a smooth ribbon where sunlight crosses the deck.', drive: 'Drive the bend' },
  landing: { label: 'Upper landing', caption: 'Trace both sides of the approach into the terrace. A clean join carries both wheels and both rails through.', drive: 'Drive the landing' },
  wheel: { label: 'Wheel height', caption: 'Look along the rail face and down at the deck. Posts and joints should give the tire a clear path.', drive: 'Drive beside the rail' },
  under: { label: 'Below the deck', caption: 'Read the slab, its supports and the open span beneath from the side of the structure.', drive: 'Drive the deck above' },
}

export function mountStudies(
  panel: HTMLElement,
  landscape: HTMLElement,
  initialView: StudyView,
  signal: AbortSignal,
  actions: { select(view: StudyView): void; reset(): void },
) {
  let view = initialView
  let query = new URLSearchParams()
  const page = document.createElement('article')
  page.className = 'sbs-page'
  page.setAttribute('aria-labelledby', 'sbs-title')
  page.innerHTML = `
    <header class="sbs-header">
      <div><p class="sbs-kicker">SolarForge / Space Bases</p><h2 id="sbs-title">Design Studies</h2></div>
      <div>
        <p>From approach road to upper terrace. See where the deck should read as one surface, then take the wheel.</p>
        <div class="sbs-header-actions">
          <a data-sbs-return data-specimen>Return to workbench</a>
          <a data-sbs-share target="_blank" rel="noopener">Open shareable view</a>
        </div>
      </div>
    </header>
    <figure class="sbs-vista">
      <div data-sbs-stage></div>
      <figcaption class="sbs-vista-tools">
        <div class="sbs-angles" role="group" aria-label="Camera study">
          ${STUDY_VIEWS.map(id => `<button type="button" data-sbs-view="${id}" aria-pressed="false">${views[id].label}</button>`).join('')}
          <button type="button" data-sbs-reset>Reset view</button>
        </div>
        <div class="sbs-vista-caption">
          <p><strong data-sbs-scene>Surveying the site</strong><span data-sbs-caption></span></p>
          <a class="sbs-drive" data-sbs-drive data-specimen></a>
        </div>
      </figcaption>
    </figure>
    <nav class="sbs-jumps" aria-label="Design study sections">
      <a href="#sbs-landing">Landing</a><a href="#sbs-rail">Rail contact</a>
      <a href="#sbs-material">Concrete</a><a href="#sbs-comparison">Mobile comparison</a>
    </nav>
    <section class="sbs-study" id="sbs-landing">
      <div>
        <p class="sbs-kicker">Geometry study</p>
        <h3>Land the whole ramp</h3>
        <p>At the upper terrace, a ramp can meet the deck exactly on centre and leave both outside wheels crossing a seam. Move the ramp into the terrace across its width, then carry the rail around the join.</p>
        <p>esmini sets separate geometry error limits in plan and elevation. Use both checks here. A turn can look smooth from above and still crease where its grade changes. Compare the fixed camera with shadows on and off to see which seams follow the lighting.</p>
        <p class="sbs-sources"><a href="https://github.com/esmini/esmini/blob/master/EnvironmentSimulator/Modules/ViewerBase/roadgeom.cpp">esmini road geometry</a><a href="https://learn.microsoft.com/en-us/windows/win32/dxtecharts/common-techniques-to-improve-shadow-depth-maps">Microsoft on shadow precision</a></p>
      </div>
      <figure class="sbs-plate">${landingPlate}</figure>
    </section>
    <section class="sbs-study" id="sbs-rail">
      <div>
        <p class="sbs-kicker">Contact study</p>
        <h3>Let the tire glance off</h3>
        <p>One playtest gap looked like a turnoff and opened straight onto the shore. Carry the rail through closed edges. At genuine openings, tie the posts into the adjoining rail and preserve the full driving width.</p>
        <p>Keep a continuous contact face at wheel height and keep posts behind it. In the drive, watch the outside front tire and record vertical motion, forward speed and heading through the brush.</p>
        <p class="sbs-sources"><a href="https://highways.dot.gov/sites/fhwa.dot.gov/files/FHWA-SA-98-083.pdf#page=21">FHWA bridge rail snag points</a></p>
      </div>
      <figure class="sbs-plate">${railPlate}</figure>
    </section>
    <section class="sbs-study" id="sbs-material">
      <div>
        <p class="sbs-kicker">Material study</p>
        <h3>Read concrete at wheel height</h3>
        <p>FHWA documents broom marks about 1.5 to 3 mm deep. Use that scale for the fine finish. Keep slab joints and seams legible at driving distance and let the fine grain resolve into roughness as it recedes.</p>
        <p>Carry the same physical scale onto every ramp. The Fehrlesteg is a useful built reference for distinguishing the running surface from the supporting structure when you look back from below.</p>
        <p class="sbs-sources"><a href="https://www.fhwa.dot.gov/pavement/pubs/hif17011.pdf#page=9">FHWA concrete finishing</a><a href="https://pbr-book.org/4ed/Textures_and_Materials/Texture_Coordinate_Generation">PBRT texture coordinates</a><a href="https://google.github.io/filament/main/filament.html">Filament material model</a><a href="https://www.sbp.de/en/project/fehrlesteg/">Fehrlesteg bridge</a></p>
      </div>
      <figure class="sbs-plate" data-study-material data-distance="close">${materialPlate}</figure>
    </section>
    <section class="sbs-comparison" id="sbs-comparison">
      <div><p class="sbs-kicker">Comparison method</p><h3>Same drive, same phone</h3></div>
      <div>
        <p>The December 17 drive showed dark facets on the turns, broad bands on the pavement and rails that broke at the terrace. The drawings above illustrate proposed changes. Matched drive and mobile measurements are pending.</p>
        <ol>
          <li>On baseline and candidate, match the district, seed, light, LOD and vehicle. Save one exact eye and target per device and reuse those coordinates across builds.</li>
          <li>Capture the bend and landing on desktop and on the same phone in portrait. At wheel height repeat the frame with shadows toggled. Keep resolution, render backend and device pixel ratio fixed within each pair.</li>
          <li>After the first frame settles, repeat the same drive and report median and 95th-percentile frame times, draw calls and visible triangles. Record the device and browser alongside the results.</li>
        </ol>
      </div>
    </section>`
  page.querySelector('[data-sbs-stage]')!.append(landscape)
  panel.classList.add('sbs-active')
  signal.addEventListener('abort', () => panel.classList.remove('sbs-active'), { once: true })
  panel.prepend(page)

  const drive = page.querySelector<HTMLAnchorElement>('[data-sbs-drive]')!
  const back = page.querySelector<HTMLAnchorElement>('[data-sbs-return]')!
  const share = page.querySelector<HTMLAnchorElement>('[data-sbs-share]')!
  const caption = page.querySelector<HTMLElement>('[data-sbs-caption]')!
  const buttons = page.querySelectorAll<HTMLButtonElement>('[data-sbs-view]')
  function refresh() {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.sbsView === view))
    caption.textContent = views[view].caption
    drive.textContent = views[view].drive + ' →'
    drive.href = studyLink(query, 'drive', view)
    back.href = studyLink(query, 'workbench', view)
    share.href = shareStudyURL(query, view, new URL(location.href)).href
  }
  for (const button of buttons) button.addEventListener('click', () => {
    view = button.dataset.sbsView as StudyView
    actions.select(view)
    refresh()
  }, { signal })
  page.querySelector('[data-sbs-reset]')!.addEventListener('click', actions.reset, { signal })
  page.querySelectorAll<HTMLAnchorElement>('.sbs-sources a').forEach(link => {
    link.target = '_blank'
    link.rel = 'noopener'
  })
  mountPlates(page, signal)
  refresh()
  return {
    updateLinks(next: URLSearchParams) {
      query = next
      refresh()
    },
    setScene(label: string, seed: number) {
      page.querySelector('[data-sbs-scene]')!.textContent = `${label} · Seed ${seed}`
    },
  }
}
