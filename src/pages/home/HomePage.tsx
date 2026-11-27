import { useRef } from 'react';
import { Hero } from '../../features/hero/Hero';
import { useScrollEffects } from '../../hooks/useScrollEffects';
import { Builder } from './Builder';
import { Club } from './Club';
import { Contact } from './Contact';
import { LocationsPreview } from './LocationsPreview';
import { Newsletter } from './Newsletter';
import { Reviews } from './Reviews';
import { Signature } from './Signature';
import { Story } from './Story';
import { Sweets } from './Sweets';

export function HomePage() {
  const ref = useRef<HTMLElement>(null);
  useScrollEffects(ref);
  return (
    <main id="home" ref={ref}>
      <Hero />
      <Signature />
      <Sweets />
      <Builder />
      <Story />
      <Club />
      <Reviews />
      <LocationsPreview />
      <Newsletter />
      <Contact />
    </main>
  );
}
