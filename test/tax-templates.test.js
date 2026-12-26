const test = require("node:test");
const assert = require("node:assert/strict");
const { BUILT_IN_TEMPLATES, builtInTemplate, normalizeTemplate, profileResolver, resolveTemplateProfile, templateFromLegacyProfile } = require("../lib/tax-templates");
const { calculateTaxReport } = require("../lib/tax-report");
const { assessTax, taxFor } = require("../lib/tax-assessment");
const { normalizeTaxProfile, GERMANY_PROFILE } = require("../lib/tax-profile");
const { simulateSale } = require("../lib/tax-optimizer");

let nextId = 1;
const tx = (timestamp, asset, direction, amount, price, purpose, extra = {}) => ({
  id: nextId++, wallet_id: 1, wallet_label: "Test", chain: "ethereum", hash: `h${nextId}`, timestamp, asset, direction, amount,
  price_transaction_eur: price, purpose, purpose_origin: "manual", ...extra,
});
const edit = (id, change) => {
  const template = structuredClone(builtInTemplate(id));
  change(template);
  return normalizeTemplate(template, id);
};
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} ≠ ${expected}`);

test("ships valid EU templates with sources and non-overlapping periods", () => {
  assert.ok(BUILT_IN_TEMPLATES.length >= 20);
  assert.equal(new Set(BUILT_IN_TEMPLATES.map((entry) => entry.id)).size, BUILT_IN_TEMPLATES.length);
  for (const template of BUILT_IN_TEMPLATES) {
    const normalized = normalizeTemplate(structuredClone(template), template.id);
    assert.deepEqual(normalized.periods, structuredClone(template.periods), template.id);
    assert.ok(template.sources.length && template.sources.every((url) => url.startsWith("https://")), template.id);
    assert.ok(template.periods.every((period) => period.rules.ruleNote), template.id);
  }
});

test("selects the period by tax year and never estimates a year without a period", () => {
  const germany = builtInTemplate("DE");
  assert.equal(resolveTemplateProfile(germany, 2023).exemptionThresholdEur, 600);
  assert.equal(resolveTemplateProfile(germany, 2024).exemptionThresholdEur, 1000);
  assert.equal(resolveTemplateProfile(germany, 2060).periodCovered, true);
  const greece = resolveTemplateProfile(builtInTemplate("GR"), 2026);
  assert.equal(greece.periodCovered, false);
  assert.equal(greece.disposalTaxEnabled, false);
  assert.equal(greece.incomeTaxEnabled, false);
  assert.equal(resolveTemplateProfile(builtInTemplate("LV"), 2027).periodCovered, false);
});

test("rejects invalid templates with a readable message", () => {
  const cases = [
    [(t) => { t.periods[0].validTo = 2024; }, /überschneiden sich im Steuerjahr 2024/],
    [(t) => { t.periods[0].validTo = null; }, /überschneiden/],
    [(t) => { t.periods[0].validFrom = 2024; }, /nicht vor seinem Beginn/],
    [(t) => { t.periods[0].validFrom = 1990; }, /zwischen 2009 und 2100/],
    [(t) => { t.periods = []; }, /mindestens einen Zeitraum/],
    [(t) => { t.label = " "; }, /Namen/],
    [(t) => { t.timeZone = "Mond/Krater"; }, /Zeitzone/],
    [(t) => { t.periods[0].rules.disposalTaxRatePercent = 101; }, /zwischen 0 und 100/],
    [(t) => { t.periods[0].rules.exemptionThresholdEur = -1; }, /nicht negative/],
    [(t) => { t.periods[0].rules.exemptIfAcquiredBefore = "2021-02-31"; }, /gültiges Datum/],
    [(t) => { t.periods[0].rules.disposalTaxBrackets = [{ upToEur: null, ratePercent: 10 }, { upToEur: 5, ratePercent: 20 }]; }, /Steuerstufen/],
    [(t) => { t.periods[0].rules.costBasisMethod = "MAGIC"; }, /unbekannte Auswahl/],
  ];
  for (const [change, message] of cases) assert.throws(() => edit("DE", change), (error) => error.status === 400 && message.test(error.message));
});

test("applies the threshold of the sale year and the exclusive German limit", () => {
  const template = edit("DE", (t) => t.periods.forEach((period) => { period.rules.disposalTaxRatePercent = 40; }));
  const build = (year, profit) => calculateTaxReport([
    tx(`${year}-02-01T12:00:00Z`, "BTC", "in", 1, 1000, "Kauf"), tx(`${year}-03-01T12:00:00Z`, "BTC", "out", 1, 1000 + profit, "Verkauf"),
  ], year, { taxTemplate: template }).summary;
  close(build(2023, 700).estimatedTaxEur, 280);
  close(build(2024, 700).estimatedTaxEur, 0);
  close(build(2024, 1000).estimatedTaxEur, 400);
  assert.equal(build(2024, 700).exemptionApplied, true);
});

test("assigns transactions to the tax year in the template time zone", () => {
  const transactions = [tx("2023-12-31T22:30:00Z", "BTC", "in", 1, 100, "Staking Rewards")];
  assert.equal(calculateTaxReport(transactions, 2024, { taxTemplate: builtInTemplate("FI") }).income.length, 1);
  assert.equal(calculateTaxReport(transactions, 2023, { taxTemplate: builtInTemplate("PT") }).income.length, 1);
});

test("distinguishes allowance, cliff, proceeds basis and loss share", () => {
  const base = { ...GERMANY_PROFILE, disposalTaxRatePercent: 10, exemptionThresholdEur: 1000 };
  const sale = (profitEur, proceedsEur) => ({ complete: true, holdingPeriodMet: false, profitEur, proceedsEur });
  close(assessTax(normalizeTaxProfile({ ...base, exemptionMode: "allowance" }), [sale(1500, 5000)], 0).taxableSaleProfitEur, 500);
  close(assessTax(normalizeTaxProfile({ ...base, exemptionMode: "cliff" }), [sale(1500, 5000)], 0).taxableSaleProfitEur, 1500);
  const proceeds = normalizeTaxProfile({ ...base, exemptionBasis: "proceeds", exemptionInclusive: true });
  close(assessTax(proceeds, [sale(900, 1000)], 0).taxableSaleProfitEur, 0);
  close(assessTax(proceeds, [sale(900, 1001)], 0).taxableSaleProfitEur, 900);
  close(assessTax(proceeds, [sale(900, 900), { complete: false, holdingPeriodMet: false, proceedsEur: 500, profitEur: null }], 0).taxableSaleProfitEur, 900);
  const loss = normalizeTaxProfile({ ...base, exemptionThresholdEnabled: false, lossDeductionPercent: 70 });
  close(assessTax(loss, [sale(1000, 0), sale(-1000, 0)], 0).taxableSaleProfitEur, 300);
});

test("uses progressive brackets jointly for gains and income", () => {
  close(taxFor(60000, 0, [{ upToEur: 6000, ratePercent: 19 }, { upToEur: 50000, ratePercent: 21 }, { upToEur: null, ratePercent: 23 }]), 1140 + 9240 + 2300);
  const spain = resolveTemplateProfile(builtInTemplate("ES"), 2025);
  const result = assessTax(spain, [{ complete: true, profitEur: 6000, proceedsEur: 9000 }], 1000);
  close(result.estimatedDisposalTaxEur, 1140);
  close(result.estimatedIncomeTaxEur, 210);
});

test("carries cost and acquisition date through a neutral swap", () => {
  const hash = { hash: "swap" };
  const transactions = [
    tx("2024-01-10T10:00:00Z", "ETH", "in", 1, 1000, "Kauf"),
    tx("2024-06-01T10:00:00Z", "ETH", "out", 1, 3000, "DeFi Swap", hash), tx("2024-06-01T10:00:00Z", "SOL", "in", 20, 150, "DeFi Swap", hash),
    tx("2026-06-01T10:00:00Z", "SOL", "out", 20, 200, "Verkauf"),
  ];
  const croatia = builtInTemplate("HR");
  const swapYear = calculateTaxReport(transactions, 2024, { taxTemplate: croatia });
  assert.equal(swapYear.sales.length, 0);
  assert.equal(swapYear.neutralSwaps.length, 1);
  assert.equal(swapYear.neutralSwaps[0].complete, true);
  const sale = calculateTaxReport(transactions, 2026, { taxTemplate: croatia }).sales[0];
  close(sale.profitEur, 3000);
  assert.equal(sale.acquiredAt.slice(0, 10), "2024-01-10");
  assert.equal(sale.holdingPeriodMet, true);
  close(calculateTaxReport(transactions, 2024, { taxTemplate: builtInTemplate("DE") }).sales[0].profitEur, 2000);
});

test("keeps an unpaired neutral swap visible as incomplete", () => {
  const transactions = [
    tx("2024-01-10T10:00:00Z", "ETH", "in", 1, 1000, "Kauf"), tx("2024-06-01T10:00:00Z", "SOL", "in", 20, 150, "DeFi Swap"),
    tx("2024-08-01T10:00:00Z", "SOL", "out", 20, 200, "Verkauf"),
  ];
  const report = calculateTaxReport(transactions, 2024, { taxTemplate: builtInTemplate("HR") });
  assert.equal(report.sales[0].complete, false);
  assert.equal(report.summary.incompleteNeutralSwapEntries, 1);
});

test("exempts Austrian grandfathered holdings and taxes staking at sale with zero cost", () => {
  const report = calculateTaxReport([
    tx("2021-02-28T10:00:00Z", "BTC", "in", 1, 1000, "Kauf"), tx("2024-03-01T10:00:00Z", "ETH", "in", 1, 500, "Staking Rewards"),
    tx("2024-05-01T10:00:00Z", "BTC", "out", 1, 5000, "Verkauf"), tx("2024-05-02T10:00:00Z", "ETH", "out", 1, 800, "Verkauf"),
  ], 2024, { taxTemplate: builtInTemplate("AT") });
  assert.equal(report.sales.find((sale) => sale.asset === "BTC").grandfathered, true);
  close(report.summary.estimatedDisposalTaxEur, 220);
  assert.equal(report.income.length, 0);
});

test("keeps results of a migrated legacy profile unchanged", () => {
  const legacy = { ...GERMANY_PROFILE, label: "Mein Profil", disposalTaxRatePercent: 42, incomeTaxRatePercent: 42 };
  const transactions = [
    tx("2022-01-01T10:00:00Z", "BTC", "in", 1, 1000, "Kauf"), tx("2022-05-01T10:00:00Z", "BTC", "out", 1, 3000, "Verkauf"),
    tx("2022-06-01T10:00:00Z", "ETH", "in", 1, 100, "Mining Reward"),
  ];
  const before = calculateTaxReport(transactions, 2022, { taxProfile: legacy }).summary;
  const after = calculateTaxReport(transactions, 2022, { taxTemplate: templateFromLegacyProfile(legacy, "custom-1") }).summary;
  assert.deepEqual(after, before);
  assert.equal(profileResolver({ taxTemplate: templateFromLegacyProfile(legacy, "custom-1") })(2010).label, "Mein Profil");
});

test("simulates the additional tax including sales already made this year", () => {
  const profile = normalizeTaxProfile({ ...GERMANY_PROFILE, disposalTaxRatePercent: 50 });
  const year = 2026;
  const report = {
    year, planningYear: year, profile, planningProfile: profile, summary: { incomeEur: 0 },
    sales: [{ complete: true, holdingPeriodMet: false, profitEur: 900, proceedsEur: 1000 }],
    openLots: [{ asset: "BTC", amount: 1, costPerAsset: 100, holdingPeriodMet: false, acquiredAt: "2026-01-01T00:00:00Z" }],
  };
  // 900 € allein sind frei; mit weiteren 200 € wird der gesamte Gewinn steuerpflichtig.
  close(simulateSale(report, { asset: "BTC", amount: 1, priceEur: 300 }).estimatedTaxEur, 550);
});
