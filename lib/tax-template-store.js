const crypto = require("node:crypto");
const { GERMANY_PROFILE, normalizeTaxProfile } = require("./tax-profile");
const { taxYearOf } = require("./holding-period");
const {
  BUILT_IN_TEMPLATES, DEFAULT_TEMPLATE_ID, TEMPLATE_OPTIONS, builtInTemplate, normalizeTemplate, resolveTemplateProfile, rulesOf, templateFromLegacyProfile,
} = require("./tax-templates");

const ACTIVE_SETTING = "activeTaxTemplateId";
const MAX_CUSTOM_TEMPLATES = 100;

function failure(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

/**
 * Verwaltung der Steuervorlagen. Mitgelieferte Vorlagen liegen im Code; die
 * Tabelle enthält nur eigene Vorlagen und Anpassungen (gleiche ID wie die
 * mitgelieferte). „Zurücksetzen“ löscht deshalb nur die Anpassung.
 */
function createTaxTemplateStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS tax_templates (
    id TEXT PRIMARY KEY,
    country_code TEXT NOT NULL,
    label TEXT NOT NULL,
    data_json TEXT NOT NULL,
    base_template_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );`);

  const setting = (key) => db.prepare("SELECT setting_value AS value FROM app_settings WHERE setting_key = ?").get(key)?.value;
  const row = (id) => db.prepare("SELECT * FROM tax_templates WHERE id = ?").get(id);

  function fromRow(entry) {
    const builtIn = builtInTemplate(entry.id);
    const base = builtIn || builtInTemplate(entry.base_template_id);
    return {
      ...normalizeTemplate(JSON.parse(entry.data_json), entry.id),
      builtIn: Boolean(builtIn), customized: Boolean(builtIn), baseTemplateId: entry.base_template_id || null,
      currency: base?.currency || "EUR", verified: base?.verified ?? null, reviewedAt: base?.reviewedAt || null, sources: base?.sources || [],
      updatedAt: entry.updated_at,
    };
  }

  function fromBuiltIn(template) {
    return { ...template, builtIn: true, customized: false, baseTemplateId: null, updatedAt: null };
  }

  function find(id) {
    const entry = row(String(id));
    if (entry) return fromRow(entry);
    const builtIn = builtInTemplate(String(id));
    return builtIn ? fromBuiltIn(builtIn) : null;
  }

  function get(id) {
    const template = find(id);
    if (!template) throw failure("Die Steuervorlage wurde nicht gefunden.", 404);
    return { ...template, active: template.id === activeId() };
  }

  function activeId() {
    const id = setting(ACTIVE_SETTING);
    return id && (builtInTemplate(id) || row(id)) ? id : DEFAULT_TEMPLATE_ID;
  }

  const active = () => find(activeId());

  function list() {
    const current = activeId();
    const custom = db.prepare("SELECT * FROM tax_templates ORDER BY label COLLATE NOCASE, id").all().filter((entry) => !builtInTemplate(entry.id)).map(fromRow);
    return {
      activeId: current,
      templates: [...custom, ...BUILT_IN_TEMPLATES.map((template) => find(template.id))].map((template) => ({ ...template, active: template.id === current })),
      options: TEMPLATE_OPTIONS,
    };
  }

  function save(template, baseTemplateId = null) {
    db.prepare(`
      INSERT INTO tax_templates (id, country_code, label, data_json, base_template_id) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET country_code = excluded.country_code, label = excluded.label, data_json = excluded.data_json, updated_at = datetime('now')
    `).run(template.id, template.countryCode, template.label, JSON.stringify(template), baseTemplateId);
  }

  function activate(id) {
    if (!find(id)) throw failure("Die Steuervorlage wurde nicht gefunden.", 404);
    db.prepare(`
      INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
      ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')
    `).run(ACTIVE_SETTING, String(id));
    return get(id);
  }

  function create(input = {}) {
    const customCount = db.prepare("SELECT id FROM tax_templates").all().filter((entry) => !builtInTemplate(entry.id)).length;
    if (customCount >= MAX_CUSTOM_TEMPLATES) throw failure("Es sind höchstens 100 eigene Steuervorlagen möglich.");
    const id = `custom-${crypto.randomUUID()}`;
    if (!input?.copyFrom) {
      save(normalizeTemplate(input, id));
      return get(id);
    }
    const source = get(input.copyFrom);
    save(normalizeTemplate({ ...source, label: input.label || `${source.label} (Kopie)` }, id), source.builtIn ? source.id : source.baseTemplateId);
    return get(id);
  }

  function update(id, input) {
    get(id);
    save(normalizeTemplate(input, id), builtInTemplate(id) ? id : null);
    return get(id);
  }

  function remove(id) {
    const template = get(id);
    if (!template.builtIn && template.active) throw failure("Die aktive Vorlage kann nicht gelöscht werden. Bitte zuerst eine andere Vorlage aktivieren.", 409);
    db.prepare("DELETE FROM tax_templates WHERE id = ?").run(id);
    return template.builtIn ? { id, reset: true, template: get(id) } : { id, deleted: true };
  }

  const currentYear = (template = active()) => taxYearOf(new Date().toISOString(), template.timeZone);

  /** Ändert den Zeitraum des laufenden Steuerjahres (Kompatibilität zu `PUT /api/settings`). */
  function patchCurrentProfile(input) {
    const template = active();
    const year = currentYear(template);
    const index = template.periods.findIndex((period) => period.validFrom <= year && (period.validTo === null || year <= period.validTo));
    if (index < 0) throw failure("Für das laufende Steuerjahr ist in der aktiven Vorlage kein Zeitraum hinterlegt.");
    const { holdingPeriodValue, holdingPeriodUnit, holdingPeriodDays, ...current } = resolveTemplateProfile(template, year);
    // Ältere Clients kennen nur Tage. Eine geänderte Tagesfrist ersetzt Wert und Einheit.
    const daysChanged = input.holdingPeriodDays !== undefined && input.holdingPeriodValue === undefined
      && input.holdingPeriodUnit === undefined && Number(input.holdingPeriodDays) !== holdingPeriodDays;
    const period = daysChanged ? {} : { holdingPeriodValue, holdingPeriodUnit };
    const profile = normalizeTaxProfile({ ...current, ...period, ...input, id: template.id }, { ...current, holdingPeriodDays });
    const periods = template.periods.map((entry, position) => (position === index
      ? { ...entry, rules: rulesOf(profile) } : entry));
    save(normalizeTemplate({ label: profile.label, countryCode: profile.countryCode, timeZone: profile.timeZone, periods }, template.id), template.builtIn ? template.id : template.baseTemplateId);
  }

  /**
   * Einmalige Übernahme des früheren Einzelprofils. Angepasste Profile werden
   * unverändert als eigene Vorlage für alle Jahre aktiviert, damit bestehende
   * Berechnungen gleich bleiben. Unberührte Standardprofile ohne Steuersatz
   * wechseln auf die mitgelieferte Deutschland-Vorlage.
   */
  function migrateLegacyProfile() {
    if (setting(ACTIVE_SETTING)) return null;
    const rate = Math.min(100, Math.max(0, Number(setting("personalTaxRatePercent")) || 0));
    const defaults = normalizeTaxProfile({ ...GERMANY_PROFILE, disposalTaxRatePercent: rate, incomeTaxRatePercent: rate });
    let stored = null;
    try { stored = JSON.parse(setting("taxProfileJson") || "null"); } catch (_) { /* Defekte Altwerte fielen schon bisher auf den Standard zurück. */ }
    const legacy = stored && typeof stored === "object" ? normalizeTaxProfile(stored, defaults) : defaults;
    if (JSON.stringify(legacy) === JSON.stringify(normalizeTaxProfile(GERMANY_PROFILE))) {
      activate(DEFAULT_TEMPLATE_ID);
      return DEFAULT_TEMPLATE_ID;
    }
    const template = templateFromLegacyProfile(legacy, `custom-${crypto.randomUUID()}`);
    if (template.label === GERMANY_PROFILE.label) template.label = "Eigenes Profil (übernommen)";
    save(normalizeTemplate(template, template.id), legacy.countryCode === "DE" ? "DE" : null);
    activate(template.id);
    return template.id;
  }

  return { activate, active, create, currentYear, get, list, migrateLegacyProfile, patchCurrentProfile, remove, update };
}

module.exports = { ACTIVE_SETTING, createTaxTemplateStore };
