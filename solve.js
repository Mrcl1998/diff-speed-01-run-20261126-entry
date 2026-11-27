// A faster drop-in for makefun-diff 1.0.0: the same patch, bit for bit, for
// every input, reached with far less work.
//
// The rule, as the reference states it: a text is cut after every "\n" (a
// "\r" is part of its line) and a last line with no "\n" is a line too; two
// lines are equal only as the same code units, newline included. The common
// prefix of lines is kept, then the common suffix of what is left; between
// them Myers's greedy search runs, keeping on each diagonal the path
// furthest into the old text, taking the deletion when a deletion and an
// insertion reach the same point, never stepping past either text's end,
// pruning no edge diagonal, and following every run of equal lines as far as
// it goes; the first path to reach both ends is the script. The patch is
// "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I", then per hunk
// "@ os ol ns nl" and one "=/-/+" line per line it covers, deletions before
// insertions in each change run, up to 3 kept lines around each run, runs at
// most 6 kept lines apart sharing a hunk, a "%" line after a line that ends
// its text with no newline, and the first line alone for identical texts.
//
// How this stays fast while matching that rule exactly:
// - Lines are interned once per case (one shared map for both texts), so the
//   search compares small integers instead of re-scanning line strings, and
//   no "line + newline" string is ever built.
// - The search keeps the furthest x per diagonal in flat Int32Arrays, one
//   per edit distance, with -1 for an unreachable diagonal; no path objects,
//   no linked lists, no allocation inside the (d, k) loop. The choice at
//   each (d, k) is the reference's own, recomputed from the stored table:
//   deletion when it reaches at least as far into the old text as the
//   insertion, insertion otherwise, each only when its next line exists.
// - The script is recovered by walking the stored table backwards from the
//   first (d, k) that reaches both ends, which replays the same choices the
//   forward search made, so the script is the reference's script.
// - The patch is built from runs of that script with plain array pushes and
//   one join, reading line text straight from the split parts.

/** Op codes for one line of the script. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/**
 * One text, tokenized: ids[i] is the interned id of line i, parts is the
 * text split on "\n" (line i is parts[i] + "\n", except the last part when
 * the text ends without one), and n is the line count. A line's id is its
 * segment's id doubled, plus one when the line ends its text with no
 * newline, so two lines share an id exactly when they are the same code
 * units, newline included. The interner is shared by both texts.
 */
function tokenize(text, intern) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const n = last + (parts[last] !== '' ? 1 : 0);
  const ids = new Int32Array(n);
  for (let i = 0; i < last; i++) {
    let seg = intern.get(parts[i]);
    if (seg === undefined) {
      seg = intern.size;
      intern.set(parts[i], seg);
    }
    ids[i] = seg * 2;
  }
  if (parts[last] !== '') {
    let seg = intern.get(parts[last]);
    if (seg === undefined) {
      seg = intern.size;
      intern.set(parts[last], seg);
    }
    ids[last] = seg * 2 + 1;
  }
  return { ids, parts, n };
}

/**
 * The edit script of the middle slices (a of length N, b of length M, both
 * Int32Array views of interned line ids), as a Uint8Array of op codes, one
 * per line, in order. This is the reference's greedy Myers search, with its
 * deletion-preferred tie-break and its edge guards, run on integers.
 */
