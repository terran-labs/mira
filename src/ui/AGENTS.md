# UI and UX instructions (`src/ui/`)

Domain rules for panels, dialogs, lobby chrome, controls, and overlays. Root invariants remain in `AGENTS.md`.

## Shared chrome and modals

- Use the shared smoked-glass card chrome in `src/ui/card-chrome.css`, `src/ui/theme-halo.css`, and `src/ui/glass.css` for every modal, sheet, and overlay card. Give contents generous padding and keep surface colours and borders in the shared styles.
- Close cards with the bare upper-right X (`button.card-close` + `CARD_CLOSE` from `src/ui/cardClose.ts`); avoid custom text close buttons.
- Reuse existing domain controls and SVG icons (for example the Game card's single-row vehicle picker).
- Opening any blocking modal hides the right inspector, tooltip, and FPS meter with the normal rail transition (opacity `0`, `24 px` rightward shift, pointer events disabled; respect `prefers-reduced-motion: reduce`).
- Capture and inspect desktop and phone screenshots with any new or changed dialog open before acceptance.
- **Visual mockups mandatory on every UI, UX, or visual Question Card:** never open a Question Card asking the owner to choose between UI, UX, layout, visual, or aesthetic design options using text descriptions alone. Every option on a UI, UX, or visual Question Card MUST attach crisp visual mockups (2x Retina HTML and Chrome renders matching Mira's real chrome via `vorteo-drawing`) or real in-engine WebGPU screenshots directly on each option's `media` field.

## Scroll-revealed header rules

- Never draw a fixed always-visible `border-top` or `border-bottom` `--rule` along the seam between a fixed header and a vertically scrolling body.
- Anchor an `::after` hairline (`opacity: var(--scroll-rule-opacity, 0)`) to the fixed header, hidden at `scrollTop <= 0.5 px` and fading in linearly over `16 px` with a `120 ms ease-out` transition (instant under `prefers-reduced-motion: reduce`).
- Mark custom or new headers with `data-scroll-header-rule` (and the scroller with `data-scroll-header-body` if not the immediate next sibling) and wire `mountScrollBoundaryFades` (`src/ui/scrollBoundaryFade.ts`).
- Keep `--rule` dividers inside static non-scrolling sections unchanged.

## Motion, lobby, parameters, and assets

- Never physically move a button upward on hover (no `translateY(-...)`, negative Y `translate`, `top`, or `margin-top` hover lift anywhere in `src/ui/`). Enforced by `tests/ui/ui-polish-consistency-1353.test.ts`.
- Keep hover glow, border brightening, and tactile `:active` press feedback physically consistent across every button family using the shared tokens in `src/ui/theme-halo.css` and `src/ui/glass.css`.
- Default Glass Style is `Holodeck` (`Holodeck | Liquid | Flat`): subtle dark translucent holographic surfaces with micro-scanlines, delicate iridescent hairline border glow, and zero WebGPU glass passes; automatically disables `backdrop-filter` blur on Minimal/Low tiers (`data-gfx="0"`, `data-gfx="1"`, `data-ui-frost="off"`, `data-drive-glass="shed"`).
- Labeled text inputs use the unified pillbox field chrome (`.wi-pill-field`, `border-radius: 999px`): place the field label inside the left side of the pillbox in a smaller font than the user's input text, and integrate trailing field actions (such as Name's randomize dice) inside the right end behind a subtle vertical divider.
- Keep toggle switches restrained and refined: no loud white outer bloom on `:checked`.
- Adjacent radio and segmented selector options (`.glass-stops`, `.performance-cap-seg`, `.wi-seg`, `.wi-config-picker`) MUST render inside a shared outer highlight track encompassing the full group (`--seg-track-bg`, `--seg-track-border`), with a bolder inner highlight on the selected option (`--seg-active-bg`, `--seg-active-border`). Enforced by `tests/ui/ui-polish-consistency-1353.test.ts`.
- No slide animations, and nothing already on screen jumps when another element appears. Lobby planet cards and the Mira wordmark dissolve in place (`docs/ART-STYLE.md` Section 6); orbits ease to a stop on hover/tap and resume without jumping.
- Expose adjustable controls on `shared/params.ts`. Register lobby-only URL switches in `src/ui/brand/wordmarkFlags.ts` (shipped switches stay permanently).
- Zero bitmap asset requests in ordinary play. Curated Welcome/About WebP stills load strictly after deliberate About entry, with zero requests beforehand (`tests/ops/no-bitmaps.test.ts`, `tests/ui/about-in-play.mjs`).
- Validate UI, copy, and styling changes with `npm run typecheck`, affected tests, and a desktop plus phone browser check.
