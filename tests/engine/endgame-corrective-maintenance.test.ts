import {Chess} from 'chess.js';
import {describe, expect, it} from 'vitest';
import {
  EnginePosition,
  FirebrandSearchEngine,
  SCORE_DRAW,
  classifySpecialEndgame,
  createPositionFromFen,
  evaluate,
  evaluateBreakdown,
  isInsufficientMaterial,
} from '../../src/chess/engine';

/**
 * NOTE ON DEFECT A HISTORICAL PGN:
 * The referenced self-play file
 * `firebrand-firebrand-0-4-0-alpha-standard-d4-vs-firebrand-0-4-0-alpha-no-tt-d2-20261226.pgn`
 * was NOT present in the workspace during Stage 3 corrective maintenance.
 * The positions below are verified synthetic canonical K+N vs K+P endgames
 * that reproduce the exact pawn-capture refusal failure mechanism under both
 * shallow no-TT (depth 2) and standard TT (depth 4) searches.
 */

function flipColorsFen(fen: string): string {
  const [placement, active, castling, ep, half, full] = fen.split(' ');
  const flippedRanks = placement
    .split('/')
    .reverse()
    .map((rank) =>
      rank
        .split('')
        .map((ch) => {
          if (ch >= 'a' && ch <= 'z') return ch.toUpperCase();
          if (ch >= 'A' && ch <= 'Z') return ch.toLowerCase();
          return ch;
        })
        .join(''),
    )
    .join('/');
  const flippedActive = active === 'w' ? 'b' : 'w';
  const flippedEp =
    ep === '-' ? '-' : `${ep[0]}${9 - Number.parseInt(ep[1], 10)}`;
  return `${flippedRanks} ${flippedActive} ${castling} ${flippedEp} ${half} ${full}`;
}

function mirrorHorizontalFen(fen: string): string {
  const [placement, active, castling, ep, half, full] = fen.split(' ');
  const mirroredRanks = placement
    .split('/')
    .map((rank) => rank.split('').reverse().join(''))
    .join('/');
  const mirroredEp =
    ep === '-'
      ? '-'
      : `${String.fromCharCode(104 - (ep.charCodeAt(0) - 97))}${ep[1]}`;
  return `${mirroredRanks} ${active} ${castling} ${mirroredEp} ${half} ${full}`;
}

