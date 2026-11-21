import { useCallback, useState } from 'react';
import type { DrinkProduct, ExtraId, MilkId, Sweetness } from '../../data/catalog';
import { defaultConfig, type DrinkConfig } from '../../domain/drinkConfig';

/** Local state for customizing one drink. Each screen owns its own instance. */
export function useDrinkConfig(initial: DrinkProduct | (() => DrinkConfig)) {
  const [config, setConfig] = useState<DrinkConfig>(typeof initial === 'function' ? initial : () => defaultConfig(initial));
  const setMilk = useCallback((milk: MilkId) => setConfig((c) => ({ ...c, milk })), []);
  const setSweet = useCallback((sweet: Sweetness) => setConfig((c) => ({ ...c, sweet })), []);
  const toggleExtra = useCallback((id: ExtraId) => setConfig((c) => ({ ...c, extras: { ...c.extras, [id]: !c.extras[id] } })), []);
  const reset = useCallback((product: DrinkProduct) => setConfig(defaultConfig(product)), []);
  return { config, setConfig, setMilk, setSweet, toggleExtra, reset };
}

export type DrinkConfigApi = ReturnType<typeof useDrinkConfig>;
