import { useBusinessContact } from '../config/businessContact';
import { useNavigate } from '../router/Router';
import { paths } from '../router/routes';
import { usePublicDemoMode } from '../store/demoMode';
import { patchUi } from '../store/ui';
import s from './Footer.module.css';

export function Footer() {
  const navigate = useNavigate();
  const publicDemoMode = usePublicDemoMode();
  const contact = useBusinessContact();
  const info = (title: string) => () => patchUi({ info: title });
  const links = [
    { label: 'Our Menu', onClick: () => navigate(paths.menu()) },
    { label: 'Our Story', onClick: () => navigate(paths.home('story')) },
    { label: 'Matcha Club', onClick: () => navigate(paths.home('club')) },
    { label: 'Locations', onClick: () => navigate(paths.locations()) },
    { label: 'Contact', onClick: () => navigate(paths.home('contact')) },
    { label: publicDemoMode ? 'Staff Showcase' : 'Staff Login', onClick: () => navigate(paths.staff()) },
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
            </ul>
          </nav>
          <div>
            <p className={s.colTitle2}>Opening hours</p>
            <p className={s.hours}>Monday–Friday<br />7 AM–6 PM</p>
            <p className={s.hours2}>Saturday–Sunday<br />8 AM–7 PM</p>
          </div>
          <div>
            <p className={s.colTitle3}>Say hello</p>
            <p className={s.emailLine}>
              {contact.supportEmailVerified ? (
                <a className={s.email} href={`mailto:${contact.supportEmail}`}>
                  {contact.supportEmail}
                </a>
              ) : (
                <span aria-disabled="true" style={{ opacity: 0.78 }}>
                  {contact.supportEmail} (demo)
                </span>
              )}
            </p>
            <p className={s.emailLine}>
              {contact.phoneVerified && contact.phoneHref ? (
                <a className={s.email} href={contact.phoneHref}>
                  {contact.phoneDisplay}
                </a>
              ) : (
                <span aria-disabled="true" style={{ opacity: 0.72, fontSize: '13.5px' }}>
                  Phone: {contact.phoneDisplay}
                </span>
              )}
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '8px' }}>
              {contact.socials.map((soc) =>
                soc.verified && soc.url ? (
                  <a
                    key={soc.platform}
                    className={s.email}
                    href={soc.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ alignSelf: 'flex-start', fontSize: '13.5px' }}
                  >
                    {soc.label}: {soc.handle}
                  </a>
                ) : (
                  <span
                    key={soc.platform}
                    className={s.social}
                    aria-disabled="true"
                    style={{ opacity: 0.68, fontSize: '13.5px' }}
                  >
                    {soc.label}: {soc.handle} (demo)
                  </span>
                ),
              )}
            </div>
          </div>
          <div>
            <p className={s.colTitle4}>Whisked with love</p>
            <p className={s.signoff}>Sipped with joy.</p>
          </div>
        </div>
        <p className={s.legal}>
          {publicDemoMode
            ? 'Art of Matcha is a fictional café concept developed as a portfolio demonstration. No real orders, reservations, or payments are processed. © 2026'
            : '© 2026 Art of Matcha. All rights reserved.'}
        </p>
      </div>
    </footer>
  );
}
