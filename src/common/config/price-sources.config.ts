import { AssetSymbol } from '@types';

/**
 * Where to price an asset symbol (or an asset's `rateSymbol`).
 *
 * @param defiLlamaId - Primary source: DeFiLlama coins API price ID (`coingecko:<id>` or `chain:address`).
 * @param coinMarketCapId - Fallback: CoinMarketCap ID, used only when COINMARKETCAP_API_KEY is set
 *        and DeFiLlama has no price. IDs, not symbols: CMC symbols are ambiguous (e.g. "STETH"
 *        resolves to steth.pro rather than Lido stETH, "USDS" to Sperax USD rather than Sky USDS).
 */
export interface PriceSource {
  defiLlamaId: string;
  coinMarketCapId: number;
}

/**
 * Price sources for every asset priced by market rate (all assets without `useDefiLlamaPrice`
 * and without Mento-stable FX pricing). IDs verified against both APIs on 2026-12-08.
 */
export const PRICE_SOURCES: Partial<Record<AssetSymbol, PriceSource>> = {
  BTC: { defiLlamaId: 'coingecko:bitcoin', coinMarketCapId: 1 },
  WBTC: { defiLlamaId: 'coingecko:wrapped-bitcoin', coinMarketCapId: 3717 },
  ETH: { defiLlamaId: 'coingecko:ethereum', coinMarketCapId: 1027 },
  WETH: { defiLlamaId: 'coingecko:weth', coinMarketCapId: 2396 },
  stETH: { defiLlamaId: 'coingecko:staked-ether', coinMarketCapId: 8085 },
  CELO: { defiLlamaId: 'coingecko:celo', coinMarketCapId: 5567 },
  USDC: { defiLlamaId: 'coingecko:usd-coin', coinMarketCapId: 3408 },
  axlUSDC: { defiLlamaId: 'coingecko:axlusdc', coinMarketCapId: 21420 },
  USDT: { defiLlamaId: 'coingecko:tether', coinMarketCapId: 825 },
  USDT0: { defiLlamaId: 'coingecko:usdt0', coinMarketCapId: 38517 },
  USDGLO: { defiLlamaId: 'coingecko:glo-dollar', coinMarketCapId: 23888 },
  USDS: { defiLlamaId: 'coingecko:usds', coinMarketCapId: 33039 },
  AUSD: { defiLlamaId: 'coingecko:agora-dollar', coinMarketCapId: 32864 },
  sDAI: { defiLlamaId: 'coingecko:savings-dai', coinMarketCapId: 28356 },
  EURC: { defiLlamaId: 'coingecko:euro-coin', coinMarketCapId: 20641 },
  EURA: { defiLlamaId: 'coingecko:ageur', coinMarketCapId: 15024 },
};
