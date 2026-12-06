// Rubik's Cube solver for make.fun bounty rubiks-cube-solver-01-run-20261206.
//
// An original implementation of Herbert Kociemba's two-phase algorithm:
// phase 1 drives a cube into the subgroup <U, D, R2, F2, L2, B2> (corners and
// edges oriented, E-slice edges in the middle slice), phase 2 solves inside
// that subgroup. All move and pruning tables are generated at startup by
// breadth-first search, so the program is fully deterministic: the search is
// bounded by a counted node budget, never by the wall clock, and two runs on
// the same set write byte-identical solutions.
//
// The search does not stop at the first solution: it keeps the shortest one
// found within the node budget, so solutions come out well under the 22-move
// first-solution length of a plain two-phase run.
//
// Usage (Node 22): node main.ts — reads /input/<id>/cube.txt, writes
// /output/<id>/solution.txt. MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override
// the directories for local testing.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cube model
// Faces in Kociemba order; the facelet string is 54 letters, nine per face,
// read row by row as seen from outside the cube.
const FACES = 'URFDLB';

// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR.
const CORNER_AT = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_AT = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLORS = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLORS = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six clockwise quarter turns as cubie permutations and orientation
// deltas. A move entry says, for each target position, which cubie moves
// there and how much its orientation twists. These are the cube's geometry:
// e.g. a U turn cycles the four U-layer corners URF -> UFL -> ULB -> UBR and
// the four U-layer edges UR -> UF -> UL -> UB, twisting nothing.
const QUARTER = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// A cube in cubie coordinates: cp/co for the 8 corners, ep/eo for the 12 edges.
class Cube {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  // Apply one quarter turn of face f (0..5) to this cube.
  quarter(f) {
    const m = QUARTER[f];
    const cp = new Array(8);
    const co = new Array(8);
    for (let i = 0; i < 8; i++) {
      cp[i] = this.cp[m.cp[i]];
      co[i] = (this.co[m.cp[i]] + m.co[i]) % 3;
    }
    const ep = new Array(12);
    const eo = new Array(12);
    for (let i = 0; i < 12; i++) {
      ep[i] = this.ep[m.ep[i]];
      eo[i] = (this.eo[m.ep[i]] + m.eo[i]) % 2;
    }
    this.cp = cp; this.co = co; this.ep = ep; this.eo = eo;
    return this;
  }
  // Apply move number m: face * 3 + power, power 0 quarter, 1 half, 2 counter-quarter.
  turn(m) {
    const f = (m / 3) | 0;
    const reps = (m % 3) + 1;
    for (let k = 0; k < reps; k++) this.quarter(f);
    return this;
  }
  solved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  // The facelet string of this cube.
  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) {
      for (let n = 0; n < 3; n++) out[CORNER_AT[i][(n + this.co[i]) % 3]] = CORNER_COLORS[this.cp[i]][n];
    }
    for (let i = 0; i < 12; i++) {
      for (let n = 0; n < 2; n++) out[EDGE_AT[i][(n + this.eo[i]) % 2]] = EDGE_COLORS[this.ep[i]][n];
    }
    return out.join('');
  }
  // The cube a 54-letter facelet string names, or null when it names none.
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_AT[i][ori]] !== 'U' && s[CORNER_AT[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_AT[i][(ori + 1) % 3]];
      const col2 = s[CORNER_AT[i][(ori + 2) % 3]];
      const j = CORNER_COLORS.findIndex((cc) => cc[0] === s[CORNER_AT[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenE = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_AT[i][0]];
      const b = s[EDGE_AT[i][1]];
      let j = EDGE_COLORS.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) {
        j = EDGE_COLORS.findIndex((ec) => ec[0] === b && ec[1] === a);
        o = 1;
      }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ------------------------------------------------------------------ combinatorics
const fact = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const cnk = (n, k) => {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
};

// Small binomial coefficients as integers (n <= 12 here), table-driven so
// the ranking below never divides floats or allocates.
const CNK = Array.from({ length: 13 }, (_, n) => Array.from({ length: 13 }, (_, k) => {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}));
// Scratch space shared by the ranking pair (they are never nested).
const _ours = new Int8Array(12);
const _avail = new Int8Array(12);

// Rank of the permutation of the cubies lo..hi (in position order) among
// themselves, combined with the combination rank of which positions they sit
// in. `fromEnd` reads the positions from the far end (used for the E-slice
// edges, whose positions are counted from the B end). The rank is
// combination * (hi-lo+1)! + Lehmer code, exactly the coordinate the search
// tables are built over.
function permRank(perm, lo, hi, fromEnd) {
  const n = hi - lo + 1;
  const top = perm.length - 1;
  let a = 0;
  let x = 0;
  if (fromEnd) {
    for (let j = top; j >= 0; j--) {
      const v = perm[j];
      if (lo <= v && v <= hi) {
        a += CNK[top - j][x + 1];
        _ours[n - 1 - x] = v;
        x++;
      }
    }
  } else {
    for (let j = 0; j <= top; j++) {
      const v = perm[j];
      if (lo <= v && v <= hi) {
        a += CNK[j][x + 1];
        _ours[x] = v;
        x++;
      }
    }
  }
  // Lehmer code of _ours[0..n-1] relative to lo..hi.
  let b = 0;
  for (let j = 0; j < n; j++) {
    let c = 0;
    for (let k = j + 1; k < n; k++) if (_ours[k] < _ours[j]) c++;
    b = b * (n - j) + c;
  }
  return a * fact[n] + b;
}

// Inverse of permRank: write the cubies lo..hi into `perm` at the positions
// the rank names (other positions left at -1).
function permUnrank(perm, lo, hi, rank, fromEnd) {
  const n = hi - lo + 1;
  let b = rank % fact[n];
  let a = (rank / fact[n]) | 0;
  for (let i = 0; i < n; i++) _avail[i] = lo + i;
  for (let j = 0; j < n; j++) {
    const f = fact[n - 1 - j];
    const idx = (b / f) | 0;
    b %= f;
    _ours[j] = _avail[idx];
    for (let k = idx; k < n - 1 - j; k++) _avail[k] = _avail[k + 1];
  }
  for (let i = 0; i < perm.length; i++) perm[i] = -1;
  let x = n - 1;
  if (fromEnd) {
    for (let j = 0; j < perm.length; j++) {
      const c = CNK[perm.length - 1 - j][x + 1];
      if (a - c >= 0) {
        perm[j] = _ours[n - 1 - x];
        a -= c;
        x--;
      }
    }
  } else {
    for (let j = perm.length - 1; j >= 0; j--) {
      const c = CNK[j][x + 1];
      if (a - c >= 0) {
        perm[j] = _ours[x];
        a -= c;
        x--;
      }
    }
  }
  return perm;
}

// Coordinate accessors: twist (corner orientation, 3^7), flip (edge
// orientation, 2^11), sliceEdges (E-slice edges FR..BR, 12 choose 4 times 4!),
// URFtoDLF (corners 0..5, 20160), URtoUL (edges 0..2, 1320), UBtoDF (edges
// 3..5, 1320). URtoDF (edges 0..5, 20160) is not a coordinate of its own: it
// only makes sense inside the subgroup, where edges 0..5 sit in the eight
// U/D positions, so it is merged from URtoUL + UBtoDF there (see TB.merge).
const coord = {
  twist: {
    get(c) { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; },
    set(c, v) {
      let p = 0;
      for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; v = (v / 3) | 0; p += c.co[i]; }
      c.co[7] = (3 - (p % 3)) % 3;
      return c;
    },
  },
  flip: {
    get(c) { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; },
    set(c, v) {
      let p = 0;
      for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; v = (v / 2) | 0; p += c.eo[i]; }
      c.eo[11] = (2 - (p % 2)) % 2;
      return c;
    },
  },
  sliceEdges: {
    get(c) { return permRank(c.ep, 8, 11, true); },
    set(c, v) { permUnrank(c.ep, 8, 11, v, true); return c; },
  },
  urfToDlf: {
    get(c) { return permRank(c.cp, 0, 5, false); },
    set(c, v) { permUnrank(c.cp, 0, 5, v, false); return c; },
  },
  urToUl: {
    get(c) { return permRank(c.ep, 0, 2, false); },
    set(c, v) { permUnrank(c.ep, 0, 2, v, false); return c; },
  },
  ubToDf: {
    get(c) { return permRank(c.ep, 3, 5, false); },
    set(c, v) { permUnrank(c.ep, 3, 5, v, false); return c; },
  },
};

