# svgvs

[![npm version](https://img.shields.io/npm/v/%40johnhenry%2Fsvgvs.svg)](https://www.npmjs.com/package/@johnhenry/svgvs)
[![CI](https://github.com/johnhenry/svgvs/actions/workflows/ci.yml/badge.svg)](https://github.com/johnhenry/svgvs/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/%40johnhenry%2Fsvgvs.svg)](LICENSE)

Full documentation: [opensource.johnhenry.me/svgvs](https://opensource.johnhenry.me/svgvs/)

Scalable vector graphics visual segmentation: split an SVG into independent
SVG files along straight or curved cuts.

Each piece is the original document, byte for byte, with its content wrapped
in a group clipped to that piece. Nothing is converted, so text stays text,
strokes stay strokes, and gradients, filters, CSS and animations render
exactly as they did. The library works on strings, has no dependencies, and
runs the same in Node and in a browser.

Two options go further when asked: `prune` deletes the elements a piece does
not show, and `cut` also trims filled shapes at the cuts. See
[Removing what a piece does not show](#removing-what-a-piece-does-not-show).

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
- [Removing what a piece does not show](#removing-what-a-piece-does-not-show)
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
ending in `%` is relative to the canvas. A coordinate string must be a whole
number, optionally followed by `%` or `px`; anything else throws.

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

## Removing what a piece does not show

By default nothing is removed: every file holds the whole drawing and the clip
hides the rest. Two options take out what a piece does not need. Both are off
by default, and both keep the clip, so a reduced piece is drawn the same way a
clipped one is.

```js
const { pieces, reduced } = splitSvg(svgText, cut, { prune: true });
// pieces[0].removed: how many elements were deleted from that piece
// reduced: { applied: true, reason: null }
```

**`prune`** deletes shapes that lie wholly outside a piece (`rect`, `circle`,
`ellipse`, `line`, `polyline`, `polygon`, `path` and `image`), measured with
their transforms and the reach of their strokes, and the groups (`<g>`) that
this leaves with nothing but white space in them. It then deletes the
gradients, patterns, clip paths, masks, filters, markers and symbols that
nothing in the piece refers to any more. Everything kept is the original text,
unchanged. It works against straight and curved cuts.

**`cut`** does that, and also trims filled shapes that cross a cut, straight or
curved. The shape is rewritten as a `<path>` that stops just past the cut, with
its curves kept as curves and its other attributes as written:

```js
splitSvg(svgText, { x1: 100, y1: 0, x2: 100, y2: 100 }, { cut: true }).a;
// <rect x="40" y="10" width="120" height="80" fill="url(#sky)"/> has become
// <path fill="url(#sky)" style="fill:url(#split-clip-fill)" d="M40,10L101.118033989,10L101.118033989,90L40,90L40,10Z"/>
```

A gradient that was sized by the shape's box would squeeze into the smaller
shape, so `cut` adds a gradient that borrows the stops of the original and is
pinned to where the original shape was. The colours do not move.

A trimmed shape reaches a little past the cut (`cutMargin`, by default 0.5% of
the canvas diagonal) and the clip hides that margin. This keeps the edge of
the piece drawn by the clip alone, the same as without `cut`. With
`cutMargin: 0` shapes stop exactly on the cut; software that ignores
`clip-path` then shows a clean edge, but in a browser the edge is antialiased
twice and can look slightly lighter.

Past a curved cut the hidden edge of a trimmed shape is a line of short
straight segments, never closer to the cut than `overlap`. With `cutMargin: 0`
and no `overlap` it is the cut itself, as the same Bézier curves.

Both options are careful rather than thorough. An element is removed or
trimmed only when its position and paint can be worked out from the text;
anything else stays whole, hidden by the clip as before. And a document that
could move things in ways the text does not show (it has a `<script>` or an
event handler, or CSS that moves or resizes elements) is not reduced at all: `reduced` is then
`{ applied: false, reason: '...' }` and the pieces are the clipped ones. What
this leaves in the files is listed under
[Honest limitations](#honest-limitations).

## The visual app

A page for setting cuts by hand. From a clone of this repository:

```sh
npm start
```

then open the address it prints. Load or paste an SVG, drag the points of a
cut, drag a **+** handle to bend it, add more cuts, and download the pieces.
**Hidden parts** chooses between keeping everything under the clip, `prune`
and `cut`, and the line under the picture says how much was removed.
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
| `--prune` | Delete the elements wholly outside each piece, and the definitions nothing uses any more. |
| `--cut` | `--prune`, and trim filled shapes without a stroke at the cuts. |
| `--cut-margin n` | How far past a cut a trimmed shape still reaches, in user units. With `0`, shapes that cross a curved cut are kept whole if there is an `overlap` too. |
| `--out prefix`, `-o prefix` | Output prefix. Default: the input path without `.svg`. |

`--line`, `--curve` and `--polyline` can each be repeated. With no cut given,
the default is a vertical line down the middle. The pieces are written as
`<prefix>-1.svg`, `<prefix>-2.svg` and so on, in key order.

## API

### `splitSvg(svgText, cuts, options?)`

Returns `{ pieces, canvas, cuts }`. `pieces` is sorted by key. `cuts` is the
input with every coordinate resolved to a number. With a single cut the result
also has `a` and `b`: the two SVG strings, or `null` for a side that is empty.
With `prune` or `cut`, each piece also has `removed` and `trimmed` (counts of
elements), and the result has `reduced`: `{ applied, reason }`.

| Option | Default | Meaning |
| --- | --- | --- |
| `overlap` | `0` | Extend every piece past each cut by this many user units. A small value hides the hairline that appears between pieces put back side by side, because each piece antialiases its own edge. |
| `crop` | `false` | Set each file's `viewBox` to its piece, and scale `width` and `height` to match (units are kept). |
| `resolution` | `256` | Size of the sampling grid along the longer side. Used only when a cut has more than two points; see [Honest limitations](#honest-limitations). |
| `idBase` | `"split-clip"` | Id for the clip paths. A number is appended if the id is already used in the document. White space, control characters and `" ' < > & ( ) \` throw. |
| `uniqueIds` | `false` | Put the piece key in every added id (`split-clip-a`, `split-clip-b`), so no two pieces of one call share an added id. Use it to put several pieces inline in one HTML page. Ids already in your document are still repeated in each piece. |
| `prune` | `false` | Delete the elements wholly outside each piece, and the definitions nothing uses any more. See [Removing what a piece does not show](#removing-what-a-piece-does-not-show). |
| `cut` | `false` | `prune`, and trim filled shapes without a stroke at the cuts. |
| `cutMargin` | 0.5% of the canvas diagonal | How far past a cut a trimmed shape still reaches, in user units. With `0`, shapes that cross a curved cut are kept whole if there is an `overlap` too. |

Throws an `Error` when the input is not an SVG document (`Root element is
<html>, expected <svg>`), or a cut is malformed (`A cut needs at least two
different points`).

What is added to each file, and without `prune` or `cut` nothing else:

- one `<clipPath>` per cut, and one `<g clip-path>` per cut around the content.
  Every piece of one call uses the same clip ids unless `uniqueIds` is set, so
  without it do not put two pieces inline in one HTML page;
- `xmlns` on the root if it was missing (and `xmlns:xlink` if `xlink:` is used
  without it), so a fragment pasted from HTML becomes a file that opens on its
  own;
- with `crop`, the `viewBox`, `width` and `height` of the root;
- with `cut`, one gradient (id `<idBase>-fill`) for each gradient that had to
  be pinned in place, and `xmlns:xlink` on the root for its reference.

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
parsed into a tree and written back: svgvs only finds the root tag and its
closing tag, so comments, entities, the `DOCTYPE` and formatting all
survive untouched.

`prune` and `cut` read more: they scan the content for where each element
starts and ends, and work out each shape's outline, transform and paint. The
output is still made by cutting spans out of the original text (and, for a
trimmed shape, replacing its tag), never by writing a tree back, so what is
not removed is still byte for byte what was given.

The pieces themselves (which combinations exist, and their bounds) are worked
out exactly when every cut is a straight line, and by sampling a grid when any
cut has more than two points.

## Honest limitations

- **Unless you ask, the rest of the picture is still in every file.** Clipping
  hides geometry; it does not remove it. Software that ignores `clip-path`
  (some plotter, laser cutter and conversion tools) will show or cut the whole
  drawing, text from hidden parts is still found by search and read by screen
  readers, and each file is as large as the original. `prune` and `cut` remove
  what they safely can, and the rest of this list says what that leaves.
- **`prune` and `cut` leave in place whatever they cannot be sure of.** Text,
  `<use>`, nested `<svg>`, `<foreignObject>` and anything inside them are
  never removed, and neither is an element with a filter, a mask, an
  animation, an id that something refers to, a size given in `%` or `em`, or a
  transform, path or list of points that is not written strictly to the
  grammar (a browser ignores or cuts short what it cannot parse, so svgvs does
  not guess where such a shape is). A `<g>` is removed only when every element
  in it was removed and nothing else is written inside it: one that holds a
  comment, a `<title>` or text stays, as does one that was empty to begin
  with, one with a filter, a mask, an animation or an id that something
  refers to (a filter can paint with nothing in the group), and an `<a>`. A
  definition is deleted only if its id is plain letters,
  digits, `.`, `:`, `-` and `_`. A piece can therefore still contain hidden text and hidden
  shapes: do not rely on these options to keep one part of a drawing secret
  from the reader of another.
- **`cut` trims only filled shapes without a stroke.** A stroked shape is never
  trimmed, because the trimmed outline would draw a stroke along the cut;
  outlining strokes and text is what svgvs exists to avoid. Shapes filled with
  a pattern sized by their box, clipped by a clip path sized by their box, or
  carrying markers are kept whole too, and so are images. So is a shape whose
  fill cannot be read for certain (`var(...)`, or a value that is not plainly a
  colour inside a group filled with a gradient), one whose gradient is animated
  or styled with a transform, and a path that starts with a move that draws
  nothing when its gradient is sized by its box.
- **At some curved cuts `cut` leaves shapes whole.** That is so for `cutMargin: 0`
  with an `overlap`: past the overlap there is then no room for an
  approximation, and a Bézier curve moved sideways is not a Bézier curve. It
  is also so for a cut that crosses or touches itself, a `cutMargin` too small
  to follow the cut with 256 segments to each of its curves, a cut so tightly
  bent for its `overlap` that no edge beyond it can be found, and a curved
  outline that runs along the cut when `cutMargin` is 0. A shape that reaches
  about a hundred canvas diagonals away is left whole as well. They are still
  pruned.
- **A trimmed shape is no longer the element it was.** A `<circle>` becomes a
  `<path>`, with arcs written as Bézier curves (accurate to a few millionths
  of the radius) and numbers to twelve significant digits. A style rule that
  matched it by tag name would stop matching, and one written for `path` or
  for an attribute would start or stop, so `cut` leaves a shape whole when the
  document's CSS selects that tag, selects `path`, or uses an attribute
  selector; scripts or tools that look for `<circle>` will not find it. Along curved edges the result can differ from
  the clipped piece by a fraction of a pixel of antialiasing.
- **`cut` makes less geometry, not always a smaller file.** A path that
  follows half a circle takes more text than `<circle>` did. The saving in
  bytes comes from `prune`; `cut` is for output that should not contain the
  far side of a shape.
- **Some documents are not reduced at all.** If the document has a `<script>`,
  an event handler attribute such as `onload`, an animation of the root
  element, `vector-effect`, a stroke width that is not a plain number, a
  `<style>` with a `media` or `type` that may keep it from applying, or CSS
  with `@media` and similar blocks, `!important`, properties that move or
  resize elements, or selectors that depend on position among siblings, then
  `reduced.applied` is `false`, `reduced.reason` says which, and the pieces
  are the clipped ones. External style sheets and fonts are not read; a rule
  in one that adds a stroke or moves an element is not seen.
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
