import { describe, expect, it, vi } from 'vitest';
import { Chain } from '@types';
import { ASSETS_CONFIGS } from '@api/reserve/config/assets.config';
import { ReserveValueService } from './reserve-value.service';

function setup() {
  const assetPrices = { getUsdPrice: vi.fn(async (symbol: string) => ({ CELO: 0.05, EURC: 1.08 })[symbol] ?? 1) };
  const llama = { getPrice: vi.fn() };
  const fx = { convert: vi.fn(async (_amount: number, from: string) => ({ USD: 1, EUR: 1.08, GBP: 1.31 })[from]) };
  const service = new ReserveValueService(assetPrices as any, llama as any, fx as any);
  return { service, assetPrices, llama, fx };
}

describe('ReserveValueService pricing', () => {
  it('prices market assets through AssetPriceService', async () => {
    const { service, assetPrices, fx } = setup();

    const value = await service.calculateUsdValue(ASSETS_CONFIGS[Chain.CELO].CELO!, '2000000000000000000', Chain.CELO);

    expect(value).toBeCloseTo(0.1);
    expect(assetPrices.getUsdPrice).toHaveBeenCalledWith('CELO');
    expect(fx.convert).not.toHaveBeenCalled();
  });

  it('prices by rateSymbol when set', async () => {
    const { service, assetPrices } = setup();

    const value = await service.calculateUsdValue(ASSETS_CONFIGS[Chain.ETHEREUM].EUROP!, '1000000', Chain.ETHEREUM);

    expect(value).toBeCloseTo(1.08);
    expect(assetPrices.getUsdPrice).toHaveBeenCalledWith('EURC');
  });

  it.each([
    ['USDm', 1],
    ['EURm', 1.08],
    ['GBPm', 1.31],
  ] as const)('values Mento stable %s at its fiat rate', async (symbol, rate) => {
    const { service, assetPrices, fx } = setup();

    const value = await service.calculateUsdValue(
      ASSETS_CONFIGS[Chain.MONAD][symbol]!,
      '3000000000000000000',
      Chain.MONAD,
    );

    expect(value).toBeCloseTo(3 * rate);
    expect(fx.convert).toHaveBeenCalledWith(1, symbol.slice(0, 3), 'USD');
    expect(assetPrices.getUsdPrice).not.toHaveBeenCalled();
  });

  it('values an asset at 0 when pricing fails', async () => {
    const { service, assetPrices } = setup();
    assetPrices.getUsdPrice.mockRejectedValueOnce(new Error('no price'));

    expect(await service.calculateUsdValue(ASSETS_CONFIGS[Chain.CELO].CELO!, '1000000000000000000', Chain.CELO)).toBe(
      0,
    );
  });
});
