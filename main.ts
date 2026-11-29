// Two-phase 3x3 solver, written from scratch for this bounty.
// Approach: Kociemba two-phase search over cubie coordinates. Phase 1 drives the
// cube into the subgroup where every corner and edge is oriented and the four
// middle-slice edges sit in the middle slice; phase 2 finishes inside that
// subgroup with quarter turns of U and D and half turns of the other faces.
// All move and pruning tables are built at startup by breadth-first search from
// the solved state, so the program is fully deterministic: the search is cut off
// by a fixed node budget per cube, never by the wall clock, and no randomness
// is used anywhere. The search minimises total length: it keeps the best
// solution found and only accepts a strictly shorter one afterwards.
// Faces are numbered U=0 R=1 F=2 D=3 L=4 B=5; a move is face*3+power with
// power 0 a quarter turn, 1 a half turn, 2 the inverse quarter turn.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACE_LETTER = 'URFDLB';
const MOVE_SUFFIX = ['', '2', "'"];

// Quarter turns as cubie data: for each face, the cubie that moves INTO each
// position, plus the orientation twist added at that position. Corners are
// numbered URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB
// FR FL BL BR. These six turns are the geometry of the cube itself.
const TURN_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const TURN_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const TURN_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const TURN_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Facelet positions (Kociemba order U R F D L B, nine per face) of each corner
// and edge, in the order the cubie tables above use. A corner lists its three
// facelets in the order U/D, then the other two clockwise; an edge its two.
const CORNER_SPOTS = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_SPOTS = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_NAMES = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_NAMES = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 4; k++) BINOM[n].push(k === 0 ? 1 : n < k ? 0 : BINOM[n - 1][k - 1] + BINOM[n - 1][k]);
}
const choose = (n, k) => (k < 0 || k > 4 || n < 0 ? 0 : BINOM[n][k]);

// Full 18-move cubie transforms, built by composing the six quarter turns.
const MV_CP = [];
const MV_CO = [];
const MV_EP = [];
const MV_EO = [];
for (let f = 0; f < 6; f++) {
  let cp = [0, 1, 2, 3, 4, 5, 6, 7];
  let co = [0, 0, 0, 0, 0, 0, 0, 0];
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  let eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let p = 0; p < 3; p++) {
    const ncp = new Array(8);
    const nco = new Array(8);
    const nep = new Array(12);
    const neo = new Array(12);
    for (let i = 0; i < 8; i++) { ncp[i] = cp[TURN_CP[f][i]]; nco[i] = (co[TURN_CP[f][i]] + TURN_CO[f][i]) % 3; }
    for (let i = 0; i < 12; i++) { nep[i] = ep[TURN_EP[f][i]]; neo[i] = (eo[TURN_EP[f][i]] + TURN_EO[f][i]) % 2; }
    cp = ncp; co = nco; ep = nep; eo = neo;
    MV_CP.push(cp.slice()); MV_CO.push(co.slice()); MV_EP.push(ep.slice()); MV_EO.push(eo.slice());
  }
}
const invMove = (m) => { const p = m % 3; return m - p + (p === 1 ? 1 : 2 - p); };
const moveName = (m) => FACE_LETTER[(m / 3) | 0] + MOVE_SUFFIX[m % 3];

// Phase 2 moves: quarter turns of U and D, half turns of the other faces.
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const OPPOSITE = [3, 4, 5, 0, 1, 2];

// ---- coordinate encodings (all read off a cubie state) ----
function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function flipOf(eo) {
  let t = 0;
  for (let i = 0; i < 11; i++) t = t * 2 + eo[i];
  return t;
}
function sliceOf(ep) {
  let rank = 0;
  let k = 0;
  for (let pos = 0; pos < 12; pos++) {
    if (ep[pos] >= 8) { rank += choose(pos, k + 1); k++; }
  }
  return rank;
}
function permRank(p, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function cornerPermOf(cp) { return permRank(cp, 8); }
function udEdgePermOf(ep) {
  let idx = 0;
  for (let i = 0; i < 8; i++) {
    let c = 0;
    for (let j = i + 1; j < 8; j++) if (ep[j] < ep[i]) c++;
    idx += c * FACT[7 - i];
  }
  return idx;
}
function slicePermOf(ep) {
  const p = [ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8];
  return permRank(p, 4);
}
function permFromRank(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    out[i] = avail.splice(q, 1)[0];
  }
  return out;
}
function sliceSpotsFromRank(rank) {
  const spots = new Array(4);
  let rest = rank;
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (choose(n + 1, k) <= rest) n++;
    spots[k - 1] = n;
    rest -= choose(n, k);
  }
  return spots;
}

