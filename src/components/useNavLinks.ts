import { useNavigate, useRoute } from '../router/Router';
import { paths } from '../router/routes';

export interface NavLink {
  label: string;
  onClick: () => void;
  current: boolean;
}

/** Primary navigation (header, mobile menu). */
export function useNavLinks(): NavLink[] {
  const route = useRoute();
  const navigate = useNavigate();
  return [
    { label: 'Home', onClick: () => navigate(paths.home()), current: route.name === 'home' },
    { label: 'Our Menu', onClick: () => navigate(paths.menu()), current: route.name === 'menu' || route.name === 'product' },
    { label: 'Our Story', onClick: () => navigate(paths.home('story')), current: false },
    { label: 'Matcha Club', onClick: () => navigate(paths.home('club')), current: false },
    { label: 'Locations', onClick: () => navigate(paths.locations()), current: route.name === 'locations' },
    { label: 'Contact', onClick: () => navigate(paths.home('contact')), current: false },
  ];
}
