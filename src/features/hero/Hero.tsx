import { useRef } from 'react';
import { assets, bgImage } from '../../assets';
import { SITE } from '../../config/site';
import { HERO_STAGES } from '../../data/content';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { useViewportWidth } from '../../hooks/useViewport';
import { useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import s from './Hero.module.css';
import { useHeroScroll } from './useHeroScroll';

/** Frame sets are fixed at build time; one stable object keeps the scroll hook from re-initialising. */
const FRAME_SETS = { full: assets.heroFrames, small: assets.heroFramesSmall };
const POSTER = assets.heroFramesSmall[0] ?? assets.heroFrames[0];

/**
 * "Build a Strawberry Cloud Matcha as you scroll".
 * Until hero frames are added to src/assets/hero/frames, an illustrated CSS cup fills itself
 * as you scroll. Once frames exist, they are scrubbed on a canvas instead — automatically.
 */
export function Hero() {
  const navigate = useNavigate();
  const width = useViewportWidth();
  const reduced = useReducedMotion();
  const mob = width < SITE.mobileBreakpoint;
  const showStages = !mob && width >= SITE.heroStagesMinWidth;
  const usesSequence = FRAME_SETS.full.length > 0;
  const sectionRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useHeroScroll(sectionRef, canvasRef, FRAME_SETS, reduced, mob, showStages);

  const height = reduced ? '100vh' : `${Math.round(SITE.heroScrollLength * (mob ? 0.75 : 1))}vh`;

  return (
    <section ref={sectionRef} className={s.hero} aria-label="Build a Strawberry Cloud Matcha as you scroll" style={{ height }}>
      <div className={s.sticky}>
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
              <button className={s.cta} onClick={() => navigate(paths.product('strawberry-cloud'))}>Make It Yours — From $7.50</button>
            </div>
          </div>

          <div className={s.visual}>
            {usesSequence ? (
              <>
                {/* first frame as a poster underneath, so the cup is there before the canvas paints */}
                <div className={s.sequence} style={{ backgroundImage: bgImage(POSTER) }}>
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
                <li key={name} className={s.stage} data-stage={i} style={{ opacity: i === 0 ? 1 : 0.35 }}>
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
