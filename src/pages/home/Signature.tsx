import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { assets } from '../../assets';
import { DRINKS } from '../../data/catalog';
import { formatPrice } from '../../domain/money';
import { addToBasket } from '../../features/basket/addToBasket';
import { useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import { liveProductAvailable, liveProductPrice, useLiveMenu } from '../../store/menu';
import s from './Signature.module.css';

/**
 * "Whisked Into Wonderland." — horizontal carousel showcasing all 7 matcha drinks
 * with prev/next arrows, keyboard navigation, and mobile touch/swipe support.
 */
export function Signature() {
  const navigate = useNavigate();
  const liveMenu = useLiveMenu();
  const trackRef = useRef<HTMLDivElement>(null);
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(DRINKS.length > 1);
  const [activeIndex, setActiveIndex] = useState(0);

  const syncScrollState = useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const left = el.scrollLeft;
    setCanPrev(left > 6);
    setCanNext(left < maxScroll - 6);

    const firstCard = el.querySelector<HTMLElement>('article');
    if (firstCard) {
      const style = window.getComputedStyle(el);
      const gap = parseFloat(style.columnGap || style.gap || '24') || 24;
      const step = firstCard.offsetWidth + gap;
      if (step > 0) {
        const idx = Math.round(left / step);
        setActiveIndex(Math.max(0, Math.min(DRINKS.length - 1, idx)));
      }
    }
  }, []);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    syncScrollState();
    const onScroll = () => syncScrollState();
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', syncScrollState);
    return () => {
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', syncScrollState);
    };
  }, [syncScrollState]);

  const scrollToIndex = useCallback((index: number) => {
    const el = trackRef.current;
    if (!el) return;
    const clamped = Math.max(0, Math.min(DRINKS.length - 1, index));
    const cards = el.querySelectorAll<HTMLElement>('article');
    const target = cards[clamped];
    if (target) {
      const style = window.getComputedStyle(el);
      const padLeft = parseFloat(style.paddingLeft || '0') || 0;
      const left = Math.max(0, target.offsetLeft - el.offsetLeft - padLeft);
      el.scrollTo({ left, behavior: 'smooth' });
      setActiveIndex(clamped);
    }
  }, []);

  const scrollByCard = useCallback(
    (dir: 1 | -1) => {
      scrollToIndex(activeIndex + dir);
    },
    [activeIndex, scrollToIndex],
  );

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      scrollByCard(1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      scrollByCard(-1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      scrollToIndex(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      scrollToIndex(DRINKS.length - 1);
    }
  };

  return (
    <section
      className={s.signature}
      id="signature"
      aria-labelledby="sig-h"
      aria-roledescription="carousel"
    >
      <div className={s.head}>
        <h2 className={s.title} id="sig-h">Whisked Into <em className={s.accent}>Wonderland.</em></h2>
        <div className={s.intro}>
          <p className={s.lede}>Meet the drinks that make ordinary days a little sweeter.</p>
          <div className={s.controls}>
            <button
              type="button"
              className={s.arrow}
              onClick={() => scrollByCard(-1)}
              disabled={!canPrev}
              aria-label="Previous drinks"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M19 12H5M11 6l-6 6 6 6" /></svg>
            </button>
            <button
              type="button"
              className={s.arrow}
              onClick={() => scrollByCard(1)}
              disabled={!canNext}
              aria-label="Next drinks"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
            </button>
            <span className={s.counter} aria-live="polite">
              {String(activeIndex + 1).padStart(2, '0')} / {String(DRINKS.length).padStart(2, '0')}
            </span>
            <button type="button" className={s.textLink} onClick={() => navigate(paths.menu())}>See the full menu</button>
          </div>
        </div>
      </div>
      <div
        className={`${s.track} aom-noscrollbar`}
        ref={trackRef}
        tabIndex={0}
        role="region"
        aria-label="All 7 matcha drinks — use arrow keys or swipe to browse"
        onKeyDown={handleKeyDown}
      >
        {DRINKS.map((p, i) => {
          const photo = assets.productPhoto(p.id, 'card');
          const available = liveProductAvailable(p.id, liveMenu);
          return (
            <article key={p.id} className={s.card} aria-label={`${p.name}, drink ${i + 1} of ${DRINKS.length}`}>
              <button
                type="button"
                className={s.cardButton}
                onClick={() => navigate(paths.product(p.id))}
                aria-label={`View ${p.name}`}
                style={{ backgroundColor: p.tint }}
              >
                {photo && (
                  <img
                    className={s.photo}
                    src={photo}
                    alt=""
                    aria-hidden="true"
                    loading="lazy"
                    decoding="async"
                    style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: assets.productPosition(p.id), display: 'block' }}
                  />
                )}
                {p.badge && <span className={s.badge} aria-hidden="true">{p.badge}</span>}
                <span className={s.no} aria-hidden="true">No. {String(i + 1).padStart(2, '0')}</span>
                {!photo && <span className={s.label}>product shot · {p.name.toLowerCase()}</span>}
              </button>
              <div className={s.cardHead}>
                <h3 className={s.name}>{p.name}</h3>
                <span className={s.price}>{formatPrice(liveProductPrice(p, liveMenu))}</span>
              </div>
              <p className={s.desc}>{p.desc}</p>
              <p className={s.flavor}>{p.flavor}</p>
              <div className={s.actions}>
                <button type="button" className={s.outlineBtn} onClick={() => navigate(paths.product(p.id))}>Customize</button>
                <button
                  type="button"
                  className={s.primaryBtn}
                  disabled={!available}
                  style={!available ? { opacity: 0.52, cursor: 'not-allowed' } : undefined}
                  onClick={(e) => {
                    if (available) addToBasket(p.id, { source: e.currentTarget });
                  }}
                >
                  {available ? 'Add to Basket' : 'Sold Out'}
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
