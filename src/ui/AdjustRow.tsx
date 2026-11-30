import type { ReactNode } from 'react';
import type { MenuItemProps } from './useMenuNav';

/**
 * A menu row whose value changes with ◀ ▶ (keyboard/gamepad left/right via the
 * parent menu's onAdjust, or the arrow buttons / optional range for pointers).
 */
export function AdjustRow({
  label,
  valueText,
  navProps,
  onAdjust,
  children,
  slider,
}: {
  label: string;
  valueText: string;
  navProps: MenuItemProps;
  onAdjust: (delta: -1 | 1) => void;
  children?: ReactNode;
  slider?: { min: number; max: number; now: number };
}) {
  const { ref, ...rest } = navProps;
  return (
    <div
      ref={ref}
      {...rest}
      className="gz-row-item gz-adjust"
      role={slider ? 'slider' : 'group'}
      aria-label={label}
      aria-valuemin={slider?.min}
      aria-valuemax={slider?.max}
      aria-valuenow={slider?.now}
      aria-valuetext={valueText}
    >
      <span className="gz-row-item__label">{label}</span>
      <span className="gz-adjust__control">
        <button
          type="button"
          tabIndex={-1}
          className="gz-adjust__arrow"
          aria-label={`Decrease ${label}`}
          onClick={(e) => {
            e.stopPropagation();
            onAdjust(-1);
          }}
        >
          ◀
        </button>
        <span className="gz-adjust__value">{valueText}</span>
        <button
          type="button"
          tabIndex={-1}
          className="gz-adjust__arrow"
          aria-label={`Increase ${label}`}
          onClick={(e) => {
            e.stopPropagation();
            onAdjust(1);
          }}
        >
          ▶
        </button>
      </span>
      {children}
    </div>
  );
}

/** Range input for pointer users inside an AdjustRow (not in the tab order). */
export function RowRange({ min, max, step, value, onChange, label }: { min: number; max: number; step: number; value: number; onChange: (v: number) => void; label: string }) {
  return (
    <input
      className="gz-range"
      type="range"
      tabIndex={-1}
      aria-hidden="true"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={value}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => onChange(Number(e.target.value))}
      style={{ ['--fill' as string]: `${((value - min) / (max - min)) * 100}%` }}
    />
  );
}
