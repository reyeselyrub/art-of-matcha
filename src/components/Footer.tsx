import { useNavigate } from '../router/Router';
import { paths } from '../router/routes';
import { patchUi } from '../store/ui';
import s from './Footer.module.css';

export function Footer() {
  const navigate = useNavigate();
  const info = (title: string) => () => patchUi({ info: title });
  const links = [
    { label: 'Our Menu', onClick: () => navigate(paths.menu()) },
    { label: 'Our Story', onClick: () => navigate(paths.home('story')) },
    { label: 'Matcha Club', onClick: () => navigate(paths.home('club')) },
    { label: 'Locations', onClick: () => navigate(paths.locations()) },
    { label: 'FAQs', onClick: info('FAQs') },
    { label: 'Privacy Policy', onClick: info('Privacy Policy') },
    { label: 'Terms', onClick: info('Terms') },
  ];
  return (
    <footer className={s.footer}>
      <div className={s.inner}>
        <p className={s.wordmark}>Art of <em className={s.wordmarkAccent}>Matcha</em></p>
        <p className={s.tagline}>A Little Ritual. A Lot of Matcha.</p>
        <div className={s.columns}>
          <nav aria-label="Footer">
            <p className={s.colTitle}>Explore</p>
            <ul className={s.list}>
              {links.map((l) => (
                <li key={l.label}>
                  <button className={s.link} onClick={l.onClick}>{l.label}</button>
                </li>
              ))}
              <li>
                <a className={s.contact} href="mailto:hello@artofmatcha.example">Contact</a>
              </li>
            </ul>
          </nav>
          <div>
            <p className={s.colTitle2}>Opening hours</p>
            <p className={s.hours}>Monday–Friday<br />7 AM–7 PM</p>
            <p className={s.hours2}>Saturday–Sunday<br />8 AM–8 PM</p>
          </div>
          <div>
            <p className={s.colTitle3}>Say hello</p>
            <p className={s.emailLine}>
              <a className={s.email} href="mailto:hello@artofmatcha.example">hello@artofmatcha.example</a>
            </p>
            <p className={s.social}>Instagram: @artofmatcha.demo</p>
          </div>
          <div>
            <p className={s.colTitle4}>Whisked with love</p>
            <p className={s.signoff}>Sipped with joy.</p>
          </div>
        </div>
        <p className={s.legal}>Art of Matcha is a fictional brand created as a design and development portfolio concept. © 2026</p>
      </div>
    </footer>
  );
}
