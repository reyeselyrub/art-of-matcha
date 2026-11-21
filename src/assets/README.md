# Photos & hero animation — drop-in folders

Add files here and they show up on the site automatically. You never need to touch
components or layout. Until a file exists, the design's striped placeholder (with its
little caption) is shown instead.

```
src/assets/
├── products/        menu + product-page photography (realistic photos)
├── locations/       café photography
├── story/           "Our Story" collage
└── hero/frames/     scroll-controlled hero animation (image sequence)
```

After adding or renaming files, restart `npm run dev` (or rebuild) so they're picked up.

**Check what's in place at any time:** `npm run check:assets`. It lists every slot and flags misspelled
names, duplicates, unsupported formats, photos that are too small, too heavy or the wrong shape, and gaps
in the hero frame sequence.

**Easiest way to add photos:** put your originals (any size, JPG/PNG/HEIC…) in `photos-raw/products/`,
`photos-raw/locations/` or `photos-raw/story/`, named after the product (`Strawberry Cloud Matcha.jpg` or
`strawberry-cloud.jpg` both work), then run `npm run photos`. It crops each one to 4:5, resizes it to
1200 × 1500 and saves an optimised WebP with the right name. Add `--smart` to crop around the most
interesting area instead of the centre. One-time setup: `npm install --save-dev sharp`.
`photos-raw/` is git-ignored, so your full-size originals stay on your computer.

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
- Recommended: **1200 × 1500 px (4:5 portrait)**, subject centred. Every slot crops with `cover`:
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
| `hero.jpg` | Home → "Find Your Little Matcha Corner" arched image (4:5) |
| `blush.jpg` | Locations page → The Blush House (4:5) |
| `greenhouse.jpg` | Locations page → The Greenhouse (4:5) |

## story/

| File | Where |
|---|---|
| `interior.jpg` | Home → Our Story, large arched image ("café interior · morning light") |
| `whisk.jpg` | Home → Our Story, small image ("whisk · close-up") |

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
- **120–180 frames** is a good balance; the hero is 600 vh tall (450 vh on mobile).
- A **square or near-square frame with a transparent or `#F5DDDE` background** blends in
  seamlessly. The canvas is `clamp(260px, 38vw, 620px)` square and the image is fitted
  inside it (`contain`).
- Frames load coarse-to-fine (every 16th first), so scrubbing works almost immediately.
- To tune the scroll length, change `heroScrollLength` in `src/config/site.ts`.
- On phones (under 820px) with more than 120 frames, every second frame is used automatically: half the
  download and memory, still smooth.
- Run `npm run check:assets` afterwards: it reports the frame count, size, total MB and any missing numbers.
