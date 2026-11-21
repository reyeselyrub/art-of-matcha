import type { DrinkProduct } from '../../data/catalog';
import type { DrinkConfig } from '../../domain/drinkConfig';
import s from './CupPreview.module.css';
import { cupLayers, type BottomLayer, type FoamLayer } from './cupLayers';
import { SPARKLE_TONES, sparklePath, sparklesFor } from './sweetSparkles';

/**
 * Hand-drawn style illustration of the drink being built: thin soft outline, flat pastel fills.
 * Everything inside the cup is clipped to the glass, so foams and purées always respect its walls.
 * Shapes are deterministic (no randomness per render), and layers keep stable keys so changes
 * glide instead of popping.
 */

// geometry (viewBox 0 0 300 410)
const RIM_Y = 38; // inner top of the glass
const BOTTOM_Y = 391; // inner bottom
const BRIM_Y = 46; // fullest liquid level (level 1)
const H = BOTTOM_Y - BRIM_Y;
const SURFACE = 0.91; // where the drink's surface sits, leaving a little empty glass under the rim
const yAt = (level: number) => BOTTOM_Y - level * H;
const wallT = (y: number) => (y - RIM_Y) / (BOTTOM_Y - RIM_Y);
const leftX = (y: number) => 21 + wallT(y) * 34;
const rightX = (y: number) => 279 - wallT(y) * 34;

type Pt = [number, number];

/** Smooth curve through points (Catmull-Rom → cubic Bézier). */
function smooth(pts: Pt[], move = true): string {
  let d = move ? `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}` : `L${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const c1: Pt = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: Pt = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
}

/** A gently irregular horizontal edge across the whole cup (same seed → same wobble). */
function wave(y: number, amp: number, seed: number, segments = 6, dir: 1 | -1 = 1): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i <= segments; i++) {
    const x = -8 + (i * 316) / segments;
    const w = Math.sin(i * 1.9 + seed) * 0.6 + Math.sin(i * 0.8 + seed * 2.3) * 0.4;
    pts.push([x, y + amp * w * dir]);
  }
  return dir === 1 ? pts : pts.reverse();
}

/** Area from a wavy top edge down past the bottom of the cup. */
const fillBelow = (y: number, amp: number, seed: number) => `${smooth(wave(y, amp, seed))} L308 ${BOTTOM_Y + 12} L-8 ${BOTTOM_Y + 12} Z`;

/** Band between two wavy edges. */
const band = (top: number, bottom: number, amp: number, seed: number) => `${smooth(wave(top, amp, seed))} ${smooth(wave(bottom, amp, seed + 1.3, 6, -1), false)} Z`;

/** Matcha: from the drink's surface down to a soft edge with two little tongues reaching into the milk. */
function matchaPath(topY: number, bottomY: number, seed: number): string {
  const edge = wave(bottomY, 7, seed, 8);
  edge[2][1] += 14; // tongues
  edge[6][1] += 10;
  const surface = wave(topY, 1.5, seed + 4, 6);
  return `${smooth(surface)} L308 ${edge[8][1].toFixed(1)} ${smooth(edge.reverse(), false)} L-8 ${surface[0][1].toFixed(1)} Z`;
}

/**
 * The crown of foam: a low, softly uneven mound resting on the drink's surface — rising a little in
 * the middle, clinging to the glass at the sides, never above the rim — with a soft dripping lower edge.
 */
function crownPath(surfaceY: number, bottomY: number, seed: number): { body: string; lower: Pt[] } {
  const l = leftX(surfaceY) - 6; // starts just behind the glass wall (clipped), so it fills edge to edge
  const r = rightX(surfaceY) + 6;
  const w = r - l;
  // gentle, uneven rise above the surface (px); kept well below the rim
  const rise = [2, 9, 14, 12, 17, 15, 19, 13, 15, 8, 3];
  const room = surfaceY - RIM_Y - 8;
  const topEdge: Pt[] = rise.map((b, i) => [l + (w * i) / (rise.length - 1), surfaceY - Math.min(b, room) + Math.sin(i * 2.1 + seed) * 1.2]);
  const lower = wave(bottomY, 4, seed, 8);
  lower[2][1] += 8; // soft drips into the drink
  lower[5][1] += 11;
  lower[7][1] += 5;
  const body = `${smooth(topEdge)} L308 ${topEdge[topEdge.length - 1][1].toFixed(1)} L308 ${lower[8][1].toFixed(1)} ${smooth([...lower].reverse(), false)} L-8 ${topEdge[0][1].toFixed(1)} Z`;
  return { body, lower };
}

function Foam({ foam, top, bottom, crown }: { foam: FoamLayer; top: number; bottom: number; crown: boolean }) {
  const seed = foam.id.charCodeAt(0) / 10;
  const gid = `aom-melt-${foam.id}`;
  // the foam softens into the drink: a short fade from the foam colour to transparent below its edge
  const melt = (edgeY: number) => (
    <>
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0.4" stopColor={foam.color} stopOpacity={0.7} />
          <stop offset="1" stopColor={foam.color} stopOpacity={0} />
        </linearGradient>
      </defs>
      {/* starts under the foam's wavy edge, so nothing peeks through between them */}
      <rect className={s.layer} x="0" y={edgeY - 14} width="300" height={34} fill={`url(#${gid})`} />
    </>
  );
  if (!crown) {
    return (
      <g>
        {melt(bottom)}
        {/* starts a little higher so it tucks under the foam above it */}
        <path className={s.layer} d={band(top - 14, bottom, 4, seed)} fill={foam.color} />
      </g>
    );
  }
  const { body } = crownPath(top, bottom, seed);
  return (
    <g>
      {melt(bottom + 4)}
      <path className={s.layer} d={body} fill={foam.color} />
      {foam.specks &&
        [
          [118, 0.35],
          [142, 0.6],
          [165, 0.3],
          [188, 0.55],
          [132, 0.8],
          [176, 0.78],
        ].map(([x, f], i) => <circle key={i} className={s.layer} cx={x} cy={top - 2 + f * (bottom - top - 4)} r={2.1} fill={foam.specks} />)}
    </g>
  );
}

