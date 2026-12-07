/**
 * Binary min heap of grid node indices keyed by a float, on typed arrays so a search does
 * not allocate per push. Ties pop in a fixed order (the order the sift rules leave them),
 * which keeps routes deterministic for identical inputs.
 */
export class NodeHeap {
  private nodes = new Int32Array(1024)
  private keys = new Float64Array(1024)
  size = 0

  clear(): void {
    this.size = 0
  }

  push(node: number, key: number): void {
    let nodes = this.nodes
    let keys = this.keys
    let i = this.size
    if (i === nodes.length) {
      const nextNodes = new Int32Array(i * 2)
      const nextKeys = new Float64Array(i * 2)
      nextNodes.set(nodes)
      nextKeys.set(keys)
      this.nodes = nodes = nextNodes
      this.keys = keys = nextKeys
    }
    this.size = i + 1
    while (i > 0) {
      const parent = (i - 1) >> 1
      const parentKey = keys[parent]
      if (parentKey <= key) break
      nodes[i] = nodes[parent]
      keys[i] = parentKey
      i = parent
    }
    nodes[i] = node
    keys[i] = key
  }

  /** Remove and return the node with the smallest key. Call only when size > 0. */
  pop(): number {
    const nodes = this.nodes
    const keys = this.keys
    const top = nodes[0]
    const n = --this.size
    if (n > 0) {
      const node = nodes[n]
      const key = keys[n]
      let i = 0
      for (;;) {
        let child = (i << 1) + 1
        if (child >= n) break
        let childKey = keys[child]
        const right = child + 1
        if (right < n) {
          const rightKey = keys[right]
          if (rightKey < childKey) {
            child = right
            childKey = rightKey
          }
        }
        if (childKey >= key) break
        nodes[i] = nodes[child]
        keys[i] = childKey
        i = child
      }
      nodes[i] = node
      keys[i] = key
    }
    return top
  }
}
