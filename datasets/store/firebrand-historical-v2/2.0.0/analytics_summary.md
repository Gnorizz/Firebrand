# Dataset Analytics Summary — firebrand-historical-v2 (v2.0.0)

- **Schema Version**: 1
- **Source Manifest SHA-256**: e76910f9e7e69eaf34ac82d2d6c69cae06b08c7b5307311f9ac27d31b4ea48e6
- **Analysis Config Digest**: f829eba0d451fcb1e5235ca8
- **Generated At**: 2026-12-29T11:12:37.159Z

## Corpus Totals
- Games: 4190
- Extracted Positions: 83698
- Unique Canonical Positions: 70525
- Unique Players: 1026 (unknown player games: 0)
- Unique ECO Codes: 425 (unknown ECO games: 1)

## Evaluation Coverage
- Teacher-labelled positions: 1800
- PGN `[%eval]` annotated positions: 11420
- Overlap (both teacher & PGN): 543
- Unlabelled positions: 71021
- Failed teacher evals: 0
- Conflicting teacher evals: 0
- Mean teacher depth: 10

## Concentration & Dominance Diagnostics
- Top-1 player share: 12.83%
- Top-5 players share: 29.46%
- Player HHI: 0.029627
- Top tournament share: 9.31%
- Top ECO share: 3.22%

## Dominance & Coverage Warnings
- Missing metadata: 76.6% of games (3209/4190) omit WhiteElo rating.
- Missing metadata: 79.3% of games (3321/4190) lack parseable TimeControl headers (kept honestly unknown).
- Teacher label sparsity: only 2.15% (1800/83698) of extracted positions carry valid teacher evaluations.
- Tactical/positional narrative classification remains honestly unknown_unclassified for all 83698 position(s); 83698 position(s) include deterministic observable board-state geometry flags.

## Non-Destructive Balancing Proposal
- Non-destructive / Applied: true / false
- Estimated resulting positions: 83697 (retention ratio: 1)
- Capping 5 over-represented player(s) at 200 game(s) each to lower player HHI (0.0296).
- Sampling proposal is strictly non-destructive: source games, positions, and teacher evaluations remain unaltered until explicitly exported with this config.
- Warning: Multiplier for historical era "era_1990_2009" clamped from 6.05x to 4.00x to limit heavy duplicate memorisation.
