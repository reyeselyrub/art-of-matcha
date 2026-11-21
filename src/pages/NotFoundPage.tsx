import { useNavigate } from '../router/Router';
import { paths } from '../router/routes';
import s from './order/OrderPage.module.css';

/** Friendly 404 in the confirmation page's visual style. */
export function NotFoundPage() {
  const navigate = useNavigate();
  return (
    <main className={s.main}>
      <div className={s.inner}>
        <p className={s.thanks}>oops, a little lost</p>
        <h1 className={s.title}>This Page Has Been <em className={s.accent}>Sipped.</em></h1>
        <p className={s.lede}>We couldn't find what you were looking for. The menu is a good place to start again.</p>
        <div className={s.actions}>
          <button className={s.primaryBtn} onClick={() => navigate(paths.menu())}>Browse the menu</button>
          <button className={s.outlineBtn} onClick={() => navigate(paths.home())}>Home</button>
        </div>
      </div>
    </main>
  );
}
