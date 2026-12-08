import { describe, expect, it, vi } from 'vitest';
import { PRICE_SOURCES } from '@common/config/price-sources.config';
import { AssetPriceService } from './asset-price.service';

const ALL_IDS = Object.values(PRICE_SOURCES).map((s) => s!.defiLlamaId);

function llamaWith(prices: Record<string, number>) {
  return {
    getPrices: vi.fn(async () => new Map(Object.entries(prices))),
  };
}

function cmcWith(prices: Record<number, number>, configured = true) {
  return {
    isConfigured: vi.fn(() => configured),
    getPricesByIds: vi.fn(async (ids: number[]) => {
      const result = new Map<number, number>();
      for (const id of ids) if (prices[id] !== undefined) result.set(id, prices[id]);
      return result;
    }),
  };
}

describe('AssetPriceService', () => {
  it('prices from DeFiLlama with one batched request for every configured ID', async () => {
    const llama = llamaWith({ 'coingecko:celo': 0.049, 'coingecko:ethereum': 1417 });
    const cmc = cmcWith({});
    const service = new AssetPriceService(llama as any, cmc as any);

    expect(await service.getUsdPrice('CELO')).toBe(0.049);
    expect(await service.getUsdPrice('ETH')).toBe(1417);

    expect(llama.getPrices).toHaveBeenCalledWith(ALL_IDS);
    expect(cmc.getPricesByIds).not.toHaveBeenCalled();
  });

  it('works without a CoinMarketCap key when DeFiLlama has the price', async () => {
    const llama = llamaWith({ 'coingecko:usd-coin': 0.9999 });
    const cmc = cmcWith({}, false);
    const service = new AssetPriceService(llama as any, cmc as any);

    expect(await service.getUsdPrice('USDC')).toBe(0.9999);
  });

  it('falls back to CoinMarketCap by ID, batching every symbol DeFiLlama missed', async () => {
    const llama = llamaWith({ 'coingecko:ethereum': 1417 });
    const cmc = cmcWith({ 5567: 0.0491, 8085: 1418 });
    const service = new AssetPriceService(llama as any, cmc as any);

    expect(await service.getUsdPrice('CELO')).toBe(0.0491);

    expect(cmc.getPricesByIds).toHaveBeenCalledOnce();
    const requested = cmc.getPricesByIds.mock.calls[0][0];
    expect(requested).toEqual(expect.arrayContaining([5567, 8085]));
    expect(requested).not.toContain(1027); // ETH was priced by DeFiLlama
  });

  it('falls back to CoinMarketCap when the DeFiLlama request fails', async () => {
    const llama = { getPrices: vi.fn().mockRejectedValue(new Error('DeFiLlama down')) };
    const cmc = cmcWith({ 1: 46700 });
    const service = new AssetPriceService(llama as any, cmc as any);

    expect(await service.getUsdPrice('BTC')).toBe(46700);
  });

  it('skips DeFiLlama for a while after a failed request instead of retrying for every symbol', async () => {
    const llama = { getPrices: vi.fn().mockRejectedValue(new Error('DeFiLlama down')) };
    const cmc = cmcWith({ 1: 46700, 1027: 1417 });
    const service = new AssetPriceService(llama as any, cmc as any);

    expect(await service.getUsdPrice('BTC')).toBe(46700);
    expect(await service.getUsdPrice('ETH')).toBe(1417);

    expect(llama.getPrices).toHaveBeenCalledOnce();
  });

  it('fails when DeFiLlama has no price and the CoinMarketCap fallback is disabled', async () => {
    const llama = llamaWith({});
    const cmc = cmcWith({ 5567: 0.0491 }, false);
    const service = new AssetPriceService(llama as any, cmc as any);

    await expect(service.getUsdPrice('CELO')).rejects.toThrow('CoinMarketCap fallback is disabled');
    expect(cmc.getPricesByIds).not.toHaveBeenCalled();
  });

  it('fails when no source prices the symbol', async () => {
    const service = new AssetPriceService(llamaWith({}) as any, cmcWith({}) as any);

    await expect(service.getUsdPrice('CELO')).rejects.toThrow('No price for CELO');
    await expect(service.getUsdPrice('NOPE')).rejects.toThrow('No price source configured for NOPE');
    await expect(service.getUsdPrice('constructor')).rejects.toThrow('No price source configured for constructor');
  });
});