// ---- a scratch cubie state used while building tables ----
function freshCubie() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}
function applyTo(c, m) {
  const cp = c.cp; const co = c.co; const ep = c.ep; const eo = c.eo;
  const a = MV_CP[m]; const b = MV_CO[m]; const d = MV_EP[m]; const e = MV_EO[m];
  const ncp = new Array(8); const nco = new Array(8);
  const nep = new Array(12); const neo = new Array(12);
  for (let i = 0; i < 8; i++) { ncp[i] = cp[a[i]]; nco[i] = (co[a[i]] + b[i]) % 3; }
  for (let i = 0; i < 12; i++) { nep[i] = ep[d[i]]; neo[i] = (eo[d[i]] + e[i]) % 2; }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}

// Move tables for one coordinate, built by applying every move to a
// representative cube of each coordinate value and reading the result back.
function buildCoordMoves(size, moves, rep, read) {
  const table = new Int32Array(size * moves.length);
  for (let v = 0; v < size; v++) {
    const c = rep(v);
    for (let j = 0; j < moves.length; j++) {
      const d = freshCubie();
      d.cp = c.cp.slice(); d.co = c.co.slice(); d.ep = c.ep.slice(); d.eo = c.eo.slice();
      applyTo(d, moves[j]);
      table[v * moves.length + j] = read(d);
    }
  }
  return table;
}
const ALL_MOVES = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);

const twistRep = (v) => {
  const c = freshCubie();
  let rest = v;
  for (let i = 6; i >= 0; i--) { c.co[i] = rest % 3; rest = (rest / 3) | 0; }
  c.co[7] = (3 - (c.co.slice(0, 7).reduce((a, b) => a + b, 0) % 3)) % 3;
  return c;
};
const flipRep = (v) => {
  const c = freshCubie();
  let rest = v;
  for (let i = 10; i >= 0; i--) { c.eo[i] = rest % 2; rest = (rest / 2) | 0; }
  c.eo[11] = c.eo.slice(0, 11).reduce((a, b) => a + b, 0) % 2;
  return c;
};
const sliceRep = (v) => {
  const c = freshCubie();
  const spots = sliceSpotsFromRank(v);
  const ud = [0, 1, 2, 3, 4, 5, 6, 7];
  const sl = [8, 9, 10, 11];
  let ui = 0; let si = 0;
  for (let pos = 0; pos < 12; pos++) {
    if (spots.includes(pos)) c.ep[pos] = sl[si++];
    else c.ep[pos] = ud[ui++];
  }
  return c;
};
const cornerPermRep = (v) => {
  const c = freshCubie();
  c.cp = permFromRank(v, 8);
  return c;
};
const udEdgePermRep = (v) => {
  const c = freshCubie();
  const p = permFromRank(v, 8);
  for (let i = 0; i < 8; i++) c.ep[i] = p[i];
  return c;
};
const slicePermRep = (v) => {
  const c = freshCubie();
  const p = permFromRank(v, 4);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + p[i];
  return c;
};

// Breadth-first distances from a given start coordinate, over a move set.
function bfsDistances(size, moves, table, start) {
  const dist = new Int16Array(size);
  dist.fill(-1);
  dist[start] = 0;
  const queue = [start];
  let filled = 1;
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    const base = dist[cur] + 1;
    for (let j = 0; j < moves.length; j++) {
      const nxt = table[cur * moves.length + j];
      if (dist[nxt] < 0) { dist[nxt] = base; queue.push(nxt); filled++; }
    }
  }
  return { dist, filled };
}

