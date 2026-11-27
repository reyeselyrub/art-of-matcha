import { useBusinessContact } from '../../config/businessContact';
import { useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import s from './Contact.module.css';

/**
 * Editorial Contact & Support section (`#contact`).
 * Driven by owner-configurable `CAFE_CONTACT_JSON` via `useBusinessContact()`.
 * Unverified demo placeholders are clearly marked and never link to invented destinations.
 */
export function Contact() {
  const contact = useBusinessContact();
  const navigate = useNavigate();

  return (
    <section className={s.contact} id="contact" aria-labelledby="contact-h">
      <div className={s.inner}>
        <div className={s.head}>
          <div>
            <p className={s.eyebrow}>Contact &amp; Support</p>
            <h2 className={s.title} id="contact-h">
              Say Hello to Our <em className={s.accent}>Matcha Bar.</em>
            </h2>
          </div>
          <div className={s.headRight}>
            {contact.isDemoPlaceholder && (
              <span className={s.demoBadge}>Fictional Café · Demo Placeholders</span>
            )}
            <p className={s.lede}>{contact.supportNote}</p>
          </div>
        </div>

        <div className={s.grid}>
          {/* Customer Service Email */}
          <article className={s.card}>
            <p className={s.cardLabel}>Customer Service Email</p>
            {contact.supportEmailVerified ? (
              <a className={s.cardLink} href={`mailto:${contact.supportEmail}`}>
                {contact.supportEmail}
              </a>
            ) : (
              <p className={s.cardValueMuted} aria-disabled="true">
                {contact.supportEmail}
              </p>
            )}
            <p className={s.cardNote}>
              {contact.supportEmailVerified
                ? 'For pickup order questions, allergies, catering, or table reservations.'
                : 'Demonstration email placeholder — external mailto link disabled until owner verification.'}
            </p>
          </article>

          {/* Business Phone */}
          <article className={s.card}>
            <p className={s.cardLabel}>Café Phone</p>
            {contact.phoneVerified && contact.phoneHref ? (
              <a className={s.cardLink} href={contact.phoneHref}>
                {contact.phoneDisplay}
              </a>
            ) : (
              <p className={s.cardValueMuted} aria-disabled="true">
                {contact.phoneDisplay}
              </p>
            )}
            <p className={s.cardNote}>
              {contact.phoneVerified
                ? 'Call during café hours for same-day pickup or seating updates.'
                : 'No live phone number is published for this fictional concept.'}
            </p>
          </article>

          {/* Social Profiles */}
          <article className={s.card}>
            <p className={s.cardLabel}>Social Channels</p>
            <ul className={s.socialList}>
              {contact.socials.map((soc) => (
                <li key={soc.platform} className={s.socialRow}>
                  <span className={s.socialPlatform}>{soc.label}</span>
                  {soc.verified && soc.url ? (
                    <a
                      className={s.socialLink}
                      href={soc.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {soc.handle} ↗
                    </a>
                  ) : (
                    <span
                      className={s.socialDisabled}
                      aria-disabled="true"
                      title="Demonstration placeholder — no live social profile"
                    >
                      {soc.handle} · link disabled
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </article>

          {/* Self-Service & Café Hours */}
          <article className={s.card}>
            <p className={s.cardLabel}>Orders &amp; Reservations</p>
            <p className={s.cardValue}>Hours, Seating &amp; Locations</p>
            <p className={s.cardNote}>
              Need to check café hours, modify a table reservation, or browse pickup spots? Visit our Locations page.
            </p>
            <div className={s.cardActions}>
              <button type="button" className={s.outlineBtn} onClick={() => navigate(paths.locations())}>
                View Locations &amp; Hours
              </button>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
