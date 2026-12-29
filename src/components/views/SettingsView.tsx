import type {
  BoardOrientation,
  BoardThemeId,
  StudioPreferences,
} from '../../chess/types/chess.types';
import styles from './Views.module.css';

interface SettingsViewProps {
  preferences: StudioPreferences;
  onUpdatePreferences: (partial: Partial<StudioPreferences>) => void;
  onApplyOrientation: (orientation: BoardOrientation) => void;
}

const BOARD_THEMES: {
  id: BoardThemeId;
  label: string;
  light: string;
  dark: string;
}[] = [
  {id: 'slate', label: 'Tournament Slate', light: '#cdd4de', dark: '#5e6b7c'},
  {id: 'walnut', label: 'Classic Walnut', light: '#dfcfb5', dark: '#8f6b4b'},
  {id: 'forest', label: 'Club Green', light: '#e3e5d3', dark: '#637f57'},
];

export function SettingsView({
  preferences,
  onUpdatePreferences,
  onApplyOrientation,
}: SettingsViewProps) {
  return (
    <div className={styles.viewPage}>
      <header className={styles.pageHeader}>
        <p className={styles.pageKicker}>Workspace preferences</p>
        <h1 className={styles.pageTitle}>Settings</h1>
        <p className={styles.pageLead}>
          Customize board appearance, visual aids, and interaction feedback. Settings are saved locally in your browser.
        </p>
      </header>

      <section className={styles.surfaceCard}>
        <div className={styles.settingsSection}>
          <h2 className={styles.cardTitle}>Board surface</h2>
          <div className={styles.themeGrid} role="radiogroup" aria-label="Board theme">
            {BOARD_THEMES.map((theme) => {
              const active = preferences.boardTheme === theme.id;
              return (
                <button
                  key={theme.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`${styles.themeOption} ${active ? styles.themeOptionActive : ''}`}
                  onClick={() => onUpdatePreferences({boardTheme: theme.id})}
                >
                  <div className={styles.themeSwatch} aria-hidden="true">
                    <span style={{backgroundColor: theme.light}} />
                    <span style={{backgroundColor: theme.dark}} />
                    <span style={{backgroundColor: theme.dark}} />
                    <span style={{backgroundColor: theme.light}} />
                  </div>
                  <span className={styles.themeLabel}>{theme.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <section className={styles.surfaceCard}>
        <h2 className={styles.cardTitle}>Board display and feedback</h2>
        <div>
          <div className={styles.settingRow}>
            <div className={styles.settingCopy}>
              <span className={styles.settingName}>Coordinates</span>
              <span className={styles.settingDesc}>
                Show file letters (a–h) and rank numbers (1–8) inside edge squares.
              </span>
            </div>
            <div className={styles.segmented} role="group" aria-label="Coordinates toggle">
              <button
                type="button"
                className={`${styles.segBtn} ${preferences.showCoordinates ? styles.segBtnActive : ''}`}
                onClick={() => onUpdatePreferences({showCoordinates: true})}
              >
                Show
              </button>
              <button
                type="button"
                className={`${styles.segBtn} ${!preferences.showCoordinates ? styles.segBtnActive : ''}`}
                onClick={() => onUpdatePreferences({showCoordinates: false})}
              >
                Hide
              </button>
            </div>
          </div>

          <div className={styles.settingRow}>
            <div className={styles.settingCopy}>
              <span className={styles.settingName}>Legal move indicators</span>
              <span className={styles.settingDesc}>
                Highlight reachable squares and captures when selecting a piece.
              </span>
            </div>
            <div className={styles.segmented} role="group" aria-label="Legal move indicators">
              <button
                type="button"
                className={`${styles.segBtn} ${preferences.highlightLegalMoves ? styles.segBtnActive : ''}`}
                onClick={() => onUpdatePreferences({highlightLegalMoves: true})}
              >
                On
              </button>
              <button
                type="button"
                className={`${styles.segBtn} ${!preferences.highlightLegalMoves ? styles.segBtnActive : ''}`}
                onClick={() => onUpdatePreferences({highlightLegalMoves: false})}
              >
                Off
              </button>
            </div>
          </div>

          <div className={styles.settingRow}>
            <div className={styles.settingCopy}>
              <span className={styles.settingName}>Last move highlight</span>
              <span className={styles.settingDesc}>
                Tint the origin and destination squares of the most recent move.
              </span>
            </div>
            <div className={styles.segmented} role="group" aria-label="Last move highlight">
              <button
                type="button"
                className={`${styles.segBtn} ${preferences.highlightLastMove ? styles.segBtnActive : ''}`}
                onClick={() => onUpdatePreferences({highlightLastMove: true})}
              >
                On
              </button>
              <button
                type="button"
                className={`${styles.segBtn} ${!preferences.highlightLastMove ? styles.segBtnActive : ''}`}
                onClick={() => onUpdatePreferences({highlightLastMove: false})}
              >
                Off
              </button>
            </div>
          </div>

          <div className={styles.settingRow}>
            <div className={styles.settingCopy}>
              <span className={styles.settingName}>Move sound effects</span>
              <span className={styles.settingDesc}>
                Play subtle synthesized audio cues for moves, captures, checks, and game endings.
              </span>
            </div>
            <div className={styles.segmented} role="group" aria-label="Move sound effects">
              <button
                type="button"
                className={`${styles.segBtn} ${preferences.soundEnabled ? styles.segBtnActive : ''}`}
                onClick={() => onUpdatePreferences({soundEnabled: true})}
              >
                On
              </button>
              <button
                type="button"
                className={`${styles.segBtn} ${!preferences.soundEnabled ? styles.segBtnActive : ''}`}
                onClick={() => onUpdatePreferences({soundEnabled: false})}
              >
                Off
              </button>
            </div>
          </div>

          <div className={styles.settingRow}>
            <div className={styles.settingCopy}>
              <span className={styles.settingName}>Default orientation</span>
              <span className={styles.settingDesc}>
                Choose which side sits at the bottom when opening FIREBRAND.
              </span>
            </div>
            <div className={styles.segmented} role="group" aria-label="Default orientation">
              <button
                type="button"
                className={`${styles.segBtn} ${preferences.defaultOrientation === 'white' ? styles.segBtnActive : ''}`}
                onClick={() => {
                  onUpdatePreferences({defaultOrientation: 'white'});
                  onApplyOrientation('white');
                }}
              >
                White
              </button>
              <button
                type="button"
                className={`${styles.segBtn} ${preferences.defaultOrientation === 'black' ? styles.segBtnActive : ''}`}
                onClick={() => {
                  onUpdatePreferences({defaultOrientation: 'black'});
                  onApplyOrientation('black');
                }}
              >
                Black
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
