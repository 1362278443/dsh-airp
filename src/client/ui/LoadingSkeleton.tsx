export interface LoadingSkeletonProps {
  variant: 'cards' | 'list' | 'form';
  rows?: number;
  label?: string;
}

/** Soft DSH-token skeleton loader replacing bare "正在加载…" text placeholders. */
export function LoadingSkeleton({ variant, rows = variant === 'cards' ? 6 : 4, label = '加载中' }: LoadingSkeletonProps) {
  const items = Array.from({ length: rows }, (_, index) => index);
  return (
    <div data-airp className={`airp-skeleton airp-skeleton--${variant}`} role="status" aria-label={label} aria-busy="true">
      {variant === 'cards'
        ? items.map(index => (
            <div key={index} className="airp-skeleton-card">
              <div className="airp-skeleton-block airp-skeleton-media" />
              <div className="airp-skeleton-block airp-skeleton-line" />
              <div className="airp-skeleton-block airp-skeleton-line-short" />
            </div>
          ))
        : variant === 'form'
          ? items.map(index => (
              <div key={index} className="airp-skeleton-form-row">
                <div className="airp-skeleton-form-text">
                  <div className="airp-skeleton-block airp-skeleton-line" />
                  <div className="airp-skeleton-block airp-skeleton-line-short" />
                </div>
                <div className="airp-skeleton-block airp-skeleton-control" />
              </div>
            ))
          : items.map(index => (
              <div key={index} className="airp-skeleton-list-row">
                <div className="airp-skeleton-block airp-skeleton-avatar" />
                <div className="airp-skeleton-form-text">
                  <div className="airp-skeleton-block airp-skeleton-line" />
                  <div className="airp-skeleton-block airp-skeleton-line-short" />
                </div>
              </div>
            ))}
    </div>
  );
}
