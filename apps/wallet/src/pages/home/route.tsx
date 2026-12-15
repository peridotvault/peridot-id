import { AssetClassification } from "./AssetClassification";
import { AllTokens } from "./AllTokens";
import { CoinDetail } from "./CoinDetail";
import { CoinHistory } from "./CoinHistory";
import { Home } from "./Home";
import { Insight } from "./Insight";

export const homePages = {
  home: Home,
  "coin-detail": CoinDetail,
  "coin-history": CoinHistory,
  insight: Insight,
  "asset-classification": AssetClassification,
  tokens: AllTokens,
};