// ------------------------------------------------------------------ tables
// Sizes of the coordinate spaces.
const N_TWIST = 2187; // 3^7
const N_FLIP = 2048; // 2^11
const N_SLICE_EDGES = 11880; // C(12,4) * 4!
const N_SLICE = 495; // C(12,4)
const N_SLICE_PERM = 24; // 4!
const N_URF = 20160;
const N_UR_TO_UL = 1320;
const N_UB_TO_DF = 1320;
// Inside the subgroup, URtoUL and UBtoDF are under 336: their edges sit in
// the eight U/D positions, so their combinations rank under C(8,3) = 56.
const N_HALF = 336;

// Phase 2 moves: U U2 U' R2 F2 D D2 D' L2 B2 (move numbers).
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IS_MOVE2 = new Uint8Array(18);
for (const m of MOVES2) IS_MOVE2[m] = 1;

// Parity of the corner permutation flips on quarter turns of R, F, L, B.
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

// Moves allowed after a move of face `last` (6 = none yet): never the same
// face twice running, and of an opposite pair only the first face may follow
// the second (U after D is skipped, D after U is kept), because opposite
// face turns commute and the other order would revisit the same states.
function allowedMoves(last, phase2) {
  const out = [];
  if (phase2) {
    for (const m of MOVES2) {
      const f = (m / 3) | 0;
      if (last === 6 || (f !== last && f !== last - 3)) out.push(m);
    }
  } else {
    for (let f = 0; f < 6; f++) {
      if (last === 6 || (f !== last && f !== last - 3)) {
        for (let p = 0; p < 3; p++) out.push(f * 3 + p);
      }
    }
  }
  return out;
}

