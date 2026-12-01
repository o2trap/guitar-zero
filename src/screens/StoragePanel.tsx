import { formatBytes } from '../ui/format';
import type { StorageInfo } from './useStorageInfo';

/** Read-only storage facts shown in Settings → Storage. */
export function StoragePanel({ info }: { info: StorageInfo }) {
  const { songs, usage, persisted, showSafariTip, backings } = info;
  const pct = usage && usage.quota > 0 ? Math.min(100, (usage.usage / usage.quota) * 100) : 0;
  return (
    <div className="gz-storage">
      <p>
        Songs kept on this device: <strong>{songs ?? '…'}</strong>
      </p>
      {backings && backings.count > 0 && (
        <p>
          Backing tracks (guitar removed): <strong>{backings.count}</strong> <span className="gz-muted">· {formatBytes(backings.bytes)}</span>
        </p>
      )}
      {usage && (
        <div className="gz-storage__usage">
          <div className="gz-meter" role="img" aria-label={`${formatBytes(usage.usage)} of ${formatBytes(usage.quota)} used`}>
            <div className="gz-meter__fill" style={{ width: `${Math.max(1, pct)}%` }} />
          </div>
          <span className="gz-muted">
            {formatBytes(usage.usage)} used of {formatBytes(usage.quota)} available
          </span>
        </div>
      )}
      <p className={persisted ? 'gz-ok' : 'gz-warn'}>
        {persisted ? '● Protected from automatic clean-up' : '● Browser may clear this if space runs low'}
      </p>
      {showSafariTip && <p className="gz-tip">Add Guitar Zero to your Home Screen so Safari keeps your songs (Safari clears site data after 7 days without a visit).</p>}
    </div>
  );
}
