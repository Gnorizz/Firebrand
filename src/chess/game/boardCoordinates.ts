import type {
  BoardFile,
  BoardOrientation,
  BoardRank,
  SquareName,
} from '../types/chess.types';

export const BOARD_FILES: readonly BoardFile[] = [
  'a',
  'b',
  'c',
  'd',
  'e',
  'f',
  'g',
  'h',
] as const;

export const BOARD_RANKS_FROM_TOP: readonly BoardRank[] = [
  '8',
  '7',
  '6',
  '5',
  '4',
  '3',
  '2',
  '1',
] as const;

export function getDisplayFiles(
  orientation: BoardOrientation,
): readonly BoardFile[] {
  return orientation === 'white'
    ? BOARD_FILES
    : [...BOARD_FILES].reverse();
}

export function getDisplayRanks(
  orientation: BoardOrientation,
): readonly BoardRank[] {
  return orientation === 'white'
    ? BOARD_RANKS_FROM_TOP
    : [...BOARD_RANKS_FROM_TOP].reverse();
}

export interface SquareGridCell {
  square: SquareName;
  file: BoardFile;
  rank: BoardRank;
  displayRow: number;
  displayCol: number;
  boardRow: number;
  boardCol: number;
  isLight: boolean;
}

export function isLightSquare(square: SquareName): boolean {
  const fileIndex = BOARD_FILES.indexOf(square[0] as BoardFile);
  const rankNumber = Number(square[1]);
  // a1 is dark (0 + 1 = 1 -> odd -> dark); h1 is light (7 + 1 = 8 -> even -> light)
  return (fileIndex + rankNumber) % 2 === 0;
}

export function squareToBoardIndices(square: SquareName): {
  row: number;
  col: number;
} {
  const col = BOARD_FILES.indexOf(square[0] as BoardFile);
  const row = 8 - Number(square[1]);
  return {row, col};
}

export function indicesToSquare(row: number, col: number): SquareName {
  const file = BOARD_FILES[col];
  const rank = String(8 - row) as BoardRank;
  return `${file}${rank}`;
}

export function getOrderedBoardSquares(
  orientation: BoardOrientation,
): SquareGridCell[] {
  const files = getDisplayFiles(orientation);
  const ranks = getDisplayRanks(orientation);
  const cells: SquareGridCell[] = [];

  for (let displayRow = 0; displayRow < 8; displayRow += 1) {
    const rank = ranks[displayRow];
    for (let displayCol = 0; displayCol < 8; displayCol += 1) {
      const file = files[displayCol];
      const square: SquareName = `${file}${rank}`;
      const {row: boardRow, col: boardCol} = squareToBoardIndices(square);
      cells.push({
        square,
        file,
        rank,
        displayRow,
        displayCol,
        boardRow,
        boardCol,
        isLight: isLightSquare(square),
      });
    }
  }

  return cells;
}

export function isValidSquareName(value: string): value is SquareName {
  if (value.length !== 2) return false;
  return (
    BOARD_FILES.includes(value[0] as BoardFile) &&
    BOARD_RANKS_FROM_TOP.includes(value[1] as BoardRank)
  );
}
