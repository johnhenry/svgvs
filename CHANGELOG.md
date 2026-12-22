# Changelog

## 0.0.0 (2026-12-22)

First npm distribution. `@johnhenry/svgvs` is a new package: it was never
published under another name, so there is no earlier version to migrate from.
The unscoped `svgvs` on npm is an unrelated package by another author.

- **`splitSvg()` splits an SVG into independent files along one or more
  cuts.** Each piece is the original document with its content wrapped in
  clipped groups; the document text is otherwise preserved byte for byte.
- **Cuts are straight lines, smooth curves through points, or polylines**,
  given in user units or percentages of the canvas, and always extended to
  divide the whole picture.
- **Several cuts give one piece per non-empty combination of sides.** Bounds
  are exact for straight cuts and sampled for curved ones.
- **`overlap` and `crop` options**, a `svgvs` command, and `getCanvas()`,
  `describeCuts()` and `toPreview()` for building an editor.
- **A visual app** (`npm start` in the repository) for setting cuts by hand.