describe('Stage 3 corrective maintenance — endgame evaluation integrity', () => {
  describe('Defect A: K+N vs K+P final-pawn capture and draw reasoning', () => {
    const capturePositions: ReadonlyArray<{
      label: string;
      fen: string;
      expectedCapture: string;
    }> = [
      {
        label: 'White Nd3xe5 on 5th rank',
        fen: '4k3/8/8/4p3/8/3N4/8/4K3 w - - 0 1',
        expectedCapture: 'd3e5',
      },
      {
        label: 'White Nb3xa5 rook pawn',
        fen: '8/8/8/p2k4/8/1N6/8/4K3 w - - 0 1',
        expectedCapture: 'b3a5',
      },
      {
        label: 'White Nd3xe5 defended by Kd6 (recapture gives K vs K draw)',
        fen: '8/8/3k4/4p3/8/3N4/8/4K3 w - - 0 1',
        expectedCapture: 'd3e5',
      },
      {
        label: 'White Nc3xe4 with distant White king',
        fen: '7k/8/8/8/4p3/2N5/8/K7 w - - 0 1',
        expectedCapture: 'c3e4',
      },
      {
        label: 'White Nc4xe3 preventing e2-e1=Q threat (previously failed at d2 no-TT)',
        fen: '7k/8/8/8/2N5/4p3/8/K7 w - - 0 1',
        expectedCapture: 'c4e3',
      },
      {
        label: 'White Nd4xe2 stopping immediate promotion',
        fen: '7k/8/8/8/3N4/8/4p3/K7 w - - 0 1',
        expectedCapture: 'd4e2',
      },
      {
        label: 'Black Nd6xe4 mirror',
        fen: '4k3/8/3n4/8/4P3/8/8/4K3 b - - 0 1',
        expectedCapture: 'd6e4',
      },
      {
        label: 'Black Nf5xe3 preventing e2? mirror on e7',
        fen: 'k7/4P3/8/5n2/8/8/8/7K b - - 0 1',
        expectedCapture: 'f5e7',
      },
    ];

    it('captures the final opponent pawn into an insufficient-material draw across TT on/off and depths 2 & 4', () => {
      for (const tc of capturePositions) {
        const pos = createPositionFromFen(tc.fen);
        expect(classifySpecialEndgame(pos), tc.label).toBe('knight_vs_pawn');
        // K+N vs K+P itself is NOT automatic insufficient material
        expect(isInsufficientMaterial(pos), tc.label).toBe(false);
        // Knight side must not evaluate K+N vs K+P as better than a draw (0)
        expect(evaluate(pos), tc.label).toBeLessThan(0);

        const engNoTT = new FirebrandSearchEngine();
        const engTT = new FirebrandSearchEngine();

        const d2NoTT = engNoTT.searchFen(tc.fen, {
          limits: {maxDepth: 2},
          clearTable: true,
          useTranspositionTable: false,
        });
        expect(d2NoTT.bestMoveUci, `${tc.label} d2 no-TT`).toBe(tc.expectedCapture);
        expect(d2NoTT.scoreCp, `${tc.label} d2 no-TT`).toBe(SCORE_DRAW);

        const d4NoTT = engNoTT.searchFen(tc.fen, {
          limits: {maxDepth: 4},
          clearTable: true,
          useTranspositionTable: false,
        });
        expect(d4NoTT.bestMoveUci, `${tc.label} d4 no-TT`).toBe(tc.expectedCapture);
        expect(d4NoTT.scoreCp, `${tc.label} d4 no-TT`).toBe(SCORE_DRAW);

        const d4TT = engTT.searchFen(tc.fen, {
          limits: {maxDepth: 4},
          clearTable: true,
          useTranspositionTable: true,
        });
        expect(d4TT.bestMoveUci, `${tc.label} d4 TT`).toBe(tc.expectedCapture);
        expect(d4TT.scoreCp, `${tc.label} d4 TT`).toBe(SCORE_DRAW);

        // Verify resulting position after capture is classified as automatic insufficient material
        const chess = new Chess(tc.fen);
        chess.move({
          from: tc.expectedCapture.slice(0, 2),
          to: tc.expectedCapture.slice(2, 4),
        });
        expect(isInsufficientMaterial(createPositionFromFen(chess.fen()))).toBe(true);
      }
    });

    it('does not blindly apply knight_vs_pawn scaling to unsafe multi-piece or multi-pawn captures', () => {
      // K+N vs K+R+P (e5 defended by Rook on e8 — taking loses the knight into a lost K vs K+R+P? No, K vs K+R!)
      const knightVsRookPawnFen = '4r2k/8/8/4p3/8/3N4/8/4K3 w - - 0 1';
      const posRook = createPositionFromFen(knightVsRookPawnFen);
      expect(classifySpecialEndgame(posRook)).toBe('none');
      const rookEng = new FirebrandSearchEngine();
      const rookRes = rookEng.searchFen(knightVsRookPawnFen, {
        limits: {maxDepth: 4},
        clearTable: true,
        useTranspositionTable: true,
      });
      expect(rookRes.bestMoveUci).not.toBe('d3e5');

      // K+N vs K+P+P (capturing leaves another dangerous pawn)
      const knightVsTwoPawnsFen = '7k/8/8/p7/8/2N5/4p3/K7 w - - 0 1';
      const posTwoPawns = createPositionFromFen(knightVsTwoPawnsFen);
      expect(classifySpecialEndgame(posTwoPawns)).toBe('none');

      // Unstoppable pawn retains strongly negative losing score
      const unstoppableFen = '7k/8/8/8/8/8/4p3/KN6 w - - 0 1';
      const posUnstop = createPositionFromFen(unstoppableFen);
      expect(classifySpecialEndgame(posUnstop)).toBe('knight_vs_pawn');
      expect(evaluate(posUnstop)).toBeLessThan(-40);
      const unstopRes = rookEng.searchFen(unstoppableFen, {
        limits: {maxDepth: 4},
        clearTable: true,
        useTranspositionTable: true,
      });
      expect(unstopRes.scoreCp).toBeLessThan(-500);
    });

    it('does not regress under repetition history or TT reuse', () => {
      const fen = '7k/8/8/8/2N5/4p3/8/K7 w - - 2 40';
      const historyFens = [
        '7k/8/8/8/2N5/4p3/8/1K6 w - - 0 39',
        '6k1/8/8/8/2N5/4p3/8/1K6 b - - 1 39',
      ];
      const engine = new FirebrandSearchEngine();
      const withHist = engine.searchFen(fen, {
        limits: {maxDepth: 4},
        historyFens,
        clearTable: true,
        useTranspositionTable: true,
      });
      expect(withHist.bestMoveUci).toBe('c4e3');
      expect(withHist.scoreCp).toBe(SCORE_DRAW);

      // Reusing populated TT on clean search matches no-TT
      const reuse = engine.searchFen(fen, {
        limits: {maxDepth: 4},
        clearTable: false,
        useTranspositionTable: true,
      });
      const noTT = engine.searchFen(fen, {
        limits: {maxDepth: 4},
        clearTable: true,
        useTranspositionTable: false,
      });
      expect(reuse.bestMoveUci).toBe(noTT.bestMoveUci);
      expect(reuse.scoreCp).toBe(noTT.scoreCp);
    });

    it('self-play K+N vs K+P reaches draw instead of allowing promotion', () => {
      const startPositions = [
        '7k/8/8/8/2N5/4p3/8/K7 w - - 0 1',
        '7k/8/8/8/4p3/2N5/8/K7 w - - 0 1',
        '7k/8/8/8/4p3/1N6/8/K7 w - - 0 1',
      ];
      for (const fen of startPositions) {
        const chess = new Chess(fen);
        const wEng = new FirebrandSearchEngine();
        const bEng = new FirebrandSearchEngine();
        const hist = [chess.fen()];
        for (let ply = 0; ply < 24 && !chess.isGameOver(); ply += 1) {
          const isW = chess.turn() === 'w';
          const eng = isW ? wEng : bEng;
          const res = eng.searchFen(chess.fen(), {
            limits: {maxDepth: isW ? 2 : 4},
            historyFens: hist,
            useTranspositionTable: !isW,
            clearTable: isW,
          });
          if (!res.bestMoveUci) break;
          chess.move({
            from: res.bestMoveUci.slice(0, 2),
            to: res.bestMoveUci.slice(2, 4),
            promotion: res.bestMoveUci[4],
          });
          hist.push(chess.fen());
        }
        expect(chess.isCheckmate(), fen).toBe(false);
        expect(chess.isInsufficientMaterial(), fen).toBe(true);
      }
    });
  });

  describe('Defect B: K+2N vs K evaluation scaling without changing FIDE draw rules', () => {
    const positions = [
      '4k3/8/8/3NN3/8/8/8/4K3 w - - 0 1',
      '7k/8/5N1N/8/8/8/8/4K3 w - - 0 1',
      '4k3/8/8/3NN3/8/8/8/4K3 b - - 0 1',
      '4k3/8/8/3nn3/8/8/8/4K3 b - - 0 1',
      '4k3/8/8/N6N/8/8/8/4K3 w - - 0 1',
    ];

    it('keeps isInsufficientMaterial false and non-terminal while scaling eval near 0 across depths and TT on/off', () => {
      for (const fen of positions) {
        const pos = createPositionFromFen(fen);
        expect(classifySpecialEndgame(pos), fen).toBe('knights_vs_king');
        expect(isInsufficientMaterial(pos), fen).toBe(false);
        expect(Math.abs(evaluate(pos)), fen).toBeLessThanOrEqual(24);

        const engTT = new FirebrandSearchEngine();
        const engNoTT = new FirebrandSearchEngine();
        for (const depth of [1, 3, 5]) {
          const on = engTT.searchFen(fen, {
            limits: {maxDepth: depth},
            clearTable: true,
            useTranspositionTable: true,
          });
          const off = engNoTT.searchFen(fen, {
            limits: {maxDepth: depth},
            clearTable: true,
            useTranspositionTable: false,
          });
          expect(on.isTerminal, `${fen} d${depth}`).toBe(false);
          expect(on.isAutomaticDraw, `${fen} d${depth}`).toBe(false);
          expect(Math.abs(on.scoreCp), `${fen} d${depth} TT`).toBeLessThanOrEqual(30);
          expect(on.scoreCp, `${fen} d${depth} TT parity`).toBe(off.scoreCp);
        }
      }
    }, 20_000);
  });

  describe('Defect C: Wrong-colour bishop and rook-pawn fortresses', () => {
    const fortresses = [
      {label: 'White h7 + light Bf3 vs Kh8', fen: '7k/7P/8/8/8/5B2/8/4K3 w - - 0 1'},
      {label: 'White a7 + dark Bc3 vs Ka8', fen: 'k7/P7/8/8/8/2B5/8/4K3 w - - 0 1'},
      {label: 'White h7 + light Bf3 vs Kh8 (Black to move)', fen: '7k/7P/8/8/8/5B2/8/4K3 b - - 0 1'},
      {label: 'Black a2 + light Bc6 vs Ka1', fen: '4k3/8/2b5/8/8/8/p7/K7 b - - 0 1'},
      {label: 'Black h2 + dark Bf6 vs Kh1', fen: '4k3/8/5b2/8/8/8/7p/7K b - - 0 1'},
      {label: 'White h6 + light Bf3 vs Kf7 btm (safe step to g8)', fen: '8/5k2/7P/8/8/5B2/8/4K3 b - - 0 1'},
      {label: 'White doubled h-pawns + light Bf3 vs Kh8', fen: '7k/7P/7P/8/8/5B2/8/4K3 w - - 0 1'},
    ];

    const nonFortresses = [
      {label: 'Right-colour bishop h7 + dark Bg3 vs Kh8', fen: '7k/7P/8/8/8/6B1/8/4K3 w - - 0 1'},
      {label: 'Right-colour bishop a7 + light Bd3 vs Ka8', fen: 'k7/P7/8/8/8/3B4/8/4K3 w - - 0 1'},
      {label: 'Cut-off king on a1 vs White h5/Kg6/Bf3', fen: '8/8/4K3/7P/8/5B2/8/k7 w - - 0 1'},
      {label: 'Cut-off king on c1 vs White h5/Kg6/Bf3', fen: '8/8/6K1/7P/8/5B2/8/2k5 w - - 0 1'},
      {label: 'Cut-off king on e8 vs White h6/Kg6/Bf3', fen: '4k3/8/6KP/8/8/5B2/8/8 w - - 0 1'},
      {label: 'Attacker breaks fortress with Bd5 (h6 vs Kf8 wtm)', fen: '5k2/8/7P/8/8/5B2/8/4K3 w - - 0 1'},
      {label: 'Attacker breaks fortress with Bd5 (h5 Kg6 vs Kf8 wtm)', fen: '5k2/8/6K1/7P/8/5B2/8/8 w - - 0 1'},
      {label: 'Cut-off king c8 vs a6/Kb6/Bc3', fen: '2k5/8/PK6/8/8/2B5/8/8 w - - 0 1'},
    ];

    it('scales confirmed fortresses near zero without altering FIDE insufficient material', () => {
      for (const tc of fortresses) {
        const pos = createPositionFromFen(tc.fen);
        expect(classifySpecialEndgame(pos), tc.label).toBe('wrong_bishop_rook_pawn_fortress');
        expect(isInsufficientMaterial(pos), tc.label).toBe(false);
        expect(Math.abs(evaluate(pos)), tc.label).toBeLessThanOrEqual(24);

        const engTT = new FirebrandSearchEngine();
        const engNoTT = new FirebrandSearchEngine();
        for (const depth of [1, 3, 5]) {
          const on = engTT.searchFen(tc.fen, {
            limits: {maxDepth: depth},
            clearTable: true,
            useTranspositionTable: true,
          });
          const off = engNoTT.searchFen(tc.fen, {
            limits: {maxDepth: depth},
            clearTable: true,
            useTranspositionTable: false,
          });
          expect(on.isTerminal, `${tc.label} d${depth}`).toBe(false);
          expect(Math.abs(on.scoreCp), `${tc.label} d${depth}`).toBeLessThanOrEqual(30);
          expect(on.scoreCp, `${tc.label} d${depth} TT parity`).toBe(off.scoreCp);
        }
      }
    });

    it('leaves cut-off kings, right-colour bishops, and fortress-breaking positions unclassified and winning', () => {
      const eng = new FirebrandSearchEngine();
      for (const tc of nonFortresses) {
        const pos = createPositionFromFen(tc.fen);
        expect(classifySpecialEndgame(pos), tc.label).toBe('none');
        expect(evaluate(pos), tc.label).toBeGreaterThan(500);
      }

      // Specifically verify White still finds 1. Bd5! to prevent Black's king from reaching h8
      const bd5Break = eng.searchFen('5k2/8/7P/8/8/5B2/8/4K3 w - - 0 1', {
        limits: {maxDepth: 5},
        clearTable: true,
      });
      expect(bd5Break.bestMoveUci).toBe('f3d5');
      expect(bd5Break.scoreCp).toBeGreaterThan(800);

      // Cut-off king retains large winning search score
      const cutOff = eng.searchFen('8/8/4K3/7P/8/5B2/8/k7 w - - 0 1', {
        limits: {maxDepth: 5},
        clearTable: true,
      });
      expect(cutOff.scoreCp).toBeGreaterThan(1000);
    });
  });

  describe('Consistency, symmetry, and immutability invariants', () => {
    it('keeps evaluate() bit-for-bit identical to evaluateBreakdown(), preserves symmetry, and never mutates position', () => {
      const fens = [
        '4k3/8/8/3NN3/8/8/8/4K3 w - - 0 1',
        '4k3/8/8/4p3/8/3N4/8/4K3 w - - 0 1',
        '7k/7P/8/8/8/5B2/8/4K3 w - - 0 1',
        'k7/P7/8/8/8/2B5/8/4K3 w - - 0 1',
        '8/8/4K3/7P/8/5B2/8/k7 w - - 0 1',
        '5k2/8/6K1/7P/8/5B2/8/8 b - - 0 1',
      ];

      const neg = (v: number) => (v === 0 ? 0 : -v);

      for (const fen of fens) {
        const pos = createPositionFromFen(fen);
        const before = pos.snapshot();
        const fast = evaluate(pos);
        const bd = evaluateBreakdown(pos);
        expect(fast, fen).toBe(bd.totalSideToMove);
        expect(EnginePosition.snapshotsEqual(before, pos.snapshot())).toBe(true);

        const flipped = createPositionFromFen(flipColorsFen(fen));
        const bdFlip = evaluateBreakdown(flipped);
        expect(bd.totalSideToMove, `flip stm ${fen}`).toBe(bdFlip.totalSideToMove);
        expect(bd.totalWhitePerspective, `flip white ${fen}`).toBe(
          neg(bdFlip.totalWhitePerspective),
        );

        const mirrored = createPositionFromFen(mirrorHorizontalFen(fen));
        const bdMir = evaluateBreakdown(mirrored);
        expect(bd.totalWhitePerspective, `mirror ${fen}`).toBe(
          bdMir.totalWhitePerspective,
        );
      }
    });
  });
});
