import {useCallback, useMemo, useState, type DragEvent} from 'react';
import {getOrderedBoardSquares} from '../../chess/game/boardCoordinates';
import type {
  BoardOrientation,
  BoardThemeId,
  LastMoveHighlight,
  LegalMoveOption,
  PieceColor,
  PiecePlacement,
  PromotionPieceType,
  SquareName,
} from '../../chess/types/chess.types';
import {ChessSquare} from './ChessSquare';
import {PromotionModal} from './PromotionModal';
import styles from './ChessBoard.module.css';

interface PendingPromotion {
  from: SquareName;
  to: SquareName;
  color: PieceColor;
}

interface ChessBoardProps {
  board: (PiecePlacement | null)[][];
  sideToMove: PieceColor;
  orientation: BoardOrientation;
  isGameOver: boolean;
  interactionDisabled?: boolean;
  lastMove: LastMoveHighlight | null;
  checkedKingSquare: SquareName | null;
  showCoordinates: boolean;
  highlightLegalMoves: boolean;
  highlightLastMove: boolean;
  boardTheme: BoardThemeId;
  getLegalMovesForSquare: (square: SquareName) => LegalMoveOption[];
  isPromotionMove: (from: SquareName, to: SquareName) => boolean;
  onAttemptMove: (
    from: SquareName,
    to: SquareName,
    promotion?: PromotionPieceType,
  ) => boolean;
}

