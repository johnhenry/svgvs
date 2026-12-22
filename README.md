# svgvs

[![npm version](https://img.shields.io/npm/v/%40johnhenry%2Fsvgvs.svg)](https://www.npmjs.com/package/@johnhenry/svgvs)
[![CI](https://github.com/johnhenry/svgvs/actions/workflows/ci.yml/badge.svg)](https://github.com/johnhenry/svgvs/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/%40johnhenry%2Fsvgvs.svg)](LICENSE)

Scalable vector graphics visual segmentation: split an SVG into independent
SVG files along straight or curved cuts.

Each piece is the original document, byte for byte, with its content wrapped
in a group clipped to that piece. Nothing is converted, so text stays text,
strokes stay strokes, and gradients, filters, CSS and animations render
exactly as they did. The library works on strings, has no dependencies, and
runs the same in Node and in a browser.

```js
import { splitSvg } from '@johnhenry/svgvs';

const { pieces } = splitSvg(svgText, { x1: '50%', y1: 0, x2: '50%', y2: '100%' });
// pieces[0].svg is the left half, pieces[1].svg the right half
```

## Contents

- [Install](#install)
- [Quick start](#quick-start)
- [Cuts](#cuts)
- [Pieces](#pieces)
- [The visual app](#the-visual-app)
- [Command line](#command-line)
- [API](#api)
- [How it works](#how-it-works)
- [Honest limitations](#honest-limitations)
- [Family](#family)
- [License](#license)

## Install

```sh
npm install @johnhenry/svgvs
```

Node 26 or later. There is no build step: the package ships its source as an
ES module, with type declarations.

`@johnhenry/svgvs` is a new package. It was never published under another
name, so `0.0.0` is its first release, not a renamed one. The unscoped
`svgvs` on npm is an unrelated package by another author: always use the
scoped name, including with `npx`.

Until the first release is on npm, install from GitHub:
`npm install github:johnhenry/svgvs`.

## Quick start

```js
import fs from 'node:fs';
import { splitSvg } from '@johnhenry/svgvs';

const svgText = fs.readFileSync('poster.svg', 'utf8');

const { pieces } = splitSvg(svgText, [
  { x1: '50%', y1: 0, x2: '50%', y2: '100%' },                 // a straight line
  { points: [[0, '50%'], ['50%', '30%'], ['100%', '50%']] },   // a curve through three points
]);

pieces.forEach((piece, i) => fs.writeFileSync(`poster-${i + 1}.svg`, piece.svg));
```

Coordinates are in the SVG's user units (the units of its `viewBox`). A string
ending in `%` is relative to the canvas.

## Cuts

A cut is one of:

| Form | Meaning |
| --- | --- |
| `{ x1, y1, x2, y2 }` | A straight line through two points. |
| `{ points: [[x, y], ...] }` | A smooth curve through two or more points. |
| `{ points: [...], smooth: false }` | The same points joined by straight segments. |
| `[[x, y], ...]` or `[{ x, y }, ...]` | Shorthand for `{ points }`. |

Pass one cut, or an array of cuts.

**A cut always divides the whole picture.** It is extended straight from both
ends, along the direction it is travelling at each end, so it does not need to
reach the edges of the canvas.

**Side `a` is on the right-hand side of travel**, going from the first point
to the last, as seen on screen. For a line drawn top to bottom, `a` is the left
of the picture; draw it bottom to top and `a` is the right.

## Pieces

With one cut there are two pieces, `a` and `b`. With several cuts, each piece
is one combination of sides, named by one letter per cut: `ab` is side `a` of
the first cut and side `b` of the second. Combinations that cover none of the
canvas are left out, so two crossing cuts give four pieces and two parallel
cuts give three.

Each piece is `{ key, svg, bounds, centroid, area }`:

- `svg` is the complete document for that piece.
- `bounds` is the part of the canvas it covers, in user units.
- `centroid` is its center of mass, useful for labels.
- `area` is its fraction of the canvas, from 0 to 1.

Every file keeps the original frame by default, so the pieces line up when
stacked. Pass `crop: true` to set each file's `viewBox` to its own piece.

## The visual app

A page for setting cuts by hand. From a clone of this repository:

```sh
npm start
```

then open the address it prints. Load or paste an SVG, drag the points of a
cut, drag a **+** handle to bend it, add more cuts, and download the pieces.
The page needs the small server because it imports the library as a module,
which browsers do not allow from a `file:` address.

The app is not part of the npm package.

## Command line

```sh
npx @johnhenry/svgvs poster.svg --curve "0,50% 50%,30% 100%,50%" --line 50%,0,50%,100% --crop
```

| Option | Meaning |
| --- | --- |
| `--line x1,y1,x2,y2` | A straight cut through two points. |
| `--curve "x,y x,y ..."` | A smooth curved cut through two or more points. |
| `--polyline "x,y x,y ..."` | A cut of straight segments through two or more points. |
| `--overlap n` | Extend every piece past each cut by `n` user units. |
| `--crop` | Crop each file's `viewBox` to its own piece. |
| `--out prefix` | Output prefix. Default: the input path without `.svg`. |

`--line`, `--curve` and `--polyline` can each be repeated. With no cut given,
the default is a vertical line down the middle. The pieces are written as
`<prefix>-1.svg`, `<prefix>-2.svg` and so on, in key order.

## API

### `splitSvg(svgText, cuts, options?)`

Returns `{ pieces, canvas, cuts }`. `pieces` is sorted by key. `cuts` is the
input with every coordinate resolved to a number. With a single cut the result
also has `a` and `b`: the two SVG strings, or `null` for a side that is empty.

| Option | Default | Meaning |
| --- | --- | --- |
| `overlap` | `0` | Extend every piece past each cut by this many user units. A small value hides the hairline that appears between pieces put back side by side, because each piece antialiases its own edge. |
| `crop` | `false` | Set each file's `viewBox` to its piece, and scale `width` and `height` to match (units are kept). |
| `resolution` | `256` | Size of the sampling grid along the longer side. Used only when a cut has more than two points; see [Honest limitations](#honest-limitations). |
| `idBase` | `"split-clip"` | Id for the clip paths. A number is appended if the id is already used in the document. |

Throws an `Error` when the input is not an SVG document (`Root element is
<html>, expected <svg>`), or a cut is malformed (`A cut needs at least two
different points`).

What is added to each file, and nothing else:

- one `<clipPath>` per cut, and one `<g clip-path>` per cut around the content;
- `xmlns` on the root if it was missing (and `xmlns:xlink` if `xlink:` is used
  without it), so a fragment pasted from HTML becomes a file that opens on its
  own;
- with `crop`, the `viewBox`, `width` and `height` of the root.

### `getCanvas(svgText)`

Returns `{ x, y, width, height, source }`: the rectangle the SVG draws into,
in user units. It is the `viewBox` if there is one (`source: 'viewBox'`), else
`width` and `height` converted to pixels (`'size'`). If neither gives a size,
for example `width="100%"` with no `viewBox`, it is 300 by 150, the size
browsers use, and `source` is `'default'`. Percentages in cuts are relative to
this rectangle.

### `describeCuts(svgTextOrCanvas, cuts)`

For drawing cuts in an editor. Returns, for each cut, `{ points, smooth, d,
mids }`: `d` is the path data of the cut including its straight extensions,
and `mids` holds the midpoint of each segment (where the app puts its **+**
handles).

### `toPreview(svgText)`

Returns a copy of the SVG with `viewBox` set to the canvas and `width` and
`height` removed. It renders the same, but its box now maps exactly onto its
canvas, so a pointer position over an `<img>` of it converts to user units
with one division.

## How it works

For each cut, svgvs builds two shapes: the cut, extended far past the canvas
in both directions, closed around a distant ring one way for side `a` and the
other way for side `b`. Filled with the even-odd rule the two shapes are exact
complements, even when the cut crosses itself, so every point of the picture
is in exactly one of them.

Each output file is the original text with those shapes added as clip paths
and the content wrapped in one clipped group per cut. The document is never
parsed into a tree and written back: svgvs only finds the root tag and the
last closing tag, so comments, entities, the `DOCTYPE` and formatting all
survive untouched.

The pieces themselves (which combinations exist, and their bounds) are worked
out exactly when every cut is a straight line, and by sampling a grid when any
cut has more than two points.

## Honest limitations

- **The rest of the picture is still in every file.** Clipping hides geometry;
  it does not remove it. Software that ignores `clip-path` (some plotter,
  laser cutter and conversion tools) will show or cut the whole drawing, text
  from hidden parts is still found by search and read by screen readers, and
  each file is as large as the original. This is permanent: removing geometry
  means converting strokes and text to outlines, which is exactly what svgvs
  exists to avoid.
- **The added group can change what the document's own CSS matches.** Content
  that was a child of `<svg>` is now a child of a `<g>`, so a rule such as
  `svg > path` stops matching, and a rule such as `g { opacity: .5 }` now
  applies to the wrapper too. Selectors by class, id or descendant are not
  affected.
- **With curved cuts, pieces are found by sampling.** A piece narrower than
  one grid cell (the longer side divided by `resolution`) can be missed
  entirely, and `crop` is generous by up to one cell. Raise `resolution` if
  that matters; straight cuts are exact and do not sample.
- **A piece is a combination of sides, not a connected shape.** If a wavy cut
  crosses a straight one twice, the two separate regions on the same sides of
  both cuts are one piece, in one file. Telling them apart needs real boolean
  geometry, which svgvs does not do.

svgvs is also not a sanitizer: scripts and external references in the input
are passed through unchanged. The visual app shows untrusted SVGs through
`<img>`, where scripts do not run.

## Family

svgvs is a standalone member of the `@johnhenry` family: it has no
dependencies, and no sibling package depends on it. It shares the family's
conventions (ES module source with no build step, Node 26, `main` as the
release branch) and is listed with the others at
[opensource.johnhenry.me](https://opensource.johnhenry.me/).

## License

MIT
