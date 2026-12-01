import { useEffect, useState } from 'react';
import { sfx } from '../audio/sfx';
import { DIFFICULTIES, DIFFICULTY_LABELS, type Difficulty, type InputMode, type ScoreSummary, type SongRecord } from '../types';
import { formatPercent, formatScore } from '../ui/format';
import { ScreenShell } from '../ui/ScreenShell';
import { prefersReducedMotion, useSettings } from '../ui/SettingsContext';
import { Stars } from '../ui/Stars';
import { useMenuNav } from '../ui/useMenuNav';
import type { RunOutcome } from '../progression/progress';
import { RunRewards } from './profile/RunRewards';

function useCountUp(target: number, ms: number, skip: boolean): number {
  const [v, setV] = useState(skip ? target : 0);
  useEffect(() => {
    if (skip) {
      setV(target);
      return;
    }
    const t0 = performance.now();
    let raf = requestAnimationFrame(function tick(now) {
      const k = Math.min(1, (now - t0) / ms);
      setV(target * (1 - Math.pow(1 - k, 3)));
      if (k < 1) raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [target, ms, skip]);
  return v;
}

export function ResultsScreen({
  song,
  difficulty,
  summary,
  newBest,
  practice,
  input = 'tap',
  tutorial,
  rewards = null,
  onPlayAgain,
  onTryLevel,
  onSongSelect,
}: {
  song: SongRecord;
  difficulty: Difficulty;
  summary: ScoreSummary;
  newBest: boolean;
  practice: boolean;
  /** How the run was played: mic runs check chords. */
  input?: InputMode;
  /** Tutorial practice song: achievement banner + Continue. */
  tutorial?: { achievement: string | null; onContinue: () => void };
  /** Stage 5: XP, level-ups, achievements and themes earned by this run. */
  rewards?: RunOutcome | null;
  onPlayAgain: () => void;
  onTryLevel: (d: Difficulty) => void;
  onSongSelect: () => void;
}) {
  const { settings } = useSettings();
  const reduced = prefersReducedMotion(settings);
  const score = useCountUp(summary.score, 1400, reduced);
  const changes = summary.changes;
  const nextLevel = DIFFICULTIES[DIFFICULTIES.indexOf(difficulty) + 1];
  const nudge = !tutorial && nextLevel && (summary.grade === 'S' || summary.grade === 'A') ? nextLevel : undefined;
  // Chords were checked if the mic scored any strum (the summary says so) or the run used the mic at all.
  const chordsChecked = !!changes?.chordChecked || input === 'mic';

  const actions = tutorial
    ? [
        { label: 'Continue', run: tutorial.onContinue, primary: true },
        { label: 'Play again', run: onPlayAgain, primary: false },
      ]
    : [
        ...(nudge ? [{ label: `Try ${DIFFICULTY_LABELS[nudge]}`, run: () => onTryLevel(nudge), primary: true }] : []),
        { label: 'Play again', run: onPlayAgain, primary: !nudge },
        { label: 'Song select', run: onSongSelect, primary: false },
      ];
  const nav = useMenuNav({ count: actions.length, orientation: 'horizontal', onSelect: (i) => actions[i].run(), onBack: tutorial ? tutorial.onContinue : onSongSelect });

  useEffect(() => {
    const id = window.setTimeout(() => sfx.play(summary.grade === 'S' || summary.grade === 'A' ? 'combo' : 'select'), reduced ? 0 : 600);
    return () => window.clearTimeout(id);
  }, [summary.grade, reduced]);

  return (
    <ScreenShell className="gz-results" title={<h1 className="gz-heading">Results</h1>} hint={tutorial ? "←→ move · Enter select · Esc continue" : "←→ move · Enter select · Esc song select"}>
      <div className="gz-panel gz-results__panel">
        <p className="gz-results__song">
          {song.title} <span className={`gz-level-tag gz-level-tag--${difficulty}`}>{DIFFICULTY_LABELS[difficulty]}</span>
        </p>
        <div className={`gz-results__grade gz-grade gz-grade--${summary.grade}`} aria-label={`Grade ${summary.grade}`}>
          {summary.grade}
        </div>
        <Stars count={summary.stars} animate={!reduced} className="gz-results__stars" />
        {newBest && <p className="gz-newbest">New best!</p>}
        {tutorial?.achievement && (
          <p className="gz-achievement" role="status">
            <span className="gz-achievement__kicker">Achievement unlocked</span>
            <span className="gz-achievement__name">{tutorial.achievement}</span>
          </p>
        )}
        {practice && <p className="gz-muted">Practice run — not saved as a best score.</p>}
        <p className="gz-results__score">{formatScore(score)}</p>
        <div className="gz-breakdown">
          <section className="gz-breakdown__panel">
            <h2 className="gz-subheading">
              Strumming <span>{formatPercent(summary.strumAccuracy ?? summary.accuracy)}</span>
            </h2>
            <dl className="gz-stats">
              <div className="gz-stats--perfect">
                <dt>Perfect</dt>
                <dd>{summary.perfect}</dd>
              </div>
              <div className="gz-stats--good">
                <dt>Good</dt>
                <dd>{summary.good}</dd>
              </div>
              <div className="gz-stats--miss">
                <dt>Miss</dt>
                <dd>{summary.miss}</dd>
              </div>
            </dl>
          </section>
          <section className="gz-breakdown__panel">
            <h2 className="gz-subheading">
              Chord changes <span>{changes ? formatPercent(changes.accuracy) : '—'}</span>
            </h2>
            <dl className="gz-stats">
              <div className="gz-stats--perfect">
                <dt>Clean</dt>
                <dd>
                  {changes?.clean ?? 0}
                  <small>/{changes?.total ?? 0}</small>
                </dd>
              </div>
              <div className="gz-stats--miss">
                <dt>Missed</dt>
                <dd>{changes?.missed ?? 0}</dd>
              </div>
            </dl>
            {changes && !chordsChecked && <p className="gz-muted gz-small">Tap mode: changes judged on timing only. Switch Settings → Input to Microphone to check your chords.</p>}
          </section>
        </div>
        <dl className="gz-stats gz-stats--overall">
          <div>
            <dt>Overall accuracy</dt>
            <dd>{formatPercent(summary.accuracy)}</dd>
          </div>
          <div>
            <dt>Max combo</dt>
            <dd>{summary.maxCombo}</dd>
          </div>
          {(summary.zeroActivations ?? 0) > 0 && (
            <div className="gz-stats--zero">
              <dt>Zero Mode bonus</dt>
              <dd>
                +{formatScore(summary.zeroBonus ?? 0)}
                <small> ×{summary.zeroActivations}</small>
              </dd>
            </div>
          )}
        </dl>
        {rewards && <RunRewards outcome={rewards} reduced={reduced} />}
        {nudge && <p className="gz-tip">Nice playing! Ready for {DIFFICULTY_LABELS[nudge]}? More chords and faster strumming.</p>}
        <div className="gz-row">
          {actions.map((a, i) => (
            <button key={a.label} className={`gz-btn ${a.primary ? '' : 'gz-btn--ghost'}`} {...nav.itemProps(i)}>
              {a.label}
            </button>
          ))}
        </div>
      </div>
    </ScreenShell>
  );
}
