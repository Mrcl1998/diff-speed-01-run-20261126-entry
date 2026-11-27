# Faster makefun-diff

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/competitions/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/Mrcl1998/diff-speed-01-run-20261126-entry/rank.svg)](https://make.fun/competitions/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/Mrcl1998/diff-speed-01-run-20261126-entry/reward.svg)](https://make.fun/competitions/diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0, entered in
[Diff two texts faster, 27 November 2026](https://make.fun/competitions/diff-speed-01-run-20261126)
on [make.fun](https://make.fun).

`solve.js` exports `run(input)`, which returns exactly the patch
makefun-diff 1.0.0 returns for `{ old, new }` — same common prefix/suffix,
same Myers greedy search with the deletion-preferred tie-break, same hunk
format — reached with far less work: lines are interned once per case, the
search keeps the furthest point per diagonal in flat `Int32Array`s with no
allocation in the hot loop, and the script is recovered by walking the stored
table backwards. `main.ts` reads `/input/cases.json`, answers each case with
`run`, and writes `/output/answers.json`. No dependencies.
