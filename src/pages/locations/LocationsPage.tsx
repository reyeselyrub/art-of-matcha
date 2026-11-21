import { assets, bgImage } from '../../assets';
import { LOCATIONS } from '../../data/content';
import s from './LocationsPage.module.css';

export function LocationsPage() {
  return (
    <main className={s.main}>
      <div className={s.inner}>
        <p className={s.eyebrow}>Locations</p>
        <h1 className={s.title}>Find Your Little <em className={s.accent}>Matcha Corner.</em></h1>
        <div className={s.intro}>
          <p className={s.lede}>A cozy place, a beautiful cup, and a little moment just for you.</p>
          <p className={s.script}>two cozy corners, both make-believe</p>
        </div>
        {LOCATIONS.map((l, i) => {
          const photo = assets.locationPhoto(l.id);
          const hid = `loc-${l.id}`;
          return (
            <article key={l.id} className={s.location} aria-labelledby={hid}>
              <div className={s.imageCol}>
                <div className={s.image} style={{ borderRadius: i % 2 ? '32px 32px 320px 320px' : '320px 320px 32px 32px', backgroundColor: l.tint }}>
                  <span className={s.photo} aria-hidden="true" style={{ backgroundImage: bgImage(photo), backgroundPosition: assets.locationPosition(l.id) }} />
                  {!photo && <span className={s.imgLabel}>{l.label}</span>}
                </div>
                <div className={s.circle} aria-hidden="true" style={{ backgroundColor: l.tint2 }} />
                <p className={s.note} aria-hidden="true">{l.note}</p>
              </div>
              <div className={s.details}>
                <div className={s.meta}>
                  <span className={s.no}>{l.no}</span>
                  <span className={s.tag}>Fictional</span>
                </div>
                <h2 className={s.name} id={hid}>{l.name}</h2>
                <p className={s.kind}>{l.kind} · {l.area}</p>
                <p className={s.desc}>{l.desc}</p>
                <dl className={s.hours}>
                  {l.hours.map((h) => (
                    <div key={h.d} className={s.hoursRow}>
                      <dt>{h.d}</dt>
                      <dd className={s.hoursTime}>{h.t}</dd>
                    </div>
                  ))}
                </dl>
                <div className={s.actions}>
                  <button className={s.disabledBtn} disabled aria-disabled="true">Directions</button>
                  <button className={s.disabledBtn} disabled aria-disabled="true">Reserve a table</button>
                  <span className={s.demoNote}>demo only · no real address</span>
                </div>
              </div>
            </article>
          );
        })}
        <p className={s.footnote}>Both cafés are fictional and exist only in this portfolio concept. There are no real addresses, directions, or reservations.</p>
      </div>
    </main>
  );
}
