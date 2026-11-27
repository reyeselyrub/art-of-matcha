import { useCallback } from 'react';
import { basketTargets } from '../features/basket/effects';
import { useIsMobile } from '../hooks/useViewport';
import { useNavigate, useRoute } from '../router/Router';
import { paths } from '../router/routes';
import { useCart } from '../store/cart';
import { openBasket, patchUi, useUi } from '../store/ui';
import s from './Header.module.css';
import { useNavLinks } from './useNavLinks';

/** Fixed header: transparent over the home hero, solid cream everywhere else. */
export function Header() {
  const mob = useIsMobile();
  const navigate = useNavigate();
  const route = useRoute();
  const links = useNavLinks();
  const { count } = useCart();
  const navSolid = useUi((u) => u.navSolid);
  const menuOpen = useUi((u) => u.menuOpen);
  const accountOpen = useUi((u) => u.accountOpen);
  const solid = route.name !== 'home' || navSolid;

  const registerBasket = useCallback((el: HTMLButtonElement | null) => {
    basketTargets.header = el;
  }, []);

  return (
    <header
      className={s.header}
      style={{
        background: solid || menuOpen ? 'rgba(255,249,241,.96)' : 'rgba(255,249,241,0)',
        borderBottom: `1px solid ${solid ? 'rgba(48,43,40,.1)' : 'rgba(48,43,40,0)'}`,
      }}
    >
      <nav className={s.nav} aria-label="Main">
        <button className={s.brand} onClick={() => navigate(paths.home())} aria-label="Art of Matcha, home">
          <span className={s.artOf} aria-hidden="true">ART OF</span>
          <span className={s.matcha} aria-hidden="true">Matcha</span>
        </button>
        {mob ? (
          <span />
        ) : (
          <div className={s.links}>
            {links.map((l) => (
              <button
                key={l.label}
                className={s.link}
                onClick={l.onClick}
                aria-current={l.current ? 'page' : undefined}
                style={{ borderBottom: `1px solid ${l.current ? '#302B28' : 'rgba(48,43,40,0)'}` }}
              >
                {l.label}
              </button>
            ))}
          </div>
        )}
        <div className={s.actions}>
          <button className={s.iconBtn} onClick={() => patchUi({ searchOpen: true, accountOpen: false })} aria-label="Search the menu">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5" />
              <path d="M16 16l4.5 4.5" />
            </svg>
          </button>
          {!mob && (
            <button className={s.iconBtn} onClick={() => patchUi((u) => ({ accountOpen: !u.accountOpen }))} aria-label="Account" aria-expanded={accountOpen}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                <circle cx="12" cy="8.5" r="3.8" />
                <path d="M4.5 20c1.4-3.6 4.2-5.4 7.5-5.4s6.1 1.8 7.5 5.4" />
              </svg>
            </button>
          )}
          <button className={s.basketBtn} ref={registerBasket} onClick={() => openBasket()} aria-label={`Open basket, ${count} item${count === 1 ? '' : 's'}`}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M7.5 10.5C7.5 6 9.5 3.5 12 3.5s4.5 2.5 4.5 7" />
              <path d="M3 10.5h18l-1.8 8.2a2 2 0 0 1-2 1.6H6.8a2 2 0 0 1-2-1.6z" />
              <path d="M4.3 14.5h15.4M9.2 10.5l.5 9.8M14.8 10.5l-.5 9.8" />
            </svg>
            <span className={s.count}>{count}</span>
          </button>
          {mob && (
            <button className={s.menuBtn} onClick={() => patchUi({ menuOpen: true })} aria-label="Open menu" aria-expanded={menuOpen}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                <path d="M4 8h16M4 16h11" />
              </svg>
            </button>
          )}
        </div>
      </nav>
    </header>
  );
}