const TWIST_MOVES = buildCoordMoves(2187, ALL_MOVES, twistRep, (c) => twistOf(c.co));
const FLIP_MOVES = buildCoordMoves(2048, ALL_MOVES, flipRep, (c) => flipOf(c.eo));
const SLICE_MOVES = buildCoordMoves(495, ALL_MOVES, sliceRep, (c) => sliceOf(c.ep));
const CP_MOVES = buildCoordMoves(40320, PHASE2_MOVES, cornerPermRep, (c) => cornerPermOf(c.cp));
const EP_MOVES = buildCoordMoves(40320, PHASE2_MOVES, udEdgePermRep, (c) => udEdgePermOf(c.ep));
const SP_MOVES = buildCoordMoves(24, PHASE2_MOVES, slicePermRep, (c) => slicePermOf(c.ep));
// Breadth-first distances over a PAIR of coordinates, from a start pair.
// A pair distance is exact in the joint projection, so it dominates each
// single coordinate's distance and prunes far harder than either alone.
function bfsPairDistances(sizeA, sizeB, tableA, tableB, nMoves, startA, startB) {
  const size = sizeA * sizeB;
  const dist = new Int8Array(size);
  dist.fill(-1);
  const start = startA * sizeB + startB;
  dist[start] = 0;
  const queue = new Int32Array(size);
  queue[0] = start;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0;
    const b = cur - a * sizeB;
    const base = dist[cur] + 1;
    for (let j = 0; j < nMoves; j++) {
      const nxt = tableA[a * nMoves + j] * sizeB + tableB[b * nMoves + j];
      if (dist[nxt] < 0) { dist[nxt] = base; queue[tail++] = nxt; }
    }
  }
  return dist;
}

