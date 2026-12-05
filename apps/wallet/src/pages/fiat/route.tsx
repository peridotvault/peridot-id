import { Money } from "./Money";
import { FiatDetail } from "./FiatDetail";
import { FiatLedgerDetail } from "./FiatLedgerDetail";
import { FiatTransfer } from "./FiatTransfer";
import { Topup } from "./Topup";

export const fiatPages = {
  topup: Topup,
  money: Money,
  "fiat-detail": FiatDetail,
  "fiat-ledger-detail": FiatLedgerDetail,
  "fiat-transfer": FiatTransfer,
};
