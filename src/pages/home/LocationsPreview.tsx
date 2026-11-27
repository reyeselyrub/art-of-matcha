import { assets } from '../../assets';
import { LOCATIONS } from '../../data/content';
import { useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import s from './LocationsPreview.module.css';

/** "Find Your Little Matcha Corner." — teaser for the Locations page. */
export function LocationsPreview() {
  const navigate = useNavigate();
  const photo = assets.locationPhoto('hero');
  return (
    <section className={s.locationsPreview} id="locations-preview" aria-labelledby="locp-h">
      <div className={s.inner}>
        <div>
          <p className={s.eyebrow}>Locations</p>
          <h2 className={s.title} id="locp-h">Find Your Little <em className={s.accent}>Matcha Corner.</em></h2>
          <p className={s.lede}>A cozy place, a beautiful cup, and a little moment just for you.</p>
          <ul className={s.list}>
            {LOCATIONS.map((l) => (
              <li key={l.id}>
                <button className={s.row} onClick={() => navigate(paths.locations(l.id))}>
                  <span className={s.rowText}>
                    <span className={s.rowName}>{l.name}</span>
                    <span className={s.rowMeta}>{l.kind} · {l.area} · {l.short}</span>
                  </span>
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
                </button>
              </li>
            ))}
          </ul>
          <button className={s.outlineBtn} onClick={() => navigate(paths.locations())}>Visit our locations</button>
        </div>
        <div className={s.visual}>
          <div className={s.image} data-reveal="">
            {photo && (
              <img
                className={s.photo}
                src={photo}
                alt=""
                aria-hidden="true"
                loading="lazy"
                decoding="async"
                style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: assets.locationPosition('hero'), display: 'block' }}
              />
            )}
            {!photo && <span className={s.imgLabel}>lifestyle · window seat at the blush house</span>}
          </div>
          <p className={s.note} aria-hidden="true">save me a seat</p>
        </div>
      </div>
    </section>
  );
}
