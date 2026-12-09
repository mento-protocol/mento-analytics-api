import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRICE_SOURCES } from '@common/config/price-sources.config';
import { AssetPriceService } from './asset-price.service';
import { CoinMarketCapPriceFetcherService } from './coinmarketcap-price-fetcher.service';
import { DefiLlamaPriceFetcherService } from './defillama-price-fetcher.service';

// Run each DeFiLlama request once instead of waiting through withRetry's backoff.
vi.mock('@/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils')>()),
  withRetry: <T>(operation: () => Promise<T>) => operation(),
}));

const ALL_IDS = Object.values(PRICE_SOURCES).map((s) => s!.defiLlamaId);

function llamaWith(prices: Record<string, number>) {
  return {
    getPrices: vi.fn(async () => new Map(Object.entries(prices))),
  };
}

function cmcWith(prices: Record<number, number>, configured = true) {
  return {
    isConfigured: vi.fn(() => configured),
    getCachedPricesByIds: vi.fn(() => new Map<number, number>()),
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
    const llama = {
      getPrices: vi.fn().mockRejectedValue(new Error('DeFiLlama down')),
      getCachedPrices: vi.fn(() => new Map()),
    };
    const cmc = cmcWith({ 1: 46700 });
    const service = new AssetPriceService(llama as any, cmc as any);

    expect(await service.getUsdPrice('BTC')).toBe(46700);
  });

  it('skips DeFiLlama for a while after a failed request instead of retrying for every symbol', async () => {
    const llama = {
      getPrices: vi.fn().mockRejectedValue(new Error('DeFiLlama down')),
      getCachedPrices: vi.fn(() => new Map()),
    };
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

  describe('with the real DeFiLlama fetcher', () => {
    let fetchMock: ReturnType<typeof vi.fn>;

    function llamaResponse(coins: Record<string, number>) {
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => ({
          coins: Object.fromEntries(
            Object.entries(coins).map(([id, price]) => [id, { price, symbol: 'X', timestamp: 1 }]),
          ),
        }),
      };
    }

    beforeEach(() => {
      fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('does not re-request IDs a successful batch omitted, so a later failure cannot hide cached prices', async () => {
      fetchMock
        .mockResolvedValueOnce(llamaResponse({ 'coingecko:bitcoin': 46000, 'coingecko:ethereum': 1400 }))
        .mockRejectedValue(new Error('network down'));
      const service = new AssetPriceService(new DefiLlamaPriceFetcherService(), cmcWith({}, false) as any);

      expect(await service.getUsdPrice('BTC')).toBe(46000);
      expect(await service.getUsdPrice('ETH')).toBe(1400);
      await expect(service.getUsdPrice('CELO')).rejects.toThrow('CoinMarketCap fallback is disabled');

      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it('keeps serving cached prices when a DeFiLlama request fails and during the failure backoff', async () => {
      fetchMock
        .mockResolvedValueOnce(llamaResponse({ 'coingecko:ethereum': 1400 }))
        .mockRejectedValue(new Error('network down'));
      const fetcher = new DefiLlamaPriceFetcherService();
      await fetcher.getPrices(['coingecko:ethereum']); // ETH cached; every other ID still needs a request
      const service = new AssetPriceService(fetcher, cmcWith({}, false) as any);

      expect(await service.getUsdPrice('ETH')).toBe(1400);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Backoff: no new request, the cached price is still served, uncached symbols still fail.
      await expect(service.getUsdPrice('BTC')).rejects.toThrow('CoinMarketCap fallback is disabled');
      expect(await service.getUsdPrice('ETH')).toBe(1400);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('with the real CoinMarketCap fetcher', () => {
    let fetchMock: ReturnType<typeof vi.fn>;

    function cmcResponse(prices: Record<number, number>) {
      return {
        json: async () => ({
          status: { error_code: 0, error_message: null },
          data: Object.fromEntries(
            Object.entries(prices).map(([id, price]) => [
              id,
              { id: Number(id), symbol: 'X', quote: { USD: { price } } },
            ]),
          ),
        }),
      };
    }

    function llamaDown() {
      return {
        getPrices: vi.fn().mockRejectedValue(new Error('DeFiLlama down')),
        getCachedPrices: vi.fn(() => new Map()),
      };
    }

    function cmcFetcher() {
      return new CoinMarketCapPriceFetcherService({
        get: (key: string) => (key === 'COINMARKETCAP_API_KEY' ? 'test-key' : undefined),
      } as any);
    }

    beforeEach(() => {
      fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it('keeps serving cached CoinMarketCap prices after a batch omitted an ID and a later request fails', async () => {
      fetchMock
        .mockResolvedValueOnce(cmcResponse({ 1: 46000, 1027: 1400 }))
        .mockRejectedValue(new Error('network down'));
      const service = new AssetPriceService(llamaDown() as any, cmcFetcher());

      expect(await service.getUsdPrice('BTC')).toBe(46000); // batch prices BTC and ETH, omits CELO
      expect(await service.getUsdPrice('ETH')).toBe(1400);
      await expect(service.getUsdPrice('CELO')).rejects.toThrow('No price for CELO');

      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it('serves a cached price even when the refresh of omitted IDs fails after the miss window', async () => {
      vi.useFakeTimers();
      fetchMock
        .mockResolvedValueOnce(cmcResponse({ 1: 46000, 1027: 1400 }))
        .mockRejectedValue(new Error('network down'));
      const service = new AssetPriceService(llamaDown() as any, cmcFetcher());

      expect(await service.getUsdPrice('BTC')).toBe(46000);
      vi.advanceTimersByTime(5 * 60 * 1000 + 1);

      await expect(service.getUsdPrice('CELO')).rejects.toThrow('network down');
      expect(await service.getUsdPrice('ETH')).toBe(1400);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });
});
