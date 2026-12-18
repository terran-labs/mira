export const landingPlate = `
  <svg viewBox="0 0 480 242" role="img" aria-labelledby="sbs-landing-diagram">
    <title id="sbs-landing-diagram">Plan view of a ramp across the edge of a round terrace</title>
    <circle cx="377" cy="121" r="100" class="sbs-deck"/>
    <path d="M292 68 Q277 90 277 121 Q277 153 292 175" class="sbs-edge"/>
    <path d="M22 67H277V175H22Z" class="sbs-road" data-footprint/>
    <path d="M22 121H378" class="sbs-dash"/>
    <path d="M22 67H277 M22 175H277" class="sbs-rail" data-road-edges/>
    <path d="M277 65v112" class="sbs-dash" data-end/>
    <circle cx="277" cy="121" r="5" class="sbs-mark"/>
    <circle cx="277" cy="67" r="5" class="sbs-mark" data-corner="top"/>
    <circle cx="277" cy="175" r="5" class="sbs-mark" data-corner="bottom"/>
    <text x="30" y="52">Ramp edges</text>
    <text x="30" y="113">Centreline</text>
    <text x="421" y="147" text-anchor="end">Terrace</text>
    <text x="30" y="215">Plan view</text>
  </svg>
  <label>Ramp overlap <output data-overlap>0%</output>
    <input type="range" min="0" max="100" value="0" data-landing>
  </label>
  <figcaption data-landing-caption>At first contact the centreline reaches the terrace. Both corners still miss the perimeter.</figcaption>`

export const railPlate = `
  <svg viewBox="0 0 480 272" role="img" aria-labelledby="sbs-rail-diagram">
    <title id="sbs-rail-diagram">Cross section through the outside tire and a rail, with a shallow approach shown in plan</title>
    <path d="M28 165H319V182H28Z" class="sbs-deck"/>
    <path d="M319 182V75H330V182" class="sbs-rail"/>
    <path d="M307 165V65H319V165Z" class="sbs-contact" data-face/>
    <path d="M307 165V65" class="sbs-edge" data-face-line/>
    <g data-wheel>
      <circle cx="261" cy="119" r="46" class="sbs-wheel"/>
      <circle cx="261" cy="119" r="22" class="sbs-dash"/>
      <path d="M258 119H304" class="sbs-dash"/>
    </g>
    <circle cx="307" cy="119" r="5" class="sbs-mark" data-contact-dot/>
    <text x="30" y="43">Section at contact</text>
    <text x="30" y="125">Outside tire</text>
    <text x="342" y="87">Visible rail</text>
    <text x="342" y="121">Contact face</text>
    <path d="M28 211H452" class="sbs-rail"/>
    <path d="M212 250L318 211H448" class="sbs-trajectory"/>
    <path d="m437 205 11 6-11 6" class="sbs-trajectory"/>
    <text x="30" y="247">Shallow approach in plan</text>
  </svg>
  <label>Contact face height <output data-height>Above axle</output>
    <input type="range" min="0" max="100" value="100" data-rail>
  </label>
  <figcaption data-rail-caption>A continuous vertical face beside the tire leaves room for the vehicle to follow the rail.</figcaption>`

export const materialPlate = `
  <div class="sbs-swatch" aria-hidden="true"><span>100 mm</span></div>
  <label>Viewing distance
    <select data-material><option value="close">Close inspection</option><option value="drive">Driving view</option></select>
  </label>
  <figcaption data-material-caption>Illustrated scale. The fine surface finish reads as millimetres beside a 100 mm ruler.</figcaption>`

export function mountPlates(study: HTMLElement, signal: AbortSignal): void {
  const need = <T extends Element>(selector: string) => study.querySelector<T>(selector)!
  const landing = need<HTMLInputElement>('[data-landing]')
  landing.addEventListener('input', () => {
    const progress = Number(landing.value)
    const end = 277 + progress * 0.4
    need('[data-footprint]').setAttribute('d', `M22 67H${end}V175H22Z`)
    need('[data-road-edges]').setAttribute('d', `M22 67H${end} M22 175H${end}`)
    need('[data-end]').setAttribute('d', `M${end} 65v112`)
    study.querySelectorAll('[data-corner]').forEach(point => point.setAttribute('cx', String(end)))
    need('[data-overlap]').textContent = `${progress}%`
    need('[data-landing-caption]').textContent = progress < 40
      ? 'The centreline reaches the terrace. Both ramp corners still miss the perimeter.'
      : 'Both ramp corners now project onto the terrace. Check seam height and rail continuity across the full width.'
  }, { signal })

  const rail = need<HTMLInputElement>('[data-rail]')
  rail.addEventListener('input', () => {
    const top = 154 - Number(rail.value) * 0.89
    need('[data-face]').setAttribute('d', `M307 165V${top}H319V165Z`)
    need('[data-face-line]').setAttribute('d', `M307 165V${top}`)
    need('[data-contact-dot]').setAttribute('cy', String(Math.max(119, top)))
    const belowAxle = Math.max(0, top - 119)
    const wheelShift = 46 - Math.sqrt(46 ** 2 - belowAxle ** 2)
    need('[data-wheel]').setAttribute('transform', `translate(${wheelShift} 0)`)
    const aboveAxle = top <= 119
    need('[data-height]').textContent = aboveAxle ? 'At or above axle' : 'Below axle'
    need('[data-rail-caption]').textContent = aboveAxle
      ? 'The tire can meet the vertical face. Verify that it keeps rolling at deck height.'
      : 'A low lip can meet the tire below its axle and lift it. Verify where first contact occurs.'
  }, { signal })

  const material = need<HTMLSelectElement>('[data-material]')
  material.addEventListener('change', () => {
    need('[data-study-material]').setAttribute('data-distance', material.value)
    need('[data-material-caption]').textContent = material.value === 'drive'
      ? 'At driving distance, the fine finish resolves into an even tone. The wider slab joint remains visible.'
      : 'Illustrated scale. The fine surface finish reads as millimetres beside a 100 mm ruler.'
  }, { signal })
}
