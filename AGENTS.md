# Agent playbook

`@johnhenry/svgvs` — split an SVG into independent SVG files along straight
or curved cuts, by clipping instead of converting. Single package, Node >= 26,
`node:test` (`npm test`), ships source; no build step and no dependencies.
The library is string-in, string-out and must stay free of any DOM: that is
what lets the same file run in Node and in the browser app.

`CLAUDE.md` in this directory is a symlink to this file.

## The verification loop (before every push)

1. `npm test` — 19 tests, none of which can skip. One of them runs the CLI in
   a temporary directory.
2. `npm run examples` — each example asserts what it demonstrates.
3. `npm pack --dry-run` — read the file list: only `src/`, `bin/`, `README.md`,
   `LICENSE` and `package.json` ship. `app/`, `test/` and `examples/` do not.
4. A genuinely fresh clone:
   `git clone . /tmp/svgvs-verifyN && cd $_ && npm install && npm test && npm run examples`.
5. If `app/index.html` changed: `npm start`, open the page, and check the
   browser console. Nothing automated covers the app.
6. Commit, push, close the issue with a comment naming the commit SHA.

CI (`.github/workflows/ci.yml`) runs steps 1 to 3 in that order; match it
locally.

## Repo-specific gotchas

- **Never parse the document into a tree and serialize it back.** The contract
  is that everything except the added wrapper is the original text, byte for
  byte (the test "the original document is preserved byte for byte" and
  example 01 hold this). `parseRoot()` scans only the prolog and the root open
  tag; keep it that way.
- **Shapes inside one clip path union only if they wind the same way.** The
  overlap band is quads plus circles in a single nonzero-filled path. The
  quads come out counter-clockwise on screen, so the circle arcs use sweep
  flag `0`. Flip one and the joins become holes, which no Node test would
  notice: check overlap in a browser after touching `bandPath()`.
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

- **Cutting the geometry itself** (splitting paths, outlining strokes and
  text). svgvs clips so that nothing has to be converted; a geometric cutter
  is a different tool with different trade-offs. See the README's
  `## Honest limitations`.
- **Sanitizing input.** Scripts and external references pass through.

## Releases

`main` is the release branch. Bump `version` in `package.json` and add the
dated `CHANGELOG.md` entry in a PR; merging it publishes through
`.github/workflows/publish.yml` (npm trusted publishing, idempotent `npm view`
guard), which then creates the `v<version>` tag and GitHub Release. Don't run
`gh release create`. Don't rename `publish.yml`: npm trusted publishing is
bound to that filename.
