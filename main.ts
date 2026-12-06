// main.ts — a 3x3 Rubik's cube solver built on Herbert Kociemba's two-phase
// algorithm, implemented here from scratch.
//
// Phase 1 drives the cube into the subgroup G1 (all corners and edges oriented,
// the four middle-slice edges back in the middle slice) using any of the 18
// face turns. Phase 2 finishes it using only turns that stay inside G1
// (quarter turns of U and D, half turns of R, L, F and B). Both phases are
// depth-first iterative-deepening searches (IDA*) guided by pruning tables
// that are built at run time by breadth-first search, so the program ships
// no lookup data at all: it only carries the six face turns.
//
// The search is budgeted by node count, never by the clock, so two runs of
// the program on the same set write the same bytes.
//
// Usage: node main.ts, with MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR naming
// the set (defaults /input and /output, as the harness mounts them).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// The cube model.
//
// Corner positions 0..7: URF UFL ULB UBR DFR DLF DBL DRB.
// Edge   positions 0..11: UR UF UL UB DR DF DL DB FR FL BL BR.
// A cube is (cp, co, ep, eo): cp[i] the corner cubie sitting at position i,
// co[i] its twist (0..2); ep[i] the edge cubie at position i, eo[i] its flip.
// Solved: cp[i] = i, co[i] = 0, ep[i] = i, eo[i] = 0.
//
// A move number is face*3 + power, faces U R F D L B in that order; power 0
// a clockwise quarter turn, 1 a half turn, 2 a counter-clockwise quarter
// turn, each seen looking at the face. The six quarter turns below are the
// subject's own move definitions (the kit's generator/subject/cube.mjs):
// for a move m, the cubie now at position `to` came from position m.cp[to],
// picking up m.co[to] of twist, and likewise for the edges.

const FACE_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const FACE_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const FACE_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const FACE_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Compose move A followed by move B: the cubie now at `to` came from
// A.cp[B.cp[to]], picking up A.co[B.cp[to]] + B.co[to] of twist.
function composeMove(A, B) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = A.cp[B.cp[i]];
    co[i] = (A.co[B.cp[i]] + B.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = A.ep[B.ep[i]];
    eo[i] = (A.eo[B.ep[i]] + B.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves, quarter / half / counter-quarter of each face in turn.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  const base = { cp: FACE_CP[f], co: FACE_CO[f], ep: FACE_EP[f], eo: FACE_EO[f] };
  MOVES.push(base);
  MOVES.push(composeMove(base, base));
  MOVES.push(composeMove(MOVES[f * 3 + 1], base));
}

// Flat move tables, move-major: CP18[m*8+i], CO18[m*8+i], EP18[m*12+i], EO18[m*12+i].
const CP18 = new Uint8Array(18 * 8);
const CO18 = new Uint8Array(18 * 8);
const EP18 = new Uint8Array(18 * 12);
const EO18 = new Uint8Array(18 * 12);
for (let m = 0; m < 18; m++) {
  for (let i = 0; i < 8; i++) {
    CP18[m * 8 + i] = MOVES[m].cp[i];
    CO18[m * 8 + i] = MOVES[m].co[i];
  }
  for (let i = 0; i < 12; i++) {
    EP18[m * 12 + i] = MOVES[m].ep[i];
    EO18[m * 12 + i] = MOVES[m].eo[i];
  }
}

const MOVE_NAME = [];
for (let f = 0; f < 6; f++) {
  for (let p = 0; p < 3; p++) MOVE_NAME.push('URFDLB'[f] + ['', '2', "'"][p]);
}

// ---------------------------------------------------------------------------
// Reading a cube: the 54-letter facelet string, faces U R F D L B, nine
// facelets each, read row by row as the face is seen from outside.

const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function parseFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c0 = s[CORNER_FACELET[i][ori]];
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === c0 && cc[1] === c1 && cc[2] === c2);
    if (j < 0) return null;
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0) return null;
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates. Each one is a small number that captures one aspect of the
// cube, and each moves on its own: the new value of a coordinate after a
// move depends only on its old value and the move.
//
//   twist  0..2186  corner twists, base-3 over the first seven corners
//   flip   0..2047  edge flips, base-2 over the first eleven edges
//   slice  0..494   where the four middle-slice edges sit (combinatorial)
//   cperm  0..40319 corner permutation (Lehmer code)
//   eperm  0..40319 permutation of the eight U/D edges (Lehmer code)
//   sperm  0..23    permutation of the four middle-slice edges (Lehmer code)

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POPCNT = new Uint8Array(256);
for (let i = 0; i < 256; i++) POPCNT[i] = (i & 1) + POPCNT[i >> 1];
// CNK[n][k] = n choose k, n up to 12, k up to 4.
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([1]);
  for (let k = 1; k <= 4; k++) {
    CNK[n].push(k > n ? 0 : (CNK[n - 1][k - 1] + (CNK[n - 1][k] ?? 0)));
  }
}

