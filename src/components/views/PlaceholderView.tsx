import {ArrowLeft} from 'lucide-react';
import styles from './Views.module.css';

interface SpecItem {
  key: string;
  description: string;
}

interface PlaceholderViewProps {
  sectionName: string;
  title: string;
  lead: string;
  cardTitle: string;
  cardBody: string;
  specs: SpecItem[];
  onReturnToPlay: () => void;
}

export function PlaceholderView({
  sectionName,
  title,
  lead,
  cardTitle,
  cardBody,
  specs,
  onReturnToPlay,
}: PlaceholderViewProps) {
  return (
    <div className={styles.viewPage}>
      <header className={styles.pageHeader}>
        <p className={styles.pageKicker}>{sectionName} · Planned for a later stage</p>
        <h1 className={styles.pageTitle}>{title}</h1>
        <p className={styles.pageLead}>{lead}</p>
      </header>

      <section className={styles.surfaceCard}>
        <h2 className={styles.cardTitle}>{cardTitle}</h2>
        <p className={styles.cardText}>{cardBody}</p>

        <ul className={styles.specList}>
          {specs.map((spec) => (
            <li key={spec.key} className={styles.specRow}>
              <span className={styles.specKey}>{spec.key}</span>
              <span className={styles.specVal}>{spec.description}</span>
            </li>
          ))}
        </ul>

        <div className={styles.actionRow}>
          <button
            type="button"
            className={styles.primaryBtn}
            onClick={onReturnToPlay}
          >
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Return to Board</span>
          </button>
        </div>
      </section>
    </div>
  );
}