function Bottom({ layer, from, to }: { layer: BottomLayer; from: number; to: number }) {
  const seed = layer.id.length * 0.9;
  if (layer.kind === 'ribbon') {
    return (
      <g>
        <path className={s.layer} d={band(to, from, 5, seed)} fill={layer.color} opacity={0.85} />
        <path className={s.layer} d={smooth(wave(to + 3, 5, seed))} fill="none" stroke="#F6DFA6" strokeWidth={2.5} strokeLinecap="round" opacity={0.8} />
      </g>
    );
  }
  if (layer.kind === 'wash') {
    // espresso: a soft brown wash that blends upward into the milk
    return (
      <g>
        <path className={s.layer} d={fillBelow(to - 16, 9, seed + 1)} fill={layer.color} opacity={0.35} />
        <path className={s.layer} d={fillBelow(to, 8, seed)} fill={layer.color} opacity={0.85} />
      </g>
    );
  }
  return <path className={s.layer} d={fillBelow(to, 6, seed)} fill={layer.color} />;
}

/**
 * Sweetness as "sugar magic": tiny stars and glints twinkle around the rim, and sugar grains drift
 * into the cup. Keyed by sweetness, so a change shows the new amount at once with a soft fade-in;
 * the amounts and positions live in sweetSparkles.ts.
 */
function SweetSparkles({ sweet }: { sweet: DrinkConfig['sweet'] }) {
  const sparkles = sparklesFor(sweet);
  return (
    <g key={sweet} className={s.sparkles} data-sweetness={sweet} data-count={sparkles.length} pointerEvents="none">
      {sparkles.map((p, i) => {
        const tone = SPARKLE_TONES[p.tone];
        const style = { animationDelay: `${p.delay}s`, animationDuration: `${p.duration}s` };
        return (
          <g key={i} transform={`translate(${p.x} ${p.y})`}>
            {p.shape === 'dot' ? (
              <circle className={`${s.sparkle} ${s.fall}`} style={style} r={p.size} fill={tone.fill} stroke={tone.stroke} strokeWidth={1} />
            ) : (
              <path
                className={`${s.sparkle} ${s.twinkle}`}
                style={style}
                d={sparklePath(p.shape, p.size)}
                fill={tone.fill}
                stroke={tone.stroke}
                strokeWidth={1}
                strokeLinejoin="round"
              />
            )}
          </g>
        );
      })}
    </g>
  );
}

