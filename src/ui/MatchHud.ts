import { formatInt } from './formatNumber'
import { markedName, markedText, type MarkedPlayer } from './playerMarks'
import { setLiveText } from './liveText'
import './match-hud.css'
export interface MatchScore { name: string; score: number; you?: boolean }
export interface MatchState {
  mode: 'tag' | 'koth'
  holderName: string | null
  holderIsYou: boolean
  contested: boolean
  /** Seconds held, provided by the authoritative match state. */
  scores: readonly MatchScore[]
  target: number
  winner: string | null
  winnerColor?: string
  /** Remaining seconds from the authoritative round reset. */
  nextRoundIn?: number
}
export function matchAnnouncement(previous: MatchState | null, next: MatchState): string | null {
  if (next.mode !== 'koth') return null
  if (next.winner && next.winner !== previous?.winner) return `${next.winner} wins!`
  if (next.winner) return null
  if (next.contested && !previous?.contested) return 'Hill contested!'
  if (!next.contested && next.holderName && (next.holderName !== previous?.holderName || previous?.contested)) return next.holderIsYou ? 'You hold the hill!' : `${next.holderName} holds the hill!`
  return null
}
const compareScoreDesc = (a: MatchScore, b: MatchScore) => b.score - a.score
export function raceScores(scores: readonly MatchScore[]): MatchScore[] {
  const sorted: MatchScore[] = []
  for (let i = 0; i < scores.length; i++) {
    const row = scores[i]
    if (Number.isFinite(row.score)) sorted.push({ name: row.name, score: Math.max(0, row.score), you: row.you })
  }
  sorted.sort(compareScoreDesc)
  const top = sorted.slice(0, 3)
  let self: MatchScore | undefined
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].you) { self = sorted[i]; break }
  }
  if (self && top.indexOf(self) < 0) top.push(self)
  return top
}
export class MatchHud {
  readonly element = document.createElement('aside')
  private roster: () => readonly MarkedPlayer[] = () => []
  /** Who is in the room, so a bot's name carries its mark (playerMarks.ts). */
  setRoster(roster: () => readonly MarkedPlayer[]): void { this.roster = roster; this.rosterDirty = true }
  private readonly announcement = document.createElement('div')
  private previous: MatchState | null = null
  private active = false
  private timer?: ReturnType<typeof setTimeout>
  private rosterDirty = true
  private roundEnds = 0
  /** `round-end` on the announcement, mirrored as `is-round-end` on the shell for shell.css (no :has()). */
  private startRound(): void { this.announcement.classList.add('round-end'); this.parent.classList.add('is-round-end') }
  private endRound(): void { this.announcement.classList.remove('round-end'); this.parent.classList.remove('is-round-end') }
  private lastTick = -1
  private roundTimer?: ReturnType<typeof setInterval>
  constructor(private readonly parent: HTMLElement, private readonly countdownTick: () => void = () => {}) {
    this.element.className = 'match-hud'; this.element.hidden = true
    this.element.setAttribute('aria-label', 'King of the Hill match')
    this.announcement.className = 'match-announcement'; this.announcement.hidden = true
    this.announcement.setAttribute('role', 'status'); this.announcement.setAttribute('aria-live', 'polite')
    parent.append(this.element, this.announcement)
  }
  setState(state: MatchState | null): void {
    if (!state || state.mode !== 'koth') {
      if (!this.active) return
      this.active = false
      this.previous = null; this.rosterDirty = true
      if (!this.element.hidden) this.element.hidden = true
      if (!this.announcement.hidden) this.announcement.hidden = true
      clearTimeout(this.timer); clearInterval(this.roundTimer); this.endRound(); this.parent.classList.remove('has-match', 'match-announcing', 'is-round-end'); return
    }
    this.active = true
    const target = Math.max(1, Number.isFinite(state.target) ? state.target : 60)
    const prev = this.previous
    if (
      !this.rosterDirty && prev !== null
      && prev.holderName === state.holderName
      && prev.holderIsYou === state.holderIsYou
      && prev.contested === state.contested
      && prev.target === target
      && prev.winner === state.winner
      && prev.winnerColor === state.winnerColor
      && prev.nextRoundIn === state.nextRoundIn
      && prev.scores.length === state.scores.length
    ) {
      let sameScores = true
      for (let i = 0; i < state.scores.length; i++) {
        const a = prev.scores[i], b = state.scores[i]
        if (a.name !== b.name || a.score !== b.score || Boolean(a.you) !== Boolean(b.you)) { sameScores = false; break }
      }
      if (sameScores) return
    }
    this.rosterDirty = false
    // Copy snapshots because callers may reuse their score arrays between frames.
    const copiedScores: MatchScore[] = new Array(state.scores.length)
    for (let i = 0; i < state.scores.length; i++) {
      const row = state.scores[i]
      copiedScores[i] = { name: row.name, score: row.score, you: row.you }
    }
    const next: MatchState = { ...state, target, scores: copiedScores }
    if (next.winner) {
      if (next.winner !== prev?.winner) {this.roundEnds = performance.now() + 6000;this.lastTick=-1}
      if (typeof next.nextRoundIn === 'number' && Number.isFinite(next.nextRoundIn)) this.roundEnds = performance.now() + Math.max(0, next.nextRoundIn) * 1000
    } else { if (prev?.winner) { this.announcement.hidden = true; this.parent.classList.remove('match-announcing') } clearInterval(this.roundTimer); this.endRound(); this.announcement.style.removeProperty('--winner-color') }
    this.parent.classList.add('has-match'); if (this.element.hidden) this.element.hidden = false
    this.element.classList.toggle('is-contested', next.contested); this.element.classList.toggle('is-yours', next.holderIsYou && !next.contested)
    const title = document.createElement('strong'); title.textContent = 'King of the Hill'
    const holder = document.createElement('p'); holder.className = 'hill-holder'
    const roster = this.roster()
    holder.append(...markedText(next.winner ? `${next.winner} wins` : next.contested ? 'Contested · scoring paused' : next.holderName ? next.holderIsYou ? 'You hold the hill' : `${next.holderName} holds the hill` : 'Hill unclaimed', roster))
    const timer = document.createElement('small')
    const rawHolderScore = next.scores.find(row => next.holderIsYou ? row.you : row.name === next.holderName)?.score
    const holderScore = typeof rawHolderScore === 'number' && Number.isFinite(rawHolderScore) ? Math.max(0, rawHolderScore) : 0
    timer.textContent = next.winner ? 'Round complete' : next.contested ? `First to ${formatInt(next.target)}s wins` : next.holderName ? `${formatInt(Math.ceil(Math.max(0, next.target - holderScore)))}s to win` : `Hold for ${formatInt(next.target)}s to win`
    const race = document.createElement('div'); race.className = 'match-race'
    for (const row of raceScores(next.scores)) {
      const entry = document.createElement('div'); entry.className = 'match-score'; entry.classList.toggle('is-you', Boolean(row.you))
      const name = document.createElement('span'); name.title = `${row.name}${row.you ? ' (you)' : ''}`
      name.append(...markedName(roster.find(p => p.name === row.name) ?? { name: row.name, bot: false }, name.title))
      const score = document.createElement('span'); score.textContent = `${formatInt(Math.floor(row.score))} / ${formatInt(next.target)}s`
      const bar = document.createElement('progress'); bar.max = next.target; bar.value = Math.min(row.score, next.target); bar.setAttribute('aria-label', `${row.name}: ${score.textContent}`)
      entry.append(name, score, bar); race.append(entry)
    }
    this.element.replaceChildren(title, holder, timer, race)
    const message = matchAnnouncement(this.previous, next)
    if (next.winner) {
      clearTimeout(this.timer); this.startRound(); this.announcement.hidden = false; this.parent.classList.add('match-announcing')
      this.announcement.style.setProperty('--winner-color', CSS.supports('color', next.winnerColor ?? '') ? next.winnerColor! : '#d2d2d2')
      const title = document.createElement('strong'); title.append(...markedText(`${next.winner} wins!`, this.roster()))
      const count = document.createElement('small'); this.announcement.replaceChildren(title, count)
      // Ten times a second, for a number that changes once a second: setLiveText skips the same
      // words and edits the kept text node, so the shell's :has() rules are not re-checked.
      const tick = () => { const seconds = Math.max(0, Math.ceil((this.roundEnds - performance.now()) / 1000)); if(seconds>0&&seconds<=5&&seconds!==this.lastTick){this.lastTick=seconds;this.countdownTick()} setLiveText(count, seconds ? `Next round in ${formatInt(seconds)}` : 'Waiting for the next round') }
      clearInterval(this.roundTimer); tick(); this.roundTimer = setInterval(tick, 100)
    } else if (message) {
      this.announcement.textContent = message; this.announcement.hidden = false; this.parent.classList.add('match-announcing')
      clearTimeout(this.timer); this.timer = setTimeout(() => { this.announcement.hidden = true; this.parent.classList.remove('match-announcing') }, next.winner ? 5000 : 2800)
    }
    this.previous = next
  }
  dispose(): void { clearTimeout(this.timer); clearInterval(this.roundTimer); this.element.remove(); this.announcement.remove(); this.parent.classList.remove('has-match', 'match-announcing', 'is-round-end') }
}
