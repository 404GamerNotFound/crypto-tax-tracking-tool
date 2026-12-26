const { CATALOG, CATALOG_REVIEWED_AT } = require("./tax-template-catalog");
const {
  COST_BASIS_METHODS, DEFAULT_INCOME_PURPOSES, EXEMPTION_BASES, EXEMPTION_MODES, HOLDING_PERIOD_UNITS, MAX_TAX_BRACKETS,
  germanyProfile, isIsoDate, normalizeBrackets, normalizeTaxProfile,
} = require("./tax-profile");
const { DEFAULT_TIME_ZONE } = require("./holding-period");

// Eine Steuervorlage gehört zu einem Land und besteht aus Zeiträumen
// (Steuerjahr von–bis, Ende `null` = bis jetzt) mit jeweils eigenem Regelsatz.
const FIRST_TAX_YEAR = 2009;
const LAST_TAX_YEAR = 2100;
const MAX_PERIODS = 30;
const DEFAULT_TEMPLATE_ID = "DE";
const IDENTITY_FIELDS = ["id", "countryCode", "label", "currency", "timeZone"];

function rulesOf(profile) {
  return Object.fromEntries(Object.entries(profile).filter(([key]) => !IDENTITY_FIELDS.includes(key)));
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.freeze(value); Object.values(value).forEach(deepFreeze); }
  return value;
}

const BUILT_IN_TEMPLATES = deepFreeze(CATALOG.map((entry) => ({
  id: entry.countryCode,
  countryCode: entry.countryCode,
  label: entry.label,
  timeZone: entry.timeZone,
  currency: entry.currency,
  verified: entry.verified,
  reviewedAt: CATALOG_REVIEWED_AT,
  sources: entry.sources,
  periods: entry.periods.map((period) => ({ ...period, rules: rulesOf(normalizeTaxProfile(period.rules)) })),
})));

function builtInTemplate(id) {
  return BUILT_IN_TEMPLATES.find((template) => template.id === id) || null;
}

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function text(value, maximum) {
  return String(value ?? "").trim().replace(/\s+/g, " ").slice(0, maximum);
}

const NUMBER_RULES = {
  disposalTaxRatePercent: 100, incomeTaxRatePercent: 100, longTermTaxRatePercent: 100, surchargePercent: 100, lossDeductionPercent: 100,
  exemptionThresholdEur: 1e9, incomeExemptionEur: 1e9, holdingPeriodValue: 36500,
};
const ENUM_RULES = {
  costBasisMethod: COST_BASIS_METHODS, exemptionMode: EXEMPTION_MODES, incomeExemptionMode: EXEMPTION_MODES,
  exemptionBasis: EXEMPTION_BASES, holdingPeriodUnit: HOLDING_PERIOD_UNITS,
};

/** Lehnt ungültige Eingaben ab, statt sie still durch Standardwerte zu ersetzen. */
function validateRules(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid("Jeder Zeitraum braucht einen Regelsatz.");
  for (const [key, maximum] of Object.entries(NUMBER_RULES)) {
    if (input[key] === undefined) continue;
    const number = input[key] === "" || input[key] === null || typeof input[key] === "boolean" ? NaN : Number(input[key]);
    if (!Number.isFinite(number) || number < 0 || number > maximum) throw invalid("Bitte Steuersätze zwischen 0 und 100 Prozent sowie gültige, nicht negative Grenzwerte angeben.");
  }
  for (const [key, allowed] of Object.entries(ENUM_RULES)) {
    if (input[key] !== undefined && !allowed.includes(input[key])) throw invalid("Die Vorlage enthält eine unbekannte Auswahl.");
  }
  if (input.exemptIfAcquiredBefore && !isIsoDate(input.exemptIfAcquiredBefore)) throw invalid("Bitte für den Altbestand ein gültiges Datum angeben.");
  for (const key of ["disposalTaxBrackets", "incomeTaxBrackets"]) {
    if (input[key] === undefined) continue;
    if (!Array.isArray(input[key]) || input[key].length > MAX_TAX_BRACKETS || normalizeBrackets(input[key]).length !== input[key].length) {
      throw invalid("Steuerstufen müssen aufsteigend sein; nur die letzte Stufe bleibt ohne Obergrenze.");
    }
  }
  const rules = rulesOf(normalizeTaxProfile({ ...input, ruleNote: undefined }));
  return { ...rules, ruleNote: text(input.ruleNote, 1000) };
}

function taxYear(value, message) {
  const year = value === "" || value === null || value === undefined ? NaN : Number(value);
  if (!Number.isInteger(year) || year < FIRST_TAX_YEAR || year > LAST_TAX_YEAR) throw invalid(message);
  return year;
}

