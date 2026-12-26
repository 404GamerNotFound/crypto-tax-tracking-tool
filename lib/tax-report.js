const { knownCost, lotsForDisposal, runCostBasis, positiveNumber } = require("./cost-basis");
const { calendarDate, holdingPeriodRule, taxYearOf } = require("./holding-period");
const { assessTax, hasTaxRates } = require("./tax-assessment");

function incomeSource(transaction) {
  const isExchange = transaction.source_type === "exchange" || transaction.sourceType === "exchange" || transaction.chain === "EXCHANGE";
  return {
    sourceKind: isExchange ? "exchange" : "wallet",
    sourceLabel: String(transaction.source_label || transaction.sourceLabel || (isExchange ? "Börsenkonto" : "Wallet")),
  };
}

/**
 * Bewertet die Gebühr einer Veräußerung in EUR: EUR-Gebühren direkt,
 * Gebühren im verkauften Asset zum Verkaufskurs. Andere Gebühren-Assets
 * bleiben unbewertet (`null`) und machen den Verkauf unvollständig.
 */
function saleFeeEur(transaction) {
  const fee = Number(transaction.fee || 0);
  if (!Number.isFinite(fee) || fee <= 0) return 0;
  const feeAsset = String(transaction.fee_asset || transaction.feeAsset || transaction.asset);
  if (feeAsset.toUpperCase() === "EUR") return fee;
  const price = positiveNumber(transaction.price_transaction_eur);
  return feeAsset === transaction.asset && price ? fee * price : null;
}

function holdingDaysBetween(acquiredAt, disposedAt) {
  return Math.floor((Date.parse(disposedAt) - Date.parse(acquiredAt)) / 86400000);
}

/** Altbestand: Anschaffung vor dem Stichtag der Vorlage (Kalenderdatum in deren Zeitzone). */
function isGrandfathered(acquiredAt, profile) {
  if (!profile.exemptIfAcquiredBefore || !acquiredAt) return false;
  const acquired = calendarDate(acquiredAt, profile.timeZone);
  return acquired !== null && acquired < profile.exemptIfAcquiredBefore;
}

