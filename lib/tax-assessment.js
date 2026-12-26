// Steuerschätzung eines Jahres aus vollständigen Verkaufssegmenten und
// Erträgen. Reine Rechenlogik ohne Datenbank, damit Report und
// Verkaufssimulation garantiert dieselben Regeln verwenden.

function taxFor(amount, ratePercent, brackets) {
  if (!(amount > 0)) return 0;
  if (!brackets?.length) return amount * (ratePercent / 100);
  let tax = 0;
  let lower = 0;
  for (const bracket of brackets) {
    const upper = bracket.upToEur ?? Infinity;
    if (amount > lower) tax += (Math.min(amount, upper) - lower) * (bracket.ratePercent / 100);
    lower = upper;
  }
  return tax;
}

/** Freigrenze („cliff“): alles oder nichts. Freibetrag („allowance“): nur der übersteigende Teil. */
function applyExemption(amount, { enabled, mode, limit, inclusive, basisAmount = amount }) {
  if (!enabled) return { taxable: amount, applied: false };
  if (mode === "allowance") return { taxable: Math.max(0, amount - limit), applied: amount > 0 };
  const exempt = inclusive ? basisAmount <= limit : basisAmount < limit;
  return { taxable: exempt ? 0 : amount, applied: exempt };
}

function netGain(sales, profile) {
  let gains = 0;
  let losses = 0;
  for (const sale of sales) {
    if (sale.profitEur > 0) gains += sale.profitEur;
    else losses += sale.profitEur;
  }
  return gains + (profile.lossOffsetEnabled ? losses * (profile.lossDeductionPercent / 100) : 0);
}

function assessTax(profile, sales, incomeEur) {
  const completeSales = sales.filter((sale) => sale.complete);
  const shortTerm = completeSales.filter((sale) => !sale.holdingPeriodMet && !sale.grandfathered);
  const longTerm = completeSales.filter((sale) => sale.holdingPeriodMet && !sale.grandfathered);

  const beforeThreshold = profile.disposalTaxEnabled ? netGain(shortTerm, profile) : 0;
  // Erlösgrenzen zählen jeden bekannten Erlös, auch von Verkäufen, deren
  // Anschaffungskosten noch fehlen. Sonst wirkte die Grenze zu großzügig.
  const proceeds = sales.filter((sale) => !sale.holdingPeriodMet && !sale.grandfathered)
    .reduce((sum, sale) => sum + (sale.proceedsEur || 0), 0);
  const gain = Math.max(0, beforeThreshold);
  const exemption = applyExemption(gain, {
    enabled: profile.disposalTaxEnabled && profile.exemptionThresholdEnabled,
    mode: profile.exemptionMode, limit: profile.exemptionThresholdEur, inclusive: profile.exemptionInclusive,
    basisAmount: profile.exemptionBasis === "proceeds" ? proceeds : gain,
  });
  const longTermGain = profile.disposalTaxEnabled && profile.longTermTaxRatePercent > 0 ? Math.max(0, netGain(longTerm, profile)) : 0;

  const income = applyExemption(profile.incomeTaxEnabled ? incomeEur : 0, {
    enabled: profile.incomeTaxEnabled && profile.incomeExemptionEnabled,
    mode: profile.incomeExemptionMode, limit: profile.incomeExemptionEur, inclusive: profile.incomeExemptionInclusive,
  });

  const surcharge = 1 + profile.surchargePercent / 100;
  const shortTermTax = taxFor(exemption.taxable, profile.disposalTaxRatePercent, profile.disposalTaxBrackets);
  // Gemeinsame Staffel: Erträge belegen die Stufen oberhalb der Verkaufsgewinne.
  const incomeTax = profile.jointTaxScale
    ? taxFor(exemption.taxable + income.taxable, profile.disposalTaxRatePercent, profile.disposalTaxBrackets) - shortTermTax
    : taxFor(income.taxable, profile.incomeTaxRatePercent, profile.incomeTaxBrackets);
  const estimatedDisposalTaxEur = (shortTermTax + longTermGain * (profile.longTermTaxRatePercent / 100)) * surcharge;
  const estimatedIncomeTaxEur = incomeTax * surcharge;
  return {
    taxableSaleSegments: shortTerm.length,
    holdingPeriodExemptSaleSegments: completeSales.filter((sale) => sale.holdingPeriodMet).length,
    grandfatheredSaleSegments: completeSales.filter((sale) => sale.grandfathered).length,
    taxableSaleProfitBeforeThresholdEur: beforeThreshold,
    exemptionProceedsEur: proceeds,
    exemptionApplied: exemption.applied,
    taxableLongTermProfitEur: longTermGain,
    taxableSaleProfitEur: exemption.taxable + longTermGain,
    incomeExemptionApplied: income.applied,
    taxableIncomeEur: income.taxable,
    estimatedDisposalTaxEur,
    estimatedIncomeTaxEur,
    taxableEstimateBaseEur: exemption.taxable + longTermGain + income.taxable,
    estimatedTaxEur: estimatedDisposalTaxEur + estimatedIncomeTaxEur,
  };
}

/** Ohne hinterlegte Sätze ist eine Steuerreserve von 0 € keine Aussage. */
function hasTaxRates(profile) {
  const positive = (rate, brackets) => brackets?.length ? brackets.some((entry) => entry.ratePercent > 0) : rate > 0;
  return (profile.disposalTaxEnabled && (positive(profile.disposalTaxRatePercent, profile.disposalTaxBrackets) || profile.longTermTaxRatePercent > 0))
    || (profile.incomeTaxEnabled && positive(profile.incomeTaxRatePercent, profile.incomeTaxBrackets));
}

module.exports = { applyExemption, assessTax, hasTaxRates, taxFor };
