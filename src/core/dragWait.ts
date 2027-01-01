/** Follow a slider locally or across the room. The first value needs no wait (#1937). */
export class DragWait {
  private key?: string
  private until = 0

  moving(key: string): boolean {
    if (key !== this.key) {
      if (this.key !== undefined) this.until = performance.now() + 400
      this.key = key
    }
    if (!this.until) return false
    if (performance.now() < this.until) return true
    this.until = 0
    return false
  }
}