function calculateTaxReport(transactions, year, options = {}) {
  const ledger = runCostBasis(transactions, options);
  const { profileFor } = ledger;
  const reportYear = Number(year);
  const profile = profileFor(reportYear);
  const isInYear = (timestamp) => taxYearOf(timestamp, profileFor.timeZone) === reportYear;
  const sales = [];
  const income = [];

  for (const disposal of ledger.disposals) {
    const transaction = disposal.transaction;
    if (!isInYear(transaction.timestamp)) continue;
    const proceedsPerAsset = disposal.proceedsEur !== null ? disposal.proceedsEur / disposal.amount : null;
    const totalFeeEur = saleFeeEur(transaction);
    // Gebühren werden anteilig auf die verbrauchten Posten verteilt, damit sie
    // bei mehreren Segmenten nicht mehrfach abgezogen werden.
    const feeShare = (amount) => totalFeeEur === null ? null : totalFeeEur * amount / disposal.amount;
    for (const segment of disposal.segments) {
      const proceedsEur = proceedsPerAsset !== null ? segment.amount * proceedsPerAsset : null;
      const costEur = knownCost(segment.costPerAsset) !== null ? segment.amount * segment.costPerAsset : null;
      const feeEur = feeShare(segment.amount);
      const rule = holdingPeriodRule(segment.acquiredAt, profile);
      sales.push({
        asset: disposal.asset,
        transactionId: transaction.id || null,
        acquisitionTransactionId: segment.acquisitionTransactionId,
        acquisitionOrigin: segment.origin,
        amount: segment.amount,
        soldAt: transaction.timestamp,
        acquiredAt: segment.acquiredAt,
        proceedsEur,
        costEur,
        feeEur,
        holdingDays: holdingDaysBetween(segment.acquiredAt, transaction.timestamp),
        holdingPeriodMet: rule ? rule.isMetAt(transaction.timestamp) : false,
        grandfathered: isGrandfathered(segment.acquiredAt, profile),
        disposalType: transaction.purpose === "DeFi Swap" ? "swap" : "sale",
        profitEur: proceedsEur !== null && costEur !== null && feeEur !== null ? proceedsEur - costEur - feeEur : null,
        complete: proceedsEur !== null && costEur !== null && feeEur !== null,
      });
    }
    if (disposal.outstanding > 0) {
      const proceedsEur = proceedsPerAsset !== null ? disposal.outstanding * proceedsPerAsset : null;
      sales.push({
        asset: disposal.asset, transactionId: transaction.id || null, acquisitionTransactionId: null, acquisitionOrigin: null,
        amount: disposal.outstanding, soldAt: transaction.timestamp, acquiredAt: null, proceedsEur, costEur: null,
        feeEur: feeShare(disposal.outstanding), profitEur: null, holdingPeriodMet: null, grandfathered: false,
        disposalType: transaction.purpose === "DeFi Swap" ? "swap" : "sale", complete: false,
      });
    }
  }

  const feeConsumptions = ledger.consumptions
    .filter((entry) => isInYear(entry.transaction.timestamp))
    .map((entry) => ({
      asset: entry.asset,
      transactionId: entry.transaction.sourceTransactionId ?? entry.transaction.id ?? null,
      type: entry.transaction.purpose,
      amount: entry.amount,
      consumedAt: entry.transaction.timestamp,
      costEur: entry.outstanding === 0 && entry.segments.every((segment) => knownCost(segment.costPerAsset) !== null)
        ? entry.segments.reduce((sum, segment) => sum + segment.amount * segment.costPerAsset, 0) : null,
      uncoveredAmount: entry.outstanding,
    }));

  const neutralSwaps = ledger.neutralSwaps
    .filter((entry) => isInYear(entry.transaction.timestamp))
    .map((entry) => ({
      swappedAt: entry.transaction.timestamp,
      outgoingAsset: entry.outgoing?.asset ?? null,
      outgoingAmount: entry.outgoing ? Number(entry.outgoing.amount) : null,
      outgoingTransactionId: entry.outgoing?.id ?? null,
      incomingAsset: entry.incoming?.asset ?? null,
      incomingAmount: entry.incoming ? Number(entry.incoming.amount) : null,
      incomingTransactionId: entry.incoming?.id ?? null,
      complete: entry.linked && entry.outstanding === 0 && entry.segments.every((segment) => knownCost(segment.costPerAsset) !== null),
    }));

  const chronological = [...transactions]
    .filter((transaction) => transaction.timestamp && !transaction.syntheticFee)
    .sort((left, right) => String(left.timestamp).localeCompare(String(right.timestamp)) || (Number(left.id) || 0) - (Number(right.id) || 0));
  for (const transaction of chronological) {
    const amount = Number(transaction.amount || 0);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    if (transaction.direction === "in" && profile.incomePurposes.includes(transaction.purpose) && isInYear(transaction.timestamp)) {
      const historicPrice = positiveNumber(transaction.price_transaction_eur);
      income.push({
        asset: transaction.asset,
        transactionId: transaction.id || null,
        type: transaction.purpose,
        amount,
        receivedAt: transaction.timestamp,
        valueEur: historicPrice ? amount * historicPrice : null,
        complete: Boolean(historicPrice),
        ...incomeSource(transaction),
      });
    }
  }

  const completeSales = sales.filter((sale) => sale.complete);
  const completeIncome = income.filter((entry) => entry.complete);
  const realizedProfitEur = completeSales.reduce((sum, sale) => sum + sale.profitEur, 0);
  const incomeEur = completeIncome.reduce((sum, entry) => sum + entry.valueEur, 0);
  const completeWalletIncome = completeIncome.filter((entry) => entry.sourceKind === "wallet");
  const completeExchangeIncome = completeIncome.filter((entry) => entry.sourceKind === "exchange");
  const assessment = assessTax(profile, sales, incomeEur);
  const now = Date.now();
  // Planung und offene Haltefristen beziehen sich immer auf einen Verkauf heute.
  const planningYear = taxYearOf(new Date(now).toISOString(), profileFor.timeZone);
  const planningProfile = profileFor(planningYear);
  const openLots = [...ledger.lotsByAsset.entries()].flatMap(([asset, lots]) => lotsForDisposal(lots, planningProfile.costBasisMethod)
    .filter((lot) => lot.amount > 0)
    .map((lot) => {
      const rule = holdingPeriodRule(lot.acquiredAt, planningProfile);
      return {
        asset,
        amount: lot.amount,
        costPerAsset: lot.costPerAsset,
        acquiredAt: lot.acquiredAt,
        transactionId: lot.transactionId,
        origin: lot.origin,
        holdingDays: Math.max(0, Math.floor((now - Date.parse(lot.acquiredAt)) / 86400000)),
        holdingPeriodMet: rule ? rule.isMetAt(now) : false,
        grandfathered: isGrandfathered(lot.acquiredAt, planningProfile),
        eligibleAt: rule ? new Date(rule.eligibleAtMs).toISOString() : null,
      };
    }));
  return {
    year: reportYear,
    profile,
    planningYear,
    planningProfile,
    sales,
    income,
    feeConsumptions,
    neutralSwaps,
    openLots,
    availableAssets: [...new Set(transactions.map((entry) => entry.asset).filter(Boolean))].sort(),
    undatedIncome: transactions.filter((entry) => !entry.timestamp && entry.direction === "in"
      && profile.incomePurposes.includes(entry.purpose) && positiveNumber(entry.amount))
      .map((entry) => ({ asset: entry.asset, transactionId: entry.id || null, type: entry.purpose,
        amount: Number(entry.amount), receivedAt: null, valueEur: null, complete: false, ...incomeSource(entry) })),
    summary: {
      saleSegments: sales.length,
      incompleteSaleSegments: sales.length - completeSales.length,
      proceedsEur: completeSales.reduce((sum, sale) => sum + sale.proceedsEur, 0),
      costEur: completeSales.reduce((sum, sale) => sum + sale.costEur, 0),
      realizedProfitEur,
      feeEur: completeSales.reduce((sum, sale) => sum + sale.feeEur, 0),
      incomeEntries: income.length,
      incompleteIncomeEntries: income.length - completeIncome.length,
      incomeEur,
      walletIncomeEntries: income.filter((entry) => entry.sourceKind === "wallet").length,
      exchangeIncomeEntries: income.filter((entry) => entry.sourceKind === "exchange").length,
      walletIncomeEur: completeWalletIncome.reduce((sum, entry) => sum + entry.valueEur, 0),
      exchangeIncomeEur: completeExchangeIncome.reduce((sum, entry) => sum + entry.valueEur, 0),
      personalTaxRatePercent: profile.incomeTaxRatePercent,
      periodCovered: profile.periodCovered !== false,
      ratesConfigured: hasTaxRates(profile),
      neutralSwapEntries: neutralSwaps.length,
      incompleteNeutralSwapEntries: neutralSwaps.filter((entry) => !entry.complete).length,
      ...assessment,
    },
  };
}

module.exports = { calculateTaxReport };
