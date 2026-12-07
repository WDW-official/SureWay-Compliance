export default function AdminSkeleton({ variant = 'rows', label = 'Loading workspace' }: {
  variant?: 'metrics' | 'rows' | 'form';
  label?: string;
}) {
  const count = variant === 'metrics' ? 10 : variant === 'rows' ? 4 : 3;
  return <div className={`admin-skeleton admin-skeleton-${variant}${variant === 'metrics' ? ' admin-metrics' : ''}`} role="status">
    <span className="sr-only">{label}</span>
    {Array.from({ length: count }, (_, index) => <div key={index} className="admin-skeleton-item" aria-hidden="true">
      <span className="admin-skeleton-bar" /><span className="admin-skeleton-bar" />
    </div>)}
  </div>;
}