// Build a move table for one coordinate: table[i * 18 + m] is the coordinate
// after applying move m to a cube whose other coordinates are the identity.
// Applying a move to a coordinate-only cube is exact for these coordinates
// because each of them is closed under the moves.
function buildMoveTable(acc, size) {
  const table = new Int32Array(size * 18);
  const c = new Cube();
  for (let i = 0; i < size; i++) {
    acc.set(c, i);
    // Reset the coordinates this accessor does not own: a coordinate-only
    // cube must be the identity everywhere else.
    if (acc === coord.twist) { c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; }
    if (acc === coord.flip) { c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0]; }
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        c.turn(f * 3); // one quarter turn per step: 1, 2, then 3 quarters
        table[i * 18 + f * 3 + p] = acc.get(c);
      }
      c.turn(f * 3); // one more quarter turn restores the face (four in all)
    }
    // Restore the identity cube for the next coordinate value.
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0];
    c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  return table;
}

// Breadth-first distances from 0 over a state space, with `step(state, m)`
// giving the successor. Queue-based: each state is expanded once.
function buildPruning(size, moves, step) {
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    for (const m of moves) {
      const t = step(s, m);
      if (dist[t] < 0) {
        dist[t] = d;
        queue[tail++] = t;
      }
    }
  }
  return dist;
}

const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);

