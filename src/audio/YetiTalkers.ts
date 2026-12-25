/**
 * Who among the Yetis is talking (#1087). A camp may hold a dozen; past a few voices at once the
 * ear hears only noise and a phone's audio thread pays for every one. So there is room for so
 * many, and when it is full the farthest gives way to a nearer one.
 */
interface Talker { speaker: number; away: number; stop: () => void }

export class YetiTalkers {
  private readonly talking: Talker[] = []
  get count(): number { return this.talking.length }

  /** Whether `speaker`, `away` metres off, may talk among at most `limit`. Its own last phrase ends either way. */
  makeRoom(speaker: number, away: number, limit: number): boolean {
    this.stop(speaker)
    while (this.talking.length >= limit) {
      let far = -1
      for (let i = 0; i < this.talking.length; i++) if (this.talking[i].away > (far < 0 ? away : this.talking[far].away)) far = i
      if (far < 0) return false
      this.talking.splice(far, 1)[0].stop()
    }
    return true
  }
  /** `stop` starts a short fade. The returned function says that the voice ended by itself. */
  add(speaker: number, away: number, stop: () => void): () => void {
    const talker: Talker = { speaker, away, stop }
    this.talking.push(talker)
    return () => { const i = this.talking.indexOf(talker); if (i >= 0) this.talking.splice(i, 1) }
  }
  stop(speaker: number): void {
    const i = this.talking.findIndex(t => t.speaker === speaker)
    if (i >= 0) this.talking.splice(i, 1)[0].stop()
  }
  stopAll(): void { for (const talker of this.talking.splice(0)) talker.stop() }
}
