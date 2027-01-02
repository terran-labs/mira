import { duration, rate, strokes } from '../../../audio/song/sevenDrops'
import { smooth } from '../worldFauna/sculpt'
import { COUNT } from './dune'

// A rib and its accompaniment may land together. Give each its own
// hand, and measure both from the same room instant as the sound.
const parts = Array.from({ length:COUNT },(_,i) => {
  const mine = strokes.filter(s=>s.player===i+1)
  return { first:Math.min(...mine.map(s=>s.start/rate)), hits:mine }
})

export function standing(player: number, elapsed: number) {
  const first = parts[player].first
  return smooth(elapsed, first-3.7, first-.75)*(1-smooth(elapsed,duration-.35,duration+1.45))
}

export function playerHands(player: number) {
  const { first, hits } = parts[player]
  const hands = [{ away:0, palm:0 }, { away:0, palm:0 }]
  let attention = 0
  function play(elapsed: number) {
    const ready = smooth(elapsed,first-.68,first-.37)*(1-smooth(elapsed,duration-.4,duration+.36))
    const rib = hands[0], pulse = hands[1]
    attention = 0
    rib.away = .065*ready
    pulse.away = .052*ready
    pulse.palm = 0
    if (!ready) return
    for (const hit of hits) {
      const t = elapsed-hit.start/rate
      if (t<-.68 || t>.53) continue
      attention = Math.max(attention,smooth(t,-.68,-.32)*(1-smooth(t,.1,.53)))
      const hand = hit.type==='Rib' ? rib : pulse
      const palm = hit.type==='Palm', tap = hit.type==='Tap'
      // Sweep the open palm across the flank while it is clear of
      // the shell. Taps stay at the front with a shorter backswing.
      if (palm) hand.palm = smooth(t,-.36,-.13)*(1-smooth(t,.115,.36))
      const swing = tap ? .055 : palm ? .19 : .155
      const wind = smooth(t,-.36,-.185)*(1-smooth(t,-.185,-.03))
      const lift = smooth(t,.027,.16)*(1-smooth(t,.16,.37))
      const land = smooth(t,-.17,-.027)*(1-smooth(t,.027,.16))
      hand.away = (hand.away + swing*(.65+.35*hit.force)*(wind+.55*lift))*(1-land)
    }
  }
  return { hands, play, attention:()=>attention }
}
export type Hands = ReturnType<typeof playerHands>['hands']
