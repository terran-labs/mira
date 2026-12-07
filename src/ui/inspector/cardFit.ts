/**
 * How many cards in the sidebar's stack stay open, and how the open ones share its height. No
 * DOM: the Inspector measures, this decides, and the tests drive it directly.
 *
 * Which stay open (cardsToClose; the owner, 22 November 2026: "I should really only be able to
 * see two cards at a normal laptop screen height ... You should be more aggressive about
 * collapsing older cards"; 25 November 2026: one card at a time unless the window is very
 * tall). A lone open card must be able to show OPEN_PX (or all of itself when it is shorter);
 * two or more must each be able to show TWO_CARD_PX; and every closed card's header stays in
 * view, without the stack overflowing by more than NEAR_PX. While that fails, the card opened
 * longest ago closes, then the next. Never closed: the card just opened, one the player is
 * typing in or dragging a slider in, one holding an unsent draft. No count per screen size:
 * the count follows from the measured heights (cardFit.test.ts).
 *
 * How they share (shareHeights; "singular panels which have enough internal contents to
 * warrant it expand as far as they can when that is the only panel open"). The height left
 * after the closed headers is shared out smallest want first: a card that needs less than an
 * equal share gets all it needs, and what is left is split between the rest. A card's want is
 * all its content, including the scrollback of a growing region (the chat log), so a lone chat
 * card fills the sidebar while a short card keeps its natural height and is never stretched.
 */

/**
 * What a lone open card must be able to show: its header and about three rows. Below this, even
 * one card cannot show usefully and the stack scrolls. Two or more need TWO_CARD_PX each.
 */
export const OPEN_PX = 200
/** "Nearly fit": how far the stack may overflow before an older card closes. */
export const NEAR_PX = 24
/**
 * One card open at a time unless the window is very tall (the owner, 25 November 2026: "You
 * also need to be aggressive about closing old cards when new cards are opened. Unless the
 * viewport is very tall, I think we should only have one card open at a time."). A second card
 * stays open only when every open card can show TWO_CARD_PX (or all of itself when shorter)
 * with every other header in view: a header and about eight rows, so neither scrolls much.
 * Provisional until measured against the cards' real heights; tests read this constant.
 */
export const TWO_CARD_PX = 440

export interface FitCard {
  id: string
  open: boolean
  /** Height when closed (its header), or the fixed height of a card this rule does not move. */
  closed: number
  /** Height when open with all its content showing, a growing region's scrollback included. */
  natural: number
  /** False for a card the player is using. */
  closable: boolean
}

const EMPTY_SET: ReadonlySet<string> = new Set()
const byNaturalAsc = (a: FitCard, b: FitCard): number => a.natural - b.natural

/** The height an open card must be able to keep: OPEN_PX, or all of it when it is shorter. */
export const comfortable = (card: Pick<FitCard, 'natural' | 'closed'>, floor = OPEN_PX): number => {
  const cap = card.natural < floor ? card.natural : floor
  return card.closed > cap ? card.closed : cap
}

/** Height the stack needs with each open card at its floor. */
export function neededHeight(cards: readonly FitCard[], gap: number, closing: ReadonlySet<string> = EMPTY_SET, floor = OPEN_PX): number {
  const len = cards.length
  let total = len > 1 ? (len - 1) * gap : 0
  for (let i = 0; i < len; i++) {
    const card = cards[i]
    total += card.open && !closing.has(card.id) ? comfortable(card, floor) : card.closed
  }
  return total
}

/**
 * Ids to close, oldest first. `order` lists open card ids from opened longest ago to most
 * recent; `keep` is the card just opened. Returns fewer than needed (perhaps none) when
 * nothing else may close; the stack then scrolls, and still no card is squeezed.
 */
export function cardsToClose(cards: readonly FitCard[], order: readonly string[], available: number, gap: number, keep: string | null = null, floor = OPEN_PX, near = NEAR_PX, pair = TWO_CARD_PX): string[] {
  const closing = new Set<string>()
  const out: string[] = []
  const byId = new Map<string, FitCard>()
  let openCount = 0
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i]
    byId.set(card.id, card)
    if (card.open) openCount++
  }
  const pairFloor = floor > pair ? floor : pair
  const limit = available + near
  // With more than one card staying open, each must be able to show the larger pair floor.
  for (let i = 0; i < order.length; i++) {
    const id = order[i]
    if (neededHeight(cards, gap, closing, openCount > 1 ? pairFloor : floor) <= limit) break
    const card = byId.get(id)
    if (!card || !card.open || !card.closable || id === keep || closing.has(id)) continue
    closing.add(id)
    out.push(id)
    openCount--
  }
  return out
}

/**
 * Each open card's height, by id: the stack's height less the closed cards and the gaps,
 * shared smallest want first (see the file's comment). Never below a card's floor
 * (comfortable), so with more open than fit the stack scrolls rather than squeezing one.
 */
export function shareHeights(cards: readonly FitCard[], available: number, gap: number, floor = OPEN_PX): Map<string, number> {
  const len = cards.length
  const open: FitCard[] = []
  let space = available - (len > 1 ? (len - 1) * gap : 0)
  for (let i = 0; i < len; i++) {
    const card = cards[i]
    if (card.open) open.push(card)
    else space -= card.closed
  }
  if (open.length > 1) open.sort(byNaturalAsc)
  const heights = new Map<string, number>()
  const openLen = open.length
  for (let i = 0; i < openLen; i++) {
    const card = open[i]
    const share = Math.floor(space / (openLen - i))
    const capped = card.natural < share ? card.natural : share
    const minH = comfortable(card, floor)
    const height = minH > capped ? minH : capped
    heights.set(card.id, height)
    space -= height
  }
  return heights
}
