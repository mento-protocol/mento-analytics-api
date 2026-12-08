import { Injectable, Logger } from '@nestjs/common';
import { AssetConfig, Chain } from 'src/types';
import { AssetPriceService } from '@common/services/asset-price.service';
import { ExchangeRatesService } from '@common/services/exchange-rates.service';
import { getFiatTickerFromSymbol } from '@common/constants';
import { DefiLlamaPriceFetcherService } from '@common/services/defillama-price-fetcher.service';
import BigNumber from 'bignumber.js';
import * as Sentry from '@sentry/nestjs';
import { formatUnits } from 'viem';

/** Mento stables follow the `[FIAT_TICKER]m` convention, e.g. USDm, EURm, GBPm. */
const isMentoStable = (symbol: string) => /^[A-Z]{3}m$/.test(symbol);

@Injectable()
export class ReserveValueService {
  private readonly logger = new Logger(ReserveValueService.name);

  constructor(
    private readonly assetPriceService: AssetPriceService,
    private readonly defiLlamaPriceFetcher: DefiLlamaPriceFetcherService,
    private readonly exchangeRatesService: ExchangeRatesService,
  ) {}

  async calculateUsdValue(assetConfig: AssetConfig, balance: string | BigNumber, chain: Chain): Promise<number> {
    let price = 0;
    try {
      if (assetConfig.useDefiLlamaPrice && assetConfig.address) {
        const defiLlamaId = assetConfig.defiLlamaId ?? `${chain}:${assetConfig.address}`;
        price = await this.defiLlamaPriceFetcher.getPrice(defiLlamaId);
      } else if (isMentoStable(assetConfig.symbol)) {
        // Mento stables ([FIAT]m, e.g. USDm, EURm) are valued at their fiat rate, as in v2.
        price = await this.exchangeRatesService.convert(1, getFiatTickerFromSymbol(assetConfig.symbol), 'USD');
      } else {
        const rateSymbol = assetConfig.rateSymbol ?? assetConfig.symbol;
        price = await this.assetPriceService.getUsdPrice(rateSymbol);
      }

      // Check if balance is already formatted (from UniV3Pool)
      if (balance instanceof BigNumber || balance.includes('.')) {
        const formattedBalance = balance instanceof BigNumber ? balance.toNumber() : Number(balance);
        return formattedBalance * price;
      }

      // Handle raw numbers (wei, satoshi, etc.)
      const formattedBalance =
        assetConfig.symbol === 'BTC' ? Number(balance) : Number(formatUnits(BigInt(balance), assetConfig.decimals));

      return formattedBalance * price;
    } catch (error) {
      const errorMessage = `Failed to calculate USD value for ${assetConfig.symbol}: ${error}`;
      const errorContext = {
        assetSymbol: assetConfig.symbol,
        balance: balance.toString(),
        rateSymbol: assetConfig.rateSymbol ?? assetConfig.symbol,
        price: price,
      };

      this.logger.error({ ...errorContext }, errorMessage);
      Sentry.captureException(error, {
        level: 'error',
        extra: {
          ...errorContext,
          description: errorMessage,
        },
      });
      return 0;
    }
  }
}
