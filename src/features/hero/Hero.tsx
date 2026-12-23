import { useRef } from 'react';
import { SITE } from '../../config/site';
import { findProduct } from '../../data/catalog';
import { HERO_STAGES } from '../../data/content';
import { formatPrice } from '../../domain/money';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { useViewportHeight, useViewportWidth } from '../../hooks/useViewport';
import { useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import { useProductPrice } from '../../store/menu';
import s from './Hero.module.css';
import { HAS_HERO_SEQUENCE, HERO_POSTER_FULL, HERO_POSTER_SMALL, loadHeroFrameSets } from './heroFrames';
import { useHeroScroll } from './useHeroScroll';

const HERO_DRINK = findProduct('strawberry-cloud')!;

/**
 * "Build a Strawberry Cloud Matcha as you scroll".
 * Until hero frames are added to src/assets/hero/frames, an illustrated CSS cup fills itself
 * as you scroll. Once frames exist, they are scrubbed on a canvas instead — automatically.
 */
export function Hero() {
  const navigate = useNavigate();
  const heroDrinkPrice = useProductPrice(HERO_DRINK);
  const width = useViewportWidth();
  const height = useViewportHeight();
  const reduced = useReducedMotion();
  const isPhone = width < 768;
  const isTabletPortrait = width >= 768 && width <= 1100 && height > width;
  const layoutMode = isPhone ? 'phone' : isTabletPortrait ? 'tablet-portrait' : 'split';
  const showStages = layoutMode === 'split' && width >= SITE.heroStagesMinWidth;
  const usesSequence = HAS_HERO_SEQUENCE;
  const posterUrl = isPhone ? HERO_POSTER_SMALL : HERO_POSTER_FULL;
  const sectionRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const posterRef = useRef<HTMLImageElement>(null);
  useHeroScroll(sectionRef, canvasRef, posterRef, usesSequence ? loadHeroFrameSets : null, reduced, layoutMode);

  const sectionStyle = reduced
    ? undefined
    : { height: `${Math.round(SITE.heroScrollLength * (isPhone ? 0.75 : isTabletPortrait ? 0.85 : 1))}vh` };

  return (
    <section
      ref={sectionRef}
      className={reduced ? `${s.hero} ${s.heroReduced}` : s.hero}
      aria-label="Build a Strawberry Cloud Matcha as you scroll"
      style={sectionStyle}
    >
      <div className={s.sticky} data-h="sticky">
        <div className={s.layout}>
          <div className={s.copy}>
            <div className={s.t1} data-h="t1">
              <p className={s.eyebrow}>Strawberry Cloud Matcha · No. 01</p>
              <h1 className={s.headline}>A Little <em className={s.accent}>Cloud</em> of Happiness.</h1>
              <p className={s.lede}>Ceremonial-inspired matcha. Dreamy strawberry foam. A whole lot of love.</p>
            </div>
            <div className={s.t6} data-h="t6">
              <p className={s.script}>ready when you are</p>
              <h2 className={s.headline2}>Meet Your New <em className={s.accent2}>Obsession.</em></h2>
              <p className={s.lede2}>She's sweet. She's creamy. She's a little dramatic.</p>
              <button className={s.cta} onClick={() => navigate(paths.product('strawberry-cloud'))}>Make It Yours — From {formatPrice(heroDrinkPrice)}</button>
            </div>
          </div>

          <div className={s.visual}>
            {usesSequence ? (
              <>
                {/* LCP-prioritized <img> poster underneath so frame 1 paints instantly with high fetchPriority */}
                <div className={s.sequence} data-h="seq">
                  {posterUrl && (
                    <img
                      ref={posterRef}
                      className={s.poster}
                      src={posterUrl}
                      alt=""
                      aria-hidden="true"
                      width={620}
                      height={620}
                      decoding="sync"
                      {...({ fetchpriority: 'high' } as Record<string, string>)}
                    />
                  )}
                  <canvas className={s.canvas} ref={canvasRef} aria-label="Strawberry Cloud Matcha being prepared" role="img" />
                  <p className={s.loader} data-h="loader" aria-hidden="true" />
                </div>
                <p className={s.seqCap} data-h="cap" aria-hidden="true" />
              </>
            ) : (
              <>
                <div className={s.cup} data-h="cup">
                  <div className={s.stream} data-h="stream" />
                  <div className={s.glass} />
                  <div className={s.liquid}>
                    <div className={s.milk} data-h="milk" />
                    <div className={s.matcha} data-h="matcha" />
                    <div className={s.foam} data-h="foam" />
                  </div>
                  <div className={s.crown} data-h="crown">
                    <div className={s.crownL} />
                    <div className={s.crownM} />
                    <div className={s.crownR} />
                    <div className={s.crownBase} />
                  </div>
                  <div className={s.ice} data-h="ice" />
                  <div className={s.ice2} data-h="ice" />
                  <div className={s.ice3} data-h="ice" />
                  <div className={s.ice4} data-h="ice" />
                  <div className={s.shine} aria-hidden="true" />
                  <p className={s.cap} data-h="cap" aria-hidden="true" />
                </div>
                <p className={s.devNote}>placeholder preview · hero image sequence plugs in here</p>
              </>
            )}
          </div>

          {showStages && (
            <ol className={s.stages} aria-label="Preparation stages">
              {HERO_STAGES.map((name, i) => (
                <li key={name} className={s.stage} data-stage={i} style={{ opacity: i === 0 ? 1 : 0.72 }}>
                  <span className={s.stageNo}>{String(i + 1).padStart(2, '0')}</span>
                  <span className={`${s.stageName} ${i === HERO_STAGES.length - 1 ? s.final : ''}`}>{name}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
        <div className={s.ind} data-h="ind" aria-hidden="true">
          <span className={s.indLabel}>Scroll to whisk</span>
          <span className={s.indTrack}><span className={s.indDot} /></span>
        </div>
        <div className={s.bar} data-h="bar" aria-hidden="true" />
      </div>
    </section>
  );
}
