/**
 * Written notes for the UFO Studies page, as plain data with a markdown form. Measured and
 * derived facts are marked as such; anything about putting craft in the game is a proposal and
 * says so. The horizon table is computed from planet.ts, not typed by hand.
 */
import { defaultPlanetRadius, hiddenBeyond, horizonDistance, horizonTable } from '../motion/planet'

export interface NoteBlock {
  heading: string
  /** 'fact': derived from code or measured; 'proposal': a suggestion for the owner; 'choice': an open decision. */
  kind: 'fact' | 'proposal' | 'choice'
  paragraphs?: string[]
  bullets?: string[]
  table?: { head: string[]; rows: string[][] }
}

export type NoteTopic = 'arrivals' | 'behaviour' | 'tractor' | 'sound' | 'entry' | 'cost'

function horizonNote(): NoteBlock {
  const R = defaultPlanetRadius()
  const rows = horizonTable(R)
  const tops = Object.keys(rows[0].hidden)
  return {
    heading: 'Where a craft can hide',
    kind: 'fact',
    paragraphs: [
      `Mira's planets are small. The default 2 km world is drawn as a sphere of ${Math.round(R)} m radius (its true planet, 578 m, drawn at the shipped roundness of 0.75; src/world/curve.ts). Physics stays flat; the bend is only how it is drawn, so a craft is placed in ordinary world coordinates and the curve hides or shows it.`,
      'Distances along the ground. "Hidden beyond" is where a craft whose top is that high goes fully below the horizon for that eye, on a bare sphere. Hills only hide more.',
    ],
    table: { head: ['Eye', 'Horizon', ...tops.map(t => 'Hidden beyond, ' + t)], rows: rows.map(r => [r.label, r.horizon + ' m', ...tops.map(t => r.hidden[t] + ' m')]) },
  }
}

export function notesFor(topic: NoteTopic): NoteBlock[] {
  switch (topic) {
    case 'arrivals': {
      const R = defaultPlanetRadius()
      const m = (v: number) => Math.round(v / 10) * 10 + ' m'
      return [
      horizonNote(),
      {
        heading: 'What that means for each arrival',
        kind: 'fact',
        bullets: [
          `The far side is near. A driver's horizon is ${Math.round(horizonDistance(R, 2))} m off and a craft whose top is 60 m up drops out of sight about ${m(hiddenBeyond(R, 2, 60))} away, so "the far side of the planet" is any point a few hundred metres out, not 2 km.`,
          'Over the horizon works by itself: spawn the craft on the bearing a margin beyond its hiding distance and fly it level. The bend raises it over the horizon. Low and slow at the default cruise speed, it is in view for 10 to 20 seconds before it stops.',
          'Materialising needs no hiding place. It reads best inside the hiding distance, where the craft is large enough to see it form: 100 to 300 m for a saucer.',
          'A plunge from 3 km starts as a speck straight above; it is far enough to be a point, not hidden. From a driver\'s eye it is overhead, out of the usual view, which is the effect.',
          `An enormous hull cannot hide. A 300 m top stays in a driver's view to about ${m(hiddenBeyond(R, 2, 300))}, a 1500 m one to about ${m(hiddenBeyond(R, 2, 1500))}; nothing on a wrapping 2 km world is more than 1450 m away, so that is most of the map. Huge craft should materialise, or already be there, not fly in.`,
          '"Already there" needs a crest. Place the craft so a ridge hides it from the approach; the terrain\'s own height field answers that, as the lab\'s section does.',
        ],
      },
    ]
    }
    case 'behaviour': return [
      {
        heading: 'The encounter as a timeline',
        kind: 'fact',
        paragraphs: [
          'Arrive, settle, idle, sometimes act, depart, gone. Every phase has a finite length chosen when the visit is planned, so every visit ends. The plan is a pure function of a seed and a start time: asking "what is happening at time t" needs no state and no messages.',
        ],
      },
      {
        heading: 'How a room would share one',
        kind: 'proposal',
        paragraphs: [
          'Nothing new on the network. A room already shares its world seed (a world parameter in the welcome) and its clock (serverTime in the welcome and every pong, kept by the client\'s ServerClock). Cut that clock into slots of the encounter period; the seed and the slot number decide whether a visit happens and plan it. Every client computes the same visit and samples it at the same server time.',
          'The exception is mimicry: an orb copying "your" last manoeuvre would show each player something different. Shared, it copies one agreed vehicle (the host\'s, whose pose everyone already receives).',
        ],
      },
    ]
    case 'tractor': return [
      {
        heading: 'Two beams to choose between',
        kind: 'choice',
        paragraphs: [
          'The owner\'s idea, 11 December 2026: "occasionally using tractor beams to freeze the player and slightly lift them off the ground for a few seconds". The standing rule of 18 November 2026: nothing but physics moves a player for where they drove.',
        ],
        bullets: [
          'Left, (a) a real force. An upward pull of about one and a quarter times the vehicle\'s weight at the beam\'s axis, fading to nothing at its edge, damped to hold the vehicle a metre or so up. The vehicle keeps its momentum and its air control: steer and it slides out of the beam and drops; wait and it floats until the beam lets go. A heavy vehicle may not lift at all. Reads as physics, like a bot\'s tow cord.',
          'Right, (b) a full hold. The vehicle freezes, rises, and the controls do nothing for the hold\'s length. Closer to "freeze the player", and new ground under the rule: it takes the controls away.',
        ],
      },
      {
        heading: 'If (a) is chosen',
        kind: 'proposal',
        bullets: [
          'It is applied as a force in the vehicle\'s own physics step, like the tow cord, so every vehicle reacts by its own mass and air control.',
          'A craft beams only a player who is not already in liquid or upside down, and never twice in a row.',
        ],
      },
    ]
    case 'sound': return [
      {
        heading: 'What the record says about sound',
        kind: 'fact',
        paragraphs: [
          'Almost nothing. The research taxonomy (issue #630) found two reports: "almost silently" for the Hudson Valley boomerang, and a brief high squeal at Rendlesham. Every hum, drone and chord here is our design, not something reported.',
          'So silence is a voice of its own: as a craft arrives the world bed sinks by about 12 dB over a few seconds, and an instant departure brings it back in one step. The hull hum is felt more than heard: partials at 31 to 53 Hz with slow beating, and their harmonics so a phone speaker still carries it.',
        ],
      },
    ]
    case 'entry': return [
      {
        heading: 'How craft would enter a world',
        kind: 'proposal',
        bullets: [
          'Rare. One visit slot every 15 minutes of world time with a 30% chance, so about one visit an hour; huge craft about one in eight visits, staying six times as long.',
          'Worlds: all, with the class mix leaning on each: lights and orbs over the Mire at night, monoliths in Alpine and Ice haze, pyramids over Desert and Badlands, capsules low over Archipelago water. Never inside a cavern or under water.',
          'Not during a race or King of the Hill round: the visit slot is skipped.',
          'Visits never touch the player in the first release (the owner\'s brief). The tractor beam waits on the owner\'s choice above.',
        ],
      },
    ]
    case 'cost': return [
      {
        heading: 'What each effect costs and where it belongs',
        kind: 'proposal',
        paragraphs: ['Proposed rows for PRESET_TABLE in src/core/quality.ts, levels Minimal, Low, Medium, High, Ultra, Max. Not added: nothing enters the game in this issue. Frame costs are to be measured on the reference phone before any of this ships.'],
        table: {
          head: ['Parameter', 'Levels', 'What it buys'],
          rows: [
            ['ufo.visits', 'on at every level', 'The craft itself, at its LOD. One craft at a time.'],
            ['ufo.motes (count)', '0, 0, 120, 200, 260, 260', 'Condensing light. Below Medium the condense arrival becomes a fade.'],
            ['ufo.mist (wisps)', '0, 24, 48, 96, 140, 180', 'Displaced air on a pop, mist spilling from a huge hull.'],
            ['ufo.beamDust (wisps)', '0, 40, 80, 140, 220, 260', 'Dust or spray drawn up the beam.'],
            ['ufo.streak', 'on at every level', 'One quad for an instant departure.'],
            ['ufo.dissolve', 'off, off, on, on, on, on', 'The shimmer arrival\'s noise dissolve; below Medium it fades.'],
          ],
        },
      },
    ]
  }
}

