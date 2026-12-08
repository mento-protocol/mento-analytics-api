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
});
