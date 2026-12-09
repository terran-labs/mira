// Written by tools/welcome-images.mjs from art/welcome/. Do not edit; run the tool.
export interface WelcomeShot { id: string; alt: string; colour: string; width: number; height: number; files: { width: number; url: string; bytes: number }[]; anim?: { width: number; url: string; bytes: number } }
export const WELCOME_SHOTS: readonly WelcomeShot[] = [
  {
    "id": "jet-formation-anim",
    "alt": "Jets flying in formation toward the camera above a curved world with moving plasma streaks",
    "colour": "#decaa3",
    "width": 16,
    "height": 9,
    "files": [
      {
        "width": 1280,
        "url": "/welcome/jet-formation-anim-1280.webp",
        "bytes": 16492
      }
    ]
  },
  {
    "id": "canyon-convoy-v2",
    "alt": "Multi-vehicle Badlands action at golden hour with plasma streaks, a Zorb ball, and an incoming jet",
    "colour": "#a7724e",
    "width": 16,
    "height": 9,
    "files": [
      {
        "width": 1280,
        "url": "/welcome/canyon-convoy-v2-1280.webp",
        "bytes": 48086
      }
    ]
  },
  {
    "id": "grapple-zorb-anim",
    "alt": "A Zorb-wrapped buggy towed by a glowing energy grapple behind a hovercraft in the Badlands",
    "colour": "#a56c48",
    "width": 16,
    "height": 9,
    "files": [
      {
        "width": 1280,
        "url": "/welcome/grapple-zorb-anim-1280.webp",
        "bytes": 45292
      }
    ]
  },
  {
    "id": "water-splash-anim",
    "alt": "Buggy and hovercraft plunging into Archipelago waves throwing water spray",
    "colour": "#768e99",
    "width": 16,
    "height": 9,
    "files": [
      {
        "width": 1280,
        "url": "/welcome/water-splash-anim-1280.webp",
        "bytes": 58432
      }
    ]
  },
  {
    "id": "lagoon-splash",
    "alt": "Buggy and hovercraft skipping across an Archipelago lagoon with waves and spray",
    "colour": "#738e95",
    "width": 16,
    "height": 9,
    "files": [
      {
        "width": 1280,
        "url": "/welcome/lagoon-splash-1280.webp",
        "bytes": 72294
      }
    ]
  },
  {
    "id": "lava-splash-anim",
    "alt": "Vehicles rushing along a glowing volcanic night shore with lava splashes and plasma streaks",
    "colour": "#572d1c",
    "width": 16,
    "height": 9,
    "files": [
      {
        "width": 1280,
        "url": "/welcome/lava-splash-anim-1280.webp",
        "bytes": 95902
      }
    ]
  },
  {
    "id": "jet-formation-clean",
    "alt": "Four jets flying in V-formation toward the camera above Badlands spires",
    "colour": "#dac59f",
    "width": 16,
    "height": 9,
    "files": [
      {
        "width": 1280,
        "url": "/welcome/jet-formation-clean-1280.webp",
        "bytes": 20348
      }
    ]
  }
]
