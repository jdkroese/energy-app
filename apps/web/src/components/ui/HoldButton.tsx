import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Icon } from './Icon';
import { ensureDsStyles } from './dsStyles';
import { usePrefersReducedMotion } from '../../lib/usePrefersReducedMotion';

/* ============================================================================
 * HoldButton — hold-to-confirm for safety-critical actions (unlock / open a door).
 * Press and hold for `holdMs` (default 1.2 s); a progress fill shows the hold, and
 * releasing early cancels. Works with pointer AND keyboard (hold Space or Enter).
 * With prefers-reduced-motion the fill does not animate (it switches to a static
 * "keep holding" state) but the full hold is still required.
 * ==========================================================================*/

export interface HoldButtonProps {
  /** Visible label, e.g. "Hold to unlock". */
  children: ReactNode;
  /** Accessible name, e.g. "Hold to unlock Front door". */
  'aria-label': string;
  onConfirm: () => void;
  disabled?: boolean;
  /** Lucide icon name shown before the label. */
  icon?: string;
  /** Hold duration in ms. */
  holdMs?: number;
  tone?: 'default' | 'danger';
  /** Minimum touch-target height in px (≥44 on mobile). */
  minHeight?: number;
  block?: boolean;
  style?: CSSProperties;
}

export function HoldButton({
  children,
  onConfirm,
  disabled = false,
  icon,
  holdMs = 1200,
  tone = 'default',
  minHeight = 44,
  block = false,
  style,
  ...rest
}: HoldButtonProps) {
  ensureDsStyles();
  const reduced = usePrefersReducedMotion();
  const [progress, setProgress] = useState(0); // 0..1
  const [holding, setHolding] = useState(false);
  const raf = useRef<number | null>(null);
  const startAt = useRef(0);
  const doneRef = useRef(false);
  const confirmRef = useRef(onConfirm);
  confirmRef.current = onConfirm;

  const stop = useCallback(() => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = null;
    setHolding(false);
    setProgress(0);
  }, []);

  const start = useCallback(() => {
    if (disabled || raf.current !== null) return;
    doneRef.current = false;
    startAt.current = performance.now();
    setHolding(true);
    const step = (now: number) => {
      const p = Math.min(1, (now - startAt.current) / holdMs);
      setProgress(p);
      if (p >= 1) {
        raf.current = null;
        setHolding(false);
        setProgress(0);
        if (!doneRef.current) {
          doneRef.current = true;
          confirmRef.current();
        }
        return;
      }
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  }, [disabled, holdMs]);

  useEffect(() => () => { if (raf.current !== null) cancelAnimationFrame(raf.current); }, []);
  useEffect(() => { if (disabled) stop(); }, [disabled, stop]);

  const fill = tone === 'danger' ? 'var(--danger)' : 'var(--warning)';

  return (
    <button
      type="button"
      {...rest}
      disabled={disabled}
      aria-disabled={disabled || undefined}
      className={['pwr-btn', 'pwr-btn--secondary', block ? 'pwr-btn--block' : ''].filter(Boolean).join(' ')}
      style={{
        position: 'relative',
        overflow: 'hidden',
        minHeight,
        userSelect: 'none',
        WebkitUserSelect: 'none',
        touchAction: 'none',
        WebkitTouchCallout: 'none',
        ...style,
      }}
      onPointerDown={(e) => {
        if (e.button !== undefined && e.button !== 0) return;
        start();
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onPointerLeave={stop}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
          e.preventDefault();
          start();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === ' ' || e.key === 'Enter') stop();
      }}
      onBlur={stop}
    >
      <span
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          background: fill,
          opacity: 0.35,
          transformOrigin: 'left center',
          // Reduced motion: no animated sweep — a static full fill while held.
          transform: `scaleX(${reduced ? (holding ? 1 : 0) : progress})`,
          pointerEvents: 'none',
        }}
      />
      <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7 }}>
        {icon && <Icon name={icon} size={16} />}
        {holding && reduced ? 'Keep holding…' : children}
      </span>
    </button>
  );
}
