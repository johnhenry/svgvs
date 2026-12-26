# Changelog

## 0.2.0 (2026-12-26)

- **Changed output: `cut` also trims at curved cuts.** A filled shape without
  a stroke that crosses a cut with more than two points was kept whole; it is
  now rewritten as a `<path>` that stops just past the cut, as at a straight
  cut, and counts in `trimmed`. Both fill rules and holes are kept, and the
  piece looks the same. Past the cut the hidden edge approximates the cut
  moved out by `overlap + cutMargin`, never closer than `overlap`; with
  `cutMargin: 0` and no `overlap` it is the cut's own Bézier curves; with
  `cutMargin: 0` and an `overlap` the shape stays whole. Nothing changes
  without `cut`. To get the old result for a document with only curved cuts,
  use `prune` instead of `cut`. Closes
  [#6](https://github.com/johnhenry/svgvs/issues/6).
- **Browser tests** (`npm run test:browser`, a CI job of its own). They draw
  the pieces in Chromium to check that no pixel is in two pieces without
  overlap and that both pieces cover the whole band with it, and they drag
  handles in the app. Playwright is the first devDependency, and
  `package-lock.json` is now committed; the published package still has no
  dependencies. Closes [#3](https://github.com/johnhenry/svgvs/issues/3).
- **`uniqueIds` option.** Puts the piece key in every added id, so that pieces
  of one call can be inline in one HTML page. Off by default.
- **`prune` and `cut` remove the groups they empty.** `removed` counts them.
  A group that still holds anything, a comment or `<title>` included, is kept.
  Closes [#7](https://github.com/johnhenry/svgvs/issues/7).
- **Fixed: a comment or processing instruction containing `</svg` after the
  root** was taken for the root's closing tag, which gave invalid XML.
- **Fixed: a coordinate such as `'abc%'`** gave `NaN` and no pieces instead of
  an error. A coordinate string must now be a whole number, optionally followed
  by `%` or `px`; `'100junk'`, which was read as 100, throws.
- **Fixed: `idBase` was written unescaped.** White space, control characters
  and `" ' < > & ( ) \` now throw.
- **Fixed: the CLI ignored values it could not read.** `--overlap` and
  `--cut-margin` without a number, `--out` without a prefix and malformed
  coordinates now exit 1; `--cut-margin` without `--cut` prints a note.
- **README:** the "Full documentation" line, now that the docs section is
  live. Closes [#2](https://github.com/johnhenry/svgvs/issues/2).
- **Upgrading:** `^0.1.0` doesn't reach `0.2.0`; change the range. Without
  options the output is the same text as before. With `cut` and a curved cut,
  shapes come out trimmed; with `prune` or `cut`, `removed` is higher when
  groups were emptied, and an emptied `<g id="...">` is gone. Fix coordinate
  strings with anything after the number other than `%` or `px`, and an
  `idBase` with quotes, spaces or brackets: they throw now.

## 0.1.0 (2026-12-22)

Added in [#8](https://github.com/johnhenry/svgvs/pull/8). Nothing changes
unless one of the new options is passed: the default output is still the
original text plus the clip wrapper.

- **`prune` deletes what a piece does not show.** Shapes wholly outside a
  piece are removed, measured with their transforms and the reach of their
  strokes, and then the gradients, patterns, clip paths, masks, filters,
  markers and symbols nothing refers to any more. Works against straight and
  curved cuts. Closes [#4](https://github.com/johnhenry/svgvs/issues/4).
- **`cut` also trims filled shapes at straight cuts.** The shape becomes a
  `<path>` that stops just past the cut (`cutMargin`), with curves kept as
  curves. A gradient sized by the shape's box is pinned where it was by a new
  gradient that borrows the original's stops.
- **Both leave alone whatever they cannot be sure of**, and the clip stays, so
  a reduced piece looks like a clipped one. Text, stroked shapes, images and
  anything filtered, masked, animated or referenced are never trimmed; a
  document with a script or with CSS that moves elements is not reduced at
  all, and `result.reduced` says why. Shapes that cross a curved cut are not
  trimmed yet ([#6](https://github.com/johnhenry/svgvs/issues/6)), and groups
  left empty are kept ([#7](https://github.com/johnhenry/svgvs/issues/7)).
- **What they will not guess at.** A document with an event handler
  attribute, an animated root element, or a `<style>` limited by `media` or
  `type` is not reduced. Transforms, path data and point lists are read
  strictly, since a browser ignores or cuts short what it cannot parse. Style
  rules that reach the content through the clip group the split adds
  (`g { stroke: ... }`) are taken into account, definitions the root element
  refers to are kept, and against a curved cut `prune` allows for the
  distance between the curve and the outline it is tested with. `cut` writes
  numbers to twelve significant digits, so drawings far from the origin keep
  their place, and leaves a shape whole when a rule for `path` or an attribute
  selector would treat the new path differently.
- **New in the result:** `removed` and `trimmed` on each piece, and `reduced`
  (`{ applied, reason }`) on the result, present only when `prune` or `cut`
  was asked for.
- **`--prune`, `--cut` and `--cut-margin`** on the command line, and a
  "Hidden parts" choice in the visual app.
- **Not a privacy tool.** These options reduce files; they do not guarantee
  that nothing from the rest of the drawing remains. See the README's
  Honest limitations.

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
