import styles from './AppLayout.module.css';

interface BrandMarkProps {
  className?: string;
}

export function BrandMark({className}: BrandMarkProps) {
  return (
    <svg
      viewBox="0 0 28 28"
      className={className ?? styles.brandMark}
      aria-hidden="true"
    >
      <rect width="28" height="28" rx="6" fill="#1c2028" />
      <rect
        x="0.5"
        y="0.5"
        width="27"
        height="27"
        rx="5.5"
        fill="none"
        stroke="#2f3644"
      />
      <path
        d="M8.5 21.5h11v-2.2h-11v2.2Zm1.4-3.4h8.6c.4-3.9-.3-8.1-4.1-10.7L12.7 6l-.8 1.9L9.4 9.5c-.6.4-.8 1.1-.4 1.7l1.3 1.9c.2.3.6.4 1 .3l2.2-.7-.8 2.2-2.8 3.2Z"
        fill="#d97736"
      />
    </svg>
  );
}
