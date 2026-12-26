const { taxYearOf } = require("./holding-period");
const { profileResolver } = require("./tax-templates");
const { NETWORK_FEE_PURPOSE, networkFeeRows } = require("./network-fees");

// Gemeinsamer Kaufposten-Motor für Steuerzentrum und Dashboard.
//
// Regeln (bewusst explizit, damit Ergebnisse nachvollziehbar bleiben):
// - Zugang mit Zweck „Kauf“ oder „DeFi Swap“ → Kaufposten (Anschaffung).
// - Zugang mit einem Ertragszweck des Steuerprofils (z. B. Staking Rewards)
//   → eigener Posten; Einstandswert ist der Kurs bei Zufluss.
// - Abgang mit Zweck „Verkauf“ oder „DeFi Swap“ → Veräußerung (Tausch zählt
//   als Veräußerung des hingegebenen Assets).
// - Abgang mit Zweck „Gebühr“ sowie abgeleitete Netzwerkgebühren → verbraucht
//   Posten, ohne als Verkauf in die Gewinnermittlung einzugehen.
// - Zugang mit einem „Nullkosten“-Zweck des Profils (z. B. Staking in
//   Österreich) → Posten mit Anschaffungskosten 0, kein Ertrag bei Zufluss.
// - Gilt der Tausch Krypto gegen Krypto im Jahr der Buchung als steuerneutral,
//   wandern Kosten und Anschaffungsdatum der hingegebenen Posten auf das
//   erhaltene Asset. Ohne eindeutige Gegenbuchung bleibt der Posten ohne Kosten
//   und damit sichtbar unvollständig.
// - Maßgeblich sind stets die Regeln des Steuerjahres der Buchung.
// - Transfers und alle übrigen Zwecke berühren die Posten nicht.
// Fehlende Kurse werden nicht geschätzt; Posten und Verkäufe bleiben dann
// unvollständig und sichtbar.

const ACQUISITION_PURPOSES = Object.freeze(new Set(["Kauf", "DeFi Swap"]));
const DISPOSAL_PURPOSES = Object.freeze(new Set(["Verkauf", "DeFi Swap"]));
const CONSUMPTION_PURPOSES = Object.freeze(new Set(["Gebühr", NETWORK_FEE_PURPOSE]));
const SWAP_PURPOSE = "DeFi Swap";
const EPSILON = 1e-12;
const FIAT_FEE_ASSETS = Object.freeze(new Set(["EUR"]));

function positiveNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

