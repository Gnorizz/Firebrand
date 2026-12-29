import {Menu} from 'lucide-react';
import {BrandMark} from './BrandMark';
import styles from './AppLayout.module.css';

interface HeaderProps {
  currentSectionLabel: string;
  onOpenMenu: () => void;
}

export function Header({currentSectionLabel, onOpenMenu}: HeaderProps) {
  return (
    <header className={styles.mobileHeader}>
      <button
        type="button"
        className={styles.mobileMenuBtn}
        onClick={onOpenMenu}
        aria-label="Open navigation menu"
      >
        <Menu size={20} aria-hidden="true" />
      </button>

      <div className={styles.brandLockup}>
        <BrandMark />
        <span className={styles.brandName}>FIREBRAND</span>
      </div>

      <span
        style={{
          fontSize: '12px',
          color: 'var(--text-muted)',
          whiteSpace: 'nowrap',
        }}
      >
        {currentSectionLabel}
      </span>
    </header>
  );
}