/** The notes as markdown, for the page or the issue. */
export function notesMarkdown(topics: readonly NoteTopic[] = ['arrivals', 'behaviour', 'tractor', 'sound', 'entry', 'cost']): string {
  const out: string[] = []
  for (const t of topics) for (const b of notesFor(t)) {
    out.push(`### ${b.heading}${b.kind === 'proposal' ? ' (proposal)' : b.kind === 'choice' ? ' (owner\'s choice)' : ''}`, '')
    for (const p of b.paragraphs ?? []) out.push(p, '')
    for (const x of b.bullets ?? []) out.push('- ' + x)
    if (b.bullets?.length) out.push('')
    if (b.table) {
      out.push('| ' + b.table.head.join(' | ') + ' |', '|' + b.table.head.map(() => '---').join('|') + '|')
      for (const r of b.table.rows) out.push('| ' + r.join(' | ') + ' |')
      out.push('')
    }
  }
  return out.join('\n')
}

/** Render notes into an element (used inside each study's bench). */
export function renderNotes(parent: HTMLElement, topics: readonly NoteTopic[], summary = 'Notes'): HTMLDetailsElement {
  const d = document.createElement('details')
  const s = document.createElement('summary')
  s.textContent = summary
  const body = document.createElement('div')
  body.className = 'ufo-notes'
  for (const t of topics) for (const b of notesFor(t)) {
    const h = document.createElement('h5')
    h.textContent = b.heading
    if (b.kind !== 'fact') {
      const tag = document.createElement('em')
      tag.className = 'ufo-proposal'
      tag.textContent = b.kind === 'proposal' ? ' proposal' : ' owner\'s choice'
      h.append(' ', tag)
    }
    body.append(h)
    for (const p of b.paragraphs ?? []) { const e = document.createElement('p'); e.textContent = p; body.append(e) }
    if (b.bullets?.length) {
      const ul = document.createElement('ul')
      for (const x of b.bullets) { const li = document.createElement('li'); li.textContent = x; ul.append(li) }
      body.append(ul)
    }
    if (b.table) {
      const table = document.createElement('table')
      const tr = table.createTHead().insertRow()
      for (const c of b.table.head) { const th = document.createElement('th'); th.textContent = c; tr.append(th) }
      const tb = table.createTBody()
      for (const r of b.table.rows) { const row = tb.insertRow(); for (const c of r) row.insertCell().textContent = c }
      body.append(table)
    }
  }
  d.append(s, body)
  parent.append(d)
  return d
}
