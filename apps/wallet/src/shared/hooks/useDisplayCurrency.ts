import { useEffect, useState } from "react";
import { getCurrency, getRates, type Currency, type Rates } from "../data/currency";

/** The user's Settings currency + the USD→IDR rate the market screens need. */
export function useDisplayCurrency(): { currency: Currency; rates: Rates | null } {
  const [currency] = useState<Currency>(getCurrency);
  const [rates, setRates] = useState<Rates | null>(null);
  useEffect(() => {
    let alive = true;
    getRates().then((value) => { if (alive) setRates(value); }).catch(() => { if (alive) setRates(null); });
    return () => { alive = false; };
  }, []);
  return { currency, rates };
}
