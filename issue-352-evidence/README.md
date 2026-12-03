# Issue #352 — design evidence

Evidence for the design comment on issue #352. **This branch is not for
merge**: it exists so the screenshots have a stable URL in the comment.

- `src/app/proto-motion/page.tsx` — the prototype. Run `pnpm dev` and open
  `/proto-motion`. Every button is copied from its real source with its real
  class strings, so "today" is what ships on `main`.
- `light.png` / `dark.png` — the prototype at 390px, both appearances.
- `filmstrip.png` — the on-air toggle sampled live over CDP at 40/120/220/360/560ms,
  under `prefers-reduced-motion: no-preference` and `reduce`.
