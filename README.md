# Orbit

A polyrhythm sequencer that runs entirely in the browser. Five concentric rings each loop once per bar, but with different step counts, so the beats drift apart and realign. Paint beats on the rings, hear the patterns phase against each other, and share your song as a link.

Built with **HTML5, CSS3 and vanilla JavaScript**. No frameworks, no libraries, no build step.

## Run it

Open `index.html` in any modern browser. It also works when served:

```bash
npx serve .
```

### Publish on GitHub Pages

1. Push this folder to a GitHub repository.
2. Go to **Settings > Pages**, choose the `main` branch and the `/ (root)` folder, then save.
3. Your live demo appears at `https://<your-username>.github.io/<repo-name>/`.

## How to use it

- Click or drag across the rings to switch steps on or off.
- **Play** starts the loop. Tempo, key, scale and voice change live.
- **Shuffle** spreads a random number of hits evenly around each ring (Euclidean rhythms).
- **Copy link** puts your pattern in a URL. Whoever opens it hears exactly what you made.
- Each ring can have 2 to 24 steps and can be muted.

| Key | Action |
| --- | --- |
| Space | Play or pause |
| R | Shuffle |
| C | Clear |
| Arrow keys | Move around the rings (when the ring display is focused) |
| Enter | Toggle the focused step |

## What it demonstrates

| Area | Used for |
| --- | --- |
| HTML5 | Semantic layout, `<canvas>`, `<dialog>`, `<output>`, ARIA live regions, inline SVG icons |
| CSS3 | Custom properties, Grid and Flexbox, `clamp()` and `min()`, `aspect-ratio`, `backdrop-filter`, gradients, custom range sliders, `prefers-reduced-motion`, responsive layout |
| JavaScript | Web Audio look-ahead scheduler, canvas rendering at device pixel ratio, Pointer Events, state serialisation to the URL hash, localStorage, keyboard accessibility |

## How the timing works

- One bar is one revolution. A ring with `n` steps plays at phases `k / n` of the bar.
- A single phase clock converts phase to audio time. Rings never drift against each other, even when tempo or step counts change during playback.
- Notes are scheduled ahead on the Web Audio clock (140 ms look-ahead, 25 ms timer), so timing stays tight when the page is busy.
- A tempo change starts a new clock segment at the edge of what is already scheduled, which keeps phase continuous and avoids clicks or skipped beats.
- Shared links are validated: unknown values are rejected and numbers are clamped, so a malformed link can never break the app.

## Project structure

```
index.html        page structure
css/style.css     design tokens and styles
js/app.js         state, audio engine, canvas renderer, interaction
tests/            behaviour tests (jsdom)
```

## Tests

```bash
npm install
npm test
```

The tests check that rings stay phase-locked across tempo and step-count changes, that pausing stops scheduling, that Space toggles playback, and that shared links round-trip and reject hostile input.

## Browser support

Current Chrome, Edge, Firefox and Safari (desktop and mobile). Sound starts after your first click or tap, as browsers require.

## License

MIT
