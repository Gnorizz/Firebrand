import {useMemo, useRef, useState, type ChangeEvent} from 'react';
import {
  BookmarkPlus,
  Download,
  FileUp,
  Pencil,
  Play,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {isStartingFen} from '../../chess/notation/FenService';
import {
  buildBatchPgnFilename,
  buildPgnFilename,
  exportGamePgn,
  exportMultiGamePgn,
  parseMultiPgn,
  triggerPgnDownload,
  type MultiPgnParseResult,
} from '../../chess/notation/PgnService';
import {
  filterAndSortSavedGames,
  formatDateDisplay,
  formatGameModeLabel,
  formatMoveCountLabel,
  type LibraryDateFilter,
  type LibraryModeFilter,
  type LibraryResultFilter,
  type LibrarySortBy,
} from '../../chess/storage/libraryQueries';
import {
  createSavedGameRecordFromParsedPgn,
  findMatchingDuplicateGame,
} from '../../chess/storage/localStorageService';
import type {GameMetadata, SavedGameRecord} from '../../chess/types/chess.types';
import styles from './Views.module.css';

interface GameLibraryViewProps {
  games: SavedGameRecord[];
  onSaveCurrentGame: () => void;
  onLoadGame: (game: SavedGameRecord) => void;
  onDeleteGame: (id: string) => void;
  onUpdateGameMetadata: (
    id: string,
    patch: {title?: string; metadata?: Partial<GameMetadata>},
  ) => boolean;
  onImportGames: (
    records: SavedGameRecord[],
    options?: {allowDuplicates?: boolean},
  ) => {addedCount: number; skippedCount: number};
  onNotify: (message: string) => void;
}

interface EditDraftState {
  id: string;
  originalDefaultTitle: string;
  title: string;
  white: string;
  black: string;
  event: string;
  site: string;
  date: string;
  round: string;
}

interface ImportPreviewSelection {
  parseResult: MultiPgnParseResult;
  duplicateIndices: Set<number>;
  checkedIndices: Set<number>;
}

export function GameLibraryView({
  games,
  onSaveCurrentGame,
  onLoadGame,
  onDeleteGame,
  onUpdateGameMetadata,
  onImportGames,
  onNotify,
}: GameLibraryViewProps) {
  const [search, setSearch] = useState('');
  const [resultFilter, setResultFilter] = useState<LibraryResultFilter>('all');
  const [modeFilter, setModeFilter] = useState<LibraryModeFilter>('all');
  const [dateFilter, setDateFilter] = useState<LibraryDateFilter>('all');
  const [sortBy, setSortBy] = useState<LibrarySortBy>('newest');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  const [editDraft, setEditDraft] = useState<EditDraftState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SavedGameRecord | null>(null);

  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<ImportPreviewSelection | null>(
    null,
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const filteredGames = useMemo(
    () =>
      filterAndSortSavedGames(games, {
        search,
        resultFilter,
        modeFilter,
        dateFilter,
        sortBy,
      }),
    [games, search, resultFilter, modeFilter, dateFilter, sortBy],
  );

  const hasActiveFilters =
    search.trim().length > 0 ||
    resultFilter !== 'all' ||
    modeFilter !== 'all' ||
    dateFilter !== 'all';

  const validSelectedIds = useMemo(() => {
    const existingSet = new Set(games.map((g) => g.id));
    const next = new Set<string>();
    for (const id of selectedIds) {
      if (existingSet.has(id)) next.add(id);
    }
    return next;
  }, [games, selectedIds]);

  const allShownSelected =
    filteredGames.length > 0 &&
    filteredGames.every((g) => validSelectedIds.has(g.id));

  const toggleSelectGame = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleSelectAllShown = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allShownSelected) {
        for (const g of filteredGames) {
          next.delete(g.id);
        }
      } else {
        for (const g of filteredGames) {
          next.add(g.id);
        }
      }
      return next;
    });
  };

  const handleResetFilters = () => {
    setSearch('');
    setResultFilter('all');
    setModeFilter('all');
    setDateFilter('all');
  };

  const exportRecordsToDownload = (
    records: readonly SavedGameRecord[],
    filename: string,
  ) => {
    if (records.length === 0) {
      onNotify('No games selected for export');
      return;
    }
    const pgnText =
      records.length === 1
        ? exportGamePgn({
            startingFen: records[0].startingFen,
            movesSan: records[0].movesSan,
            metadata: records[0].metadata,
            result: records[0].result,
            termination: records[0].termination,
            extraHeaders: records[0].extraHeaders,
            commentsByPly: records[0].commentsByPly,
          })
        : exportMultiGamePgn(
            records.map((r) => ({
              startingFen: r.startingFen,
              movesSan: r.movesSan,
              metadata: r.metadata,
              result: r.result,
              termination: r.termination,
              extraHeaders: r.extraHeaders,
              commentsByPly: r.commentsByPly,
            })),
          );

    const download = triggerPgnDownload(pgnText, filename);
    if (download.initiated) {
      onNotify(`Exported ${records.length === 1 ? filename : `${records.length} games to ${filename}`}`);
    } else {
      onNotify(download.error ?? 'Failed to start PGN download');
    }
  };

  const handleExportSingle = (game: SavedGameRecord) => {
    exportRecordsToDownload([game], buildPgnFilename(game.metadata));
  };

  const handleExportSelected = () => {
    const selectedRecords = games.filter((g) => validSelectedIds.has(g.id));
    const filename =
      selectedRecords.length === 1
        ? buildPgnFilename(selectedRecords[0].metadata)
        : buildBatchPgnFilename(selectedRecords.length);
    exportRecordsToDownload(selectedRecords, filename);
  };

  const handleExportAll = () => {
    const filename =
      games.length === 1
        ? buildPgnFilename(games[0].metadata)
        : buildBatchPgnFilename(games.length);
    exportRecordsToDownload(games, filename);
  };

  const openEditModal = (game: SavedGameRecord) => {
    setEditDraft({
      id: game.id,
      originalDefaultTitle: `${game.metadata.white} vs ${game.metadata.black}`,
      title: game.title,
      white: game.metadata.white,
      black: game.metadata.black,
      event: game.metadata.event,
      site: game.metadata.site,
      date: game.metadata.date,
      round: game.metadata.round,
    });
  };

  const handleSaveEdit = () => {
    if (!editDraft) return;
    const trimmedWhite = editDraft.white.trim() || 'White';
    const trimmedBlack = editDraft.black.trim() || 'Black';
    // If user kept auto-generated title, update it cleanly alongside player names
    const nextAutoTitle = `${trimmedWhite} vs ${trimmedBlack}`;
    const trimmedTitle = editDraft.title.trim();
    const resolvedTitle =
      !trimmedTitle || trimmedTitle === editDraft.originalDefaultTitle
        ? nextAutoTitle
        : trimmedTitle;

    const ok = onUpdateGameMetadata(editDraft.id, {
      title: resolvedTitle,
      metadata: {
        white: trimmedWhite,
        black: trimmedBlack,
        event: editDraft.event.trim() || '?',
        site: editDraft.site.trim() || '?',
        date: editDraft.date.trim() || '????.??.??',
        round: editDraft.round.trim() || '-',
      },
    });
    if (ok) {
      setEditDraft(null);
      onNotify(`Updated details for "${resolvedTitle}"`);
    }
  };

  const runPgnPreview = (rawText: string) => {
    const parseResult = parseMultiPgn(rawText);
    const duplicateIndices = new Set<number>();
    const checkedIndices = new Set<number>();
    const batchSoFar: SavedGameRecord[] = [...games];

    for (const item of parseResult.games) {
      if (
        !item.success ||
        !item.startingFen ||
        !item.movesSan ||
        !item.metadata ||
        !item.result
      ) {
        continue;
      }

      const candidate = createSavedGameRecordFromParsedPgn({
        startingFen: item.startingFen,
        finalFen: item.finalFen,
        movesSan: item.movesSan,
        metadata: item.metadata,
        result: item.result,
        termination: item.termination,
        extraHeaders: item.extraHeaders,
        commentsByPly: item.commentsByPly,
        canonicalPgn: item.canonicalPgn,
      });

      const isDup = Boolean(findMatchingDuplicateGame(batchSoFar, candidate));
      if (isDup) {
        duplicateIndices.add(item.index);
      } else {
        checkedIndices.add(item.index);
        batchSoFar.push(candidate);
      }
    }

    setImportPreview({
      parseResult,
      duplicateIndices,
      checkedIndices,
    });
  };

  const handleOpenImport = () => {
    setImportOpen(true);
    setImportPreview(null);
  };

  const handleCloseImport = () => {
    setImportOpen(false);
    setImportPreview(null);
    setImportFileName(null);
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setImportFileName(file.name);
      setImportText(content);
      runPgnPreview(content);
    } catch {
      onNotify(`Failed to read file "${file.name}"`);
    } finally {
      e.target.value = '';
    }
  };

  const toggleImportIndex = (idx: number) => {
    setImportPreview((prev) => {
      if (!prev) return prev;
      const nextChecked = new Set(prev.checkedIndices);
      if (nextChecked.has(idx)) {
        nextChecked.delete(idx);
      } else {
        nextChecked.add(idx);
      }
      return {...prev, checkedIndices: nextChecked};
    });
  };

  const handleConfirmImport = () => {
    if (!importPreview) return;
    const recordsToAdd: SavedGameRecord[] = [];
    let allowDup = false;

    for (const item of importPreview.parseResult.games) {
      if (
        !item.success ||
        !item.startingFen ||
        !item.movesSan ||
        !item.metadata ||
        !item.result ||
        !importPreview.checkedIndices.has(item.index)
      ) {
        continue;
      }
      if (importPreview.duplicateIndices.has(item.index)) {
        allowDup = true;
      }
      recordsToAdd.push(
        createSavedGameRecordFromParsedPgn({
          startingFen: item.startingFen,
          finalFen: item.finalFen,
          movesSan: item.movesSan,
          metadata: item.metadata,
          result: item.result,
          termination: item.termination,
          extraHeaders: item.extraHeaders,
          commentsByPly: item.commentsByPly,
          canonicalPgn: item.canonicalPgn,
        }),
      );
    }

    if (recordsToAdd.length === 0) {
      onNotify('Select at least one valid game to import');
      return;
    }

    const res = onImportGames(recordsToAdd, {allowDuplicates: allowDup});
    setImportOpen(false);
    setImportPreview(null);
    setImportText('');
    setImportFileName(null);
    onNotify(
      res.skippedCount > 0
        ? `Imported ${res.addedCount} game(s) (${res.skippedCount} duplicate skipped)`
        : `Imported ${res.addedCount} game(s) into Game Library`,
    );
  };

  const checkedImportCount = importPreview?.checkedIndices.size ?? 0;

  return (
    <div className={styles.viewPage}>
      <header className={styles.pageHeader}>
        <p className={styles.pageKicker}>Local browser storage</p>
        <h1 className={styles.pageTitle}>Game Library</h1>
        <p className={styles.pageLead}>
          Browse saved games, search and filter records, edit game details without altering moves, import or export single and multi-game PGNs, and open any game for read-only replay.
        </p>
      </header>

      <section className={styles.libraryToolbar} aria-label="Library controls">
        <div className={styles.libraryActionRow}>
          <div className={styles.actionRow}>
            <button
              type="button"
              className={styles.primaryBtn}
              onClick={onSaveCurrentGame}
            >
              <BookmarkPlus size={15} aria-hidden="true" />
              <span>Save Current Game</span>
            </button>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={handleOpenImport}
            >
              <Upload size={14} aria-hidden="true" />
              <span>Import PGN</span>
            </button>
          </div>

          <div className={styles.actionRow}>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={handleExportSelected}
              disabled={validSelectedIds.size === 0}
            >
              <Download size={14} aria-hidden="true" />
              <span>Export Selected ({validSelectedIds.size})</span>
            </button>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={handleExportAll}
              disabled={games.length === 0}
            >
              <Download size={14} aria-hidden="true" />
              <span>Export All</span>
            </button>
          </div>
        </div>

        <div className={styles.filterGrid}>
          <label className={styles.filterField}>
            <span className={styles.fieldLabel}>Search library</span>
            <div className={styles.searchInputWrap}>
              <Search size={14} className={styles.searchIcon} aria-hidden="true" />
              <input
                type="search"
                className={`${styles.textInput} ${styles.searchInput}`}
                placeholder="Player, title, event, site, opening..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search saved games"
              />
              {search && (
                <button
                  type="button"
                  className={styles.clearSearchBtn}
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          </label>

          <label className={styles.filterField}>
            <span className={styles.fieldLabel}>Result</span>
            <select
              className={styles.selectInput}
              value={resultFilter}
              onChange={(e) =>
                setResultFilter(e.target.value as LibraryResultFilter)
              }
              aria-label="Filter by result"
            >
              <option value="all">All results</option>
              <option value="1-0">White won (1-0)</option>
              <option value="0-1">Black won (0-1)</option>
              <option value="1/2-1/2">Draw (1/2-1/2)</option>
              <option value="*">In progress (*)</option>
            </select>
          </label>

          <label className={styles.filterField}>
            <span className={styles.fieldLabel}>Mode</span>
            <select
              className={styles.selectInput}
              value={modeFilter}
              onChange={(e) => setModeFilter(e.target.value as LibraryModeFilter)}
              aria-label="Filter by game mode"
            >
              <option value="all">All modes</option>
              <option value="human_vs_engine">Human vs FIREBRAND</option>
              <option value="local">Free Play</option>
              <option value="imported">Imported PGN</option>
              <option value="unknown">Mode unknown</option>
            </select>
          </label>

          <label className={styles.filterField}>
            <span className={styles.fieldLabel}>Date</span>
            <select
              className={styles.selectInput}
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value as LibraryDateFilter)}
              aria-label="Filter by date"
            >
              <option value="all">All dates</option>
              <option value="today">Today</option>
              <option value="last_7_days">Last 7 days</option>
              <option value="last_30_days">Last 30 days</option>
              <option value="unknown">Unknown date</option>
            </select>
          </label>

          <label className={styles.filterField}>
            <span className={styles.fieldLabel}>Sort by</span>
            <select
              className={styles.selectInput}
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as LibrarySortBy)}
              aria-label="Sort saved games"
            >
              <option value="newest">Most recent</option>
              <option value="oldest">Oldest</option>
              <option value="players">Player name (A–Z)</option>
              <option value="result">Result</option>
            </select>
          </label>
        </div>

        {games.length > 0 && (
          <div className={styles.selectionSummaryBar}>
            <label className={styles.selectAllLabel}>
              <input
                type="checkbox"
                className={styles.checkboxInput}
                checked={allShownSelected}
                onChange={toggleSelectAllShown}
                disabled={filteredGames.length === 0}
              />
              <span>Select all shown ({filteredGames.length})</span>
            </label>

            <div className={styles.summaryCounts}>
              <span>
                Showing {filteredGames.length} of {games.length}{' '}
                {games.length === 1 ? 'game' : 'games'}
              </span>
              {hasActiveFilters && (
                <>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={handleResetFilters}
                  >
                    <RotateCcw size={12} aria-hidden="true" />
                    <span>Reset filters</span>
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {games.length === 0 ? (
        <section className={styles.emptyLibrary}>
          <h2 className={styles.cardTitle}>No saved games yet</h2>
          <p className={styles.cardText}>
            Save the current board position or import a single or multi-game `.pgn` file to build your local chess library.
          </p>
          <div className={styles.actionRow}>
            <button
              type="button"
              className={styles.primaryBtn}
              onClick={onSaveCurrentGame}
            >
              <BookmarkPlus size={14} aria-hidden="true" />
              <span>Save Current Game</span>
            </button>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={handleOpenImport}
            >
              <Upload size={14} aria-hidden="true" />
              <span>Import PGN</span>
            </button>
          </div>
        </section>
      ) : filteredGames.length === 0 ? (
        <section className={styles.emptyLibrary}>
          <h2 className={styles.cardTitle}>No matching games</h2>
          <p className={styles.cardText}>
            No saved games match your current search query or filter criteria.
          </p>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={handleResetFilters}
          >
            <RotateCcw size={14} aria-hidden="true" />
            <span>Reset filters</span>
          </button>
        </section>
      ) : (
        <div className={styles.libraryList} role="list" aria-label="Saved games">
          {filteredGames.map((game) => {
            const isSelected = validSelectedIds.has(game.id);
            const dateDisplay = formatDateDisplay(game);
            const playersLine = `${game.metadata.white} vs ${game.metadata.black}`;
            const showSeparatePlayers =
              game.title.trim().toLowerCase() !== playersLine.toLowerCase();
            const isCustomStart = !isStartingFen(game.startingFen);
            const commentCount = game.commentsByPly
              ? Object.keys(game.commentsByPly).length
              : 0;

            return (
              <article
                key={game.id}
                className={`${styles.libraryItem} ${isSelected ? styles.libraryItemSelected : ''}`}
                role="listitem"
              >
                <div className={styles.libraryItemLeft}>
                  <input
                    type="checkbox"
                    className={`${styles.checkboxInput} ${styles.libraryItemCheck}`}
                    checked={isSelected}
                    onChange={() => toggleSelectGame(game.id)}
                    aria-label={`Select ${game.title}`}
                  />
                  <div className={styles.libraryInfo}>
                    <div className={styles.libraryTitleRow}>
                      <h2 className={styles.libraryTitle}>{game.title}</h2>
                      {showSeparatePlayers && (
                        <span className={styles.libraryPlayersSub}>
                          {playersLine}
                        </span>
                      )}
                    </div>

                    <div className={styles.libraryMeta}>
                      <span className={styles.monoMeta}>{game.result}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatGameModeLabel(game.gameMode)}</span>
                      <span aria-hidden="true">·</span>
                      <span className={styles.monoMeta}>
                        {formatMoveCountLabel(game.plyCount)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{dateDisplay.pgnDateText}</span>
                      {game.metadata.event && game.metadata.event !== '?' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{game.metadata.event}</span>
                        </>
                      )}
                      {game.termination && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{game.termination}</span>
                        </>
                      )}
                      {isCustomStart && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Custom FEN</span>
                        </>
                      )}
                      {commentCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            {commentCount}{' '}
                            {commentCount === 1 ? 'comment' : 'comments'}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className={styles.actionRow}>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => onLoadGame(game)}
                    aria-label={`Replay ${game.title}`}
                  >
                    <Play size={13} aria-hidden="true" />
                    <span>Replay</span>
                  </button>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => openEditModal(game)}
                    aria-label={`Edit details for ${game.title}`}
                  >
                    <Pencil size={13} aria-hidden="true" />
                    <span>Edit</span>
                  </button>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => handleExportSingle(game)}
                    aria-label={`Export PGN for ${game.title}`}
                  >
                    <Download size={13} aria-hidden="true" />
                    <span>PGN</span>
                  </button>
                  <button
                    type="button"
                    className={styles.dangerBtn}
                    onClick={() => setDeleteTarget(game)}
                    aria-label={`Delete ${game.title}`}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    <span>Delete</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Edit Metadata Modal */}
      {editDraft && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-game-modal-title"
        >
          <div className={styles.modalDialog}>
            <div className={styles.modalHeader}>
              <h2 id="edit-game-modal-title" className={styles.modalTitle}>
                Edit Game Details
              </h2>
              <button
                type="button"
                className={styles.modalCloseBtn}
                onClick={() => setEditDraft(null)}
                aria-label="Close edit modal"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className={styles.modalBody}>
              <p className={styles.modalHint}>
                Updates library metadata and PGN headers only. Chess moves, starting position, and result remain unchanged.
              </p>

              <div className={styles.editFormGrid}>
                <label className={`${styles.filterField} ${styles.editFieldFull}`}>
                  <span className={styles.fieldLabel}>Game title</span>
                  <input
                    type="text"
                    className={styles.textInput}
                    value={editDraft.title}
                    onChange={(e) =>
                      setEditDraft({...editDraft, title: e.target.value})
                    }
                  />
                </label>

                <label className={styles.filterField}>
                  <span className={styles.fieldLabel}>White</span>
                  <input
                    type="text"
                    className={styles.textInput}
                    value={editDraft.white}
                    onChange={(e) =>
                      setEditDraft({...editDraft, white: e.target.value})
                    }
                  />
                </label>

                <label className={styles.filterField}>
                  <span className={styles.fieldLabel}>Black</span>
                  <input
                    type="text"
                    className={styles.textInput}
                    value={editDraft.black}
                    onChange={(e) =>
                      setEditDraft({...editDraft, black: e.target.value})
                    }
                  />
                </label>

                <label className={`${styles.filterField} ${styles.editFieldFull}`}>
                  <span className={styles.fieldLabel}>Event</span>
                  <input
                    type="text"
                    className={styles.textInput}
                    value={editDraft.event}
                    onChange={(e) =>
                      setEditDraft({...editDraft, event: e.target.value})
                    }
                  />
                </label>

                <label className={`${styles.filterField} ${styles.editFieldFull}`}>
                  <span className={styles.fieldLabel}>Site</span>
                  <input
                    type="text"
                    className={styles.textInput}
                    value={editDraft.site}
                    onChange={(e) =>
                      setEditDraft({...editDraft, site: e.target.value})
                    }
                  />
                </label>

                <label className={styles.filterField}>
                  <span className={styles.fieldLabel}>Date (YYYY.MM.DD)</span>
                  <input
                    type="text"
                    className={styles.textInput}
                    value={editDraft.date}
                    onChange={(e) =>
                      setEditDraft({...editDraft, date: e.target.value})
                    }
                  />
                </label>

                <label className={styles.filterField}>
                  <span className={styles.fieldLabel}>Round</span>
                  <input
                    type="text"
                    className={styles.textInput}
                    value={editDraft.round}
                    onChange={(e) =>
                      setEditDraft({...editDraft, round: e.target.value})
                    }
                  />
                </label>
              </div>
            </div>

            <div className={styles.modalFooter}>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => setEditDraft(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.primaryBtn}
                onClick={handleSaveEdit}
              >
                Save Details
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-game-modal-title"
        >
          <div className={styles.modalDialog}>
            <div className={styles.modalHeader}>
              <h2 id="delete-game-modal-title" className={styles.modalTitle}>
                Delete Saved Game?
              </h2>
              <button
                type="button"
                className={styles.modalCloseBtn}
                onClick={() => setDeleteTarget(null)}
                aria-label="Cancel delete"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className={styles.modalBody}>
              <p className={styles.modalHint}>
                Remove <strong>{deleteTarget.title}</strong> ({deleteTarget.result} ·{' '}
                {formatMoveCountLabel(deleteTarget.plyCount)}) from local browser storage? This cannot be undone.
              </p>
            </div>

            <div className={styles.modalFooter}>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => setDeleteTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.dangerBtn}
                onClick={() => {
                  onDeleteGame(deleteTarget.id);
                  setDeleteTarget(null);
                }}
              >
                <Trash2 size={13} aria-hidden="true" />
                <span>Confirm Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PGN Import Modal */}
      {importOpen && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-labelledby="import-pgn-modal-title"
        >
          <div className={`${styles.modalDialog} ${styles.modalDialogWide}`}>
            <div className={styles.modalHeader}>
              <h2 id="import-pgn-modal-title" className={styles.modalTitle}>
                Import PGN to Library
              </h2>
              <button
                type="button"
                className={styles.modalCloseBtn}
                onClick={handleCloseImport}
                aria-label="Close PGN import"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className={styles.modalBody}>
              <p className={styles.modalHint}>
                Upload a `.pgn` file or paste single-game or multi-game PGN text, review the parsed preview, then confirm to save into your library.
              </p>

              <div className={styles.fileUploadRow}>
                <div className={styles.actionRow}>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pgn,.txt,text/plain"
                    className={styles.hiddenFileInput}
                    onChange={(e) => void handleFileChange(e)}
                    aria-label="Upload PGN file"
                  />
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <FileUp size={14} aria-hidden="true" />
                    <span>Choose .pgn File</span>
                  </button>
                  {importFileName && (
                    <span className={styles.modalHint}>{importFileName}</span>
                  )}
                </div>

                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={() => runPgnPreview(importText)}
                  disabled={importText.trim().length === 0}
                >
                  <span>Preview PGN</span>
                </button>
              </div>

              <label className={styles.filterField}>
                <span className={styles.fieldLabel}>PGN text</span>
                <textarea
                  className={styles.monoTextarea}
                  placeholder='[Event "Example"]&#10;[White "Player 1"]&#10;[Black "Player 2"]&#10;&#10;1. e4 e5 2. Nf3 Nc6 *'
                  value={importText}
                  onChange={(e) => {
                    setImportText(e.target.value);
                    if (importPreview) setImportPreview(null);
                  }}
                />
              </label>

              {importPreview && (
                <>
                  <div className={styles.previewSummary} role="status">
                    <span>
                      Detected {importPreview.parseResult.totalDetected}{' '}
                      {importPreview.parseResult.totalDetected === 1 ? 'game' : 'games'} ·{' '}
                      {importPreview.parseResult.validCount} valid ·{' '}
                      {importPreview.parseResult.errorCount} failed ·{' '}
                      {importPreview.duplicateIndices.size} duplicate
                    </span>
                    <span>Selected to import: {checkedImportCount}</span>
                  </div>

                  <div className={styles.previewList} role="list" aria-label="Import preview">
                    {importPreview.parseResult.games.map((item) => {
                      if (!item.success) {
                        return (
                          <div
                            key={`err-${item.index}`}
                            className={`${styles.previewItem} ${styles.previewItemError}`}
                            role="listitem"
                          >
                            <p className={styles.previewErrorText} role="alert">
                              {item.error ?? `Game #${item.index}: Invalid PGN.`}
                            </p>
                          </div>
                        );
                      }

                      const isDup = importPreview.duplicateIndices.has(item.index);
                      const isChecked = importPreview.checkedIndices.has(item.index);
                      const title = item.metadata
                        ? `${item.metadata.white} vs ${item.metadata.black}`
                        : `Game #${item.index}`;
                      const isCustomStart =
                        item.startingFen && !isStartingFen(item.startingFen);

                      return (
                        <div
                          key={`ok-${item.index}`}
                          className={styles.previewItem}
                          role="listitem"
                        >
                          <div className={styles.previewItemHead}>
                            <label className={styles.previewItemLabel}>
                              <input
                                type="checkbox"
                                className={styles.checkboxInput}
                                checked={isChecked}
                                onChange={() => toggleImportIndex(item.index)}
                              />
                              <span>
                                Game #{item.index}: {title}
                              </span>
                            </label>
                            <span className={styles.monoMeta}>{item.result}</span>
                          </div>

                          <div className={styles.libraryMeta}>
                            <span className={styles.monoMeta}>
                              {formatMoveCountLabel(item.movesSan?.length ?? 0)}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{item.metadata?.date ?? 'Date unknown'}</span>
                            {item.metadata?.event && item.metadata.event !== '?' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{item.metadata.event}</span>
                              </>
                            )}
                            {isCustomStart && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>Custom starting FEN</span>
                              </>
                            )}
                            {item.termination && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{item.termination}</span>
                              </>
                            )}
                          </div>

                          {isDup && (
                            <p className={styles.previewDuplicateText}>
                              Matches an existing game in your library (unchecked by default to avoid duplicates).
                            </p>
                          )}

                          {item.warnings?.map((warn, wIdx) => (
                            <p key={wIdx} className={styles.previewWarningText}>
                              Note: {warn}
                            </p>
                          ))}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

            <div className={styles.modalFooter}>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={handleCloseImport}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.primaryBtn}
                onClick={handleConfirmImport}
                disabled={checkedImportCount === 0}
              >
                <Upload size={14} aria-hidden="true" />
                <span>Confirm Import ({checkedImportCount})</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