// All tables, built once at startup.
const TB = {};
function initTables() {
  if (TB.ready) return;
  TB.twist = buildMoveTable(coord.twist, N_TWIST);
  TB.flip = buildMoveTable(coord.flip, N_FLIP);
  TB.sliceEdges = buildMoveTable(coord.sliceEdges, N_SLICE_EDGES);
  TB.urf = buildMoveTable(coord.urfToDlf, N_URF);
  TB.urToUl = buildMoveTable(coord.urToUl, N_UR_TO_UL);
  TB.ubToDf = buildMoveTable(coord.ubToDf, N_UB_TO_DF);

  // URtoDF from its two halves, inside the subgroup only: both halves name
  // disjoint edge sets within the eight U/D positions, so together they fix
  // all six edges 0..5, and the merged rank is the 20160-valued coordinate.
  // A pair that claims one position twice names no cube and maps to -1.
  TB.merge = new Int32Array(N_HALF * N_HALF);
  {
    const a = new Cube();
    const b = new Cube();
    for (let x = 0; x < N_HALF; x++) {
      for (let y = 0; y < N_HALF; y++) {
        coord.urToUl.set(a, x);
        coord.ubToDf.set(b, y);
        let bad = false;
        for (let i = 0; i < 8; i++) {
          if (a.ep[i] !== -1) {
            if (b.ep[i] !== -1) { bad = true; break; }
            b.ep[i] = a.ep[i];
          }
        }
        TB.merge[x * N_HALF + y] = bad ? -1 : permRank(b.ep, 0, 5, false);
      }
    }
  }

  // Phase 1 pruning: (slice, twist) and (slice, flip). The slice after a
  // move depends only on the slice, so the slice-edges table is read at
  // permutation 0 as its representative.
  const sliceAfter = (slice, m) => (TB.sliceEdges[slice * N_SLICE_PERM * 18 + m] / N_SLICE_PERM) | 0;
  TB.sliceTwist = buildPruning(N_SLICE * N_TWIST, ALL_MOVES, (s, m) =>
    TB.twist[((s / N_SLICE) | 0) * 18 + m] * N_SLICE + sliceAfter(s % N_SLICE, m));
  TB.sliceFlip = buildPruning(N_SLICE * N_FLIP, ALL_MOVES, (s, m) =>
    TB.flip[((s / N_SLICE) | 0) * 18 + m] * N_SLICE + sliceAfter(s % N_SLICE, m));
  // Phase 1 orientation distance, the third leg: twist and flip together.
  // (4.5M states; about a second to build, and it prunes the phase-1 search
  // well beyond what the slice tables do on their own.)
  TB.flipTwist = buildPruning(N_TWIST * N_FLIP, ALL_MOVES, (s, m) =>
    TB.twist[((s / N_FLIP) | 0) * 18 + m] * N_FLIP + TB.flip[(s % N_FLIP) * 18 + m]);

  // Phase 2 pruning: (slice permutation 0..23, corner group, parity) and
  // (slice permutation, edge group, parity). Inside the subgroup the E-slice
  // edges never leave their four positions, so their coordinate is just the
  // permutation 0..23, read from the slice-edges table at combination 0.
  const slicePermAfter = (sp, m) => TB.sliceEdges[sp * 18 + m];
  TB.p2corner = buildPruning(N_SLICE_PERM * N_URF * 2, MOVES2, (s, m) => {
    const parity = s % 2;
    const sp = ((s / 2) | 0) % N_SLICE_PERM;
    const c = ((s / 2 / N_SLICE_PERM) | 0);
    return (TB.urf[c * 18 + m] * N_SLICE_PERM + slicePermAfter(sp, m)) * 2 + PARITY_MOVE[parity][m];
  });
  // URtoDF move table: decode each value as edges 0..5 on a cube (values
  // under 20160 decode inside the subgroup, where the coordinate lives),
  // turn it, read the coordinate back. Entries for moves outside phase 2
  // can leave the subgroup and read out of range; the search never reads
  // them, it only ever applies phase-2 moves to this coordinate.
  TB.urToDf = new Int32Array(N_URF * 18);
  {
    const ca = new Cube();
    for (let i = 0; i < N_URF; i++) {
      // URtoDF has the same size as URFtoDLF (20160); decode it as edges 0..5.
      permUnrank(ca.ep, 0, 5, i, false);
      for (let f = 0; f < 6; f++) {
        for (let p = 0; p < 3; p++) {
          ca.turn(f * 3); // one quarter turn per step: 1, 2, then 3 quarters
          TB.urToDf[i * 18 + f * 3 + p] = permRank(ca.ep, 0, 5, false);
        }
        ca.turn(f * 3); // one more quarter turn restores the face
      }
      permUnrank(ca.ep, 0, 5, i, false);
    }
  }
  TB.p2edge = buildPruning(N_SLICE_PERM * N_URF * 2, MOVES2, (s, m) => {
    const parity = s % 2;
    const sp = ((s / 2) | 0) % N_SLICE_PERM;
    const c = ((s / 2 / N_SLICE_PERM) | 0);
    return (TB.urToDf[c * 18 + m] * N_SLICE_PERM + slicePermAfter(sp, m)) * 2 + PARITY_MOVE[parity][m];
  });
  TB.ready = true;
}

// ------------------------------------------------------------------ search
// Longest solution the search still tries to beat: the house baseline stops
// at its first solution of at most 22 moves, so anything under 22 already
// beats it per cube; the improvement loop pushes further while nodes last.
const MAX_LEN = 22;

// Moves allowed after each last face, precomputed for both phases.
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last < 7; last++) {
  NEXT1.push(Int8Array.from(allowedMoves(last, false)));
  NEXT2.push(Int8Array.from(allowedMoves(last, true)));
}

const cornerParity = (c) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
};