export function ChessBoard({
  board,
  sideToMove,
  orientation,
  isGameOver,
  interactionDisabled = false,
  lastMove,
  checkedKingSquare,
  showCoordinates,
  highlightLegalMoves,
  highlightLastMove,
  boardTheme,
  getLegalMovesForSquare,
  isPromotionMove,
  onAttemptMove,
}: ChessBoardProps) {
  const locked = isGameOver || interactionDisabled;
  const [selectedSquare, setSelectedSquare] = useState<SquareName | null>(null);
  const [dragOrigin, setDragOrigin] = useState<SquareName | null>(null);
  const [dragOverSquare, setDragOverSquare] = useState<SquareName | null>(null);
  const [pendingPromotion, setPendingPromotion] =
    useState<PendingPromotion | null>(null);

  const orderedCells = useMemo(
    () => getOrderedBoardSquares(orientation),
    [orientation],
  );

  // Compute legal destinations for the currently active selection or drag origin.
  const activeOrigin = dragOrigin ?? selectedSquare;
  const legalMovesForOrigin = useMemo(() => {
    if (!activeOrigin || locked) return [];
    const cell = orderedCells.find((c) => c.square === activeOrigin);
    if (!cell) return [];
    const piece = board[cell.boardRow][cell.boardCol];
    if (!piece || piece.color !== sideToMove) return [];
    return getLegalMovesForSquare(activeOrigin);
  }, [
    activeOrigin,
    board,
    getLegalMovesForSquare,
    locked,
    orderedCells,
    sideToMove,
  ]);

  const legalTargetMap = useMemo(() => {
    const map = new Map<SquareName, {isCapture: boolean}>();
    for (const move of legalMovesForOrigin) {
      const existing = map.get(move.to);
      map.set(move.to, {
        isCapture: Boolean(existing?.isCapture || move.isCapture || move.isEnPassant),
      });
    }
    return map;
  }, [legalMovesForOrigin]);

  const clearInteractionState = useCallback(() => {
    setSelectedSquare(null);
    setDragOrigin(null);
    setDragOverSquare(null);
  }, []);

  const executeOrPromptMove = useCallback(
    (from: SquareName, to: SquareName) => {
      if (isPromotionMove(from, to)) {
        setPendingPromotion({from, to, color: sideToMove});
        setDragOrigin(null);
        setDragOverSquare(null);
        return;
      }

      const moved = onAttemptMove(from, to);
      if (moved) {
        clearInteractionState();
      } else {
        setDragOrigin(null);
        setDragOverSquare(null);
      }
    },
    [clearInteractionState, isPromotionMove, onAttemptMove, sideToMove],
  );

  const handleSquareClick = useCallback(
    (square: SquareName) => {
      if (locked || pendingPromotion) {
        return;
      }

      const cell = orderedCells.find((c) => c.square === square);
      if (!cell) return;
      const piece = board[cell.boardRow][cell.boardCol];

      // Clicking the already selected square deselects it.
      if (selectedSquare === square) {
        setSelectedSquare(null);
        return;
      }

      // If a friendly piece is already selected and destination is a legal target, move there.
      if (selectedSquare && legalTargetMap.has(square)) {
        executeOrPromptMove(selectedSquare, square);
        return;
      }

      // Clicking a friendly piece selects it.
      if (piece && piece.color === sideToMove) {
        setSelectedSquare(square);
        return;
      }

      // Clicking an illegal empty or enemy square clears selection.
      setSelectedSquare(null);
    },
    [
      board,
      executeOrPromptMove,
      locked,
      legalTargetMap,
      orderedCells,
      pendingPromotion,
      selectedSquare,
      sideToMove,
    ],
  );

  const handlePieceDragStart = useCallback(
    (square: SquareName, event: DragEvent<HTMLDivElement>) => {
      if (locked || pendingPromotion) {
        event.preventDefault();
        return;
      }
      const cell = orderedCells.find((c) => c.square === square);
      if (!cell) return;
      const piece = board[cell.boardRow][cell.boardCol];
      if (!piece || piece.color !== sideToMove) {
        event.preventDefault();
        return;
      }

      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', square);
      setSelectedSquare(square);
      setDragOrigin(square);
    },
    [board, locked, orderedCells, pendingPromotion, sideToMove],
  );

  const handleSquareDragOver = useCallback(
    (square: SquareName, event: DragEvent<HTMLButtonElement>) => {
      if (!dragOrigin) return;
      if (legalTargetMap.has(square) || square === dragOrigin) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        if (dragOverSquare !== square) {
          setDragOverSquare(square);
        }
      }
    },
    [dragOrigin, dragOverSquare, legalTargetMap],
  );

  const handleSquareDragLeave = useCallback((square: SquareName) => {
    setDragOverSquare((current) => (current === square ? null : current));
  }, []);

  const handleSquareDrop = useCallback(
    (square: SquareName, event: DragEvent<HTMLButtonElement>) => {
      event.preventDefault();
      const from = (dragOrigin ?? event.dataTransfer.getData('text/plain')) as
        | SquareName
        | '';
      setDragOverSquare(null);

      if (!from || from === square) {
        setDragOrigin(null);
        return;
      }

      if (legalTargetMap.has(square)) {
        executeOrPromptMove(from, square);
      } else {
        setDragOrigin(null);
      }
    },
    [dragOrigin, executeOrPromptMove, legalTargetMap],
  );

  const handlePieceDragEnd = useCallback(() => {
    setDragOrigin(null);
    setDragOverSquare(null);
  }, []);

  const handlePromotionSelect = useCallback(
    (piece: PromotionPieceType) => {
      if (!pendingPromotion) return;
      onAttemptMove(pendingPromotion.from, pendingPromotion.to, piece);
      setPendingPromotion(null);
      clearInteractionState();
    },
    [clearInteractionState, onAttemptMove, pendingPromotion],
  );

  const handlePromotionCancel = useCallback(() => {
    setPendingPromotion(null);
    setSelectedSquare(null);
  }, []);

  return (
    <div
      className={styles.boardOuter}
      data-board-theme={boardTheme}
      data-orientation={orientation}
    >
      <div
        className={styles.boardGrid}
        role="grid"
        aria-label={`Chessboard, ${orientation} perspective, ${sideToMove === 'w' ? 'White' : 'Black'} to move`}
      >
        {orderedCells.map((cell) => {
          const piece = board[cell.boardRow][cell.boardCol];
          const isSelected =
            selectedSquare === cell.square &&
            !locked &&
            piece?.color === sideToMove;
          const isLastMove =
            highlightLastMove &&
            lastMove !== null &&
            (lastMove.from === cell.square || lastMove.to === cell.square);
          const legalInfo = legalTargetMap.get(cell.square);
          const isLegalTarget = highlightLegalMoves && Boolean(legalInfo);
          const isCaptureTarget = Boolean(legalInfo?.isCapture);
          const isInCheck = checkedKingSquare === cell.square;
          const isFriendly =
            !locked && piece !== null && piece.color === sideToMove;
          const isInteractive = isFriendly || Boolean(legalInfo);

          return (
            <ChessSquare
              key={cell.square}
              square={cell.square}
              isLight={cell.isLight}
              piece={piece}
              isSelected={isSelected}
              isLastMove={isLastMove}
              isLegalTarget={isLegalTarget}
              isCaptureTarget={isCaptureTarget}
              isInCheck={isInCheck}
              isInteractive={isInteractive}
              isDraggable={isFriendly}
              isDragOver={dragOverSquare === cell.square && Boolean(legalInfo)}
              showRankCoord={showCoordinates && cell.displayCol === 0}
              showFileCoord={showCoordinates && cell.displayRow === 7}
              onSquareClick={handleSquareClick}
              onPieceDragStart={handlePieceDragStart}
              onSquareDragOver={handleSquareDragOver}
              onSquareDragLeave={handleSquareDragLeave}
              onSquareDrop={handleSquareDrop}
              onPieceDragEnd={handlePieceDragEnd}
            />
          );
        })}
      </div>

      {pendingPromotion && (
        <PromotionModal
          color={pendingPromotion.color}
          from={pendingPromotion.from}
          to={pendingPromotion.to}
          onSelect={handlePromotionSelect}
          onCancel={handlePromotionCancel}
        />
      )}
    </div>
  );
}
