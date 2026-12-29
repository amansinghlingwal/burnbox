# How the home page works

## The intro

The home page opens with a full-screen WebGL intro: **draw to decrypt** (wipe
an animated cipher matrix to reveal the 3D eye staring back from under it; it
snaps open at 60% cleared), **hold to burn** (press and hold the eye: an ember
trace runs round its lids throwing sparks, the pupil tightens and the iris
overheats), then a **GLSL burn dissolve** with an ember edge that reveals the
page. The intro and the home page draw the same eye (`eye/eye-lib.js`). As the
page is revealed the hero plays its entrance: the headline rises in 3D while it
decrypts, then the rest follows.

- It's built with hand-written GLSL on a raw WebGL canvas (`frontend/src/intro/`),
  timed with GSAP (`gsap@3.15.1`, GSAP's standard no-charge licence). There
  are no external assets, and the editorial serif (Instrument Serif, OFL) is
  self-hosted. The intro code loads only when it plays (about 7 KB gzipped).
- It plays once per browser session, only on `/`. It never plays on paste
  links, under `prefers-reduced-motion`, or without WebGL.
- **Skip intro** and **Escape** always work, and "Don't show again" is
  remembered in `localStorage` (`burnbox:intro`). `/?intro=1` replays it and
  `/?intro=0` suppresses it.
- Keyboard: **Enter** decrypts and **holding Space** burns. It's a modal
  dialog that keeps focus inside, with the page behind it inert. Focus moves
  to the page headline afterwards.
- It touches no crypto and makes no network requests.

## The scroll eye

The home page is a scroll film in seven chapters. Each
chapter is a tall section with sticky copy, and behind them one fixed WebGL
eye (`frontend/src/eye/`) acts out the story as you scroll:

| Chapter | The eye |
| --- | --- |
| Hero | shut, a glowing seam |
| Sealed in your browser | wakes beside the live demo |
| How it works | wide open; the steps light up one at a time |
| What the server can see | its iris turns to scrambled glyphs |
| The key stays after the # | a `#` glints in the pupil |
| Read once, then it burns | burns away while you watch |
| Ready to share a secret? | closed over the ashes |

The eye is 3D: a ray-traced, lit eyeball seen through the lids, drawn in one
fragment shader. In each chapter it turns to read the copy beside it, so the
iris foreshortens and the cornea's highlight slides as it moves. The
choreography is plain data in `eye/eye-state.js` (two keyframes per chapter,
unit-tested), and the eye follows the pointer and blinks now and then.
It draws only while something is moving, pauses when the tab is hidden, the
canvas is off-screen or the intro is showing, and is capped at a device-pixel
ratio of 1.5. Each chapter's copy arrives as ciphertext and decrypts letter
by letter as you scroll down (`frontend/src/decrypt/`), and scrolling back up
encrypts it again. The real text never leaves the page: each letter is hidden
while a base64url glyph is drawn over it with zero width, so nothing reflows,
and selection, find-in-page and screen readers always get the real words.
As each chapter arrives its copy swings in from depth, turned toward the eye,
and settles flat. Interface panels fade and rise once. With reduced motion or without
WebGL a still SVG eye replaces the canvas, and with reduced motion the
chapters collapse to normal height with no reveals. This code loads only on
the home page.
