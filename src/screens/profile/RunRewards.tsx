import { useEffect, useState } from 'react';
import { sfx } from '../../audio/sfx';
import { ACHIEVEMENT_BY_ID } from '../../progression/achievements';
import type { RunOutcome } from '../../progression/progress';
import { THEME_BY_ID } from '../../progression/themes';
import { levelProgress, titleForLevel } from '../../progression/xp';
import { formatScore } from '../../ui/format';
import { ThemeSwatch } from './ThemeSwatch';

/** Animate a number from `from` to `to` (eased). Jumps straight to `to` when `skip`. */
function useTween(from: number, to: number, ms: number, delay: number, skip: boolean): number {
  const [v, setV] = useState(skip ? to : from);
  useEffect(() => {
    if (skip || from === to) {
      setV(to);
      return;
    }
    let raf = 0;
    const t0 = performance.now() + delay;
    const tick = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - t0) / ms));
      setV(from + (to - from) * (1 - Math.pow(1 - k, 3)));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [from, to, ms, delay, skip]);
  return v;
}

/**
 * Results-screen rewards: XP gained (line by line), an XP bar that fills towards the next
 * level, a level-up celebration, and newly unlocked achievements and highway themes.
 * Reduced motion: no fill animation or burst, everything shown at once.
 */
export function RunRewards({ outcome, reduced }: { outcome: RunOutcome; reduced: boolean }) {
  const xp = useTween(outcome.xpBefore, outcome.xpAfter, 1600, 700, reduced);
  const lp = levelProgress(xp);
  const leveledUp = outcome.levelAfter > outcome.levelBefore;
  const showLevelUp = leveledUp && lp.level >= outcome.levelAfter;
  const gained = Math.round(xp - outcome.xpBefore);
  const achievements = outcome.newAchievements.map((id) => ACHIEVEMENT_BY_ID.get(id)).filter((a) => !!a);
  const themes = outcome.newThemes.map((id) => THEME_BY_ID.get(id)).filter((t) => !!t);

  useEffect(() => {
    if (showLevelUp) sfx.play('levelUp', 0.8);
  }, [showLevelUp]);
  const anyUnlock = achievements.length + themes.length > 0;
  useEffect(() => {
    if (!anyUnlock) return;
    const id = window.setTimeout(() => sfx.play('unlock', 0.7), reduced ? 200 : 2500);
    return () => window.clearTimeout(id);
  }, [anyUnlock, reduced]);

  return (
    <section className={`gz-rewards ${reduced ? 'is-calm' : ''}`} aria-label="Progress">
      <div className="gz-rewards__head">
        <span className="gz-rewards__xp" aria-live="polite">
          +{formatScore(gained)} <small>XP</small>
        </span>
        <span className="gz-rewards__level">
          Level <b>{lp.level}</b> · {titleForLevel(lp.level)}
        </span>
      </div>
      <div
        className={`gz-xpbar ${showLevelUp ? 'is-up' : ''}`}
        role="progressbar"
        aria-label={`Level ${lp.level} progress`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(lp.fraction * 100)}
      >
        <div className="gz-xpbar__fill" style={{ width: `${lp.fraction * 100}%` }} />
      </div>
      <p className="gz-rewards__next gz-small gz-muted">
        {lp.max ? 'Max level reached' : `${formatScore(lp.toNext)} XP to level ${lp.level + 1}`}
      </p>
      <ul className="gz-rewards__lines">
        {outcome.xp.lines.map((l) => (
          <li key={l.key} className={`gz-rewards__line gz-rewards__line--${l.key}`}>
            <span>{l.label}</span>
            <span>
              {l.xp > 0 ? '+' : '−'}
              {formatScore(Math.abs(l.xp))}
            </span>
          </li>
        ))}
      </ul>
      {showLevelUp && (
        <div className="gz-levelup" role="status">
          <span className="gz-levelup__kicker">Level up!</span>
          <span className="gz-levelup__level">Level {outcome.levelAfter}</span>
          <span className="gz-levelup__title">{titleForLevel(outcome.levelAfter)}</span>
        </div>
      )}
      {anyUnlock && (
        <div className="gz-unlocks">
          {achievements.map((a) => (
            <p key={a.id} className="gz-achievement" role="status">
              <span className="gz-achievement__kicker">Achievement unlocked</span>
              <span className="gz-achievement__name">{a.name}</span>
              <span className="gz-achievement__desc">{a.description}</span>
            </p>
          ))}
          {themes.map((t) => (
            <p key={t.id} className="gz-achievement gz-achievement--theme" role="status">
              <ThemeSwatch id={t.id} small />
              <span className="gz-achievement__kicker">New highway theme</span>
              <span className="gz-achievement__name">{t.name}</span>
              <span className="gz-achievement__desc">Pick it in Profile → Themes.</span>
            </p>
          ))}
        </div>
      )}
    </section>
  );
}
