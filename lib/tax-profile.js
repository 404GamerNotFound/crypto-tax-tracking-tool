const DEFAULT_INCOME_PURPOSES = Object.freeze([
  "Staking Rewards",
  "Mining Reward",
  "Airdrop",
  "Lending-Ertrag",
  "DeFi-Ertrag",
]);
const COST_BASIS_METHODS = Object.freeze(["FIFO", "LIFO", "HIFO", "AVERAGE"]);
const HOLDING_PERIOD_UNITS = Object.freeze(["days", "months", "years"]);
const EXEMPTION_MODES = Object.freeze(["cliff", "allowance"]);
const EXEMPTION_BASES = Object.freeze(["gain", "proceeds"]);
const MAX_TAX_BRACKETS = 12;
const DAYS_PER_UNIT = Object.freeze({ days: 1, months: 30, years: 365 });

// Neutrale Vorgaben für Felder, die ältere Profile noch nicht kennen. Sie
// bilden exakt das frühere Verhalten ab, damit gespeicherte Profile ihre
// bisherigen Ergebnisse behalten.
const NEUTRAL_RULES = Object.freeze({
  timeZone: "Europe/Berlin",
  swapTaxable: true,
  longTermTaxRatePercent: 0,
  exemptIfAcquiredBefore: null,
  exemptionMode: "cliff",
  exemptionBasis: "gain",
  exemptionInclusive: true,
  lossDeductionPercent: 100,
  zeroCostPurposes: Object.freeze([]),
  incomeExemptionEnabled: false,
  incomeExemptionEur: 0,
  incomeExemptionMode: "cliff",
  incomeExemptionInclusive: true,
  disposalTaxBrackets: Object.freeze([]),
  incomeTaxBrackets: Object.freeze([]),
  jointTaxScale: false,
  surchargePercent: 0,
});

const GERMANY_PROFILE = Object.freeze({
  ...NEUTRAL_RULES,
  id: "DE-2025",
  countryCode: "DE",
  label: "Deutschland – Standardvorlage",
  currency: "EUR",
  disposalTaxEnabled: true,
  holdingPeriodEnabled: true,
  holdingPeriodDays: 365,
  exemptionThresholdEnabled: true,
  exemptionThresholdEur: 1000,
  lossOffsetEnabled: true,
  incomeTaxEnabled: true,
  incomePurposes: DEFAULT_INCOME_PURPOSES,
  disposalTaxRatePercent: 0,
  incomeTaxRatePercent: 0,
  costBasisMethod: "FIFO",
  ruleNote: "Vorlage für private Vorgänge. Die konkrete steuerliche Einordnung und anwendbare Ausnahmen müssen geprüft werden.",
});

function boundedNumber(value, fallback, minimum, maximum) {
  if (value === null || value === undefined || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) && number >= minimum && number <= maximum ? number : fallback;
}

function boolean(value, fallback) {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return fallback;
}

function cleanText(value, fallback, maximum = 160) {
  const text = String(value || "").trim().replace(/\s+/g, " ");
  return text ? text.slice(0, maximum) : fallback;
}

function normalizePurposes(value, fallback) {
  if (value === null || value === undefined || value === "") return [...fallback];
  const values = Array.isArray(value) ? value : String(value).split(",");
  return [...new Set(values.map((entry) => cleanText(entry, "", 80)).filter(Boolean))].slice(0, 40);
}