function normalizePeriods(input) {
  if (!Array.isArray(input) || !input.length) throw invalid("Die Vorlage braucht mindestens einen Zeitraum.");
  if (input.length > MAX_PERIODS) throw invalid("Eine Vorlage darf höchstens 30 Zeiträume enthalten.");
  const periods = input.map((period) => {
    const validFrom = taxYear(period?.validFrom, "Bitte für jeden Zeitraum ein Steuerjahr zwischen 2009 und 2100 angeben.");
    const validTo = period.validTo === null || period.validTo === undefined || period.validTo === ""
      ? null : taxYear(period.validTo, "Bitte für jeden Zeitraum ein Steuerjahr zwischen 2009 und 2100 angeben.");
    if (validTo !== null && validTo < validFrom) throw invalid("Das Ende eines Zeitraums darf nicht vor seinem Beginn liegen.");
    return { validFrom, validTo, rules: validateRules(period.rules) };
  }).sort((left, right) => left.validFrom - right.validFrom);
  for (let index = 1; index < periods.length; index += 1) {
    const previous = periods[index - 1];
    if (previous.validTo === null || previous.validTo >= periods[index].validFrom) {
      throw invalid(`Die Zeiträume überschneiden sich im Steuerjahr ${periods[index].validFrom}. Jedes Steuerjahr darf nur einmal vorkommen.`);
    }
  }
  return periods;
}

function normalizeTemplate(input, id) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid("Bitte eine gültige Steuervorlage senden.");
  const label = text(input.label, 120);
  if (!label) throw invalid("Bitte einen Namen für die Steuervorlage angeben.");
  const countryCode = text(input.countryCode, 8).toUpperCase();
  if (!/^[A-Z0-9-]{2,8}$/.test(countryCode)) throw invalid("Bitte einen Ländercode mit zwei bis acht Zeichen angeben, z. B. DE.");
  const timeZone = text(input.timeZone, 60) || DEFAULT_TIME_ZONE;
  try { new Intl.DateTimeFormat("en", { timeZone }); } catch (_) { throw invalid("Die Zeitzone ist unbekannt, z. B. Europe/Berlin verwenden."); }
  return { id, countryCode, label, timeZone, periods: normalizePeriods(input.periods) };
}

function profileOf(template, period, covered) {
  return {
    ...period.rules,
    id: template.id,
    countryCode: template.countryCode,
    label: template.label,
    currency: "EUR",
    timeZone: template.timeZone || DEFAULT_TIME_ZONE,
    validFrom: covered ? period.validFrom : null,
    validTo: covered ? period.validTo : null,
    periodCovered: covered,
  };
}

/**
 * Regelsatz für ein Steuerjahr. Fehlt ein Zeitraum, wird nichts geschätzt:
 * Die Steuerberechnung ist dann abgeschaltet; nur die Fortschreibung der
 * Kaufposten nutzt den zeitlich nächsten Regelsatz.
 */
function resolveTemplateProfile(template, year) {
  const covering = template.periods.find((period) => period.validFrom <= year && (period.validTo === null || year <= period.validTo));
  if (covering) return profileOf(template, covering, true);
  const nearest = [...template.periods].reverse().find((period) => period.validTo !== null && period.validTo < year) || template.periods[0];
  return { ...profileOf(template, nearest, false), disposalTaxEnabled: false, incomeTaxEnabled: false, ruleNote: "" };
}

/**
 * Liefert `(year) => Profil`. `taxTemplate` hat Vorrang; ein einzelnes
 * `taxProfile`/`profile` gilt unverändert für alle Jahre.
 */
function profileResolver(options = {}) {
  if (options.taxTemplate) {
    const template = options.taxTemplate;
    const cache = new Map();
    const resolve = (year) => {
      if (!cache.has(year)) cache.set(year, resolveTemplateProfile(template, year));
      return cache.get(year);
    };
    resolve.timeZone = template.timeZone || DEFAULT_TIME_ZONE;
    return resolve;
  }
  const profile = normalizeTaxProfile(options.profile || options.taxProfile || germanyProfile(options.personalTaxRatePercent || 0));
  const resolve = () => profile;
  resolve.timeZone = profile.timeZone;
  return resolve;
}

/** Übernimmt ein altes Einzelprofil ohne Änderung seiner Ergebnisse als eigene Vorlage. */
function templateFromLegacyProfile(profile, id) {
  const normalized = normalizeTaxProfile(profile);
  return {
    id, countryCode: normalized.countryCode, label: normalized.label, timeZone: normalized.timeZone,
    periods: [{ validFrom: FIRST_TAX_YEAR, validTo: null, rules: rulesOf(normalized) }],
  };
}

const TEMPLATE_OPTIONS = deepFreeze({
  costBasisMethods: [...COST_BASIS_METHODS], holdingPeriodUnits: [...HOLDING_PERIOD_UNITS], exemptionModes: [...EXEMPTION_MODES],
  exemptionBases: [...EXEMPTION_BASES], incomePurposes: [...DEFAULT_INCOME_PURPOSES], maxPeriods: MAX_PERIODS, maxBrackets: MAX_TAX_BRACKETS,
  firstTaxYear: FIRST_TAX_YEAR, lastTaxYear: LAST_TAX_YEAR,
});

module.exports = {
  BUILT_IN_TEMPLATES, DEFAULT_TEMPLATE_ID, TEMPLATE_OPTIONS,
  builtInTemplate, normalizeTemplate, profileResolver, resolveTemplateProfile, rulesOf, templateFromLegacyProfile,
};
