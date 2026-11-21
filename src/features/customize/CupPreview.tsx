import { MILKS, type DrinkProduct } from '../../data/catalog';
import type { DrinkConfig } from '../../domain/drinkConfig';
import s from './CupPreview.module.css';

/** What the preview cup should show for a configuration (ported from the design). */
export function previewLayers(product: DrinkProduct, config: DrinkConfig) {
  const ex = config.extras;
  const inc = product.includes;
  const hasS = ex.sfoam || inc.includes('sfoam');
  const hasV = ex.vfoam || inc.includes('vfoam');
  const foamCol = hasS ? '#EFC3C7' : hasV ? '#F4E8CE' : product.id === 'blueberry-dream' ? product.foam ?? 'transparent' : 'transparent';
  const foamOn = foamCol !== 'transparent';
  const extraFoam = (ex.sfoam && inc.includes('sfoam')) || (ex.vfoam && inc.includes('vfoam')) || (ex.sfoam && ex.vfoam);
  const puree = ex.puree || inc.includes('puree');
  return {
    milk: MILKS.find((m) => m.id === config.milk)?.color ?? '#FCF7EE',
    matcha: ex.shot ? '#4F6A2E' : '#718C45',
    foam: foamOn ? foamCol : 'transparent',
    foamH: foamOn ? (extraFoam ? '30%' : '22%') : '0%',
    crown: foamOn ? 1 : 0,
    pureeH: puree ? (ex.puree && inc.includes('puree') ? '16%' : '10%') : '0%',
  };
}

/** Illustrative cup that updates as options change. */
export function CupPreview({ product, config }: { product: DrinkProduct; config: DrinkConfig }) {
  const pv = previewLayers(product, config);
  return (
    <div className={s.cup} aria-hidden="true">
      <div className={s.glass} />
      <div className={s.liquid}>
        <div className={s.puree} style={{ height: pv.pureeH }} />
        <div className={s.milk} style={{ bottom: pv.pureeH, background: pv.milk }} />
        <div className={s.matcha} style={{ background: `linear-gradient(to top,rgba(113,140,69,0),${pv.matcha} 45%)` }} />
        <div className={s.foam} style={{ height: pv.foamH, background: pv.foam }} />
      </div>
      <div className={s.crown} style={{ opacity: pv.crown }}>
        <div className={s.crownL} style={{ background: pv.foam }} />
        <div className={s.crownM} style={{ background: pv.foam }} />
        <div className={s.crownR} style={{ background: pv.foam }} />
      </div>
    </div>
  );
}
