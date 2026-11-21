import { forwardRef, useMemo, type CSSProperties, type ReactNode } from 'react';
import type { Mini } from '../../domain/minis';
import { useCart, useMinis, type ResolvedLine } from '../../store/cart';
import { useUi } from '../../store/ui';
import s from './BasketIllustration.module.css';
import { MiniArt } from './MiniArt';
import { miniDepth, miniKeyDown, miniLeft, miniPointerDown, miniTop } from './miniDrag';

/** Most illustrations drawn at once; the rest are listed in the order. */
export const MAX_VISIBLE_MINIS = 24;

const miniSize = (n: number) => (n <= 3 ? '30%' : n <= 6 ? '25%' : n <= 10 ? '20%' : n <= 16 ? '16%' : '13%');

interface Props {
  variant: 'big' | 'dock';
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

/** The picnic basket with draggable miniature illustrations of everything in the order. */
export const BasketIllustration = forwardRef<HTMLDivElement, Props>(function BasketIllustration({ variant, className, style, children }, ref) {
  const minis = useMinis();
  const { lines } = useCart();
  const selKey = useUi((u) => u.selKey);
  const shown = minis.slice(-MAX_VISIBLE_MINIS);
  const size = miniSize(shown.length);
  const lineByKey = useMemo(() => new Map(lines.map((l) => [l.key, l])), [lines]);

  return (
    <div ref={ref} className={[variant === 'dock' ? s.dock : '', className].filter(Boolean).join(' ')} style={style}>
      <div className={s.shadow} aria-hidden="true" />
      <div className={s.handle} aria-hidden="true" />
      <div className={s.opening} aria-hidden="true" />
      <div className={s.layer} data-layer={variant}>
        {shown.map((m) => {
          const line = lineByKey.get(m.key);
          return line ? <MiniItem key={m.id} mini={m} line={line} size={size} selected={selKey === m.key} /> : null;
        })}
      </div>
      <div className={s.front} aria-hidden="true">
        <div className={s.gingham} />
      </div>
      <div className={s.rim} aria-hidden="true" />
      {children}
    </div>
  );
});

function MiniItem({ mini, line, size, selected }: { mini: Mini; line: ResolvedLine; size: string; selected: boolean }) {
  return (
    <button
      type="button"
      className={s.mini}
      data-mini={mini.id}
      onPointerDown={(e) => miniPointerDown(e, mini.id)}
      onKeyDown={(e) => miniKeyDown(e, mini.id)}
      aria-label={`${line.name}${line.opts ? ', ' + line.opts : ''}. Drag to move, arrow keys to nudge, Enter to inspect.`}
      aria-pressed={selected}
      style={{ left: miniLeft(mini.x), top: miniTop(mini.y), width: size, zIndex: mini.z, transform: `translate(-50%,-100%) scale(${miniDepth(mini.y)})` }}
    >
      <span className={s.miniShadow} data-shadow="" aria-hidden="true" />
      <span
        className={s.miniArt}
        data-art=""
        style={{ filter: selected ? 'drop-shadow(0 0 5px #FFF9F1) drop-shadow(0 0 2px #34472C)' : 'none' }}
      >
        <MiniArt productId={line.pid} />
      </span>
    </button>
  );
}
