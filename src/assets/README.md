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
- Recommended: **1600 × 2000 px (4:5 portrait)**, subject centred. The photo is cropped
  with `cover`, so it fills portrait (4:5, 3:4) and square (menu) frames. Keep the important
  part in the middle 70%.
- Keep each file under ~400 KB (WebP at quality 80 is ideal).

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
