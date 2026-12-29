import {useState, type ReactNode} from 'react';
import {Header} from './Header';
import {NAV_ITEMS, Sidebar, type StudioSectionId} from './Sidebar';
import styles from './AppLayout.module.css';

interface AppLayoutProps {
  activeSection: StudioSectionId;
  onSelectSection: (section: StudioSectionId) => void;
  children: ReactNode;
}

export function AppLayout({
  activeSection,
  onSelectSection,
  children,
}: AppLayoutProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const currentLabel =
    NAV_ITEMS.find((item) => item.id === activeSection)?.label ?? 'Play';

  return (
    <div className={styles.appShell}>
      <Sidebar
        activeSection={activeSection}
        isOpen={menuOpen}
        onSelectSection={onSelectSection}
        onClose={() => setMenuOpen(false)}
      />
      <div className={styles.mainColumn}>
        <Header
          currentSectionLabel={currentLabel}
          onOpenMenu={() => setMenuOpen(true)}
        />
        <main className={styles.mainContent}>{children}</main>
      </div>
    </div>
  );
}
