const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { createTaxTemplateStore } = require("../lib/tax-template-store");
const { GERMANY_PROFILE, normalizeTaxProfile } = require("../lib/tax-profile");

function setup(settings = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE app_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL, updated_at TEXT)");
  for (const [key, value] of Object.entries(settings)) db.prepare("INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?)").run(key, String(value));
  return createTaxTemplateStore(db);
}

test("activates the German template for new or untouched installations", () => {
  const { id: _id, holdingPeriodValue: _v, holdingPeriodUnit: _u, swapTaxable: _s, ...old } = GERMANY_PROFILE;
  for (const settings of [{}, { personalTaxRatePercent: 0, taxProfileJson: JSON.stringify(old) }, { taxProfileJson: "{defekt" }]) {
    const store = setup(settings);
    assert.equal(store.migrateLegacyProfile(), "DE");
    assert.equal(store.migrateLegacyProfile(), null);
    assert.equal(store.active().customized, false);
  }
});

test("migrates a configured profile into an active template for all years", () => {
  const old = { countryCode: "AT", label: "Mein Profil", holdingPeriodDays: 180, exemptionThresholdEur: 440, disposalTaxRatePercent: 33, costBasisMethod: "LIFO" };
  const store = setup({ taxProfileJson: JSON.stringify(old) });
  const id = store.migrateLegacyProfile();
  assert.match(id, /^custom-/);
  const template = store.active();
  assert.equal(template.label, "Mein Profil");
  assert.deepEqual(template.periods.map((period) => [period.validFrom, period.validTo]), [[2009, null]]);
  const { id: _a, countryCode: _b, label: _c, currency: _d, timeZone: _e, ...rules } = normalizeTaxProfile(old, normalizeTaxProfile(GERMANY_PROFILE));
  assert.deepEqual(template.periods[0].rules, rules);
});

test("keeps the result of a personal rate that was never stored as a profile", () => {
  const store = setup({ personalTaxRatePercent: 42 });
  store.migrateLegacyProfile();
  assert.equal(store.active().label, "Eigenes Profil (übernommen)");
  assert.equal(store.active().periods[0].rules.disposalTaxRatePercent, 42);
});

test("customizes and resets a built-in template", () => {
  const store = setup();
  const germany = structuredClone(store.get("DE"));
  germany.periods[1].rules.exemptionThresholdEur = 2000;
  const saved = store.update("DE", germany);
  assert.equal(saved.customized, true);
  assert.ok(saved.sources.length);
  assert.equal(store.get("DE").periods[1].rules.exemptionThresholdEur, 2000);
  assert.equal(store.remove("DE").reset, true);
  assert.equal(store.get("DE").periods[1].rules.exemptionThresholdEur, 1000);
});

test("copies, activates and protects the active custom template", () => {
  const store = setup();
  const copy = store.create({ copyFrom: "FR", label: "Frankreich privat" });
  assert.equal(copy.builtIn, false);
  assert.equal(copy.baseTemplateId, "FR");
  assert.ok(copy.sources.length);
  store.activate(copy.id);
  assert.equal(store.list().activeId, copy.id);
  assert.throws(() => store.remove(copy.id), (error) => error.status === 409);
  store.activate("DE");
  assert.equal(store.remove(copy.id).deleted, true);
  assert.throws(() => store.get(copy.id), (error) => error.status === 404);
  assert.throws(() => store.activate("XX"), (error) => error.status === 404);
});

test("patches only the current period and lets an old client change days", () => {
  const store = setup();
  store.patchCurrentProfile({ disposalTaxRatePercent: 30, holdingPeriodDays: 180 });
  const [past, current] = store.active().periods;
  assert.equal(past.rules.disposalTaxRatePercent, 0);
  assert.equal(current.rules.disposalTaxRatePercent, 30);
  assert.deepEqual([current.rules.holdingPeriodValue, current.rules.holdingPeriodUnit], [180, "days"]);
  store.patchCurrentProfile({ holdingPeriodDays: 180, label: "Neu" });
  assert.equal(store.active().label, "Neu");
  assert.equal(store.active().periods[1].rules.exemptionThresholdEur, 1000);
});