function oneOf(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

function isIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Steuerstufen: aufsteigend nach `upToEur`; genau die letzte Stufe hat keine
 * Obergrenze (`null`). Ungültige Listen werden verworfen, dann gilt der
 * einheitliche Satz.
 */
function normalizeBrackets(value, fallback = []) {
  if (value === null || value === undefined) return fallback.map((entry) => ({ ...entry }));
  if (!Array.isArray(value) || value.length > MAX_TAX_BRACKETS) return [];
  let previous = 0;
  const brackets = [];
  for (const [index, entry] of value.entries()) {
    const last = index === value.length - 1;
    const rate = boundedNumber(entry?.ratePercent, null, 0, 100);
    const upToEur = entry?.upToEur === null || entry?.upToEur === undefined || entry?.upToEur === "" ? null : Number(entry.upToEur);
    if (rate === null || last !== (upToEur === null) || (upToEur !== null && !(upToEur > previous && upToEur <= 1e12))) return [];
    if (upToEur !== null) previous = upToEur;
    brackets.push({ upToEur, ratePercent: rate });
  }
  return brackets;
}

/** Haltefrist als Wert + Einheit. Alte Profile kennen nur Tage; ganze Jahre bleiben Kalenderjahre. */
function normalizeHoldingPeriod(input, defaults) {
  const source = input.holdingPeriodValue !== undefined || input.holdingPeriodUnit !== undefined ? input
    : input.holdingPeriodDays !== undefined ? { holdingPeriodDays: input.holdingPeriodDays } : defaults;
  if (source.holdingPeriodValue !== undefined && HOLDING_PERIOD_UNITS.includes(source.holdingPeriodUnit)) {
    const value = Math.round(boundedNumber(source.holdingPeriodValue, defaults.holdingPeriodValue ?? 0, 0, 36500));
    return { holdingPeriodValue: value, holdingPeriodUnit: source.holdingPeriodUnit, holdingPeriodDays: value * DAYS_PER_UNIT[source.holdingPeriodUnit] };
  }
  const days = Math.round(boundedNumber(source.holdingPeriodDays, defaults.holdingPeriodDays ?? 365, 0, 36500));
  return days > 0 && days % 365 === 0
    ? { holdingPeriodValue: days / 365, holdingPeriodUnit: "years", holdingPeriodDays: days }
    : { holdingPeriodValue: days, holdingPeriodUnit: "days", holdingPeriodDays: days };
}

function normalizeTaxProfile(input = {}, defaults = GERMANY_PROFILE) {
  const base = { ...NEUTRAL_RULES, ...defaults };
  const costBasisMethod = String(input.costBasisMethod || base.costBasisMethod || "FIFO").trim().toUpperCase();
  const acquiredBefore = input.exemptIfAcquiredBefore === undefined ? base.exemptIfAcquiredBefore : input.exemptIfAcquiredBefore;
  return {
    id: cleanText(input.id, base.id, 40),
    countryCode: cleanText(input.countryCode, base.countryCode, 8).toUpperCase(),
    label: cleanText(input.label, base.label),
    currency: "EUR",
    timeZone: cleanText(input.timeZone, base.timeZone, 60),
    disposalTaxEnabled: boolean(input.disposalTaxEnabled, base.disposalTaxEnabled),
    disposalTaxRatePercent: boundedNumber(input.disposalTaxRatePercent, base.disposalTaxRatePercent, 0, 100),
    disposalTaxBrackets: normalizeBrackets(input.disposalTaxBrackets, base.disposalTaxBrackets),
    swapTaxable: boolean(input.swapTaxable, base.swapTaxable),
    holdingPeriodEnabled: boolean(input.holdingPeriodEnabled, base.holdingPeriodEnabled),
    ...normalizeHoldingPeriod(input, base),
    longTermTaxRatePercent: boundedNumber(input.longTermTaxRatePercent, base.longTermTaxRatePercent, 0, 100),
    exemptIfAcquiredBefore: isIsoDate(acquiredBefore) ? acquiredBefore : null,
    exemptionThresholdEnabled: boolean(input.exemptionThresholdEnabled, base.exemptionThresholdEnabled),
    exemptionThresholdEur: boundedNumber(input.exemptionThresholdEur, base.exemptionThresholdEur, 0, 1000000000),
    exemptionMode: oneOf(input.exemptionMode, EXEMPTION_MODES, base.exemptionMode),
    exemptionBasis: oneOf(input.exemptionBasis, EXEMPTION_BASES, base.exemptionBasis),
    exemptionInclusive: boolean(input.exemptionInclusive, base.exemptionInclusive),
    lossOffsetEnabled: boolean(input.lossOffsetEnabled, base.lossOffsetEnabled),
    lossDeductionPercent: boundedNumber(input.lossDeductionPercent, base.lossDeductionPercent, 0, 100),
    incomeTaxEnabled: boolean(input.incomeTaxEnabled, base.incomeTaxEnabled),
    incomeTaxRatePercent: boundedNumber(input.incomeTaxRatePercent, base.incomeTaxRatePercent, 0, 100),
    incomeTaxBrackets: normalizeBrackets(input.incomeTaxBrackets, base.incomeTaxBrackets),
    incomePurposes: normalizePurposes(input.incomePurposes, base.incomePurposes),
    zeroCostPurposes: normalizePurposes(input.zeroCostPurposes, base.zeroCostPurposes),
    incomeExemptionEnabled: boolean(input.incomeExemptionEnabled, base.incomeExemptionEnabled),
    incomeExemptionEur: boundedNumber(input.incomeExemptionEur, base.incomeExemptionEur, 0, 1000000000),
    incomeExemptionMode: oneOf(input.incomeExemptionMode, EXEMPTION_MODES, base.incomeExemptionMode),
    incomeExemptionInclusive: boolean(input.incomeExemptionInclusive, base.incomeExemptionInclusive),
    jointTaxScale: boolean(input.jointTaxScale, base.jointTaxScale),
    surchargePercent: boundedNumber(input.surchargePercent, base.surchargePercent, 0, 100),
    costBasisMethod: COST_BASIS_METHODS.includes(costBasisMethod) ? costBasisMethod : base.costBasisMethod,
    ruleNote: cleanText(input.ruleNote, base.ruleNote, 1000),
  };
}

function germanyProfile(personalTaxRatePercent = 0) {
  const rate = boundedNumber(personalTaxRatePercent, 0, 0, 100);
  return normalizeTaxProfile({
    ...GERMANY_PROFILE,
    disposalTaxRatePercent: rate,
    incomeTaxRatePercent: rate,
  });
}

module.exports = {
  COST_BASIS_METHODS,
  DEFAULT_INCOME_PURPOSES,
  EXEMPTION_BASES,
  EXEMPTION_MODES,
  GERMANY_PROFILE,
  HOLDING_PERIOD_UNITS,
  MAX_TAX_BRACKETS,
  NEUTRAL_RULES,
  germanyProfile,
  isIsoDate,
  normalizeBrackets,
  normalizeTaxProfile,
};
