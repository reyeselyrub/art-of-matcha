import { useEffect } from 'react';
import { Footer } from '../components/Footer';
import { Grain } from '../components/Grain';
import { Header } from '../components/Header';
import { AccountPopover, InfoDialog, MobileMenu, SearchDialog, Toast } from '../components/Overlays';
import { BasketDrawer } from '../features/basket/BasketDrawer';
import { Dock } from '../features/basket/Dock';
import { DragGhost } from '../features/basket/DragGhost';
import { CheckoutPage } from '../pages/checkout/CheckoutPage';
import { HomePage } from '../pages/home/HomePage';
import { LocationsPage } from '../pages/locations/LocationsPage';
import { MenuPage } from '../pages/menu/MenuPage';
import { NotFoundPage } from '../pages/NotFoundPage';
import { OrderPage } from '../pages/order/OrderPage';
import { ProductPage } from '../pages/product/ProductPage';
import { useRoute } from '../router/Router';
import type { Route } from '../router/routes';
import { closeOverlays, useUi } from '../store/ui';

function Page({ route }: { route: Route }) {
  switch (route.name) {
    case 'home':
      return <HomePage />;
    case 'menu':
      return <MenuPage category={route.category} />;
    case 'product':
      // keyed so switching products / edit mode starts with fresh choices
      return <ProductPage key={route.id + '|' + (route.editKey ?? '')} id={route.id} editKey={route.editKey} />;
    case 'locations':
      return <LocationsPage />;
    case 'checkout':
      return <CheckoutPage />;
    case 'order':
      return <OrderPage orderNo={route.orderNo} />;
    default:
      return <NotFoundPage />;
  }
}

const TITLES: Record<Route['name'], string> = {
  home: 'Art of Matcha — A Little Cloud of Happiness',
  menu: 'Our Menu — Art of Matcha',
  product: 'Customize — Art of Matcha',
  locations: 'Locations — Art of Matcha',
  checkout: 'Checkout — Art of Matcha',
  order: 'Your Demo Order — Art of Matcha',
  notFound: 'Not found — Art of Matcha',
};

export function App() {
  const route = useRoute();
  const basketOpen = useUi((u) => u.basketOpen);

  useEffect(() => {
    document.title = TITLES[route.name];
  }, [route.name]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeOverlays();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="aom-app">
      <Grain />
      <Header />
      <Page route={route} />
      <Footer />
      <BasketDrawer />
      {route.name === 'menu' && !basketOpen && <Dock />}
      <DragGhost />
      <SearchDialog />
      <AccountPopover />
      <MobileMenu />
      <InfoDialog />
      <Toast />
    </div>
  );
}
