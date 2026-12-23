#!/usr/bin/env node
/*
 * Split an SVG file into separate files along one or more cuts.
 *
 *   svgvs input.svg [--line x1,y1,x2,y2] [--curve "x,y x,y x,y"] [--polyline "x,y x,y x,y"]
 *                         [--overlap n] [--crop] [--prune] [--cut] [--cut-margin n] [--out prefix]
 *
 *   --line      a straight cut through two points
 *   --curve     a smooth curved cut through two or more points
 *   --polyline  a cut of straight segments through two or more points
 *               Repeat any of these for several cuts. Values are user units
 *               or percentages of the canvas. With no cut given, the default
 *               is --line 50%,0,50%,100% (a vertical cut down the middle).
 *   --overlap   extend every piece past each cut by n user units
 *   --crop      crop each file's viewBox to its own piece
 *   --prune     delete elements wholly outside each piece, and unused definitions
 *   --cut       prune, and trim filled shapes without a stroke at the straight cuts
 *   --cut-margin  how far past a cut a trimmed shape still reaches (user units)
 *   --out       output prefix (default: the input path without .svg);
 *               writes <prefix>-1.svg, <prefix>-2.svg, ...
 */
import fs from 'node:fs';
import { splitSvg } from '../src/index.js';

function usage(message) {
  if (message) console.error('Error: ' + message + '\n');
  console.error('Usage: svgvs input.svg [--line x1,y1,x2,y2] [--curve "x,y x,y ..."] [--polyline "x,y x,y ..."] [--overlap n] [--crop] [--prune] [--cut] [--cut-margin n] [--out prefix]');
  process.exit(message ? 1 : 0);
}

// Coordinates go to splitSvg as written: it rejects what is not a number or a percentage.
function points(value, option) {
  const flat = String(value || '').split(/[\s,]+/).filter(Boolean);
  if (flat.length < 4 || flat.length % 2) usage(option + ' needs pairs of x,y values (at least two points)');
  const out = [];
  for (let i = 0; i < flat.length; i += 2) out.push([flat[i], flat[i + 1]]);
  return out;
}

function number(value, option) {
  const n = value === undefined || !value.trim() ? NaN : Number(value);
  if (!Number.isFinite(n)) usage(option + ' needs a number');
  return n;
}

const args = process.argv.slice(2);
let input = null;
let out = null;
const cuts = [];
const options = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--help' || a === '-h') usage();
  else if (a === '--line') {
    const p = points(args[++i], a);
    if (p.length !== 2) usage('--line needs four values: x1,y1,x2,y2');
    cuts.push({ points: p });
  } else if (a === '--curve') cuts.push({ points: points(args[++i], a), smooth: true });
  else if (a === '--polyline') cuts.push({ points: points(args[++i], a), smooth: false });
  else if (a === '--overlap') options.overlap = number(args[++i], a);
  else if (a === '--crop') options.crop = true;
  else if (a === '--prune') options.prune = true;
  else if (a === '--cut') options.cut = true;
  else if (a === '--cut-margin') options.cutMargin = number(args[++i], a);
  else if (a === '--out' || a === '-o') {
    out = args[++i];
    if (!out || out.startsWith('--')) usage(a + ' needs a prefix');
  }
  else if (a.startsWith('-')) usage('Unknown option ' + a);
  else if (input === null) input = a;
  else usage('Only one input file is supported');
}
if (!input) usage('No input file');
if (!cuts.length) cuts.push({ points: [['50%', 0], ['50%', '100%']] });
if (options.cutMargin !== undefined && !options.cut) console.error('Note: --cut-margin does nothing without --cut.');

try {
  const result = splitSvg(fs.readFileSync(input, 'utf8'), cuts, options);
  const prefix = out || input.replace(/\.svg$/i, '');
  result.pieces.forEach((piece, i) => {
    const file = prefix + '-' + (i + 1) + '.svg';
    fs.writeFileSync(file, piece.svg);
    const reduced = piece.removed === undefined ? '' : ', ' + piece.removed + ' removed, ' + piece.trimmed + ' trimmed';
    console.log(file + '  (' + (piece.area * 100).toFixed(1) + '% of the canvas' + reduced + ')');
  });
  if (result.reduced && !result.reduced.applied) {
    console.error('Note: nothing was removed or trimmed, because ' + result.reduced.reason + '. The pieces are clipped only.');
  }
  if (result.pieces.length < 2) console.error('Note: the cuts do not divide the canvas, so there is only one piece.');
  if (result.canvas.source === 'default') {
    console.error('Note: the SVG has no viewBox or absolute size; percentages assumed a 300x150 canvas.');
  }
} catch (err) {
  console.error('Error: ' + err.message);
  process.exit(1);
}