/** Anschaffungskosten sind bekannt, wenn sie eine Zahl ab 0 sind (0 = Nullkosten-Zugang). */
function knownCost(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function timeOf(transaction) {
  const milliseconds = Date.parse(transaction?.timestamp);
  return Number.isFinite(milliseconds) ? milliseconds : null;
}

const DIRECTION_RANK = { in: 0, self: 1, out: 2 };

/**
 * Chronologische Reihenfolge mit festem Tie-Breaker: Bei identischem
 * Zeitstempel kommen Zugänge vor Abgängen (ein Abgang kann nur bereits
 * vorhandene Einheiten verwenden), danach entscheidet die Journal-ID.
 */
function compareChronologically(left, right) {
  return (timeOf(left) - timeOf(right))
    || ((DIRECTION_RANK[left.direction] ?? 1) - (DIRECTION_RANK[right.direction] ?? 1))
    || (Number(left.id) || 0) - (Number(right.id) || 0);
}

function lotsForDisposal(lots, method) {
  if (method === "LIFO") return [...lots].reverse();
  if (method === "HIFO") return [...lots].sort((left, right) => (right.costPerAsset ?? -1) - (left.costPerAsset ?? -1));
  return lots;
}

function averageCostPerAsset(lots) {
  const totalAmount = lots.reduce((sum, lot) => sum + Number(lot.amount || 0), 0);
  if (totalAmount <= 0 || lots.some((lot) => knownCost(lot.costPerAsset) === null)) return null;
  return lots.reduce((sum, lot) => sum + lot.amount * lot.costPerAsset, 0) / totalAmount;
}

/**
 * Swap-Paare: gleiche Wallet, gleicher Hash, genau ein Abgang und ein Zugang
 * verschiedener Assets. Liefert je Buchung die Gegenbuchung.
 */
function swapCounterparts(transactions) {
  const groups = new Map();
  for (const transaction of transactions) {
    if (transaction.purpose !== SWAP_PURPOSE || !transaction.hash || transaction.syntheticFee) continue;
    const key = `${transaction.wallet_id ?? ""}|${transaction.hash}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(transaction);
  }
  const counterparts = new Map();
  for (const legs of groups.values()) {
    const incoming = legs.filter((leg) => leg.direction === "in");
    const outgoing = legs.filter((leg) => leg.direction === "out");
    if (incoming.length !== 1 || outgoing.length !== 1 || incoming[0].asset === outgoing[0].asset) continue;
    counterparts.set(incoming[0], outgoing[0]);
    counterparts.set(outgoing[0], incoming[0]);
  }
  return counterparts;
}

/**
 * Der Wert einer Swap-Seite ohne Kurs ergibt sich aus dem Marktwert der
 * Gegenseite. Das entspricht dem Tauschwert und ist keine freie Schätzung.
 */
function swapCounterValues(counterparts) {
  const values = new Map();
  for (const [leg, counter] of counterparts) {
    const counterPrice = positiveNumber(counter.price_transaction_eur);
    const counterAmount = positiveNumber(counter.amount);
    if (!positiveNumber(leg.price_transaction_eur) && counterPrice && counterAmount) values.set(leg, counterAmount * counterPrice);
  }
  return values;
}

function legValueEur(transaction, amount, fallbackValue) {
  const price = positiveNumber(transaction.price_transaction_eur);
  if (price) return amount * price;
  return Number.isFinite(fallbackValue) && fallbackValue > 0 ? fallbackValue : null;
}

/** In EUR bezahlte Gebühren lassen sich ohne Kurs exakt bewerten. */
function fiatFeeEur(transaction) {
  const fee = Number(transaction.fee || 0);
  if (!Number.isFinite(fee) || fee <= 0) return 0;
  return FIAT_FEE_ASSETS.has(String(transaction.fee_asset || transaction.feeAsset || "").toUpperCase()) ? fee : null;
}

/** Verbraucht Posten nach dem gewählten Verfahren und liefert Segmente samt Fehlmenge. */
function consumeLots(lots, amount, method) {
  const averageCost = method === "AVERAGE" ? averageCostPerAsset(lots) : null;
  // Beim gleitenden Durchschnitt wird der gemeinsame Einstandswert nach
  // jedem Abgang fortgeschrieben. Die einzelnen Anschaffungsdaten bleiben
  // erhalten, damit die Haltefrist nachvollziehbar bleibt.
  if (averageCost !== null) for (const lot of lots) lot.costPerAsset = averageCost;
  let outstanding = amount;
  const segments = [];
  for (const lot of lotsForDisposal(lots, method)) {
    if (outstanding <= EPSILON) break;
    if (lot.amount <= EPSILON) continue;
    const consumed = Math.min(outstanding, lot.amount);
    lot.amount -= consumed;
    outstanding -= consumed;
    segments.push({
      amount: consumed,
      costPerAsset: method === "AVERAGE" ? averageCost : lot.costPerAsset,
      acquiredAt: lot.acquiredAt,
      acquisitionTransactionId: lot.transactionId,
      origin: lot.origin,
    });
  }
  return { segments, outstanding: outstanding > EPSILON ? outstanding : 0 };
}

/**
 * Verarbeitet alle datierten Buchungen chronologisch und liefert offene
 * Posten, Veräußerungen, steuerneutrale Tauschvorgänge und Verbräuche.
 */
function runCostBasis(transactions, options = {}) {
  const profileFor = profileResolver(options);
  const source = (transactions || []).filter((transaction) => transaction && !transaction.syntheticFee);
  const feeRows = options.includeNetworkFees === false ? [] : networkFeeRows(source);
  const counterparts = swapCounterparts(source);
  const swapValues = swapCounterValues(counterparts);
  const rows = [...source, ...feeRows].filter((transaction) => timeOf(transaction) !== null).sort(compareChronologically);
  const lotsByAsset = new Map();
  const acquisitions = [];
  const disposals = [];
  const consumptions = [];
  const neutralSwaps = [];
  const settled = new Set();

  const lotsOf = (asset) => {
    if (!lotsByAsset.has(asset)) lotsByAsset.set(asset, []);
    return lotsByAsset.get(asset);
  };
  const withdraw = (asset, amount, method) => {
    const lots = lotsOf(asset);
    const result = consumeLots(lots, amount, method);
    lotsByAsset.set(asset, lots.filter((lot) => lot.amount > EPSILON));
    return result;
  };
  const addLot = (transaction, amount, costPerAsset, origin, acquiredAt = transaction.timestamp) => {
    const lot = {
      asset: transaction.asset, amount, originalAmount: amount, costPerAsset, origin, purpose: transaction.purpose,
      acquiredAt, transactionId: transaction.id ?? null,
    };
    lotsOf(transaction.asset).push(lot);
    return lot;
  };

  for (const transaction of rows) {
    const amount = Number(transaction.amount || 0);
    if (settled.has(transaction) || !Number.isFinite(amount) || amount <= 0 || !transaction.asset) continue;
    const asset = transaction.asset;
    const profile = profileFor(taxYearOf(transaction.timestamp, profileFor.timeZone));
    const method = profile.costBasisMethod;

    if (transaction.purpose === SWAP_PURPOSE && !profile.swapTaxable && transaction.direction !== "self") {
      const counter = counterparts.get(transaction);
      const usable = counter && timeOf(counter) !== null && positiveNumber(counter.amount);
      const outgoing = transaction.direction === "out" ? transaction : usable ? counter : null;
      const incoming = transaction.direction === "in" ? transaction : usable ? counter : null;
      settled.add(transaction);
      if (usable) settled.add(counter);
      const outgoingAmount = outgoing ? Number(outgoing.amount) : 0;
      const withdrawn = outgoing ? withdraw(outgoing.asset, outgoingAmount, method) : { segments: [], outstanding: 0 };
      if (incoming) {
        const incomingAmount = Number(incoming.amount);
        const feeEur = usable ? (fiatFeeEur(outgoing) || 0) + (fiatFeeEur(incoming) || 0) : 0;
        const parts = usable
          ? [...withdrawn.segments, ...(withdrawn.outstanding ? [{ amount: withdrawn.outstanding, costPerAsset: null, acquiredAt: incoming.timestamp }] : [])]
          : [{ amount: incomingAmount, costPerAsset: null, acquiredAt: incoming.timestamp }];
        const total = usable ? outgoingAmount : incomingAmount;
        for (const part of parts) {
          const share = part.amount / total;
          const cost = knownCost(part.costPerAsset) === null ? null : (part.amount * part.costPerAsset + feeEur * share) / (incomingAmount * share);
          addLot(incoming, incomingAmount * share, cost, "purchase", part.acquiredAt);
        }
        acquisitions.push({ transaction: incoming, lot: { originalAmount: incomingAmount, origin: "purchase" } });
      }
      neutralSwaps.push({ transaction: outgoing || incoming, outgoing, incoming, ...withdrawn, linked: Boolean(usable) });
      continue;
    }

    if (transaction.direction === "in") {
      const zeroCost = profile.zeroCostPurposes.includes(transaction.purpose);
      const origin = ACQUISITION_PURPOSES.has(transaction.purpose) ? "purchase"
        : zeroCost || profile.incomePurposes.includes(transaction.purpose) ? "income" : null;
      if (!origin) continue;
      const valueEur = origin === "income" && zeroCost ? 0 : legValueEur(transaction, amount, swapValues.get(transaction));
      // Kaufnebenkosten in EUR erhöhen die Anschaffungskosten.
      const feeEur = origin === "purchase" ? fiatFeeEur(transaction) : 0;
      const costPerAsset = valueEur !== null && feeEur !== null ? (valueEur + feeEur) / amount : null;
      acquisitions.push({ transaction, lot: addLot(transaction, amount, costPerAsset, origin) });
      continue;
    }

    if (transaction.direction !== "out") continue;
    const isDisposal = DISPOSAL_PURPOSES.has(transaction.purpose);
    if (!isDisposal && !CONSUMPTION_PURPOSES.has(transaction.purpose)) continue;
    const record = { transaction, asset, amount, ...withdraw(asset, amount, method) };
    if (isDisposal) disposals.push({ ...record, proceedsEur: legValueEur(transaction, amount, swapValues.get(transaction)) });
    else consumptions.push(record);
  }

  return { profileFor, lotsByAsset, acquisitions, disposals, consumptions, neutralSwaps, feeRows };
}

module.exports = {
  ACQUISITION_PURPOSES,
  CONSUMPTION_PURPOSES,
  DISPOSAL_PURPOSES,
  compareChronologically,
  fiatFeeEur,
  knownCost,
  lotsForDisposal,
  positiveNumber,
  runCostBasis,
};
