# App Store listing for Mira

Draft, 23 December 2026 (issue #299). Nothing here has been entered in App Store Connect.
Every field respects Apple's length limit, shown beside it. The copy follows
`release-notes/README.md` ("Writing for players") and passes the word list in
`tools/lib/public-words.mjs`.

Three things only the owner can settle are marked **Owner**.

## Name and subtitle

| Field | Limit | Text |
|---|---|---|
| Name | 30 | Mira |
| Subtitle | 30 | Tiny worlds to drive and fly |

**Owner:** if Mira ships as an update to the Mars Explorer record (Apple ID `299546162`), the
name changes from "Mars Explorer" to "Mira" in the same submission. A longer name that keeps
the lineage searchable for a while is "Mira: Mars Explorer Reborn" (26 characters). Apple
indexes the name, so the old title would still find the app.

## Promotional text (170)

Editable at any time without review, so it can follow each day's release.

> Drop onto a tiny planet, unfold your buggy's wings off a volcano rim, and meet whoever else is out there. No account. No ads. New worlds most days.

## Description (4,000)

> Mira is a shared wonderland of tiny procedural planets. Pick one from the galaxy, drop onto it, and go wherever looks interesting.
>
> Drive a buggy up a mountain and unfold its wings at the top. Fly a jet high enough to watch the world curve beneath you. Skim the sea in a hovercraft, dive under it, or roll down a waterfall inside a Zorb ball. Nothing here ends your run. Lava, deep water and long falls are places to be and to get out of.
>
> PLAY TOGETHER
> Share a link and your friends land in your world, on iPhone, iPad, Android or any modern browser. Explore side by side, tow each other out of trouble with a grapple cord, or start a round of Tag or King of the Hill. Voice chat is there when you want it and off until you ask.
>
> EVERY WORLD IS GENERATED
> Terrain, sky, water, forests, vehicles and engine sounds are all generated on your device. That is why Mira starts quickly, and why you can change gravity, weather and the sea while you are standing in them.
>
> MADE FOR YOUR IPHONE
> Edge to edge on every screen. Picture quality follows your phone's temperature and Low Power Mode so a long drive stays smooth. Game controllers work. Screenshots save straight to Photos.
>
> NO ACCOUNT, NO ADS
> Open the app and play. Your settings and your world are saved on your device. Your data is never sold.
>
> A LONG ROAD
> Mira is made by Terran Labs, and continues Mars Explorer, which first drove across an iPhone screen in 2009.

**Owner:** the last line states a date. The footage of Mars Explorer on iPhone was published on
22 January 2009; public catalogs disagree about a December 2008 launch. Read the "Original
Release Date" on the App Store Connect record and correct the line before submission. Do not
claim Mira "has been on the App Store since 2008": the listing was retired in 2015 and the
public store returns nothing for it today.

## Keywords (100)

Apple already indexes the name, subtitle and category, so none are repeated.

```
planet,explore,buggy,jet,hovercraft,multiplayer,sandbox,space,offroad,physics,friends,mars,rover
```

96 characters.

## What's New

Written per build from that day's `release-notes/days/YYYY-MM-DD.md`. Because the app loads
the live game, a store build changes only when the native shell does; most days there is no
store build at all. For the first submission:

> Mira arrives on iPhone and iPad. Full screen, tuned to your device's temperature and battery, with screenshots that save to Photos and friends one link away.

## Categories and rating

- Primary category: Games. Subcategories: Adventure, Racing.
- Price: free. No in-app purchases. No ads.
- **Owner:** the age rating comes from Apple's questionnaire, which only the account holder
  submits. The honest answers: no violence, no gambling, no mature themes; **yes** to
  unrestricted text chat and voice between players who do not know each other. Expect that last
  answer to raise the rating above the lowest tier.

## Addresses

| Field | Value |
|---|---|
| Support URL | https://mira.cc/ |
| Marketing URL | https://mira.cc/ |
| Privacy Policy URL | https://mira.cc/privacy/ |

The privacy, terms and conduct pages are served by `server/legalPages.ts`. Confirm the exact
paths against the live site before entering them.

## Screenshots

Required: the 6.9 inch iPhone set, and the 13 inch iPad set if iPad is offered. Frames must
come from the app itself on a device or simulator, landscape, and follow the filming principle
in `AGENTS.md` (vehicles already living in the scene, nothing starting on frame one).

Proposed set of six, each one thing a player does:

1. The galaxy lobby with the Mira wordmark and planets on their orbits.
2. A buggy mid-glide off a volcano rim, wings open, the planet's curve in view.
3. Jets in formation above a mountain.
4. A hovercraft crossing a lagoon at dusk.
5. Two players and a grapple cord, one towing the other out of a lava pool.
6. Under the sea, among the bioluminescent life.

Not yet captured: this Mac's simulator service needs repair, and no iPhone is connected.