function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
// Slice coordinate: the positions of the four middle-slice edges (edge
// cubies 8..11) among the twelve edge positions, ranked so the solved cube
// is 0. Colex rank of the four positions, subtracted from its maximum 494.
function sliceOf(ep) {
  let idx = 0;
  let k = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) {
      idx += CNK[i][k + 1];
      k++;
    }
  }
  return 494 - idx;
}
function permIndex(p, n) {
  let idx = 0;
  let bits = (1 << n) - 1;
  for (let i = 0; i < n; i++) {
    const v = p[i];
    idx += POPCNT[bits & ((1 << v) - 1)] * FACT[n - 1 - i];
    bits &= ~(1 << v);
  }
  return idx;
}
function cpermOf(cp) {
  return permIndex(cp, 8);
}
function epermOf(ep) {
  // The eight U/D edges live at positions 0..7 and carry cubies 0..7 while
  // the cube is in G1; read their Lehmer code there.
  let idx = 0;
  let bits = 0xff;
  for (let i = 0; i < 8; i++) {
    const v = ep[i];
    idx += POPCNT[bits & ((1 << v) - 1)] * FACT[7 - i];
    bits &= ~(1 << v);
  }
  return idx;
}
function spermOf(ep) {
  let idx = 0;
  let bits = 0xf;
  for (let i = 0; i < 4; i++) {
    const v = ep[8 + i] - 8;
    idx += POPCNT[bits & ((1 << v) - 1)] * FACT[3 - i];
    bits &= ~(1 << v);
  }
  return idx;
}

// Inverse maps: the cube that has one coordinate set and everything else solved.
function twistDigits(t) {
  const co = new Array(8).fill(0);
  let s = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    s += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
function flipDigits(f) {
  const eo = new Array(12).fill(0);
  let s = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f % 2;
    s += eo[i];
    f = (f / 2) | 0;
  }
  eo[11] = s % 2;
  return eo;
}
function slicePositions(s) {
  // Invert the colex rank: positions p0 < p1 < p2 < p3 of the slice edges.
  let j = 494 - s;
  const p = [0, 0, 0, 0];
  let n = 11;
  while (CNK[n][4] > j) n--;
  p[3] = n;
  j -= CNK[n][4];
  n = 11;
  while (CNK[n][3] > j) n--;
  p[2] = n;
  j -= CNK[n][3];
  n = 11;
  while (CNK[n][2] > j) n--;
  p[1] = n;
  j -= CNK[n][2];
  p[0] = j;
  return p;
}
function permUnrank(idx, n) {
  const items = [];
  for (let i = 0; i < n; i++) items.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    p[i] = items.splice(q, 1)[0];
  }
  return p;
}
function sliceEdges(s) {
  const p = slicePositions(s);
  const ep = new Array(12);
  let si = 0;
  let ui = 0;
  for (let i = 0; i < 12; i++) {
    if (si < 4 && i === p[si]) {
      ep[i] = 8 + si;
      si++;
    } else {
      ep[i] = ui;
      ui++;
    }
  }
  return ep;
}

// ---------------------------------------------------------------------------
// Move tables for the coordinates, built from the representative cubes:
// applying a move to the cube that carries one coordinate value and reading
// that coordinate back. twistMove[t*18+m] and friends.

let twistMove;
let flipMove;
let sliceMove;
let cpermMove;
let epermMove;
let spermMove;

