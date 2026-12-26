const { api, cell, el, tax, toast: showToast } = window.CryptoBuchUI;
const currency = new Intl.NumberFormat(window.CryptoBuchI18n.locale, { style: "currency", currency: "EUR", maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat(window.CryptoBuchI18n.locale, { dateStyle: "medium" });
const PAGE_SIZE = 25;
const state = {
  report: null,
  optimizer: null,
  salesPage: 1,
  incomePage: 1,
  incomeFilters: { type: "", kind: "", source: "", asset: "" },
};
const money = (value) => value === null || value === undefined ? window.CryptoBuchI18n.t("k. A.") : currency.format(Number(value));
const amount = (value, asset) => `${new Intl.NumberFormat(window.CryptoBuchI18n.locale, { maximumFractionDigits: 8 }).format(Number(value || 0))} ${asset}`;

function toast(message, kind = "success") { showToast(message, kind, { duration: 5000 }); }
function salesTaxStatus(sale, profile) { if (!sale.complete) return window.CryptoBuchI18n.t("Prüfung offen"); if (profile.periodCovered === false) return window.CryptoBuchI18n.t("Kein Zeitraum hinterlegt"); if (!profile.disposalTaxEnabled) return window.CryptoBuchI18n.t("Nicht aktiviert"); if (sale.grandfathered) return window.CryptoBuchI18n.t("Altbestand, steuerfrei"); if (sale.holdingPeriodMet) return profile.longTermTaxRatePercent > 0 ? window.CryptoBuchI18n.t("Haltefrist erfüllt, eigener Steuersatz") : window.CryptoBuchI18n.t("Haltefrist erfüllt"); return window.CryptoBuchI18n.t("steuerlich relevant"); }
function pageRows(rows, page) { const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE)); const safePage = Math.min(Math.max(1, page), totalPages); return { rows: rows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE), page: safePage, totalPages }; }
function renderPagination(prefix, totalRows, page, onChange) {
  const pagination = el(`${prefix}-pagination`); const previous = el(`${prefix}-page-prev`); const next = el(`${prefix}-page-next`);
  const { page: safePage, totalPages } = pageRows(Array(totalRows), page);
  pagination.hidden = totalRows <= PAGE_SIZE;
  el(`${prefix}-page-status`).textContent = totalRows ? window.CryptoBuchI18n.t("Seite {p0} von {p1} · {p2} Position{p3}", { p0: safePage, p1: totalPages, p2: totalRows, p3: totalRows === 1 ? "" : "en" }) : "";
  previous.disabled = safePage <= 1; next.disabled = safePage >= totalPages;
  previous.onclick = () => onChange(safePage - 1); next.onclick = () => onChange(safePage + 1);
}
function replaceOptions(id, values, label, selected) {
  const select = el(id); const previous = selected ?? select.value;
  select.replaceChildren(new Option(label, ""), ...values.map((value) => new Option(value.label || value, value.value || value)));
  select.value = [...select.options].some((option) => option.value === previous) ? previous : "";
}
function filteredIncome() {
  const filters = state.incomeFilters;
  return (state.report?.income || []).filter((entry) =>
    (!filters.type || entry.type === filters.type)
    && (!filters.kind || entry.sourceKind === filters.kind)
    && (!filters.source || `${entry.sourceKind}:${entry.sourceLabel}` === filters.source)
    && (!filters.asset || entry.asset === filters.asset));
}
function renderSales() {
  const rows = state.report?.sales || []; const paged = pageRows(rows, state.salesPage); state.salesPage = paged.page;
  const body = el("sales-list"); body.replaceChildren(...paged.rows.map((sale) => { const row = document.createElement("tr"); const acquired = sale.acquiredAt ? date.format(new Date(sale.acquiredAt)) : window.CryptoBuchI18n.t("k. A."); row.append(cell(sale.disposalType === "swap" ? window.CryptoBuchI18n.t("{p0} · Tausch", { p0: sale.asset }) : sale.asset), cell(date.format(new Date(sale.soldAt))), cell(sale.acquisitionOrigin === "income" ? window.CryptoBuchI18n.t("{p0} · Ertrag", { p0: acquired }) : acquired), cell(sale.holdingDays === null || sale.holdingDays === undefined ? window.CryptoBuchI18n.t("k. A.") : window.CryptoBuchI18n.t("{p0} Tage", { p0: sale.holdingDays })), cell(amount(sale.amount, sale.asset)), cell(money(sale.proceedsEur)), cell(money(sale.costEur)), cell(money(sale.profitEur)), cell(salesTaxStatus(sale, state.report.profile)), cell(sale.complete ? window.CryptoBuchI18n.t("vollständig") : window.CryptoBuchI18n.t("unvollständig"))); return row; }));
  el("sales-empty").hidden = rows.length > 0;
  renderPagination("sales", rows.length, state.salesPage, (page) => { state.salesPage = page; renderSales(); });
}
function renderIncome() {
  const rows = filteredIncome(); const paged = pageRows(rows, state.incomePage); state.incomePage = paged.page;
  const body = el("staking-list"); body.replaceChildren(...paged.rows.map((entry) => { const row = document.createElement("tr"); row.append(cell(window.CryptoBuchI18n.t(entry.type)), cell(entry.sourceLabel || (entry.sourceKind === "exchange" ? window.CryptoBuchI18n.t("Börsenkonto") : window.CryptoBuchI18n.t("Wallet"))), cell(entry.asset), cell(date.format(new Date(entry.receivedAt))), cell(amount(entry.amount, entry.asset)), cell(money(entry.valueEur)), cell(entry.complete ? window.CryptoBuchI18n.t("vollständig") : window.CryptoBuchI18n.t("unvollständig"))); return row; }));
  el("staking-empty").hidden = rows.length > 0;
  renderPagination("income", rows.length, state.incomePage, (page) => { state.incomePage = page; renderIncome(); });
}
function populateIncomeFilters() {
  const entries = state.report?.income || [];
  const sources = [...new Map(entries.map((entry) => [`${entry.sourceKind}:${entry.sourceLabel}`, { value: `${entry.sourceKind}:${entry.sourceLabel}`, label: `${entry.sourceKind === "exchange" ? window.CryptoBuchI18n.t("Börse") : window.CryptoBuchI18n.t("Wallet")}: ${entry.sourceLabel}` }])).values()].sort((left, right) => left.label.localeCompare(right.label, window.CryptoBuchI18n.locale));
  const assets = [...new Set([...(state.report?.availableAssets || []), ...entries.map((entry) => entry.asset)].filter(Boolean))]
    .sort((left, right) => left.localeCompare(right))
    .map((asset) => ({ value: asset, label: entries.some((entry) => entry.asset === asset) ? asset : window.CryptoBuchI18n.t("{p0} · keine Erträge im Jahr", { p0: asset }) }));
  const types = [...new Set(["Staking Rewards", "Mining Reward", "Airdrop", "Lending-Ertrag", "DeFi-Ertrag", ...entries.map((entry) => entry.type)])];
  replaceOptions("income-type-filter", types.map((type) => ({ value: type, label: window.CryptoBuchI18n.t(type) })), window.CryptoBuchI18n.t("Alle Arten"), state.incomeFilters.type);
  const undated = state.report?.undatedIncome || [];
  const note = el("undated-income-note");
  note.hidden = !undated.length;
  note.textContent = window.CryptoBuchI18n.t("{p0} Ertragspositionen ohne Datum ({p1}) sind keinem Steuerjahr zugeordnet und fehlen in den Jahressummen. Bitte die betroffenen Wallets erneut synchronisieren und offene Buchungen prüfen.", { p0: undated.length, p1: [...new Set(undated.map((entry) => entry.asset))].join(", ") });
  replaceOptions("income-source-filter", sources, window.CryptoBuchI18n.t("Alle Quellen"), state.incomeFilters.source);
  replaceOptions("income-asset-filter", assets, window.CryptoBuchI18n.t("Alle Coins"), state.incomeFilters.asset);
}
function renderSnapshots(snapshots) { const list = el("snapshot-list"); if (!snapshots.length) { list.replaceChildren(Object.assign(document.createElement("li"), { className: "muted", textContent: window.CryptoBuchI18n.t("Für dieses Jahr ist noch kein unveränderbarer Snapshot gespeichert.") })); return; } list.replaceChildren(...snapshots.map((snapshot) => { const item = document.createElement("li"); const created = new Date(`${snapshot.createdAt.replace(" ", "T")}Z`); item.append(window.CryptoBuchI18n.t("{p0} · {p1} · SHA-256 {p2}… · ", { p0: date.format(created), p1: snapshot.profileLabel, p2: snapshot.checksum.slice(0, 16) })); const link = document.createElement("a"); link.href = `/api/tax-report/snapshots/${encodeURIComponent(snapshot.id)}`; link.target = "_blank"; link.rel = "noopener"; link.textContent = window.CryptoBuchI18n.t("Snapshot prüfen"); item.append(link); return item; })); }
async function loadSnapshots(year) { renderSnapshots((await api(`/api/tax-report/snapshots?year=${encodeURIComponent(year)}`)).snapshots); }
function optimizerList(id, rows, formatter, emptyText) { const list = el(id); if (!rows.length) { list.replaceChildren(Object.assign(document.createElement("li"), { className: "muted", textContent: emptyText })); return; } list.replaceChildren(...rows.map((row) => { const item = document.createElement("li"); item.textContent = formatter(row); return item; })); }
function renderOptimizer(data) { state.optimizer = data; optimizerList("holding-calendar", data.holdingCalendar || [], (lot) => window.CryptoBuchI18n.t("{p0} · {p1} ab {p2}", { p0: lot.asset, p1: amount(lot.amount, lot.asset), p2: date.format(new Date(lot.eligibleAt)) }), window.CryptoBuchI18n.t("Keine offenen Haltefristen.")); optimizerList("loss-harvesting", data.lossHarvesting || [], (lot) => window.CryptoBuchI18n.t("{p0} · mögliche Differenz {p1} · nur prüfen", { p0: lot.asset, p1: money(lot.potentialLossEur) }), window.CryptoBuchI18n.t("Keine bewertbaren Verlustpositionen.")); const select = el("simulation-asset"); const previous = select.value; const assets = data.availableAssets || []; if (!select.options.length || !assets.includes(previous)) select.replaceChildren(...assets.map((asset) => new Option(asset, asset))); if (previous && assets.includes(previous)) select.value = previous; }
async function loadOptimizer(year) { renderOptimizer(await api(`/api/tax-optimizer?year=${encodeURIComponent(year)}`)); }

