import { useEffect, useState, useSyncExternalStore } from "react";
import {
  getCurrency,
  getRates,
  peekRates,
  subscribeCurrency,
  type Currency,
  type Rates,
} from "../data/currency";

/** The user's Settings currency + the USD→IDR rate the market screens need.
 *  Subscribes to the currency store (tab roots stay mounted, so a snapshot
 *  taken once would never follow a Settings change) and revalidates rates on
 *  mount and currency change; the quote cache owns the 5-minute TTL. */
export function useDisplayCurrency(): { currency: Currency; rates: Rates | null } {
  const currency = useSyncExternalStore(subscribeCurrency, getCurrency, getCurrency);
  const [rates, setRates] = useState<Rates | null>(() => peekRates());
  useEffect(() => {
    let alive = true;
    getRates()
      .then((value) => {
        if (alive && value) setRates(value);
        else if (alive) setRates((prev) => prev ?? null);
      })
      .catch(() => {
        if (alive) setRates((prev) => prev ?? null);
      });
    return () => {
      alive = false;
    };
  }, [currency]);
  return { currency, rates };
}