export function CupPreview({ product, config }: { product: DrinkProduct; config: DrinkConfig }) {
  const L = cupLayers(product, config);

  // stack the bottom layers upward from the base of the cup
  let cursor = 0;
  const bottoms = L.bottoms.map((b) => {
    const from = cursor + (b.kind === 'ribbon' ? 0.03 : 0);
    cursor = from + b.height;
    return { layer: b, from: yAt(from), to: yAt(cursor) };
  });

  // stack the foams downward from the brim
  let foamCursor = SURFACE;
  const foams = L.foams.map((f, i) => {
    const top = yAt(foamCursor);
    foamCursor -= f.height;
    return { foam: f, top, bottom: yAt(foamCursor), crown: i === 0 };
  });

  const outline = 'M12 30 C70 28.5 230 28.5 288 30 C276 150 264 280 252 398 C190 400.5 110 400.5 48 398 C36 280 24 150 12 30 Z';
  const inner = `M${leftX(RIM_Y)} ${RIM_Y} L${rightX(RIM_Y)} ${RIM_Y} L${rightX(BOTTOM_Y)} ${BOTTOM_Y} Q150 ${BOTTOM_Y + 3} ${leftX(BOTTOM_Y)} ${BOTTOM_Y} Z`;

  return (
    <div className={s.cup} aria-hidden="true">
      <svg className={s.svg} viewBox="0 0 300 410" focusable="false">
        <defs>
          <clipPath id="aom-cup-inner">
            <path d={inner} />
          </clipPath>
        </defs>
        <ellipse cx="150" cy="404" rx="92" ry="4.5" fill="rgba(48,43,40,.06)" />
        <path d={outline} fill="#F5F7EE" />
        <g clipPath="url(#aom-cup-inner)">
          <rect className={s.layer} x="0" y={yAt(SURFACE)} width="300" height={H} fill={L.milk} />
          {/* bottoms: paint the highest first so lower layers sit on top of it */}
          {[...bottoms].reverse().map((b) => <Bottom key={b.layer.id} {...b} />)}
          <path className={s.layer} d={matchaPath(yAt(SURFACE), yAt(L.matcha.bottom), 1.2)} fill={L.matcha.color} />
          <path
            className={s.layer}
            d={smooth([
              [leftX(yAt(L.matcha.bottom + 0.1)) + 18, yAt(L.matcha.bottom + 0.06)],
              [110, yAt(L.matcha.bottom + 0.02)],
              [165, yAt(L.matcha.bottom + 0.09)],
              [215, yAt(L.matcha.bottom + 0.03)],
            ])}
            fill="none"
            stroke={L.matcha.light}
            strokeWidth={4}
            strokeLinecap="round"
            opacity={0.75}
          />
          {/* foams: lower layers first, the crown last so its melting edge overlaps them */}
          {[...foams].reverse().map((f) => <Foam key={f.foam.id} {...f} />)}
        </g>
        {/* glass: soft outline, a hand-drawn highlight and the rim */}
        <path d={outline} fill="none" stroke="#5E6B52" strokeOpacity={0.55} strokeWidth={2.2} strokeLinejoin="round" />
        <path d="M34 70 C38 150 44 240 52 330" fill="none" stroke="#FFFFFF" strokeOpacity={0.6} strokeWidth={4} strokeLinecap="round" />
        <rect x="5" y="20" width="290" height="16" rx="8" fill="#FFFDF8" stroke="#5E6B52" strokeOpacity={0.55} strokeWidth={2.2} />
        <SweetSparkles sweet={config.sweet} />
      </svg>
    </div>
  );
}
