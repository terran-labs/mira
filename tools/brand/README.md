# Brand exports

The game, favicon and install icons use the vector wordmark from
`src/ui/brand/LogoMark.ts`. The active manifest lists ordinary and maskable SVG
art and PNG fallbacks. The Apple touch link names a 180 px PNG. Vite emits these
assets at build time. No request-time rasterizer or image service is required.

`originals/` holds the four original Chrome renders. The build encodes their
opaque pixels as indexed PNGs. The native wrapper uses the original 512 px
render. The maskable mark uses the canonical safe-area transform.

Released filenames are immutable. The old manifest remains available, and the
Worker serves its original PNG URLs from the existing frozen archive for
production version 26.12.923, including requests without a Referer. Active
install files have separate versioned names and use static asset serving.
A change to the install files needs a new set name.

To reproduce the authored artwork using installed Chrome, run
`tools/heavy.sh npx tsx tools/brand/generate.ts /tmp/mira-brand-export`.
Use `MIRA_CHROME` to select a different Chromium executable. The command
also refreshes the dashboard vector mark. The social share card has its own
published URL.

## Archipelago invite

The game build renders Archipelago seed 11 once with the stock buggy and
Lowwing hovercraft. To reproduce the 1280 × 720 WebP separately, run
`tools/heavy.sh node tools/brand/archipelago-invite.mjs /tmp/archipelago.webp`
from the checkout, using the trunk heavy runner on a shared machine. The capture
uses installed Chrome with software WebGL 2 and blocks page network requests.
The Worker reads the image address from the requested build's HTML. Crawlers
fetch the static WebP without running game code.

The previous invite still and its source photograph live in `art/welcome/`.
The original published still URL resolves through the frozen 26.12.923 archive.
The About gallery uses the separate water splash poster.
