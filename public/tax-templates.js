(() => {
  "use strict";

  const { api, el, node, tax, toast } = window.CryptoBuchUI;
  const { t, locale } = window.CryptoBuchI18n;
  const state = { data: null, draft: null, template: null, periodIndex: 0, dirty: false };

  const METHODS = [
    ["FIFO", t("FIFO · älteste Charge zuerst")], ["LIFO", t("LIFO · jüngste Charge zuerst")],
    ["HIFO", t("HIFO · höchste Kostenbasis zuerst")], ["AVERAGE", t("Durchschnittskosten · vereinfachte Darstellung")],
  ];
  const MODES = [["cliff", t("Freigrenze: darüber ist alles steuerpflichtig")], ["allowance", t("Freibetrag: nur der übersteigende Teil zählt")]];
  const LIMIT_EDGE = [["true", t("Genau am Grenzwert noch steuerfrei")], ["false", t("Genau am Grenzwert bereits steuerpflichtig")]];

  // Jede Gruppe beschreibt ihre Felder einmal; daraus entsteht das Formular.
  const GROUPS = [
    { title: t("Verkäufe"), fields: [
      { key: "disposalTaxEnabled", type: "check", label: t("Veräußerungsgewinne in Steuerreserve einbeziehen") },
      { key: "swapTaxable", type: "check", label: t("Tausch Krypto gegen Krypto besteuern"), help: t("Ausgeschaltet wandern Kosten und Anschaffungsdatum auf den neuen Coin. Gilt für Buchungen mit dem Zweck DeFi Swap.") },
      { key: "disposalTaxRatePercent", type: "rate", brackets: "disposalTaxBrackets", label: t("Steuersatz Veräußerungen in Prozent") },
      { key: "costBasisMethod", type: "select", options: METHODS, label: t("Kostenbasis-Methode") },
      { key: "surchargePercent", type: "percent", label: t("Zuschlag auf die Steuer in Prozent"), help: t("Zum Beispiel Solidaritätszuschlag oder Kirchensteuer.") },
    ] },
    { title: t("Haltefrist"), fields: [
      { key: "holdingPeriodEnabled", type: "check", label: t("Haltefrist auf Veräußerungen anwenden") },
      { key: "holdingPeriodValue", type: "number", max: 36500, step: 1, label: t("Dauer") },
      { key: "holdingPeriodUnit", type: "select", options: [["days", t("Tage")], ["months", t("Monate")], ["years", t("Jahre")]], label: t("Einheit") },
      { key: "longTermTaxRatePercent", type: "percent", label: t("Steuersatz nach Ablauf in Prozent"), help: t("0 bedeutet steuerfrei nach Ablauf der Haltefrist.") },
      { key: "exemptIfAcquiredBefore", type: "date", label: t("Altbestand steuerfrei bei Kauf vor"), help: t("Leer lassen, wenn es keinen Stichtag gibt.") },
    ] },
    { title: t("Grenzwert für Verkäufe"), fields: [
      { key: "exemptionThresholdEnabled", type: "check", label: t("Grenzwert anwenden") },
      { key: "exemptionThresholdEur", type: "number", max: 1e9, label: t("Betrag in EUR pro Steuerjahr") },
      { key: "exemptionMode", type: "select", options: MODES, label: t("Wirkung") },
      { key: "exemptionBasis", type: "select", options: [["gain", t("Gewinn des Jahres")], ["proceeds", t("Verkaufserlöse des Jahres")]], label: t("Maßgeblicher Betrag") },
      { key: "exemptionInclusive", type: "select", boolean: true, options: LIMIT_EDGE, label: t("Am Grenzwert") },
    ] },
    { title: t("Verluste"), fields: [
      { key: "lossOffsetEnabled", type: "check", label: t("Bekannte Verluste mit Gewinnen verrechnen") },
      { key: "lossDeductionPercent", type: "percent", label: t("Anrechenbarer Anteil der Verluste in Prozent") },
    ] },
    { title: t("Erträge"), fields: [
      { key: "incomeTaxEnabled", type: "check", label: t("Erträge in Steuerreserve einbeziehen") },
      { key: "jointTaxScale", type: "check", label: t("Erträge und Verkäufe in einer gemeinsamen Staffel besteuern"), help: t("Nutzt die Steuerstufen der Verkäufe für beide Bereiche.") },
      { key: "incomeTaxRatePercent", type: "rate", brackets: "incomeTaxBrackets", label: t("Steuersatz Erträge in Prozent") },
      { key: "incomeExemptionEnabled", type: "check", label: t("Grenzwert für Erträge anwenden") },
      { key: "incomeExemptionEur", type: "number", max: 1e9, label: t("Betrag in EUR pro Steuerjahr") },
      { key: "incomeExemptionMode", type: "select", options: MODES, label: t("Wirkung") },
      { key: "incomeExemptionInclusive", type: "select", boolean: true, options: LIMIT_EDGE, label: t("Am Grenzwert") },
      { key: "purposes", type: "purposes" },
    ] },
    { title: t("Hinweis"), fields: [{ key: "ruleNote", type: "note", label: t("Eigener Hinweis zum Regelwerk") }] },
  ];

  const rules = () => state.draft.periods[state.periodIndex].rules;
  const markDirty = () => { state.dirty = true; };
  let fieldId = 0;

  function button(text, className, onClick) {
    const value = node("button", `button ${className}`, text);
    value.type = "button";
    value.addEventListener("click", onClick);
    return value;
  }

  function labelled(text, control, help) {
    const label = node("label", "");
    label.append(node("span", "", text), control);
    if (help) {
      const small = node("small", "", help);
      small.id = `tax-field-help-${fieldId += 1}`;
      control.setAttribute("aria-describedby", small.id);
      label.append(small);
    }
    return label;
  }

  function input(type, value, onChange, attributes = {}) {
    const control = node("input", "");
    control.type = type;
    Object.assign(control, attributes);
    if (type === "checkbox") control.checked = Boolean(value); else control.value = value ?? "";
    control.addEventListener("input", () => { markDirty(); onChange(type === "checkbox" ? control.checked : control.value); });
    return control;
  }

  const number = (value, onChange, attributes = {}) => input("number", value, (text) => onChange(text === "" ? null : Number(text)), { min: 0, step: "any", required: true, inputMode: "decimal", ...attributes });

  function select(options, value, onChange) {
    const control = node("select", "");
    control.append(...options.map(([key, text]) => new Option(text, key)));
    control.value = String(value);
    control.addEventListener("change", () => { markDirty(); onChange(control.value); });
    return control;
  }

  function rateField(field) {
    const brackets = rules()[field.brackets];
    if (!brackets.length) {
      const wrapper = node("div", "tax-rate-field");
      wrapper.append(
        labelled(field.label, number(rules()[field.key], (value) => { rules()[field.key] = value; }, { max: 100 })),
        button(t("Steuerstufen verwenden"), "button-secondary button-small", () => {
          rules()[field.brackets] = [{ upToEur: 10000, ratePercent: rules()[field.key] || 0 }, { upToEur: null, ratePercent: rules()[field.key] || 0 }];
          markDirty(); renderPeriod();
        }),
      );
      return wrapper;
    }
    const group = node("fieldset", "tax-brackets");
    group.append(node("legend", "", field.label));
    brackets.forEach((bracket, index) => {
      const last = index === brackets.length - 1;
      const row = node("div", "tax-bracket-row");
      const limit = last ? node("span", "tax-bracket-open", t("darüber"))
        : labelled(t("bis EUR"), number(bracket.upToEur, (value) => { bracket.upToEur = value; }));
      const remove = button("×", "button-secondary button-small", () => {
        brackets.splice(index, 1);
        if (brackets.length === 1) { rules()[field.key] = brackets[0].ratePercent; rules()[field.brackets] = []; } else brackets.at(-1).upToEur = null;
        markDirty(); renderPeriod();
      });
      remove.setAttribute("aria-label", t("Stufe {p0} entfernen", { p0: index + 1 }));
      row.append(limit, labelled(t("Satz in Prozent"), number(bracket.ratePercent, (value) => { bracket.ratePercent = value; }, { max: 100 })), remove);
      group.append(row);
    });
    if (brackets.length < state.data.options.maxBrackets) {
      group.append(button(t("Stufe hinzufügen"), "button-secondary button-small", () => {
        const previous = brackets.at(-2)?.upToEur || 0;
        brackets.at(-1).upToEur = previous + 10000;
        brackets.push({ upToEur: null, ratePercent: brackets.at(-1).ratePercent });
        markDirty(); renderPeriod();
      }));
    }
    return group;
  }

  function purposeFields() {
    const group = node("fieldset", "tax-purposes");
    group.append(node("legend", "", t("Behandlung je Ertragsart")));
    const current = rules();
    const purposes = [...new Set([...state.data.options.incomePurposes, ...current.incomePurposes, ...current.zeroCostPurposes])];
    const options = [["income", t("Ertrag beim Zufluss")], ["zero", t("Kosten 0, Steuer erst beim Verkauf")], ["none", t("nicht berücksichtigen")]];
    for (const purpose of purposes) {
      const value = current.zeroCostPurposes.includes(purpose) ? "zero" : current.incomePurposes.includes(purpose) ? "income" : "none";
      group.append(labelled(t(purpose), select(options, value, (next) => {
        current.incomePurposes = current.incomePurposes.filter((entry) => entry !== purpose);
        current.zeroCostPurposes = current.zeroCostPurposes.filter((entry) => entry !== purpose);
        if (next === "income") current.incomePurposes.push(purpose);
        if (next === "zero") current.zeroCostPurposes.push(purpose);
      })));
    }
    const extra = node("input", "");
    extra.maxLength = 80;
    const row = node("div", "tax-rate-field");
    row.append(labelled(t("Weiterer Zweck"), extra, t("Exakt so schreiben wie in den Buchungen.")), button(t("Zweck hinzufügen"), "button-secondary button-small", () => {
      const purpose = extra.value.trim();
      if (!purpose || purposes.includes(purpose)) return;
      current.incomePurposes.push(purpose);
      markDirty(); renderPeriod();
    }));
    group.append(row);
    return group;
  }

  function fieldControl(field) {
    const current = rules();
    const set = (value) => { current[field.key] = value; };
    if (field.type === "rate") return rateField(field);
    if (field.type === "purposes") return purposeFields();
    if (field.type === "check") {
      const label = labelled(field.label, input("checkbox", current[field.key], set), field.help);
      label.className = "check-setting";
      label.prepend(label.querySelector("input"));
      return label;
    }
    if (field.type === "select") return labelled(field.label, select(field.options, current[field.key], (value) => set(field.boolean ? value === "true" : value)), field.help);
    if (field.type === "date") return labelled(field.label, input("date", current[field.key], (value) => set(value || null)), field.help);
    if (field.type === "note") {
      const area = node("textarea", "");
      area.rows = 4; area.maxLength = 1000; area.value = t(current.ruleNote || "");
      area.addEventListener("input", () => { markDirty(); set(area.value); });
      return labelled(field.label, area, field.help);
    }
    return labelled(field.label, number(current[field.key], set, { max: field.max || 100, step: field.step || "any" }), field.help);
  }

  function selectPeriod(index) {
    // Nur vollständig ausgefüllte Zeiträume verlassen, sonst wäre der Fehler unsichtbar.
    if (!el("template-form").reportValidity()) return;
    state.periodIndex = index;
    renderPeriods();
  }

  function renderPeriods() {
    const tabs = el("period-tabs");
    tabs.replaceChildren(...state.draft.periods.map((period, index) => {
      const tab = button(tax.period(period), `button-small ${index === state.periodIndex ? "button-primary" : "button-secondary"}`, () => selectPeriod(index));
      tab.setAttribute("aria-pressed", String(index === state.periodIndex));
      return tab;
    }), button(t("Zeitraum hinzufügen"), "button-secondary button-small", addPeriod));
    renderPeriod();
  }

  function renderPeriod() {
    const period = state.draft.periods[state.periodIndex];
    const { firstTaxYear, lastTaxYear } = state.data.options;
    const refreshTab = () => { el("period-tabs").children[state.periodIndex].textContent = tax.period(period); };
    const range = node("section", "settings-card");
    const heading = node("div", "settings-heading");
    heading.append(node("h2", "", t("Gültigkeit")));
    if (state.draft.periods.length > 1) heading.append(button(t("Zeitraum entfernen"), "button-secondary button-small", () => {
      state.draft.periods.splice(state.periodIndex, 1);
      state.periodIndex = Math.max(0, state.periodIndex - 1);
      markDirty(); renderPeriods();
    }));
    const grid = node("div", "form-grid settings-grid");
    grid.append(
      labelled(t("Von Steuerjahr"), number(period.validFrom, (value) => { period.validFrom = value; refreshTab(); }, { min: firstTaxYear, max: lastTaxYear, step: 1 })),
      labelled(t("Bis Steuerjahr"), number(period.validTo, (value) => { period.validTo = value; refreshTab(); }, { min: firstTaxYear, max: lastTaxYear, step: 1, required: false, placeholder: t("jetzt") }), t("Leer lassen für „bis jetzt“.")),
    );
    range.append(heading, grid);
    const cards = GROUPS.map((group) => {
      const card = node("section", "settings-card tax-rule-card");
      const title = node("div", "settings-heading");
      title.append(node("h2", "", group.title));
      const checks = node("div", "tax-rule-checks");
      const fields = node("div", "form-grid settings-grid");
      for (const field of group.fields) {
        const control = fieldControl(field);
        if (field.type === "check") checks.append(control); else fields.append(control);
        if (["rate", "purposes", "note"].includes(field.type)) control.classList.add("tax-field-wide");
      }
      card.append(title);
      if (checks.children.length) card.append(checks);
      if (fields.children.length) card.append(fields);
      return card;
    });
    el("period-fields").replaceChildren(range, ...cards);
  }

  function addPeriod() {
    if (!el("template-form").reportValidity()) return;
    const { lastTaxYear, maxPeriods } = state.data.options;
    const periods = state.draft.periods.sort((left, right) => left.validFrom - right.validFrom);
    const last = periods.at(-1);
    if (periods.length >= maxPeriods || (last.validTo ?? last.validFrom) >= lastTaxYear) return toast(t("Es sind keine weiteren Zeiträume möglich."), "error");
    // Der neue Zeitraum schließt lückenlos an; ein offener Zeitraum endet im Jahr davor.
    const validFrom = last.validTo !== null ? last.validTo + 1 : Math.max(state.data.currentYear, last.validFrom + 1);
    if (last.validTo === null) last.validTo = validFrom - 1;
    periods.push({ validFrom, validTo: null, rules: structuredClone(last.rules) });
    state.periodIndex = periods.length - 1;
    markDirty(); renderPeriods();
  }

  function renderSources(template) {
    const list = el("template-sources");
    list.replaceChildren(...(template.sources || []).map((url) => {
      const link = node("a", "", new URL(url).hostname.replace(/^www\./, ""));
      link.href = url; link.target = "_blank"; link.rel = "noopener noreferrer";
      const item = node("li", ""); item.append(link); return item;
    }));
    el("template-source-note").hidden = !template.sources?.length;
    el("template-source-text").textContent = template.sources?.length ? [
      t("Recherchestand {p0}. Regeln können sich ändern.", { p0: new Date(`${template.reviewedAt}T12:00:00`).toLocaleDateString(locale) }),
      template.verified === false ? t("Einige Angaben stammen aus Sekundärquellen oder sind umstritten und sollten besonders geprüft werden.") : "",
      template.currency !== "EUR" ? t("Beträge in {p0} sind als gerundete EUR-Werte hinterlegt.", { p0: template.currency }) : "",
    ].filter(Boolean).join(" ") : "";
  }

  function openEditor(template) {
    state.template = template;
    state.draft = structuredClone({ label: tax.label(template), countryCode: template.countryCode, timeZone: template.timeZone, periods: template.periods });
    // Der unveränderte Landesname bleibt kanonisch gespeichert und wird nur übersetzt angezeigt.
    const shownLabel = state.draft.label;
    state.draft.label = template.label;
    const year = state.data.currentYear;
    const current = template.periods.findIndex((period) => period.validFrom <= year && (period.validTo === null || period.validTo >= year));
    state.periodIndex = current < 0 ? template.periods.length - 1 : current;
    state.dirty = false;
    el("editor-title").textContent = shownLabel;
    el("template-label").value = shownLabel;
    el("template-country").value = template.countryCode;
    el("template-timezone").value = template.timeZone;
    el("template-remove").textContent = template.builtIn ? t("Auf Vorlage zurücksetzen") : t("Vorlage löschen");
    el("template-remove").hidden = template.builtIn ? !template.customized : template.active;
    el("template-error").hidden = true;
    renderSources(template);
    renderPeriods();
    showEditor(true);
  }

  function showEditor(open) {
    el("template-overview").hidden = open;
    el("template-editor").hidden = !open;
    window.scrollTo({ top: 0 });
    el(open ? "editor-title" : "settings-title").focus({ preventScroll: true });
  }

  function closeEditor() {
    if (state.dirty && !window.confirm(t("Ungespeicherte Änderungen verwerfen?"))) return;
    state.dirty = false;
    showEditor(false);
  }

  function templateRow(template) {
    const row = node("li", `tax-template-row${template.active ? " is-active" : ""}`);
    const info = node("div", "tax-template-info");
    const title = node("strong", "", tax.label(template));
    const badges = node("span", "tax-template-badges");
    if (template.active) badges.append(node("span", "tax-badge is-active", t("Aktiv")));
    if (template.customized) badges.append(node("span", "tax-badge", t("Angepasst")));
    if (!template.builtIn) badges.append(node("span", "tax-badge", t("Eigene Vorlage")));
    if (template.builtIn && template.verified === false) badges.append(node("span", "tax-badge is-warning", t("Angaben prüfen")));
    const heading = node("div", "tax-template-heading"); heading.append(node("span", "tax-country", template.countryCode), title, badges);
    info.append(heading, node("small", "muted", template.periods.map(tax.period).join(" · ")));
    const actions = node("div", "tax-template-actions");
    actions.append(button(t("Bearbeiten"), "button-secondary button-small", () => openEditor(template)));
    actions.append(button(t("Kopieren"), "button-secondary button-small", () => run(async () => {
      const copy = await api("/api/tax-templates", { method: "POST", body: JSON.stringify({ copyFrom: template.id, label: t("{p0} (Kopie)", { p0: tax.label(template) }) }) });
      await load(); openEditor(copy);
    })));
    if (!template.active) actions.append(button(t("Aktivieren"), "button-primary button-small", () => run(async () => {
      await api("/api/tax-templates/active", { method: "PUT", body: JSON.stringify({ id: template.id }) });
      await load(); toast(t("Steuervorlage aktiviert. Steuerzentrum und Dashboard rechnen jetzt damit."));
    })));
    for (const action of actions.children) action.setAttribute("aria-label", `${action.textContent}: ${tax.label(template)}`);
    row.append(info, actions);
    return row;
  }

  function renderList() {
    const search = el("template-search").value.trim().toLocaleLowerCase(locale);
    const { templates, currentYear } = state.data;
    const active = templates.find((template) => template.active);
    const matches = templates.filter((template) => !search || `${tax.label(template)} ${template.label} ${template.countryCode}`.toLocaleLowerCase(locale).includes(search))
      .sort((left, right) => Number(right.active) - Number(left.active) || Number(left.builtIn) - Number(right.builtIn) || tax.label(left).localeCompare(tax.label(right), locale));
    el("template-list").replaceChildren(...matches.map(templateRow));
    el("template-empty").hidden = matches.length > 0;
    const period = active.periods.find((entry) => entry.validFrom <= currentYear && (entry.validTo === null || entry.validTo >= currentYear));
    el("active-template-name").textContent = tax.label(active);
    el("active-template-summary").textContent = period
      ? [tax.period(period), tax.holding(period.rules), tax.threshold(period.rules), tax.method(period.rules)].join(" · ")
      : t("Für das Steuerjahr {p0} ist kein Zeitraum hinterlegt. Es wird keine Steuer geschätzt.", { p0: currentYear });
    const needsRate = period && ["disposal", "income"].every((area) => !period.rules[`${area}TaxRatePercent`] && !period.rules[`${area}TaxBrackets`].some((entry) => entry.ratePercent));
    el("active-template-rate").hidden = !needsRate;
  }

  async function run(action) {
    try { await action(); } catch (error) { toast(error.message, "error"); }
  }

  async function load() {
    state.data = await api("/api/tax-templates");
    renderList();
  }

  el("template-search").addEventListener("input", renderList);
  el("template-label").addEventListener("input", (event) => { state.draft.label = event.target.value; markDirty(); });
  el("template-country").addEventListener("input", (event) => { state.draft.countryCode = event.target.value; markDirty(); });
  el("template-timezone").addEventListener("input", (event) => { state.draft.timeZone = event.target.value; markDirty(); });
  el("active-template-edit").addEventListener("click", () => openEditor(state.data.templates.find((template) => template.active)));
  el("template-back").addEventListener("click", closeEditor);
  el("template-cancel").addEventListener("click", closeEditor);
  el("template-remove").addEventListener("click", () => {
    const { template } = state;
    if (!window.confirm(template.builtIn ? t("Eigene Anpassungen dieser Vorlage verwerfen?") : t("Diese Steuervorlage endgültig löschen?"))) return;
    void run(async () => {
      await api(`/api/tax-templates/${encodeURIComponent(template.id)}`, { method: "DELETE" });
      state.dirty = false;
      await load(); showEditor(false);
      toast(template.builtIn ? t("Vorlage zurückgesetzt.") : t("Vorlage gelöscht."));
    });
  });
  el("template-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const save = el("template-save");
    save.disabled = true;
    el("template-error").hidden = true;
    try {
      await api(`/api/tax-templates/${encodeURIComponent(state.template.id)}`, { method: "PUT", body: JSON.stringify(state.draft) });
      state.dirty = false;
      await load(); showEditor(false);
      toast(t("Steuervorlage gespeichert."));
    } catch (error) {
      el("template-error").textContent = error.message;
      el("template-error").hidden = false;
      el("template-error").scrollIntoView({ block: "center" });
    } finally { save.disabled = false; }
  });
  window.addEventListener("beforeunload", (event) => { if (state.dirty) event.preventDefault(); });
  const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  el("template-timezones").append(...zones.filter((zone) => zone.startsWith("Europe/") || zone === "Asia/Nicosia").map((zone) => new Option(zone, zone)));

  void run(async () => {
    await load();
    if (new URLSearchParams(window.location.search).get("edit") === "active") openEditor(state.data.templates.find((template) => template.active));
  });
})();
