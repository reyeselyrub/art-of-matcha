import { lazy, Suspense, useEffect } from 'react';
import { Footer } from '../components/Footer';
import { Grain } from '../components/Grain';
import { Header } from '../components/Header';
import { AccountPopover, InfoDialog, MobileMenu, SearchDialog, Toast } from '../components/Overlays';
import { RouteErrorBoundary } from '../components/RouteErrorBoundary';
import { BasketDrawer } from '../features/basket/BasketDrawer';
import { Dock } from '../features/basket/Dock';
import { DragGhost } from '../features/basket/DragGhost';
import { HomePage } from '../pages/home/HomePage';
import { MenuPage } from '../pages/menu/MenuPage';
import { NotFoundPage } from '../pages/NotFoundPage';
import { ProductPage } from '../pages/product/ProductPage';
import { useBasketNavigation, useRoute } from '../router/Router';
import type { Route } from '../router/routes';
import { detectDemoMode, usePublicDemoMode } from '../store/demoMode';
import { loadLiveMenu } from '../store/menu';
import { closeOverlays, useUi } from '../store/ui';

// Route-level code splitting: keep core storefront routes (Home, Menu, Product) eager for
// zero-CLS instant navigation while deferring secondary pages, checkout, reservation drawer,
// Excel/CSV export utilities, and staff/demo dashboards (~240 KB raw).
const LocationsPage = lazy(() => import('../pages/locations/LocationsPage').then((m) => ({ default: m.LocationsPage })));
const CheckoutPage = lazy(() => import('../pages/checkout/CheckoutPage').then((m) => ({ default: m.CheckoutPage })));
const OrderPage = lazy(() => import('../pages/order/OrderPage').then((m) => ({ default: m.OrderPage })));
const ReservationPage = lazy(() =>
  import('../pages/reservation/ReservationPage').then((m) => ({ default: m.ReservationPage })),
);
const StaffPage = lazy(() => import('../pages/staff/StaffPage').then((m) => ({ default: m.StaffPage })));

function RouteFallback() {
  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        background: 'var(--aom-cream)',
        color: 'var(--aom-ink)',
      }}
    >
      <p style={{ fontSize: '14.5px', opacity: 0.65 }}>Loading…</p>
    </main>
  );
}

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
    case 'reservation':
      return <ReservationPage reference={route.reference} />;
    case 'staff':
      return <StaffPage />;
    default:
      return <NotFoundPage />;
  }
}

function pageTitleFor(name: Route['name'], publicDemoMode: boolean): string {
  switch (name) {
    case 'home':
      return 'Art of Matcha — A Little Cloud of Happiness';
    case 'menu':
      return 'Our Menu — Art of Matcha';
    case 'product':
      return 'Customize — Art of Matcha';
    case 'locations':
      return 'Locations — Art of Matcha';
    case 'checkout':
      return 'Checkout — Art of Matcha';
    case 'order':
      return publicDemoMode ? 'Your Demo Order — Art of Matcha' : 'Your Order — Art of Matcha';
    case 'reservation':
      return 'Your Table Reservation — Art of Matcha';
    case 'staff':
      return publicDemoMode ? 'Staff Showcase — Art of Matcha' : 'Staff Portal — Art of Matcha';
    default:
      return 'Not found — Art of Matcha';
  }
}

export function App() {
  const route = useRoute();
  const { closeBasketClean } = useBasketNavigation();
  const basketOpen = useUi((u) => u.basketOpen);
  const publicDemoMode = usePublicDemoMode();

  useEffect(() => {
    document.title = pageTitleFor(route.name, publicDemoMode);
  }, [route.name, publicDemoMode]);

  useEffect(() => {
    void detectDemoMode();
  }, []);

  useEffect(() => {
    if (route.name !== 'staff') {
      void loadLiveMenu();
    }
  }, [route.name]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (basketOpen) closeBasketClean();
        else closeOverlays();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [basketOpen, closeBasketClean]);

  if (route.name === 'staff') {
    return (
      <div className="aom-app">
        <RouteErrorBoundary>
          <Suspense fallback={<RouteFallback />}>
            <StaffPage />
          </Suspense>
        </RouteErrorBoundary>
      </div>
    );
  }

  return (
    <div className="aom-app">
      <Grain />
      <Header />
      <RouteErrorBoundary>
        <Suspense fallback={<RouteFallback />}>
          <Page route={route} />
        </Suspense>
      </RouteErrorBoundary>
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
