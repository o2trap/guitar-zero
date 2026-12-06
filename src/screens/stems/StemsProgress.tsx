import { formatBytes, formatTime } from '../../ui/format';
import { formatEta } from '../youtube/ytMeta';
import type { FullScanPhase, FullScanProgress } from './fullScanJob';

const LABEL: Record<FullScanPhase, string> = {
  model: 'Getting the model',
  capturing: 'Listening at 1x',
  analysing: 'Chords + beats',
  decoding: 'Reading the song',
  separating: 'Removing the guitar',
  encoding: 'Packing the backing',
  saving: 'Saving',
  done: 'Done',
};

/** Steps shown as chips (file songs vs YouTube). */
export const FILE_STEPS: FullScanPhase[] = ['model', 'decoding', 'separating', 'encoding'];
export const YT_STEPS: FullScanPhase[] = ['capturing', 'analysing', 'separating', 'encoding'];

function detail(p: FullScanProgress): string {
  switch (p.phase) {
    case 'model':
      return p.total ? `${formatBytes(p.loaded ?? 0)} of ${formatBytes(p.total)}` : 'Checking the cache…';
    case 'capturing':
      return p.scan ? `${formatTime(p.scan.songTime)} / ${p.scan.duration > 0 ? formatTime(p.scan.duration) : '—'}${p.scan.phase === 'paused-ad' ? ' · paused for an ad' : p.scan.phase === 'buffering' ? ' · buffering' : ''}` : '';
    case 'analysing':
      return p.scan?.analysis !== undefined ? `${Math.round((p.scan.analysis ?? 0) * 100)}%` : '';
    case 'separating':
      return p.chunks ? `Part ${p.done ?? 0} of ${p.chunks}` : 'Starting the separator…';
    default:
      return '';
  }
}

/** Progress panel for a full scan: step chips, overall bar, phase detail and ETA. */
export function StemsProgress({ progress, steps, note }: { progress: FullScanProgress; steps: FullScanPhase[]; note?: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, progress.overall)) * 100);
  const eta = progress.etaSec !== undefined && (progress.phase === 'separating' || progress.phase === 'capturing') ? progress.etaSec : null;
  const cur = steps.indexOf(progress.phase);
  return (
    <div className="gz-stems-progress" aria-busy={progress.phase !== 'done'}>
      <ul className="gz-scan__chips" aria-label="Full scan steps">
        {steps.map((s, i) => (
          <li key={s} className={`gz-scan__chip ${s === progress.phase ? 'is-on' : ''} ${cur > i || progress.phase === 'done' || progress.phase === 'saving' ? 'is-done' : ''}`} aria-current={s === progress.phase ? 'step' : undefined}>
            {LABEL[s]}
          </li>
        ))}
      </ul>
      <div className="gz-progress gz-stems-bar" role="progressbar" aria-label="Full scan" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-valuetext={LABEL[progress.phase]}>
        <div className="gz-progress__fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="gz-scan__meta">
        <span>{LABEL[progress.phase]}…</span>
        <span className="gz-muted">{detail(progress)}</span>
        <span>{eta !== null ? `About ${formatEta(eta)} left` : `${pct}%`}</span>
      </div>
      {note && <p className="gz-muted gz-small">{note}</p>}
    </div>
  );
}
