import { describe, expect, it } from 'vitest';
import { ASSETS_CONFIGS } from '@api/reserve/config/assets.config';
import { PRICE_SOURCES } from './price-sources.config';

const isMentoStable = (symbol: string) => /^[A-Z]{3}m$/.test(symbol);

describe('PRICE_SOURCES', () => {
  it('covers every market-priced reserve asset', () => {
    const marketPriced = new Set<string>();
    for (const chainAssets of Object.values(ASSETS_CONFIGS)) {
      for (const config of Object.values(chainAssets)) {
        if (!config || config.useDefiLlamaPrice || isMentoStable(config.symbol)) continue;
        marketPriced.add(config.rateSymbol ?? config.symbol);
      }
    }

    const missing = [...marketPriced].filter((symbol) => !(symbol in PRICE_SOURCES));
    expect(missing).toEqual([]);
  });

  it('uses unique, well-formed IDs', () => {
    const sources = Object.values(PRICE_SOURCES);
    const llamaIds = sources.map((s) => s!.defiLlamaId);
    const cmcIds = sources.map((s) => s!.coinMarketCapId);

    expect(new Set(llamaIds).size).toBe(llamaIds.length);
    expect(new Set(cmcIds).size).toBe(cmcIds.length);
    for (const id of llamaIds) expect(id).toMatch(/^(coingecko:[a-z0-9-]+|[a-z]+:0x[0-9a-fA-F]{40})$/);
    for (const id of cmcIds) expect(Number.isInteger(id) && id > 0).toBe(true);
  });
});