function myersOps(a, b, N, M) {
  // Vs[d] is the furthest old-lines-consumed count x per diagonal k at d
  // edits, at index k + d, or -1 where no path reaches that diagonal.
  const Vs = [];
  let v0 = new Int32Array(1);
  let x = 0;
  let y = 0;
  // One bound is enough: past the old slice a[xx] is undefined, which no
  // line id equals, and xx < N keeps both ends from running past together.
  while (x < N && a[x] === b[y]) {
    x++;
    y++;
  }
  v0[0] = x;
  Vs.push(v0);
  let D = 0;
  let K = 0;
  if (x !== N || y !== M) {
    let found = false;
    for (let d = 1; d <= N + M && !found; d++) {
      const vp = Vs[d - 1];
      const vc = new Int32Array(2 * d + 1);
      for (let k = -d; k <= d; k += 2) {
        const i = k + d;
        // The (d-1)-paths: from diagonal k-1 by a deletion, k+1 by an
        // insertion; out of range on either side means no such path.
        const vm = k > -d ? vp[i - 2] : -1;
        const vpp = k < d ? vp[i] : -1;
        // A deletion needs an old line left to delete; an insertion needs
        // a new line left to insert (its new count after the move is at
        // most M).
        const canDel = vm !== -1 && vm < N;
        const canIns = vpp !== -1 && vpp - 1 - k < M;
        if (!canDel && !canIns) {
          vc[i] = -1;
          continue;
        }
        // The deletion's landing point is vm + 1 old lines consumed, the
        // insertion's is vpp; the deletion wins ties, as the reference has it.
        let xx;
        if (canDel && (!canIns || vm + 1 >= vpp)) xx = vm + 1;
        else xx = vpp;
        let yy = xx - k;
        // Follow every run of equal lines as far as it goes.
        while (xx < N && a[xx] === b[yy]) {
          xx++;
          yy++;
        }
        vc[i] = xx;
        if (xx === N && yy === M) {
          D = d;
          K = k;
          found = true;
          break;
        }
      }
      Vs.push(vc);
    }
    if (!found) throw new Error('makefun-diff: the search ended without reaching both ends');
  }

  // Walk the stored table backwards from the first (D, K) that reached both
  // ends, replaying the same choice at each step, and collect the ops in
  // reverse: the snake that landed here, then the edit that started it.
  const ops = new Uint8Array(N + M);
  let o = N + M;
  x = N;
  let k = K;
  for (let d = D; d > 0; d--) {
    const vp = Vs[d - 1];
    const i = k + d;
    const vm = k > -d ? vp[i - 2] : -1;
    const vpp = k < d ? vp[i] : -1;
    const canDel = vm !== -1 && vm < N;
    const canIns = vpp !== -1 && vpp - 1 - k < M;
    let del;
    let px;
    if (canDel && (!canIns || vm + 1 >= vpp)) {
      del = true;
      px = vm + 1;
    } else {
      del = false;
      px = vpp;
    }
    for (let s = x - px; s > 0; s--) ops[--o] = KEEP;
    ops[--o] = del ? DELETE : INSERT;
    x = del ? vm : vpp;
    k = del ? k - 1 : k + 1;
  }
  // The opening snake at d = 0.
  for (let s = x; s > 0; s--) ops[--o] = KEEP;
  return ops.subarray(o);
}

/** One patch line: its op, the line, a newline, and "%" when it had none. */
function written(op, parts, idx) {
  if (idx < parts.length - 1) return op + parts[idx] + '\n';
  return op + parts[idx] + '\n%\n';
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const intern = new Map();
  const A = tokenize(input.old, intern);
  const B = tokenize(input.new, intern);
  const a = A.ids;
  const b = B.ids;
  const n = A.n;
  const m = B.n;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  // The runs: the kept prefix, the middle script, the kept suffix.
  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  const N = n - prefix - suffix;
  const M = m - prefix - suffix;
  if (N > 0 || M > 0) {
    const ops = myersOps(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix), N, M);
    for (let i = 0; i < ops.length; ) {
      const kind = ops[i];
      let j = i + 1;
      while (j < ops.length && ops[j] === kind) j++;
      runs.push([kind, j - i]);
      i = j;
    }
  }
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h === undefined ? undefined : h[h.length - 1];
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', A.parts, at));
      for (let i = 0; i < c.dels; i++) out.push(written('-', A.parts, c.o + i));
      for (let i = 0; i < c.ins; i++) out.push(written('+', B.parts, c.p + i));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', A.parts, at));
  }
  return out.join('');
}
