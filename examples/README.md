# svgvs examples

Runnable, self-verifying examples. Each one asserts the behavior it
demonstrates and exits 0 on success. Everything here is the real library
working on real SVG text; nothing is rendered, so the checks are on the
output documents and the reported pieces, not on pixels.

| Example | Demonstrates |
| --- | --- |
| [`01-each-half-is-the-original-document-plus-one-clip.mjs`](./01-each-half-is-the-original-document-plus-one-clip.mjs) | `splitSvg()` does not rewrite the document: a `<text>` element that crosses the cut is still a `<text>` element in both halves, and removing the added wrapper gives back the original, byte for byte. |
| [`02-two-crossing-cuts-make-four-pieces.mjs`](./02-two-crossing-cuts-make-four-pieces.mjs) | Two crossing cuts give four pieces with exact bounds, and `crop` sets each file's `viewBox` to its quarter. Two parallel cuts give three pieces, not four: a combination of sides that covers nothing is left out. |
| [`03-a-curved-cut-still-covers-the-canvas-exactly-once.mjs`](./03-a-curved-cut-still-covers-the-canvas-exactly-once.mjs) | A curved cut is written as real cubic Béziers, a cut that stops short of the edges still divides the whole canvas, and a cut that crosses itself still gives pieces whose areas sum to exactly 1. `smooth: false` joins the same points with straight segments. |
| [`04-prune-and-cut-remove-what-a-piece-does-not-show.mjs`](./04-prune-and-cut-remove-what-a-piece-does-not-show.mjs) | `prune` deletes the elements a piece does not show and the gradients left unused; `cut` also trims a filled shape to a path that stops at a straight cut and pins its gradient where it was. Text and stroked shapes are never converted, a curved cut only prunes, and a document with a script is left clipped with the reason reported. |

## Running

```sh
npm run examples      # run all in sequence
npm run example:01    # run one
node examples/01-each-half-is-the-original-document-plus-one-clip.mjs
```

## Runtime requirements (honest edition)

These examples run under **plain Node >= 26**, no browser needed, because the
library works on strings and never touches a DOM.

What they do not cover is rendering. Whether the clipped files look right is a
question for a browser: that was checked by drawing pieces to a canvas and
comparing pixels (no pixel in two pieces without overlap; both pieces covering
the band along a curve with overlap; pieces made with `prune` identical to
clipped ones, and pieces made with `cut` identical apart from antialiasing
along curved edges), but that check is not automated in this repository. The visual app (`npm start`) is the quickest way to look for
yourself.
