# Agent playbook

`@johnhenry/svgvs` — split an SVG into independent SVG files along straight
or curved cuts, by clipping instead of converting (and, when asked, removing
what a piece does not show). Single package, Node >= 26,
`node:test` (`npm test`), ships source; no build step and no runtime
dependencies (Playwright is the only devDependency, for `npm run test:browser`).
The library is string-in, string-out and must stay free of any DOM: that is
what lets the same file run in Node and in the browser app.

`CLAUDE.md` in this directory is a symlink to this file.

## The verification loop (before every push)

1. `npm test` — 71 tests in four files, none of which can skip. Three of them run
   the CLI in a temporary directory.
2. `npm run examples` — each example asserts what it demonstrates.
3. `npm pack --dry-run` — read the file list: only `src/`, `bin/`, `README.md`,
   `LICENSE` and `package.json` ship. `app/`, `test/` and `examples/` do not.
4. A genuinely fresh clone:
   `git clone . /tmp/svgvs-verifyN && cd $_ && npm install && npm test && npm run examples`.
5. `npm run test:browser` — draws the pieces in Chromium and counts pixels
   (`browser-tests/pixels.spec.mjs`), and drags handles in the app
   (`browser-tests/app.spec.mjs`). Once per machine:
   `npx playwright install chromium`.
6. If `app/index.html` changed: `npm start`, open the page, and check the
   browser console. The automated test covers dragging a handle and nothing
   else.
   If `src/reduce.js` changed: also compare pixels in a browser (see the
   gotcha on `prune` and `cut` below). The browser tests do that for `cut` only,
   at three cuts; `drawSvg()` in `browser-tests/helpers.mjs` does the drawing.
7. Commit, push, close the issue with a comment naming the commit SHA.

CI (`.github/workflows/ci.yml`) runs steps 1 to 3 in that order, and step 5 in
a job of its own; match it locally.

`npm test` needs no install and no browser. Keep it so: `node --test` picks up
every `*.test.*` file and everything under `test/`, so browser tests live in
`browser-tests/` and are named `*.spec.mjs`.

## Repo-specific gotchas

- **Never parse the document into a tree and serialize it back.** The contract
  is that everything except the added wrapper is the original text, byte for
  byte (the test "the original document is preserved byte for byte" and
  example 01 hold this). `parseRoot()` scans only the prolog and the root open
  tag; keep it that way. `src/reduce.js` does build a tree, but only of
  offsets into the text: its output is the original text with spans cut out
  or one open tag replaced. It runs only for `prune` and `cut`.
- **`prune` and `cut` must be unable to change how a piece looks.** Every rule
  in `reduce.js` is "touch it only if the text proves it is safe; otherwise
  leave it for the clip". When adding a case, add the way it can go wrong to
  the tests "prune keeps anything whose extent it cannot be sure of" or "cut
  leaves a shape whole when trimming it could change how it looks". Then
  check in a browser: draw each piece of `test/fixtures/reduce.svg` with and
  without the option to a canvas and compare. `prune` must match exactly;
  `cut` may differ only by antialiasing on curved edges (a `<circle>` and the
  same circle as a path do not rasterize identically).
- **`reduce.js` reads no more into an attribute than a browser does.** A
  browser ignores a transform it cannot parse and draws a path only up to its
  first error, so `numberList()` and `parsePath()` are strict on purpose
  (one comma between numbers, none after a command letter, no `0x10`). Being
  lenient there puts a shape where it is not. Likewise the content of a piece
  sits inside the added `<g>`, so `analyze()` resolves styles through a
  stand-in `g`: a rule such as `g { stroke: red }` reaches everything.
- **A trimmed shape keeps its winding.** `trimSub()` clips each subpath on its
  own and joins the pieces along the cut line; that preserves the winding
  number at every point inside the half-plane, which is what keeps both
  `nonzero` and `evenodd` fills right. Merging or reordering subpaths breaks
  it.
- **At a curved cut, `src/edge.js` relies on the edge staying out of what the
  piece shows.** That is the whole proof that no winding number changes (see
  the top of the file), so `outerLine()` checks its result against the cut and
  against the flattened cut the overlap band is drawn around, instead of
  trusting how it was made. Anything doubtful returns null, which leaves
  shapes whole. `test/edge.test.js` compares winding numbers at random points;
  after a change run it with `SVGVS_RANDOM=1,250` and a few other seeds.
- **`cut` deliberately overshoots the cut** by `overlap + cutMargin`, so the
  edge of a piece is still drawn by the clip alone. Trimming exactly on the
  line antialiases the edge twice. Don't "tidy" the margin away.
- **Shapes inside one clip path union only if they wind the same way.** The
  overlap band is quads plus circles in a single nonzero-filled path. The
  quads come out counter-clockwise on screen, so the circle arcs use sweep
  flag `0`. Flip one and the joins become holes, which no Node test would
  notice: run `npm run test:browser` after touching `bandPath()`.
- **There are two ways pieces are computed, and they answer differently.**
  All-straight cuts go through `exactPieces()` (exact bounds); any cut with
  more than two points goes through `sampledPieces()` (bounds padded by one
  grid cell). A test that expects exact bounds from a curved cut is wrong.
- **A bare list of points is one cut, not a list of cuts.** `asCutList()`
  tells `[[x, y], [x, y]]` (one cut) from `[[[x, y], [x, y]]]` (a list holding
  one cut) by looking at the first element. Add a case to the test "cuts can
  be given in several forms" when adding an input shape.
- **The app cannot be opened from a `file:` address.** It imports
  `../src/index.js` as a module, so it needs `npm start`. Don't "fix" this by
  copying the library into the page.

## Definition of done

A change is done when all of the following hold, not just when tests pass:
- A regression test exists for any bug fixed.
- Anything the feature does **not** do is stated in the README's
  `## Honest limitations`, not only in an issue comment.
- `CHANGELOG.md` has an entry citing the commit/PR.
- `src/index.d.ts` matches the exports and options of `src/index.js`; nothing
  checks this automatically.
- The `examples/` index lists every example, and the docs-site section and
  Orrery planet still match the API.

## Non-goals

- **Converting what is drawn into something else** (outlining strokes and
  text, flattening filters or masks, rasterizing). svgvs clips so that nothing
  has to be converted. `cut` trims only what can be trimmed without
  converting: filled shapes with no stroke. See the README's
  `## Honest limitations`.
- **Reducing by default.** Without `prune` or `cut` the output is the original
  text plus the wrapper, and that stays the default.
- **Sanitizing input.** Scripts and external references pass through.

## Releases

`main` is the release branch. Bump `version` in `package.json` and add the
dated `CHANGELOG.md` entry in a PR; merging it publishes through
`.github/workflows/publish.yml` (npm trusted publishing, idempotent `npm view`
guard), which then creates the `v<version>` tag and GitHub Release. Don't run
`gh release create`. Don't rename `publish.yml`: npm trusted publishing is
bound to that filename.
