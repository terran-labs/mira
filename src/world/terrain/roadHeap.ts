/**
 * The queue both road searches settle their lattice from (roadArrivals.ts, monumentRoad.ts):
 * least cost first, and of equal costs the lower node, so the order never depends on how the
 * queue is laid out. One class for both, because a world is built once and the monument's
 * search then runs on code the outer roads have already made warm (#1009).
 */
export class RoadHeap {
  size = 0
  private readonly key: Float64Array
  private readonly node: Int32Array

  constructor(capacity: number) {
    this.key = new Float64Array(capacity)
    this.node = new Int32Array(capacity)
  }

  /** The cost at the head of the queue. Only while `size` is over 0. */
  get least(): number {
    return this.key[0]
  }

  push(cost: number, at: number): void {
    const { key, node } = this
    if (this.size >= key.length) return
    let a = this.size++
    while (a > 0) {
      const p = (a - 1) >> 1
      if (key[p] < cost || (key[p] === cost && node[p] <= at)) break
      key[a] = key[p]; node[a] = node[p]
      a = p
    }
    key[a] = cost; node[a] = at
  }

  /** Take the head of the queue off and return its node. */
  pop(): number {
    const { key, node } = this
    const head = node[0], n = --this.size
    if (n > 0) {
      // The last entry goes in at the head and sinks past every child that comes before it.
      const cost = key[n], at = node[n]
      let a = 0
      for (;;) {
        let m = 2 * a + 1
        if (m >= n) break
        const r = m + 1
        if (r < n && (key[r] < key[m] || (key[r] === key[m] && node[r] < node[m]))) m = r
        if (cost < key[m] || (cost === key[m] && at <= node[m])) break
        key[a] = key[m]; node[a] = node[m]
        a = m
      }
      key[a] = cost; node[a] = at
    }
    return head
  }
}