// Solve one cube. Returns the shortest solution found within `nodeBudget`
// search nodes (counted, never timed) and how many nodes were spent.
// Deterministic: same cube and budget always give the same moves.
function solveCube(cube, nodeBudget) {
  initTables();
  const flip0 = coord.flip.get(cube);
  const twist0 = coord.twist.get(cube);
  const sliceEdges0 = coord.sliceEdges.get(cube);
  const slice0 = (sliceEdges0 / N_SLICE_PERM) | 0;
  const urf0 = coord.urfToDlf.get(cube);
  const urToUl0 = coord.urToUl.get(cube);
  const ubToDf0 = coord.ubToDf.get(cube);
  const parity0 = cornerParity(cube);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = MAX_LEN + 1;
  let spent = 0;
  let stop = false;

  // Phase 1 distance to the subgroup: how many moves still needed, at least,
  // to orient everything and get the E-slice edges into the middle slice.
  // Three legs, the strongest the tables give.
  const dist1 = (flip, twist, slice) => {
    const a = TB.sliceFlip[flip * N_SLICE + slice];
    const b = TB.sliceTwist[twist * N_SLICE + slice];
    const c = TB.flipTwist[twist * N_FLIP + flip];
    return a > b ? (a > c ? a : c) : (b > c ? b : c);
  };
  // Phase 2 distance to solved, inside the subgroup.
  const dist2 = (urToDf, urf, sp, parity) => {
    const a = TB.p2edge[(urToDf * N_SLICE_PERM + sp) * 2 + parity];
    const b = TB.p2corner[(urf * N_SLICE_PERM + sp) * 2 + parity];
    return a > b ? a : b;
  };

  function phase2(depth, togo, urToDf, urf, sp, parity, last) {
    if (++spent > nodeBudget) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(urToDf, urf, sp, parity) === 0;
    if (dist2(urToDf, urf, sp, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, TB.urToDf[urToDf * 18 + m], TB.urf[urf * 18 + m], TB.sliceEdges[sp * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urf = urf0;
    let se = sliceEdges0;
    let parity = parity0;
    let urToUl = urToUl0;
    let ubToDf = ubToDf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urf = TB.urf[urf * 18 + m];
      se = TB.sliceEdges[se * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urToUl = TB.urToUl[urToUl * 18 + m];
      ubToDf = TB.ubToDf[ubToDf * 18 + m];
    }
    // Inside the subgroup both halves are under 336, so the merge applies.
    const urToDf = TB.merge[urToUl * N_HALF + ubToDf];
    const sp = se % N_SLICE_PERM;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urToDf, urf, sp, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urToDf, urf, sp, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodeBudget) {
      stop = true;
      return;
    }
    if (togo === 0) {
      // In the subgroup, and the last phase-1 move is not itself a phase-2
      // move (otherwise the same solution turns up with a shorter phase 1).
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IS_MOVE2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    // No shorter total can come out of this branch than depth + dist1.
    const d1 = dist1(flip, twist, slice);
    if (d1 > togo || depth + d1 >= bestLen) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, TB.flip[flip * 18 + m], TB.twist[twist * 18 + m], (TB.sliceEdges[slice * N_SLICE_PERM * 18 + m] / N_SLICE_PERM) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  // Iterative deepening on the phase-1 length. Every phase-1 solution found
  // gets its phase 2 tried, and the loop only stops when no shorter total is
  // possible any more or the node budget is spent.
  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodeBudget) };
}

// ------------------------------------------------------------------ driver
// Fixed node budget for the whole set, shared across the cubes: each cube is
// allotted the pool divided by the cubes still to come, so a cube that
// finishes early leaves its unspent nodes to the ones after it, and no cube
// can starve a later one. Counted, never timed, so the run is deterministic.
const TOTAL_NODES = 100_000_000;
const DEBUG = process.env.MAKEFUN_DEBUG === '1';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const ids = readdirSync(I).sort();
let pool = TOTAL_NODES;
for (let i = 0; i < ids.length; i++) {
  const id = ids[i];
  const cube = Cube.fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const allot = Math.floor(pool / (ids.length - i));
  const { moves, nodes } = solveCube(cube, allot);
  pool -= nodes;
  if (DEBUG) console.error(`${id}: ${moves === null ? 'NONE' : `${moves.length} moves`} (${nodes} nodes, pool ${pool})`);
  if (moves === null) throw new Error(`${id}: no solution within the node budget`);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}

