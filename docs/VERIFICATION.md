# Verification checklist (Windows)

Run these from the project folder in **PowerShell** or **Windows Terminal**
(in File Explorer, open the *Art of Matcha Website* folder → right-click → **Open in Terminal**).

## 1. Automated checks (about 2 minutes)

```powershell
node -v                  # v18.18 or newer (v22 recommended)
npm install              # only needed after package.json changes
npm run typecheck        # expect: no output = no type errors
npm test                 # expect: all tests passed
npm run check:assets     # expect: "no errors" (warnings are advice)
npm run build            # expect: "✓ built in …", files in dist/
npm run preview          # production build at http://localhost:4173
```

If `npm run preview` looks right, the production build is good. Stop it with **Ctrl + C**.

## 2. In the browser (`npm run dev` → http://localhost:5173)

Open DevTools with **F12** and keep the **Console** tab visible the whole time. It should stay free of red errors.
Toggle phone/tablet sizes with **Ctrl + Shift + M** (try 375, 768 and 1440 wide).

**Fonts:** headings are the elegant serif (Cormorant Garamond, italic accents in green), body text is DM Sans,
and the little handwritten notes ("ready when you are") are Caveat. If everything looks like Times/Arial,
you are offline: the fonts come from Google Fonts.

**Home**

- [ ] Scroll slowly through the hero: milk pours, ice drops, matcha, then strawberry foam. Captions appear beside
      the cup and the stage list (01–06) highlights. The header turns cream after the hero.
- [ ] "Make It Yours — From $7.50" opens the Strawberry Cloud page.
- [ ] Carousel arrows scroll the drinks; **Customize** opens that drink's page; **Add to Basket** flies a dot to
      the basket and shows a toast.
- [ ] Builder: change drink, milk, sweetness and extras. The preview cup and price update.
- [ ] Our Story images open with a reveal and drift slightly (parallax).
- [ ] Reviews arrows; Matcha Club and newsletter forms show their demo messages.

**Menu (`/menu`)**

- [ ] Filters switch categories without jumping to the top.
- [ ] The picnic basket sits at the bottom centre. Drag a photo (mouse) or the **Drag** handle (touch) into it:
      the basket glows, a sparkle pops and a miniature appears.
- [ ] The chevron collapses/expands the basket; **Open basket** opens the full basket.

**Basket**

- [ ] Drag the miniatures around; Tab to one and use the arrow keys; Enter/tap highlights its line.
- [ ] +/−, Remove and **Edit** (drinks) work; the subtotal updates; Esc closes.
- [ ] Reload the page: the basket and the miniature positions are still there.

**Product page (`/menu/strawberry-cloud`)**

- [ ] Choose Oat Milk + Extra Matcha Shot → the button shows **$9.75**; + makes it **$19.50**.

**Checkout**

- [ ] Submitting empty shows the messages and focuses the first field.
- [ ] Fill name, email and pickup time → "Creating demo order…" → confirmation; the basket is now empty.
- [ ] Reload the confirmation page: it stays. The browser Back button works everywhere.

**Accessibility quick pass:** Tab through a page and you should always see a green focus ring. With
Windows *Settings → Accessibility → Visual effects → Animation effects* turned **off**, the hero shows its
finished state and nothing animates.

## 3. Add product photos

1. One-time: `npm install --save-dev sharp`
2. `npm run photos` (the first run creates `photos-raw/products`, `photos-raw/locations`, `photos-raw/story`)
3. Copy your originals in, named after the product, e.g. `Strawberry Cloud Matcha.jpg`
4. `npm run photos` again → optimised `src/assets/products/strawberry-cloud.webp`, etc.
5. `npm run check:assets` → then restart `npm run dev`

Already have edited, correctly sized files? Copy them straight into `src/assets/products/` with the product
id as the name (the list is in `src/assets/README.md`). Missing photos keep the striped placeholder.

## 4. Add the Google Flow hero animation

1. Install ffmpeg once: `winget install Gyan.FFmpeg` (then open a new terminal).
2. Export frames:
   ```powershell
   ffmpeg -i flow-hero.mp4 -vf "fps=24,scale=1200:-1" -c:v libwebp -quality 78 src/assets/hero/frames/hero-%04d.webp
   ```
   Aim for **120–180 frames**. Lower `fps` if you get many more (e.g. a 10 s clip at `fps=15` = 150 frames).
3. `npm run check:assets` → frame count, size, total MB, any gaps.
4. Restart `npm run dev` and scroll the hero: the canvas replaces the illustrated cup automatically.
   The headline, the ending, the stage list and the progress bar keep working as before.

## 5. GitHub

1. Use your own identity for commits (once per computer):
   ```powershell
   git config --global user.name "Your Name"
   git config --global user.email "you@example.com"
   ```
   Optional: put your name on the first three commits too. This is safe because nothing has been pushed yet:
   `git rebase -r --root --exec "git commit --amend --no-edit --reset-author"`
2. Commit the lockfile so installs are reproducible: `git add package-lock.json` → `git commit -m "Add lockfile"`.
3. On github.com → **New repository** → name it `art-of-matcha` → **don't** add a README/.gitignore → Create.
4. Push:
   ```powershell
   git remote add origin https://github.com/<your-username>/art-of-matcha.git
   git push -u origin main
   ```
5. The **Actions** tab runs CI (typecheck, tests, asset check, build) on every push. A green check means it's ready to deploy.

## 6. Cloudflare

1. Create a free account at dash.cloudflare.com.
2. **Workers & Pages → Create → Import a repository** → connect GitHub → choose `art-of-matcha`.
3. Settings: build command `npm run build`, deploy command `npx wrangler deploy` (it reads `wrangler.jsonc`).
4. Deploy. You get `https://art-of-matcha.<your-subdomain>.workers.dev`. Every push to `main` redeploys.
5. Check the live site: open `/menu/strawberry-cloud` directly and press reload. It must load, not 404.
6. Custom domain (optional): the Worker → **Settings → Domains & Routes → Add custom domain**.

Deploying from your computer instead: `npx wrangler login` once, then `npm run deploy`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Port 5173 is in use` | Another dev server is running. Close it, or use the URL Vite prints. |
| New photo doesn't appear | Restart `npm run dev`; run `npm run check:assets` for naming mistakes. |
| Fonts look plain | You're offline or Google Fonts is blocked on this network. |
| `npm ci` fails in GitHub Actions | `package-lock.json` isn't committed or is out of date: run `npm install` and commit it. |
| `/menu` 404s after deploying | Make sure the deploy used `wrangler.jsonc` (it sets `not_found_handling`). |