// The slice rank of the solved cube is not 0 under the combination ranking
// (the four slice edges sit at positions 8..11, which ranks 494), so the
// slice distances are measured from that rank, the solved one.
const SLICE_HOME = sliceOf([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
const TWIST_SLICE_DIST = bfsPairDistances(2187, 495, TWIST_MOVES, SLICE_MOVES, 18, 0, SLICE_HOME);
const FLIP_SLICE_DIST = bfsPairDistances(2048, 495, FLIP_MOVES, SLICE_MOVES, 18, 0, SLICE_HOME);
const CP_SLICE_DIST = bfsPairDistances(40320, 24, CP_MOVES, SP_MOVES, 10, 0, 0);
const EP_SLICE_DIST = bfsPairDistances(40320, 24, EP_MOVES, SP_MOVES, 10, 0, 0);

// ---- facelet string to cubie state ----
function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let f = 0; f < 6; f++) if (s[9 * f + 4] !== FACE_LETTER[f]) return null;
  const c = freshCubie();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    const spots = CORNER_SPOTS[i];
    let ori = 0;
    while (ori < 3 && s[spots[ori]] !== 'U' && s[spots[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[spots[(ori + 1) % 3]];
    const b = s[spots[(ori + 2) % 3]];
    const j = CORNER_NAMES.findIndex((nm) => nm[0] === s[spots[ori]] && nm[1] === a && nm[2] === b);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const spots = EDGE_SPOTS[i];
    const a = s[spots[0]];
    const b = s[spots[1]];
    let j = EDGE_NAMES.findIndex((nm) => nm[0] === a && nm[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_NAMES.findIndex((nm) => nm[0] === b && nm[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ---- the search: phase 1 tracks its three coordinates by table lookup
// plus the two permutation arrays (orientations ride inside the tables);
// phase 2 tracks three permutation coordinates by table lookup alone.
let tw = 0;
let fl = 0;
let sl = 0;
let cpA = [0, 1, 2, 3, 4, 5, 6, 7];
let epA = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const TCP = new Array(8);
const TEP = new Array(12);
function applyPhase1(m) {
  tw = TWIST_MOVES[tw * 18 + m];
  fl = FLIP_MOVES[fl * 18 + m];
  sl = SLICE_MOVES[sl * 18 + m];
  const a = MV_CP[m];
  const b = MV_EP[m];
  for (let i = 0; i < 8; i++) TCP[i] = cpA[a[i]];
  for (let i = 0; i < 12; i++) TEP[i] = epA[b[i]];
  for (let i = 0; i < 8; i++) cpA[i] = TCP[i];
  for (let i = 0; i < 12; i++) epA[i] = TEP[i];
}
function loadCube(c) {
  tw = twistOf(c.co);
  fl = flipOf(c.eo);
  sl = sliceOf(c.ep);
  cpA = c.cp.slice();
  epA = c.ep.slice();
}

let nodes = 0;
let nodeCap = 0;
let aborted = false;
let bestLen = 99;
let bestMoves = null;
const path1 = new Array(16);
const path2 = new Array(16);

// Each phase 2 move's inverse, as an index into PHASE2_MOVES.
const INV2 = PHASE2_MOVES.map((m) => PHASE2_MOVES.indexOf(invMove(m)));
let p2ci = 0;
let p2ei = 0;
let p2si = 0;
function dfs2(depth, bound, prevFace) {
  if (aborted) return false;
  if (path1Len + depth >= bestLen) return false;
  nodes++;
  if (nodes > nodeCap) { aborted = true; return false; }
  if (p2ci === 0 && p2ei === 0 && p2si === 0) {
    const total = path1Len + depth;
    if (total < bestLen) {
      bestLen = total;
      bestMoves = path1.slice(0, path1Len).concat(path2.slice(0, depth));
    }
    return true;
  }
  const h = Math.max(CP_SLICE_DIST[p2ci * 24 + p2si], EP_SLICE_DIST[p2ei * 24 + p2si]);
  if (h > bound - depth) return false;
  if (depth === bound) return false;
  for (let j = 0; j < PHASE2_MOVES.length; j++) {
    const m = PHASE2_MOVES[j];
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && OPPOSITE[f] === prevFace && f < prevFace) continue;
    p2ci = CP_MOVES[p2ci * 10 + j];
    p2ei = EP_MOVES[p2ei * 10 + j];
    p2si = SP_MOVES[p2si * 10 + j];
    path2[depth] = m;
    if (dfs2(depth + 1, bound, f)) return true;
    const k = INV2[j];
    p2ci = CP_MOVES[p2ci * 10 + k];
    p2ei = EP_MOVES[p2ei * 10 + k];
    p2si = SP_MOVES[p2si * 10 + k];
    if (aborted) return false;
  }
  return false;
}

let path1Len = 0;
function dfs1(depth, bound, totalCap, prevFace) {
  if (aborted) return false;
  nodes++;
  if (nodes > nodeCap) { aborted = true; return false; }
  if (tw === 0 && fl === 0 && sl === SLICE_HOME) {
    const room = totalCap - depth;
    if (room >= 0) {
      path1Len = depth;
      p2ci = cornerPermOf(cpA);
      p2ei = udEdgePermOf(epA);
      p2si = slicePermOf(epA);
      if (dfs2(0, room, -1)) return true;
    }
  }
  const h = Math.max(TWIST_SLICE_DIST[tw * 495 + sl], FLIP_SLICE_DIST[fl * 495 + sl]);
  if (h > bound - depth) return false;
  if (depth === bound) return false;
  if (depth + h >= bestLen) return false;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && OPPOSITE[f] === prevFace && f < prevFace) continue;
    applyPhase1(m);
    path1[depth] = m;
    if (dfs1(depth + 1, bound, totalCap, f)) return true;
    applyPhase1(invMove(m));
    if (aborted) return false;
  }
  return false;
}

// One bounded pass: phase 1 at every depth up to d1max, phase 2 capped so the
// total stays under totalCap. Reports whether a solution strictly shorter
// than the best one so far was found; the search stops at the first success.
function searchOnce(start, totalCap, d1max) {
  const before = bestLen;
  for (let d1 = 0; d1 <= d1max; d1++) {
    loadCube(start);
    path1Len = 0;
    if (dfs1(0, d1, totalCap, -1)) return bestLen < before;
    if (aborted) return bestLen < before;
    if (bestMoves !== null && d1 + 1 >= bestLen) break;
  }
  return bestLen < before;
}

// Solve one cube. First find any solution of at most 22 moves, then keep
// shortening it inside the node budget: each improvement round caps the
// total one below the best length so far and stops at the first shorter
// solution it finds. The shared node budget keeps the whole run bounded.
function solveCube(start) {
  loadCube(start);
  if (tw === 0 && fl === 0 && sl === SLICE_HOME && cornerPermOf(cpA) === 0 &&
      udEdgePermOf(epA) === 0 && slicePermOf(epA) === 0) return [];
  nodes = 0;
  aborted = false;
  nodeCap = 6000000;
  bestLen = 99;
  bestMoves = null;
  if (!searchOnce(start, 22, 13)) {
    // Fallback: a wider first-solution pass, still deterministic.
    nodes = 0;
    aborted = false;
    nodeCap = 6000000;
    bestLen = 99;
    bestMoves = null;
    searchOnce(start, 26, 14);
    return bestMoves !== null ? bestMoves : [];
  }
  while (bestLen > 15 && nodes < nodeCap && !aborted) {
    if (!searchOnce(start, bestLen - 1, 13)) break;
  }
  return bestMoves;
}

// ---- entry point: one run over the whole set ----
const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(IN_DIR).sort()) {
  const text = readFileSync(join(IN_DIR, id, 'cube.txt'), 'utf8').trim();
  const start = cubeFromFacelets(text);
  const moves = start === null ? [] : solveCube(start);
  mkdirSync(join(OUT_DIR, id), { recursive: true });
  writeFileSync(join(OUT_DIR, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
