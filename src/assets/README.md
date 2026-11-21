# Photos & hero animation — drop-in folders

Add files here and they show up on the site automatically. You never need to touch
components or layout. Until a file exists, the design's striped placeholder (with its
little caption) is shown instead.

```
src/assets/
├── products/        <id>.webp (product page) + <id>.card.webp (cards/menu/search) + focus.json
├── locations/       café photography
├── story/           "Our Story" collage
└── hero/
    ├── frames/      scroll-controlled hero animation, full resolution
    └── frames-sm/   the same frames at 540px for phones (optional, made by `npm run photos`)
```

**Current status:** all 11 product photos and the 235-frame Google Flow hero animation are in place.
To update any of them, replace the originals in `photos-raw/` and run `npm run photos`.

After adding or renaming files, restart `npm run dev` (or rebuild) so they're picked up.

**Check what's in place at any time:** `npm run check:assets`. It lists every slot and flags misspelled
names, duplicates, unsupported formats, photos that are too small, too heavy or the wrong shape, and gaps
in the hero frame sequence.

**Easiest way to add photos:** put your originals (any size, JPG/PNG/HEIC…) in `photos-raw/products/`,
`photos-raw/locations/`, `photos-raw/story/` or `photos-raw/frames/`, named after the product
(`Strawberry Cloud Matcha.jpg`, `strawberry-cloud.jpg` and `Strawberry_Cloud_Matcha_90c528ba_2K.jpg` all
work), then run `npm run photos`. For each product it:

- finds the drink or pastry in the photo and crops a 4:5 portrait around it
- saves `<id>.webp` (up to 1440×1800, for the product page) and `<id>.card.webp` (up to 960×1200, for
  cards, menu and search). It never upscales.
- records in `focus.json` where the subject sits, so the square menu crops keep it in frame

For hero frames it sorts them numerically, crops the centre square, and writes the full-resolution set
plus a 540px phone set. Unmatched or duplicate files are reported, never guessed.
One-time setup: `npm install --save-dev sharp`. `photos-raw/` is git-ignored, so your originals stay on
your computer.

## products/ — name each file after the product id

| File name | Product | Shown on |
|---|---|---|
| `strawberry-cloud.jpg` | Strawberry Cloud Matcha | home carousel, menu, product page, search |
| `blueberry-dream.jpg` | Blueberry Dream Matcha | 〃 |
| `vanilla-cloud.jpg` | Vanilla Cloud Matcha | 〃 |
| `everyday.jpg` | The Everyday Matcha | menu, product page, search |
| `honey-glow.jpg` | Honey Glow Matcha | 〃 |
| `coconut-kiss.jpg` | Coconut Kiss | 〃 |
| `dirty-little.jpg` | Dirty Little Matcha | 〃 |
| `melt-cookie.jpg` | Matcha Melt Cookie | home "Sweet" grid, menu, product page |
| `strawberry-mochi.jpg` | Strawberry Mochi | 〃 |
| `matcha-cheesecake.jpg` | Matcha Cheesecake | 〃 |
| `pink-croissant.jpg` | Pink Cloud Croissant | 〃 |

- Formats: `.jpg`, `.jpeg`, `.png`, `.webp` or `.avif`.
- Recommended originals: **at least 1440 px wide, portrait**. Every slot crops with `cover`:
  4:5 (home carousel, product page), 3:4 (home Sweets, which trims about 3% off each side) and 1:1 (menu,
  which trims about 10% off top and bottom). Keep the drink or pastry inside the **middle 80% of the height**.
- Shoot or edit on a soft, light background close to the card tints (blush pink, sage, cream) so photos sit
  naturally in the design.
- Keep each file under ~300 KB (WebP at quality 80 is ideal).

The basket deliberately keeps the **illustrated miniatures** (`features/basket/MiniArt.tsx`).
Photos are only used on the menu and product pages.

## locations/

| File | Where |
|---|---|
| `hero.jpg` | Home → "Find Your Little Matcha Corner" arched image (4:5). Optional — without it the home teaser uses `blush` |
| `blush.jpg` | Locations page → The Blush House (4:5) |
| `greenhouse.jpg` | Locations page → The Greenhouse (4:5) |

## story/

| File | Where |
|---|---|
| `interior.jpg` | Home → Our Story, large arched image ("café interior · morning light") |
| `whisk.jpg` | Home → Our Story, small image ("whisk · close-up") |

`npm run photos` also reads `photos-raw/Pictures/` and `photos-raw/Locations/` (any capitalisation) and
saves café/story photos uncropped, up to 1280px wide, as WebP. The frames switch between tall arches and wide
tablet shapes, so the framing of each photo is set in `SCENE_POSITION` in `src/assets/index.ts`.

## hero/frames/ — the scroll-controlled hero (e.g. your Google Flow animation)

When this folder contains images, the hero switches from the illustrated CSS cup to your
frame sequence on a canvas, scrubbed by scroll: the top of the page is the first frame and the
end of the hero section is the last. The headline fades, the "Meet Your New Obsession"
ending and the stage list (01 Empty cup → 06 Obsession) keep working exactly as now.

1. Export the video as numbered frames. With [ffmpeg](https://ffmpeg.org):
   ```bash
   ffmpeg -i flow-hero.mp4 -vf "fps=24,scale=1200:-1" -c:v libwebp -quality 80 src/assets/hero/frames/hero-%04d.webp
   ```
2. That's it. Frames are sorted by number (`hero-0001`, `hero-0002`, … `hero-0144`).

Tips:
- The hero area is a square, `clamp(260px, 38vw, 620px)`; landscape frames are centre-cropped to a square
  by `npm run photos`. Its edges are feathered into the blush background, so the pours enter softly from the top.
- **Which frame shows when:** `heroFrameTimeline` in `src/config/site.ts` lines the video up with the
  stage list (milk → ice → matcha → foam → obsession). Adjust it if you swap in a different video.
- **Loading:** frame 1 shows immediately as a poster; the rest load once the page is idle, coarse-to-fine
  and nearest to the visitor's scroll position first, and pause while the hero is off-screen.
  Screens that need ≤ 620 device pixels (phones, 1× laptops) or visitors with Data Saver use the 540px set.
- To tune the scroll length, change `heroScrollLength` in `src/config/site.ts`.
- On phones (under 820px) with more than 120 frames, every second frame is used automatically. Phones
  download about 2.3 MB of hero frames instead of 10.7 MB.
- Run `npm run check:assets` afterwards: it reports the frame count, size, total MB and any missing numbers.
