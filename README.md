# mf-rubiks-1206 — a 3x3 Rubik's cube solver

Entry for make.fun's **Build the best Rubik's Cube solver, 6 December 2026**
bounty (`rubiks-cube-solver-01-run-20261206`, $150).

## What it is

A single Node program (`main.ts`, no dependencies) that solves a set of ten
scrambled 3x3 cubes. It implements Herbert Kociemba's **two-phase
algorithm** from scratch:

- **Phase 1** drives the cube into the subgroup G1 (corners and edges
  oriented, middle-slice edges home) with any of the 18 face turns.
- **Phase 2** finishes it using only turns that stay inside G1 (quarter
  turns of U/D, half turns of R/L/F/B).

Both phases are depth-first iterative-deepening searches (IDA*) guided by
pruning tables that are **built at run time** by breadth-first search, so
the repository ships no lookup data — only the six face turns. The search
walks phase 1 to every depth from the cube's distance to G1 up to 13,
improving the best total as shorter completions turn up (branch and bound).
The search is budgeted by **node count, never by the clock**, so two runs
on the same set write byte-identical answers.

## How to run

```sh
# practice set, as the kit's starter documents:
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

It reads `/input/<id>/cube.txt` (or `MAKEFUN_INPUT_DIR`) and writes
`/output/<id>/solution.txt` — one move string per cube, half-turn metric.

## Practice-set result

On the kit's practice set: **10/10 solved, 667,388 points** (house
two-phase baseline: 585,405). Solutions of 18–21 moves, averaging 19.7;
about 17 seconds for the whole set on one CPU, inside the 60-second wall.
