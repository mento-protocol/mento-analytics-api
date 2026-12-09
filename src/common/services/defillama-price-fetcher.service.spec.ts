import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DefiLlamaPriceFetcherService } from './defillama-price-fetcher.service';

function llamaResponse(coins: Record<string, number>) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => ({
      coins: Object.fromEntries(
        Object.entries(coins).map(([id, price]) => [id, { price, symbol: 'X', timestamp: 1, confidence: 0.99 }]),
      ),
    }),
  };
}

describe('DefiLlamaPriceFetcherService', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches several IDs in one request and caches them', async () => {
    fetchMock.mockResolvedValueOnce(llamaResponse({ 'coingecko:celo': 0.05, 'coingecko:ethereum': 1400 }));
    const service = new DefiLlamaPriceFetcherService();

    const prices = await service.getPrices(['coingecko:ethereum', 'coingecko:celo', 'coingecko:celo']);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toBe('https://coins.llama.fi/prices/current/coingecko:celo,coingecko:ethereum');
    expect(prices.get('coingecko:celo')).toBe(0.05);
    expect(prices.get('coingecko:ethereum')).toBe(1400);

    // Served from cache
    expect(await service.getPrice('coingecko:ethereum')).toBe(1400);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('only requests IDs that are not cached', async () => {
    fetchMock
      .mockResolvedValueOnce(llamaResponse({ 'coingecko:celo': 0.05 }))
      .mockResolvedValueOnce(llamaResponse({ 'coingecko:bitcoin': 46000 }));
    const service = new DefiLlamaPriceFetcherService();

    await service.getPrices(['coingecko:celo']);
    const prices = await service.getPrices(['coingecko:celo', 'coingecko:bitcoin']);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe('https://coins.llama.fi/prices/current/coingecko:bitcoin');
    expect(prices.get('coingecko:celo')).toBe(0.05);
    expect(prices.get('coingecko:bitcoin')).toBe(46000);
  });

  it('shares one in-flight request between concurrent callers', async () => {
    fetchMock.mockResolvedValueOnce(llamaResponse({ 'coingecko:celo': 0.05, 'coingecko:ethereum': 1400 }));
    const service = new DefiLlamaPriceFetcherService();
    const ids = ['coingecko:celo', 'coingecko:ethereum'];

    const [a, b] = await Promise.all([service.getPrices(ids), service.getPrices([...ids].reverse())]);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(a).toEqual(b);
  });

  it('normalizes address IDs to lowercase and omits unknown or non-positive prices', async () => {
    fetchMock
      .mockResolvedValueOnce(llamaResponse({ 'ethereum:0xabc': 1.2, 'coingecko:zero': 0 }))
      .mockResolvedValueOnce(llamaResponse({}));
    const service = new DefiLlamaPriceFetcherService();

    const prices = await service.getPrices(['ethereum:0xABC', 'coingecko:zero', 'coingecko:unknown']);

    expect(prices.get('ethereum:0xabc')).toBe(1.2);
    expect(prices.has('coingecko:zero')).toBe(false);
    expect(prices.has('coingecko:unknown')).toBe(false);
    await expect(service.getPrice('coingecko:unknown')).rejects.toThrow('Price not found');
  });

  it('does not re-request IDs DeFiLlama omitted for five minutes', async () => {
    vi.useFakeTimers();
    try {
      fetchMock
        .mockResolvedValueOnce(llamaResponse({ 'coingecko:celo': 0.05 }))
        .mockResolvedValueOnce(llamaResponse({ 'coingecko:celo': 0.06, 'coingecko:unknown': 2 }));
      const service = new DefiLlamaPriceFetcherService();
      const ids = ['coingecko:celo', 'coingecko:unknown'];

      await service.getPrices(ids);
      const again = await service.getPrices(ids);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(again.get('coingecko:celo')).toBe(0.05);
      expect(again.has('coingecko:unknown')).toBe(false);

      vi.advanceTimersByTime(5 * 60 * 1000 + 1);
      const refreshed = await service.getPrices(ids);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1][0]).toBe('https://coins.llama.fi/prices/current/coingecko:unknown');
      expect(refreshed.get('coingecko:celo')).toBe(0.05); // still cached
      expect(refreshed.get('coingecko:unknown')).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('serves fresh cached prices without a request via getCachedPrices, and drops them after an hour', async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockResolvedValueOnce(llamaResponse({ 'coingecko:celo': 0.05 }));
      const service = new DefiLlamaPriceFetcherService();

      await service.getPrices(['coingecko:celo']);
      const cached = service.getCachedPrices(['coingecko:CELO', 'coingecko:ethereum']);

      expect(fetchMock).toHaveBeenCalledOnce();
      expect(cached).toEqual(new Map([['coingecko:celo', 0.05]]));

      vi.advanceTimersByTime(60 * 60 * 1000 + 1);
      expect(service.getCachedPrices(['coingecko:celo'])).toEqual(new Map());
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
