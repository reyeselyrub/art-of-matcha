import { useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import { loadLastOrder } from '../../services/orderService';
import s from './OrderPage.module.css';

/** Demo order confirmation. Survives a refresh (the order is kept for this browser tab). */
export function OrderPage({ orderNo }: { orderNo: string }) {
  const navigate = useNavigate();
  const order = loadLastOrder(orderNo);

  const actions = (
    <div className={s.actions}>
      <button className={s.primaryBtn} onClick={() => navigate(paths.menu())}>Back to the menu</button>
      <button className={s.outlineBtn} onClick={() => navigate(paths.home())}>Home</button>
    </div>
  );

  if (!order) {
    return (
      <main className={s.main}>
        <div className={s.inner}>
          <p className={s.thanks}>hmm, where did it go?</p>
          <h1 className={s.title}>We Can't Find That <em className={s.accent}>Order.</em></h1>
          <p className={s.lede}>
            Demo orders are only kept in the browser tab where they were placed. Reference <strong className={s.ref}>{orderNo}</strong> isn't available here.
          </p>
          {actions}
        </div>
      </main>
    );
  }

  return (
    <main className={s.main}>
      <div className={s.inner}>
        <p className={s.thanks}>thank you, {order.name}</p>
        <h1 className={s.title}>Your Demo Order Is <em className={s.accent}>Whisked.</em></h1>
        <p className={s.lede}>
          Reference <strong className={s.ref}>{order.no}</strong> · pickup {order.time}. This was a simulated order. No payment was taken and nothing will be prepared.
        </p>
        <ul className={s.items}>
          {order.items.map((c, i) => (
            <li key={i} className={s.item}>
              <span>
                {c.qty} × {c.name} <span className={s.opts}>{c.opts}</span>
              </span>
              <span>{c.lineStr}</span>
            </li>
          ))}
        </ul>
        <div className={s.totalRow}>
          <span>Total (demo)</span>
          <span className={s.total}>{order.totalStr}</span>
        </div>
        {actions}
      </div>
    </main>
  );
}
