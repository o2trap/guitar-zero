import { memo } from 'react';
import { ChordDiagram } from '../../ui/ChordDiagram';
import { formatScore } from '../../ui/format';
import type { HudState } from './engine';
import { colorFor, diagramFor } from './gameBridge';

const ChordCards = memo(function ChordCards({ current, next, colorBlind, changeSoon }: { current: string | null; next: string | null; colorBlind: boolean; changeSoon: boolean }) {
  return (
    <div className="gz-hud__chords">
      {current ? (
        <ChordDiagram label="Now" name={current} data={diagramFor(current)} color={colorFor(current, colorBlind)} />
      ) : (
        <div className="gz-chord gz-chord--md gz-chord--rest">
          <figcaption className="gz-chord__label">Now</figcaption>
          <div className="gz-chord__name">—</div>
        </div>
      )}
      {next && (
        <div className={`gz-hud__next ${changeSoon ? 'is-soon' : ''}`}>
          <ChordDiagram label="Next" size="sm" name={next} data={diagramFor(next)} color={colorFor(next, colorBlind)} />
          <div className="gz-approach" aria-hidden="true">
            <div className="gz-approach__fill" />
          </div>
        </div>
      )}
    </div>
  );
});

export function Hud({ hud, colorBlind, onZero }: { hud: HudState; colorBlind: boolean; onZero: () => void }) {
  const comboScale = 1 + Math.min(hud.combo, 100) / 160;
  const zeroReady = hud.zeroMeter >= 1 && !hud.zeroActive;
  return (
    <div className="gz-hud" data-zero={hud.zeroActive || undefined}>
      <div className="gz-hud__progress" aria-hidden="true">
        <div className="gz-hud__progress-fill" />
      </div>
      <div className="gz-hud__score" aria-live="off">
        <span className="gz-hud__label">Score</span>
        <span className="gz-hud__score-value">{formatScore(hud.score)}</span>
      </div>
      <div className="gz-hud__streak">
        <div className={`gz-mult gz-mult--x${hud.multiplier}`} aria-label={`Multiplier ${hud.multiplier}`}>
          ×{hud.multiplier}
        </div>
        <div key={hud.combo} className={`gz-combo ${hud.combo >= 10 ? 'gz-combo--hot' : ''}`} style={{ ['--combo-scale' as string]: comboScale }}>
          <span className="gz-combo__n">{hud.combo}</span>
          <span className="gz-combo__label">combo</span>
        </div>
        <button
          type="button"
          tabIndex={-1}
          className={`gz-zero ${zeroReady ? 'is-ready' : ''} ${hud.zeroActive ? 'is-active' : ''}`}
          onPointerDown={(e) => {
            e.preventDefault();
            onZero();
          }}
          aria-label={zeroReady ? 'Zero Mode ready: activate' : 'Zero meter'}
        >
          <span className="gz-zero__fill" style={{ width: `${hud.zeroMeter * 100}%` }} />
          <span className="gz-zero__text">{hud.zeroActive ? 'ZERO MODE ×2' : zeroReady ? 'ZERO READY · Z / Y' : 'ZERO'}</span>
        </button>
      </div>
      <div className="gz-crowd" role="meter" aria-label="Crowd" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(hud.crowd * 100)}>
        <div className="gz-crowd__bar">
          <div className="gz-crowd__fill" style={{ height: `${hud.crowd * 100}%` }} />
        </div>
        <span className="gz-hud__label">Crowd</span>
      </div>
      <ChordCards current={hud.current} next={hud.next} colorBlind={colorBlind} changeSoon={hud.changeSoon} />
    </div>
  );
}