function render(report) {
  state.report = report;
  const { summary, profile } = report; const select = el("report-year");
  if (!select.options.length) for (const year of [...new Set([...report.availableYears, report.year])].sort((left, right) => right - left)) select.add(new Option(String(year), String(year)));
  select.value = String(report.year);
  el("profit-total").textContent = money(summary.realizedProfitEur); el("profit-help").textContent = window.CryptoBuchI18n.t("{p0} vollständige Verkaufssegmente", { p0: summary.saleSegments - summary.incompleteSaleSegments });
  el("taxable-sale-total").textContent = money(summary.taxableSaleProfitEur); el("taxable-sale-help").textContent = summary.exemptionApplied ? window.CryptoBuchI18n.t("{p0} angewendet", { p0: tax.threshold(profile) }) : window.CryptoBuchI18n.t("{p0} Segment{p1} vor Steuer", { p0: summary.taxableSaleSegments, p1: summary.taxableSaleSegments === 1 ? "" : "e" });
  el("wallet-income-total").textContent = money(summary.walletIncomeEur); el("wallet-income-help").textContent = window.CryptoBuchI18n.t("{p0} Ertragsposition{p1} · bewertet", { p0: summary.walletIncomeEntries, p1: summary.walletIncomeEntries === 1 ? "" : "en" });
  el("exchange-income-total").textContent = money(summary.exchangeIncomeEur); el("exchange-income-help").textContent = window.CryptoBuchI18n.t("{p0} Ertragsposition{p1} · bewertet", { p0: summary.exchangeIncomeEntries, p1: summary.exchangeIncomeEntries === 1 ? "" : "en" });
  const estimated = summary.periodCovered !== false && summary.ratesConfigured;
  el("estimated-tax-total").textContent = estimated ? money(summary.estimatedTaxEur) : "—";
  el("estimated-tax-help").textContent = estimated ? window.CryptoBuchI18n.t("Verkauf: {p0} · Ertrag: {p1}", { p0: money(summary.estimatedDisposalTaxEur), p1: money(summary.estimatedIncomeTaxEur) })
    : summary.periodCovered === false ? window.CryptoBuchI18n.t("Kein Zeitraum für {p0} in der Steuervorlage", { p0: report.year }) : window.CryptoBuchI18n.t("Steuersätze in der Steuervorlage hinterlegen");
  el("profile-name").textContent = tax.label(profile);
  el("profile-note").textContent = summary.periodCovered === false
    ? window.CryptoBuchI18n.t("Die Vorlage enthält keinen Zeitraum für das Steuerjahr {p0}. Es wird keine Steuer geschätzt.", { p0: report.year }) : window.CryptoBuchI18n.t(profile.ruleNote);
  el("profile-period").textContent = summary.periodCovered === false ? window.CryptoBuchI18n.t("Kein Zeitraum hinterlegt") : tax.period(profile);
  el("profile-holding").textContent = tax.holding(profile); el("profile-threshold").textContent = tax.threshold(profile); el("profile-cost-basis").textContent = tax.method(profile);
  el("profile-income-types").textContent = profile.incomePurposes.map((purpose) => window.CryptoBuchI18n.t(purpose)).join(", ") || "—";
  const incomplete = summary.incompleteSaleSegments + summary.incompleteIncomeEntries + (summary.incompleteNeutralSwapEntries || 0); el("report-completeness").textContent = incomplete ? window.CryptoBuchI18n.t("{p0} Position{p1} sind unvollständig und nicht in EUR-Summen oder Steuerreserve enthalten. Prüfe historische Kurse, Gebühren und fehlende Anschaffungs-Chargen.", { p0: incomplete, p1: incomplete === 1 ? "" : "en" }) : window.CryptoBuchI18n.t("Alle im Report berücksichtigten Verkaufssegmente und Erträge besitzen die erforderlichen historischen Werte.");
  el("sales-status").textContent = window.CryptoBuchI18n.t("{p0} Segmente mit erfüllter Haltefrist", { p0: summary.holdingPeriodExemptSaleSegments }) + ((report.feeConsumptions || []).length ? ` · ${window.CryptoBuchI18n.t("{p0} Gebührenabgänge verbrauchen Posten ohne Verkauf", { p0: report.feeConsumptions.length })}` : "") + (summary.neutralSwapEntries ? ` · ${window.CryptoBuchI18n.t("{p0} steuerneutrale Tauschvorgänge", { p0: summary.neutralSwapEntries })}` : ""); el("csv-export").href = `/api/tax-report.csv?year=${encodeURIComponent(report.year)}&language=${window.CryptoBuchI18n.language}`; el("advisor-export").href = `/api/tax-report/advisor-package?year=${encodeURIComponent(report.year)}`; el("pdf-export").href = `/tax-print.html?year=${encodeURIComponent(report.year)}`; el("sales-title").textContent = window.CryptoBuchI18n.t("{method}-Verkaufssegmente", { method: tax.method(profile) });
  populateIncomeFilters(); renderSales(); renderIncome();
}
async function load(year) { try { const report = await api(`/api/tax-report?year=${encodeURIComponent(year || new Date().getFullYear())}`); state.salesPage = 1; state.incomePage = 1; render(report); await Promise.all([loadSnapshots(report.year), loadOptimizer(report.year)]); } catch (error) { toast(error.message, "error"); } }
el("report-year").addEventListener("change", (event) => load(event.target.value));
["income-type-filter", "income-kind-filter", "income-source-filter", "income-asset-filter"].forEach((id) => el(id).addEventListener("change", () => { state.incomeFilters = { type: el("income-type-filter").value, kind: el("income-kind-filter").value, source: el("income-source-filter").value, asset: el("income-asset-filter").value }; state.incomePage = 1; renderIncome(); }));
el("archive-report").addEventListener("click", async () => { if (!state.report) return; const button = el("archive-report"); button.disabled = true; try { const snapshot = await api("/api/tax-report/snapshots", { method: "POST", body: JSON.stringify({ year: state.report.year }) }); toast(window.CryptoBuchI18n.t("Snapshot gesichert (SHA-256 {p0}…).", { p0: snapshot.checksum.slice(0, 16) })); await loadSnapshots(state.report.year); } catch (error) { toast(error.message, "error"); } finally { button.disabled = false; } });
el("sale-simulator").addEventListener("submit", async (event) => { event.preventDefault(); if (!state.report) return; try { const result = await api("/api/tax-optimizer/simulate", { method: "POST", body: JSON.stringify({ year: state.report.year, asset: el("simulation-asset").value, amount: el("simulation-amount").value, priceEur: el("simulation-price").value || null }) }); el("simulation-result").textContent = result.complete ? window.CryptoBuchI18n.t("Erlös {p0} · Gewinn {p1} · geschätzte Steuerreserve {p2}.", { p0: money(result.proceedsEur), p1: money(result.profitEur), p2: money(result.estimatedTaxEur) }) : window.CryptoBuchI18n.t("Nicht genügend vollständig bewertete Lots vorhanden; offen: {p0}.", { p0: amount(result.missingAmount, result.asset) }); } catch (error) { toast(error.message, "error"); } });
load();
