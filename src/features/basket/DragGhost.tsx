import { useCallback } from 'react';
import { useUi } from '../../store/ui';
import s from './DragGhost.module.css';
import { MiniArt } from './MiniArt';
import { ghost, initialGhostTransform } from './productDrag';

/** The little illustration that follows the pointer while dragging a product to the basket. */
export function DragGhost() {
  const drag = useUi((u) => u.drag);
  const register = useCallback((el: HTMLDivElement | null) => {
    ghost.el = el;
  }, []);
  if (!drag) return null;
  return (
    // position is updated directly by productDrag while moving (no re-render per pointer event)
    <div className={s.ghost} ref={register} aria-hidden="true" style={{ transform: initialGhostTransform(drag.x, drag.y) }}>
      <span className={s.shadow} />
      <span className={s.art}>
        <MiniArt productId={drag.pid} />
      </span>
    </div>
  );
}
