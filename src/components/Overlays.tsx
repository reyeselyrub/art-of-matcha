import { useMemo, useRef, useState } from 'react';
import { assets, bgImage } from '../assets';
import { categoryName, PRODUCTS } from '../data/catalog';
import { formatPrice } from '../domain/money';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useNavigate } from '../router/Router';
import { paths } from '../router/routes';
import { openBasket, patchUi, useUi } from '../store/ui';
import { liveProductPrice, useLiveMenu } from '../store/menu';
import account from './AccountPopover.module.css';
import info from './InfoDialog.module.css';
import mm from './MobileMenu.module.css';
import search from './SearchDialog.module.css';
import toast from './Toast.module.css';
import { useNavLinks } from './useNavLinks';

/** Small, self-contained overlays from the design: toast, account, info, mobile menu, search. */

export function Toast() {
  const message = useUi((u) => u.toast);
  return (
    <div className={toast.region} role="status" aria-live="polite">
      {message && (
        <div className={toast.toast}>
          <span>{message}</span>
          <button className={toast.action} onClick={() => openBasket()}>View basket</button>
        </div>
      )}
    </div>
  );
}

export function AccountPopover() {
  const open = useUi((u) => u.accountOpen);
  const navigate = useNavigate();
  if (!open) return null;
  return (
    <div className={account.panel} role="dialog" aria-label="Account">
      <p className={account.title}>Accounts are coming soon.</p>
      <p className={account.text}>Sign-in isn't connected in this portfolio demo. Your basket is saved on this device.</p>
      <button className={account.action} onClick={() => navigate(paths.home('club'))}>About the Matcha Club</button>
    </div>
  );
}

export function InfoDialog() {
  const title = useUi((u) => u.info);
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, !!title);
  if (!title) return null;
  const close = () => patchUi({ info: null });
  return (
    <>
      <div className={info.backdrop} onClick={close} aria-hidden="true" />
      <div ref={ref} className={info.dialog} role="dialog" aria-modal="true" aria-label={title}>
        <h2 className={info.title}>{title}</h2>
        <p className={info.text}>This page is a placeholder in the Art of Matcha portfolio demo. In a production build, its content would live here.</p>
        <button className={info.close} onClick={close}>Close</button>
      </div>
    </>
  );
}

export function MobileMenu() {
  const open = useUi((u) => u.menuOpen);
  const links = useNavLinks();
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, open);
  if (!open) return null;
  return (
    <div ref={ref} className={mm.menu} role="dialog" aria-modal="true" aria-label="Menu">
      <div className={mm.head}>
        <span className={mm.brand}>
          <span className={mm.artOf}>ART OF</span>
          <span className={mm.matcha}>Matcha</span>
        </span>
        <button className={mm.close} onClick={() => patchUi({ menuOpen: false })} aria-label="Close menu">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>
      <ul className={mm.list}>
        {links.map((l) => (
          <li key={l.label}>
            <button className={mm.link} onClick={l.onClick}>{l.label}</button>
          </li>
        ))}
      </ul>
      <p className={mm.tagline}>Whisked with love. Sipped with joy.</p>
    </div>
  );
}

export function SearchDialog() {
  const open = useUi((u) => u.searchOpen);
  return open ? <SearchPanel /> : null;
}

function SearchPanel() {
  const navigate = useNavigate();
  const liveMenu = useLiveMenu();
  const [q, setQ] = useState('');
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useFocusTrap(panelRef, true, inputRef);
  const close = () => patchUi({ searchOpen: false });

  const query = q.trim().toLowerCase();
  const results = useMemo(
    () => (query ? PRODUCTS.filter((p) => `${p.name} ${p.desc} ${categoryName(p.cat)}`.toLowerCase().includes(query)) : PRODUCTS.slice(0, 4)),
    [query],
  );
  const heading = query
    ? results.length
      ? `${results.length} result${results.length === 1 ? '' : 's'}`
      : `Nothing matches “${q}”. Try “strawberry” or “cookie”.`
    : 'Popular right now';

  return (
    <>
      <div className={search.backdrop} onClick={close} aria-hidden="true" />
      <div ref={panelRef} className={search.panel} role="dialog" aria-modal="true" aria-label="Search">
        <div className={search.inner}>
          <div className={search.field}>
            <label className={search.srOnly} htmlFor="aom-q">Search the menu</label>
            <input className={search.input} id="aom-q" ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search drinks and sweets" />
            <button className={search.close} onClick={close} aria-label="Close search">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </div>
          <p className={search.heading}>{heading}</p>
          <ul className={search.list}>
            {results.map((r) => {
              const photo = assets.productPhoto(r.id, 'card');
              return (
                <li key={r.id}>
                  <button className={search.result} onClick={() => navigate(paths.product(r.id))}>
                    <span
                      className={`${search.thumb} ${photo ? search.thumbPhoto : ''}`}
                      style={{ backgroundColor: r.tint, ...(photo ? { backgroundImage: bgImage(photo), backgroundPosition: assets.productPosition(r.id) } : null) }}
                    />
                    <span className={search.text}>
                      <span className={search.name}>{r.name}</span>
                      <span className={search.cat}>{categoryName(r.cat)}</span>
                    </span>
                    <span className={search.price}>{formatPrice(liveProductPrice(r, liveMenu))}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </>
  );
}