function buildMoveTables() {
  twistMove = new Uint16Array(2187 * 18);
  flipMove = new Uint16Array(2048 * 18);
  sliceMove = new Uint16Array(495 * 18);
  cpermMove = new Uint16Array(40320 * 18);
  epermMove = new Uint16Array(40320 * 18);
  spermMove = new Uint8Array(24 * 18);

  for (let t = 0; t < 2187; t++) {
    const co = twistDigits(t);
    for (let m = 0; m < 18; m++) {
      const base = m * 8;
      let nt = 0;
      for (let i = 0; i < 7; i++) nt = nt * 3 + ((co[CP18[base + i]] + CO18[base + i]) % 3);
      twistMove[t * 18 + m] = nt;
    }
  }
  for (let f = 0; f < 2048; f++) {
    const eo = flipDigits(f);
    for (let m = 0; m < 18; m++) {
      const base = m * 12;
      let nf = 0;
      for (let i = 0; i < 11; i++) nf = nf * 2 + ((eo[EP18[base + i]] + EO18[base + i]) % 2);
      flipMove[f * 18 + m] = nf;
    }
  }
  for (let s = 0; s < 495; s++) {
    const ep = sliceEdges(s);
    for (let m = 0; m < 18; m++) {
      const base = m * 12;
      let idx = 0;
      let k = 0;
      for (let i = 0; i < 12; i++) {
        if (ep[EP18[base + i]] >= 8) {
          idx += CNK[i][k + 1];
          k++;
        }
      }
      sliceMove[s * 18 + m] = 494 - idx;
    }
  }
  for (let c = 0; c < 40320; c++) {
    const cp = permUnrank(c, 8);
    for (let m = 0; m < 18; m++) {
      const base = m * 8;
      let idx = 0;
      let bits = 0xff;
      for (let i = 0; i < 8; i++) {
        const v = cp[CP18[base + i]];
        idx += POPCNT[bits & ((1 << v) - 1)] * FACT[7 - i];
        bits &= ~(1 << v);
      }
      cpermMove[c * 18 + m] = idx;
    }
  }
  for (let e = 0; e < 40320; e++) {
    const p = permUnrank(e, 8);
    const ep = p.concat([8, 9, 10, 11]);
    for (let m = 0; m < 18; m++) {
      const base = m * 12;
      let idx = 0;
      let bits = 0xff;
      for (let i = 0; i < 8; i++) {
        const v = ep[EP18[base + i]];
        idx += POPCNT[bits & ((1 << v) - 1)] * FACT[7 - i];
        bits &= ~(1 << v);
      }
      epermMove[e * 18 + m] = idx;
    }
  }
  for (let s = 0; s < 24; s++) {
    const p = permUnrank(s, 4);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, p[0] + 8, p[1] + 8, p[2] + 8, p[3] + 8];
    for (let m = 0; m < 18; m++) {
      const base = m * 12;
      let idx = 0;
      let bits = 0xf;
      for (let i = 0; i < 4; i++) {
        const v = ep[EP18[base + 8 + i]] - 8;
        idx += POPCNT[bits & ((1 << v) - 1)] * FACT[3 - i];
        bits &= ~(1 << v);
      }
      spermMove[s * 18 + m] = idx;
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables: exact distances from the solved coordinate, built by
// breadth-first search over the coordinate graphs.
//
//   sliceTwistPrun[slice*2187 + twist]  phase-1 distance from (slice, twist)
//   sliceFlipPrun[slice*2048 + flip]    phase-1 distance from (slice, flip)
//   twistFlipPrun[twist*2048 + flip]    phase-1 distance from (twist, flip)
//   cpermSlicePrun[cperm*24 + sperm]    phase-2 distance from (cperm, sperm)
//   epermSlicePrun[eperm*24 + sperm]    phase-2 distance from (eperm, sperm)
//
// A pruning table's value never exceeds the true distance, so a search that
// stops when depth + table value passes its limit can never miss a solution.

let sliceTwistPrun;
let sliceFlipPrun;
let twistFlipPrun;
let cpermSlicePrun;
let epermSlicePrun;

function bfsPrune(size, next, moves, count) {
  const prun = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  prun[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = prun[s];
    for (let k = 0; k < count; k++) {
      const ns = next(s, moves[k]);
      if (prun[ns] < 0) {
        prun[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  return prun;
}

function buildPruneTables() {
  sliceTwistPrun = bfsPrune(495 * 2187, (s, m) => {
    const slice = (s / 2187) | 0;
    const twist = s % 2187;
    return sliceMove[slice * 18 + m] * 2187 + twistMove[twist * 18 + m];
  }, P1_MOVES, 18);
  sliceFlipPrun = bfsPrune(495 * 2048, (s, m) => {
    const slice = (s / 2048) | 0;
    const flip = s % 2048;
    return sliceMove[slice * 18 + m] * 2048 + flipMove[flip * 18 + m];
  }, P1_MOVES, 18);
  twistFlipPrun = bfsPrune(2187 * 2048, (s, m) => {
    const twist = (s / 2048) | 0;
    const flip = s % 2048;
    return twistMove[twist * 18 + m] * 2048 + flipMove[flip * 18 + m];
  }, P1_MOVES, 18);
  // Phase 2 moves only: quarter turns of U and D, half turns of R, L, F, B.
  const p2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
  cpermSlicePrun = bfsPrune(40320 * 24, (s, m) => {
    const c = (s / 24) | 0;
    const sp = s % 24;
    return cpermMove[c * 18 + m] * 24 + spermMove[sp * 18 + m];
  }, p2, 10);
  epermSlicePrun = bfsPrune(40320 * 24, (s, m) => {
    const e = (s / 24) | 0;
    const sp = s % 24;
    return epermMove[e * 18 + m] * 24 + spermMove[sp * 18 + m];
  }, p2, 10);
}

// ---------------------------------------------------------------------------
// Search. Node-count budgets only, so the search is deterministic.
//
// Phase 2 is an IDA* over (cperm, eperm, sperm) with the ten G1 moves,
// pruned by the two phase-2 tables. Phase 1 is an IDA* over
// (twist, flip, slice) with all 18 moves, pruned by the two phase-1 tables;
// whenever it lands in G1 it hands the cube to phase 2 with the moves it
// has left. Two moves on the same face in a row are never tried: the second
// could always be folded into the first.

const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P1_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

let nodes = 0;
let nodeLimit = Infinity;
let aborted = false;
// A single phase-2 call is never allowed to burn more than this many nodes:
// a G1 state whose shortest finish is far above its lower bound can make
// one call eat millions of nodes proving it, while the next G1 state over
// finishes cheaply. Cutting the hopeless call off loses nothing the other
// states cannot provide, and keeps the budget for them.
const P2_CALL_NODE_CAP = 300_000;
let p2Start = 0;
let p2Cutoff = false;

function phase2Heuristic(c, e, s) {
  const a = cpermSlicePrun[c * 24 + s];
  const b = epermSlicePrun[e * 24 + s];
  return a > b ? a : b;
}

// Depth-limited phase-2 search; returns the move list or null.
function dfs2(c, e, s, depth, limit, prevFace) {
  if (++nodes > nodeLimit) {
    aborted = true;
    return null;
  }
  if (nodes - p2Start > P2_CALL_NODE_CAP) {
    p2Cutoff = true;
    return null;
  }
  const h = phase2Heuristic(c, e, s);
  if (depth + h > limit) return null;
  if (h === 0) return [];
  if (depth === limit) return null;
  for (let k = 0; k < 10; k++) {
    const m = P2_MOVES[k];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    const r = dfs2(
      cpermMove[c * 18 + m],
      epermMove[e * 18 + m],
      spermMove[s * 18 + m],
      depth + 1,
      limit,
      face,
    );
    if (r !== null) {
      r.unshift(m);
      return r;
    }
    if (aborted || p2Cutoff) return null;
  }
  return null;
}

// Phase 2 with iterative deepening: the shortest completion within limit,
// or null when there is none (or the node budget ran out, flagged by
// `aborted`, or this one call ran past its own cap, flagged by `p2Cutoff`).
function phase2(c, e, s, limit) {
  const h = phase2Heuristic(c, e, s);
  p2Start = nodes;
  p2Cutoff = false;
  for (let d = h; d <= limit; d++) {
    const r = dfs2(c, e, s, 0, d, -1);
    if (r !== null) return r;
    if (aborted || p2Cutoff) return null;
  }
  return null;
}

function phase1Heuristic(tw, fl, sl) {
  const a = sliceTwistPrun[sl * 2187 + tw];
  const b = sliceFlipPrun[sl * 2048 + fl];
  const c = twistFlipPrun[tw * 2048 + fl];
  let h = a > b ? a : b;
  return c > h ? c : h;
}

// Depth-limited phase-1 search to exactly `d1Limit` moves, collecting the
// best complete solution found so far (branch and bound on the total
// length). Whenever it lands in G1 at exactly that depth it hands the cube
// to phase 2, which only returns a completion that beats the best total so
// far. G1 states reached at a shallower depth were already tried by the
// iteration for that depth, so they are not tried again here.
//
// The search is pruned by depth + phase-1 distance: a phase-1 walk that
// has not cut its distance to G1 fast enough cannot reach G1 within the
// depth limit, so the whole subtree below it is skipped. That is what
// keeps the walk cheap: the limit is the phase-1 depth (at most 12), not
// the total length, so the walk never wanders far from G1.
//
// The edge permutation is carried as a twelve-entry array, not as the
// eperm/sperm indexes: those two are only defined inside G1 (they name a
// permutation of the eight U/D edges and of the four slice edges), and a
// phase-1 move can throw a slice edge onto the U/D faces, where no such
// index exists. The corner permutation, by contrast, is defined everywhere,
// so it travels as an index. When phase 1 lands in G1 the edge indexes are
// read off the array, where they are valid again.
const EP_STACK = [];
for (let d = 0; d <= 32; d++) EP_STACK.push(new Uint8Array(12));

let bestTotal = 23;
let bestMoves = null;

function dfs1(tw, fl, sl, c, ep, depth, d1Limit, prevFace, path) {
  if (++nodes > nodeLimit) {
    aborted = true;
    return;
  }
  const h = phase1Heuristic(tw, fl, sl);
  if (depth + h > d1Limit) return;
  if (depth === d1Limit) {
    if (h !== 0) return;
    const p2Limit = bestTotal - 1 - d1Limit;
    if (p2Limit < 0) return;
    const r2 = phase2(c, epermOf(ep), spermOf(ep), p2Limit);
    if (aborted) return;
    if (r2 !== null) {
      const total = d1Limit + r2.length;
      if (total < bestTotal) {
        bestTotal = total;
        bestMoves = path.slice(0, d1Limit).concat(r2);
      }
    }
    return;
  }
  const nextEp = EP_STACK[depth + 1];
  for (let k = 0; k < 18; k++) {
    const m = P1_MOVES[k];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    const eBase = m * 12;
    for (let i = 0; i < 12; i++) nextEp[i] = ep[EP18[eBase + i]];
    path[depth] = m;
    dfs1(
      twistMove[tw * 18 + m],
      flipMove[fl * 18 + m],
      sliceMove[sl * 18 + m],
      cpermMove[c * 18 + m],
      nextEp,
      depth + 1,
      d1Limit,
      face,
      path,
    );
    if (aborted) return;
  }
}

// Solve one cube: walk phase 1 to every depth from its distance to G1 up
// to 12 (no cube needs further to reach G1), improving the best total as
// shorter completions turn up, until the node budget runs out. The first
// solution usually arrives early; the rest of the budget is spent looking
// for a shorter one.
function solveCube(coords, nodeBudget) {
  nodes = 0;
  nodeLimit = nodeBudget;
  aborted = false;
  bestTotal = 23;
  bestMoves = null;
  const h1 = phase1Heuristic(coords.tw, coords.fl, coords.sl);
  const ep0 = EP_STACK[0];
  for (let i = 0; i < 12; i++) ep0[i] = coords.ep[i];
  const path = new Array(13);
  for (let d1 = h1; d1 <= 13; d1++) {
    // A solution reached through this depth costs at least d1 moves, so
    // once the best is no longer than the depth, deeper walks cannot
    // improve it and the loop is done.
    if (d1 >= bestTotal) break;
    dfs1(coords.tw, coords.fl, coords.sl, coords.c, ep0, 0, d1, -1, path);
    if (aborted) break;
  }
  return { moves: bestMoves, nodes, bestTotal };
}

function solveFacelets(facelets, improveNodes) {
  const cube = parseFacelets(facelets);
  if (cube === null) return null;
  const coords = {
    tw: twistOf(cube.co),
    fl: flipOf(cube.eo),
    sl: sliceOf(cube.ep),
    c: cpermOf(cube.cp),
    ep: cube.ep,
  };
  return solveCube(coords, improveNodes);
}

// ---------------------------------------------------------------------------
// Entry point.

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildMoveTables();
  buildPruneTables();
  const ids = readdirSync(I).sort();
  for (const id of ids) {
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const r = solveFacelets(text, 15_000_000);
    const moves = r === null || r.moves === null ? [] : r.moves;
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAME[m]).join(' ') + '\n');
  }
}

main();
