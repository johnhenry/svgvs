/** A coordinate in user units, or a string ending in `%` relative to the canvas. */
export type Coord = number | string;

/** A point as `[x, y]` or `{ x, y }`. */
export type PointInput = [Coord, Coord] | { x: Coord; y: Coord };

/** A straight cut through two points. */
export interface LineCut {
  x1: Coord;
  y1: Coord;
  x2: Coord;
  y2: Coord;
}

/** A cut through two or more points. */
export interface PathCut {
  points: PointInput[];
  /** Curve smoothly through the points (default `true`); `false` joins them with straight segments. */
  smooth?: boolean;
}

/** One cut: a line, a path through points, or a bare list of points. */
export type Cut = LineCut | PathCut | PointInput[];

export interface SplitOptions {
  /** Extend every piece past each cut by this many user units. Default `0`. */
  overlap?: number;
  /** Set each file's `viewBox` to its own piece. Default `false`. */
  crop?: boolean;
  /** Sampling grid size along the longer side, used only when a cut has more than two points. Default `256`. */
  resolution?: number;
  /** Id prefix for the clip paths (made unique if taken). Default `"split-clip"`. */
  idBase?: string;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The user-space rectangle the SVG draws into. */
export interface Canvas extends Bounds {
  /** Where the size came from. `"default"` means it was not given and 300 x 150 was assumed. */
  source: 'viewBox' | 'size' | 'default';
}

export interface NormalizedCut {
  points: [number, number][];
  smooth: boolean;
}

export interface Piece {
  /** One letter per cut: `"a"` or `"b"` for the side of that cut this piece is on. */
  key: string;
  /** The complete SVG document for this piece. */
  svg: string;
  /** The part of the canvas this piece covers. */
  bounds: Bounds;
  centroid: { x: number; y: number };
  /** Fraction of the canvas, 0 to 1. */
  area: number;
}

export interface SplitResult {
  /** The non-empty pieces, sorted by key. */
  pieces: Piece[];
  canvas: Canvas;
  cuts: NormalizedCut[];
  /** With a single cut only: the SVG for side a, or `null` if that side is empty. */
  a?: string | null;
  /** With a single cut only: the SVG for side b, or `null` if that side is empty. */
  b?: string | null;
}

export interface CutDescription extends NormalizedCut {
  /** Path data of the cut including its straight extensions (open, not closed). */
  d: string;
  /** The midpoint of each segment of the cut. */
  mids: [number, number][];
}

/** Split an SVG along one cut or an array of cuts. Throws on input that is not an SVG document. */
export function splitSvg(svgText: string, cuts: Cut | Cut[], options?: SplitOptions): SplitResult;

/** How cuts look on the canvas, for drawing them in an editor. */
export function describeCuts(svgTextOrCanvas: string | Canvas, cuts: Cut | Cut[]): CutDescription[];

/** The user-space rectangle the SVG draws into. */
export function getCanvas(svgText: string): Canvas;

/** A copy of the SVG with `viewBox` set and `width`/`height` removed, so its box maps exactly onto its canvas. */
export function toPreview(svgText: string): string;
