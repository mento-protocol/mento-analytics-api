import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoinMarketCapPriceFetcherService } from './coinmarketcap-price-fetcher.service';

function config(values: Record<string, string | undefined>) {
  return { get: (key: string) => values[key] } as any;
}

function cmcResponse(prices: Record<number, number>, errorCode = 0) {
  return {
    json: async () => ({
      status: { error_code: errorCode, error_message: errorCode ? 'error' : null },
      data: Object.fromEntries(
        Object.entries(prices).map(([id, price]) => [id, { id: Number(id), symbol: 'X', quote: { USD: { price } } }]),
      ),
    }),
  };
}

describe('CoinMarketCapPriceFetcherService', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([undefined, '', 'null', 'undefined'])('starts without an API key (%s) and stays disabled', async (key) => {
    const service = new CoinMarketCapPriceFetcherService(config({ COINMARKETCAP_API_KEY: key }));

    expect(service.isConfigured()).toBe(false);
    await expect(service.getPricesByIds([1])).rejects.toThrow('COINMARKETCAP_API_KEY is not set');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetches several IDs in one request with the default base URL and caches them', async () => {
    fetchMock.mockResolvedValueOnce(cmcResponse({ 1: 46700, 5567: 0.049 }));
    const service = new CoinMarketCapPriceFetcherService(config({ COINMARKETCAP_API_KEY: 'test-key' }));

    const prices = await service.getPricesByIds([5567, 1, 1]);

    expect(service.isConfigured()).toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://pro-api.coinmarketcap.com/v1/cryptocurrency/quotes/latest?id=1%2C5567&skip_invalid=true');
    expect(init.headers['X-CMC_PRO_API_KEY']).toBe('test-key');
    expect(prices).toEqual(
      new Map([
        [1, 46700],
        [5567, 0.049],
      ]),
    );

    await service.getPricesByIds([1]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('does not retry permanent API errors', async () => {
    fetchMock.mockResolvedValue(cmcResponse({}, 401));
    const service = new CoinMarketCapPriceFetcherService(config({ COINMARKETCAP_API_KEY: 'bad-key' }));

    await expect(service.getPricesByIds([1])).rejects.toThrow('CoinMarketCap API error');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('does not re-request IDs CoinMarketCap omitted for five minutes', async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockResolvedValueOnce(cmcResponse({ 1: 46000 })).mockResolvedValueOnce(cmcResponse({ 5567: 0.049 }));
      const service = new CoinMarketCapPriceFetcherService(config({ COINMARKETCAP_API_KEY: 'test-key' }));

      expect(await service.getPricesByIds([1, 5567])).toEqual(new Map([[1, 46000]]));
      expect(await service.getPricesByIds([1, 5567])).toEqual(new Map([[1, 46000]]));
      expect(fetchMock).toHaveBeenCalledOnce();

      vi.advanceTimersByTime(5 * 60 * 1000 + 1);
      expect(await service.getPricesByIds([1, 5567])).toEqual(
        new Map([
          [1, 46000],
          [5567, 0.049],
        ]),
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1][0]).toContain('id=5567&');
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns only fresh cached prices from getCachedPricesByIds without a request', async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockResolvedValueOnce(cmcResponse({ 1: 46000 }));
      const service = new CoinMarketCapPriceFetcherService(config({ COINMARKETCAP_API_KEY: 'test-key' }));
      await service.getPricesByIds([1]);

      expect(service.getCachedPricesByIds([1, 1027])).toEqual(new Map([[1, 46000]]));
      vi.advanceTimersByTime(60 * 60 * 1000 + 1);
      expect(service.getCachedPricesByIds([1])).toEqual(new Map());
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
