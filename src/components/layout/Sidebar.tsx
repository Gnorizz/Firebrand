import {
  Activity,
  BookOpen,
  Cpu,
  Crosshair,
  FolderOpen,
  Grid2x2,
  Settings,
  Swords,
  X,
} from 'lucide-react';
import {BrandMark} from './BrandMark';
import styles from './AppLayout.module.css';

export type StudioSectionId =
  | 'play'
  | 'analysis'
  | 'arena'
  | 'engines'
  | 'openings'
  | 'training'
  | 'library'
  | 'settings';

export interface NavItemConfig {
  id: StudioSectionId;
  label: string;
}

export const NAV_ITEMS: readonly NavItemConfig[] = [
  {id: 'play', label: 'Play'},
  {id: 'analysis', label: 'Analysis'},
  {id: 'arena', label: 'Engine Arena'},
  {id: 'engines', label: 'Engine Manager'},
  {id: 'openings', label: 'Openings'},
  {id: 'training', label: 'Training'},
  {id: 'library', label: 'Game Library'},
  {id: 'settings', label: 'Settings'},
] as const;

interface SidebarProps {
  activeSection: StudioSectionId;
  isOpen: boolean;
  onSelectSection: (section: StudioSectionId) => void;
  onClose: () => void;
}

function renderIcon(id: StudioSectionId) {
  switch (id) {
    case 'play':
      return <Grid2x2 size={17} aria-hidden="true" />;
    case 'analysis':
      return <Activity size={17} aria-hidden="true" />;
    case 'arena':
      return <Swords size={17} aria-hidden="true" />;
    case 'engines':
      return <Cpu size={17} aria-hidden="true" />;
    case 'openings':
      return <BookOpen size={17} aria-hidden="true" />;
    case 'training':
      return <Crosshair size={17} aria-hidden="true" />;
    case 'library':
      return <FolderOpen size={17} aria-hidden="true" />;
    case 'settings':
      return <Settings size={17} aria-hidden="true" />;
  }
}

export function Sidebar({
  activeSection,
  isOpen,
  onSelectSection,
  onClose,
}: SidebarProps) {
  return (
    <>
      {isOpen && (
        <div
          className={styles.drawerBackdrop}
          onClick={onClose}
          aria-hidden="true"
        />
      )}
      <aside
        className={`${styles.sidebar} ${isOpen ? styles.sidebarOpen : ''}`}
        aria-label="Primary navigation"
      >
        <div className={styles.brandLockup}>
          <BrandMark />
          <span className={styles.brandName}>FIREBRAND</span>
          <button
            type="button"
            className={styles.sidebarCloseBtn}
            onClick={onClose}
            aria-label="Close navigation menu"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <nav className={styles.navSection}>
          {NAV_ITEMS.map((item) => {
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`${styles.navItem} ${isActive ? styles.navItemActive : ''}`}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => {
                  onSelectSection(item.id);
                  onClose();
                }}
              >
                {renderIcon(item.id)}
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className={styles.sidebarFooter}>
          <p className={styles.sidebarFooterLine}>FIREBRAND 0.4.0-alpha</p>
          <p className={styles.sidebarFooterLine}>Local Worker Engine</p>
        </div>
      </aside>
    </>
  );
}
