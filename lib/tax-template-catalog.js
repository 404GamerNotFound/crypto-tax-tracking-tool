// Mitgelieferte Steuervorlagen. Stand der Recherche: Dezember 2026.
//
// Grundsätze:
// - Alle Werte sind unverbindliche Startwerte und in der Oberfläche änderbar.
// - Zeiträume beginnen erst dort, wo die Regel belegt werden konnte. Jahre ohne
//   Zeitraum werden nicht geschätzt, sondern als „kein Zeitraum“ ausgewiesen.
// - Persönliche (progressive) Sätze stehen auf 0 und müssen eingetragen werden.
// - Beträge in Landeswährung sind gerundete EUR-Näherungen und im Hinweis genannt.
// - `verified: false` kennzeichnet Angaben, die nur durch Sekundärquellen
//   gestützt sind oder bei denen Quellen voneinander abweichen.
const STAKING = "Staking Rewards";
const MINING = "Mining Reward";
const AIRDROP = "Airdrop";
const LENDING = "Lending-Ertrag";
const DEFI = "DeFi-Ertrag";
const ALL_INCOME = [STAKING, MINING, AIRDROP, LENDING, DEFI];

const BASE = {
  disposalTaxEnabled: true, disposalTaxRatePercent: 0, swapTaxable: true,
  holdingPeriodEnabled: false, holdingPeriodValue: 0, holdingPeriodUnit: "years", longTermTaxRatePercent: 0,
  exemptionThresholdEnabled: false, exemptionThresholdEur: 0,
  lossOffsetEnabled: true, incomeTaxEnabled: true, incomeTaxRatePercent: 0,
  incomePurposes: ALL_INCOME, costBasisMethod: "FIFO",
};
const period = (validFrom, validTo, rules, ruleNote) => ({ validFrom, validTo, rules: { ...BASE, ...rules, ruleNote } });
const cliff = (eur, extra = {}) => ({ exemptionThresholdEnabled: true, exemptionThresholdEur: eur, exemptionMode: "cliff", ...extra });
const allowance = (eur) => ({ exemptionThresholdEnabled: true, exemptionThresholdEur: eur, exemptionMode: "allowance" });
const holding = (value, unit) => ({ holdingPeriodEnabled: true, holdingPeriodValue: value, holdingPeriodUnit: unit });
const flat = (disposal, income = disposal) => ({ disposalTaxRatePercent: disposal, incomeTaxRatePercent: income });
const scale = (...entries) => {
  const brackets = entries.map(([upToEur, ratePercent]) => ({ upToEur, ratePercent }));
  return { disposalTaxBrackets: brackets, incomeTaxBrackets: brackets, jointTaxScale: true };
};

const DE_RULES = {
  ...holding(1, "years"), incomeExemptionEnabled: true, incomeExemptionEur: 256, incomeExemptionInclusive: false,
};
const DE_NOTE = "Private Veräußerungsgeschäfte (§ 23 EStG) und sonstige Leistungen (§ 22 Nr. 3 EStG, Freigrenze 256 €). Bitte den persönlichen Steuersatz eintragen; Solidaritätszuschlag und Kirchensteuer lassen sich über den Zuschlag abbilden.";
const ES_NOTE = "Sparbasis (base del ahorro) für Verkäufe und Tausch sowie Staking und Lending. Mining und Airdrops fallen in die allgemeine Basis und sind hier nicht enthalten.";
const ES_RULES = { incomePurposes: [STAKING, LENDING, DEFI] };
const IT_NOTE = "Tausch zwischen Kryptowerten mit gleichen Eigenschaften und Funktionen gilt als steuerneutral.";
const AT_NEW = {
  ...flat(27.5), swapTaxable: false, exemptIfAcquiredBefore: "2021-03-01",
  incomePurposes: [MINING, LENDING, DEFI], zeroCostPurposes: [STAKING, AIRDROP],
};
const AT_NOTE = "Altbestand (vor 1. März 2021 angeschafft) ist steuerfrei. Staking und Airdrops werden mit Anschaffungskosten 0 angesetzt und erst beim Verkauf besteuert.";
const FR_RULES = { ...cliff(305, { exemptionBasis: "proceeds" }), swapTaxable: false, costBasisMethod: "AVERAGE" };
const FR_NOTE = "Pauschalsteuer auf Verkäufe gegen Euro; frei bei höchstens 305 € Verkaufserlös im Jahr. Frankreich rechnet mit dem Anschaffungswert des gesamten Portfolios, hier wird je Coin mit Durchschnittskosten genähert. Für Erträge den persönlichen Satz eintragen.";
const RO_NOTE = "Die Kleinstbetragsregel (200 RON je Vorgang, höchstens 600 RON im Jahr) und mögliche Krankenversicherungsbeiträge sind nicht enthalten.";
const EE_NOTE = "Gewinne sind je Vorgang steuerpflichtig, Verluste werden hier nicht verrechnet. Bitte die Verlustbehandlung prüfen.";
const LV_NOTE = "Steuersatz auf Kapitalgewinne. Die Behandlung von Tausch und Erträgen bitte prüfen; ab 2027 gelten geänderte Regeln.";

const CATALOG = [
  { countryCode: "DE", label: "Deutschland", currency: "EUR", verified: true, timeZone: "Europe/Berlin",
    sources: ["https://www.gesetze-im-internet.de/estg/__23.html", "https://www.gesetze-im-internet.de/estg/__22.html"],
    periods: [
      period(2009, 2023, { ...DE_RULES, ...cliff(600, { exemptionInclusive: false }) }, DE_NOTE),
      period(2024, null, { ...DE_RULES, ...cliff(1000, { exemptionInclusive: false }) }, DE_NOTE),
    ] },
  { countryCode: "AT", label: "Österreich", currency: "EUR", verified: true, timeZone: "Europe/Vienna",
    sources: ["https://www.bmf.gv.at/themen/steuern/sparen-veranlagen/steuerliche-behandlung-von-kryptowaehrungen.html"],
    periods: [
      period(2009, 2021, { ...holding(1, "years"), ...cliff(440) }, "Spekulationsgeschäfte bis 2021: steuerpflichtig innerhalb eines Jahres, Freigrenze 440 €. Bitte den persönlichen Steuersatz eintragen."),
      period(2022, 2022, AT_NEW, `${AT_NOTE} Die neuen Regeln gelten ab 1. März 2022; Vorgänge im Januar und Februar 2022 bitte gesondert prüfen.`),
      period(2023, null, { ...AT_NEW, costBasisMethod: "AVERAGE" }, `${AT_NOTE} Seit 2023 gilt der gleitende Durchschnittspreis.`),
    ] },
  { countryCode: "BE", label: "Belgien", currency: "EUR", verified: true, timeZone: "Europe/Brussels",
    sources: ["https://kpmg.com/us/en/taxnewsflash/news/2026/04/belgium-new-capital-gains-tax-approved.html"],
    periods: [period(2026, null, { ...flat(10, 0), ...allowance(10000) },
      "Neue Kapitalertragsteuer ab 2026 mit jährlich indexiertem Freibetrag. Für Bestände aus der Zeit davor zählt der Wert am 31. Dezember 2025; diese Neubewertung wird nicht automatisch angesetzt. Spekulative Gewinne können höher besteuert werden.")] },
  { countryCode: "BG", label: "Bulgarien", currency: "EUR", verified: false, timeZone: "Europe/Sofia",
    sources: ["https://cms.law/en/int/expert-guides/cms-expert-guide-on-taxation-of-crypto-assets/bulgaria"],
    periods: [period(2020, null, flat(10), "Einheitssatz 10 %. Einzelne Quellen nennen durch pauschale Abzüge effektiv 9 %.")] },
  { countryCode: "HR", label: "Kroatien", currency: "EUR", verified: true, timeZone: "Europe/Zagreb",
    sources: ["https://porezna-uprava.gov.hr/hr/dohodak-od-kapitala-po-osnovi-kapitalnih-dobitaka/4653"],
    periods: [period(2024, null, { ...flat(12, 0), ...holding(2, "years"), swapTaxable: false },
      "Verkäufe nach mehr als zwei Jahren sind steuerfrei, Tausch zwischen Kryptowerten ist steuerneutral. Für Erträge bitte den passenden Satz eintragen.")] },
  { countryCode: "CY", label: "Zypern", currency: "EUR", verified: true, timeZone: "Asia/Nicosia",
    sources: ["https://globaltaxnews.ey.com/news/2026-0140-cyprus-enacts-major-tax-reform-legislation"],
    periods: [period(2026, null, flat(8, 0), "Sondersatz ab 2026 auch für Tausch und Bezahlen mit Kryptowerten. Verluste zählen nur im selben Jahr. Mining ist vom Sondersatz ausgenommen; für Erträge bitte den passenden Satz eintragen.")] },
  { countryCode: "CZ", label: "Tschechien", currency: "CZK", verified: true, timeZone: "Europe/Prague",
    sources: ["https://kpmg.com/us/en/taxnewsflash/news/2025/02/tnf-czech-republic-individual-income-tax-exemption-income-transfer-cryptoassets.html"],
    periods: [period(2025, null, { ...flat(15), ...holding(3, "years"), ...cliff(4000, { exemptionBasis: "proceeds" }) },
      "Gilt für Verkäufe ab 15. Februar 2025: frei nach mehr als drei Jahren oder bis 100.000 CZK Jahreserlös (rund 4.000 €, bitte umrechnen). Bei hohem Gesamteinkommen gelten 23 % statt 15 %.")] },
  { countryCode: "DK", label: "Dänemark", currency: "DKK", verified: false, timeZone: "Europe/Copenhagen",
    sources: ["https://tax.dk/jv/cc/C_C_2_1_3_3_5_3.htm"],
    periods: [period(2018, null, { lossOffsetEnabled: false },
      "Gewinne zählen als persönliches Einkommen, bitte den eigenen Satz eintragen. Verluste sind nur mit geringerem Steuerwert abziehbar und werden deshalb hier nicht verrechnet.")] },
  { countryCode: "EE", label: "Estland", currency: "EUR", verified: false, timeZone: "Europe/Tallinn",
    sources: ["https://www.emta.ee/en/private-client/taxes-and-payment/taxable-income/crypto-assets"],
    periods: [
      period(2015, 2024, { ...flat(20), lossOffsetEnabled: false }, EE_NOTE),
      period(2025, null, { ...flat(22), lossOffsetEnabled: false }, EE_NOTE),
    ] },
  { countryCode: "FI", label: "Finnland", currency: "EUR", verified: true, timeZone: "Europe/Helsinki",
    sources: ["https://www.vero.fi/en/detailed-guidance/guidance/48411/taxation-of-virtual-currencies3/", "https://vero.fi/en/individuals/tax-cards-and-tax-returns/income/capital-income/"],
    periods: [period(2016, null, { ...scale([30000, 30], [null, 34]), ...cliff(1000, { exemptionBasis: "proceeds" }), incomePurposes: [STAKING, LENDING, DEFI] },
      "Kapitaleinkommen. Verkäufe sind frei, wenn alle Verkaufserlöse des Jahres höchstens 1.000 € betragen. Mining zählt als Erwerbseinkommen und ist nicht enthalten; die alternative Pauschale für Anschaffungskosten ebenfalls nicht.")] },
  { countryCode: "FR", label: "Frankreich", currency: "EUR", verified: true, timeZone: "Europe/Paris",
    sources: ["https://www.impots.gouv.fr/particulier/questions/comment-declarer-les-plus-ou-moins-values-sur-cessions-dactifs-numeriques"],
    periods: [
      period(2019, 2024, { ...flat(30, 0), ...FR_RULES }, FR_NOTE),
      period(2025, null, { ...flat(31.4, 0), ...FR_RULES }, `${FR_NOTE} Der höhere Satz von 31,4 % gilt nach mehreren Quellen bereits für Gewinne aus 2025; bitte prüfen.`),
    ] },
  { countryCode: "GR", label: "Griechenland", currency: "EUR", verified: false, timeZone: "Europe/Athens",
    sources: ["https://regfollower.com/greece-parliament-approves-10-tax-on-crypto-gains-from-2027/"],
    periods: [period(2027, null, { ...flat(10, 15), ...cliff(500), swapTaxable: false },
      "Neues Gesetz ab 2027, beschlossen im November 2026. Ausführungsbestimmungen stehen noch aus; die Behandlung von Tauschvorgängen ist umstritten. Für frühere Jahre ist keine Regel hinterlegt.")] },
  { countryCode: "HU", label: "Ungarn", currency: "HUF", verified: false, timeZone: "Europe/Budapest",
    sources: ["https://cms.law/en/int/expert-guides/cms-expert-guide-on-taxation-of-crypto-assets/hungary", "https://taxsummaries.pwc.com/Hungary/Individual/Income-determination"],
    periods: [period(2022, null, { ...flat(15), swapTaxable: false },
      "Gesondert besteuerte Einkünfte seit 2022, Tausch zwischen Kryptowerten ist steuerneutral. Bagatellgrenzen und mögliche Sozialabgaben sind nicht enthalten.")] },
  { countryCode: "IE", label: "Irland", currency: "EUR", verified: true, timeZone: "Europe/Dublin",
    sources: ["https://revenue.ie/en/tax-professionals/tdm/income-tax-capital-gains-tax-corporation-tax/part-02/02-01-03.pdf"],
    periods: [period(2013, null, { ...flat(33, 0), ...allowance(1270) },
      "Capital Gains Tax mit persönlichem Freibetrag für alle Gewinne des Jahres. Die Vier-Wochen-Regel ist nicht enthalten. Für Erträge bitte den persönlichen Satz eintragen.")] },
  { countryCode: "IT", label: "Italien", currency: "EUR", verified: true, timeZone: "Europe/Rome",
    sources: ["https://www.dirittobancario.it/wp-content/uploads/2023/10/Circolare-Agenzia-delle-Entrate-27-ottobre-2023-n.-30-E.pdf", "https://www.agendadigitale.eu/mercati-digitali/tassazione-criptovalute-cosa-cambia-con-la-legge-di-bilancio-2026/"],
    periods: [
      period(2023, 2024, { ...flat(26), ...allowance(2000), swapTaxable: false, costBasisMethod: "LIFO" }, `${IT_NOTE} Ob die Schwelle von 2.000 € als Freibetrag oder Freigrenze wirkt, wird unterschiedlich ausgelegt.`),
      period(2025, 2025, { ...flat(26), swapTaxable: false, costBasisMethod: "LIFO" }, `${IT_NOTE} Die Schwelle von 2.000 € ist seit 2025 entfallen.`),
      period(2026, null, { ...flat(33), swapTaxable: false, costBasisMethod: "LIFO" }, `${IT_NOTE} Für bestimmte Euro-Stablecoins gelten weiterhin 26 %.`),
    ] },
  { countryCode: "LV", label: "Lettland", currency: "EUR", verified: false, timeZone: "Europe/Riga",
    sources: ["https://www.cloudspress.com/crypto-tax-in-latvia-vs-estonia-vs-lithuania-2026-guide/"],
    periods: [period(2018, 2024, flat(20), LV_NOTE), period(2025, 2026, flat(25.5), LV_NOTE)] },
  { countryCode: "LU", label: "Luxemburg", currency: "EUR", verified: true, timeZone: "Europe/Luxembourg",
    sources: ["https://www.dlapiper.com/en/insights/publications/2025/11/are-your-crypto-assets-taxable-in-luxembourg"],
    periods: [period(2018, null, { ...holding(6, "months"), ...cliff(500, { exemptionInclusive: false }) },
      "Spekulationsgewinne innerhalb von sechs Monaten, Freigrenze 500 €. Bitte den persönlichen Steuersatz eintragen.")] },
  { countryCode: "PL", label: "Polen", currency: "PLN", verified: true, timeZone: "Europe/Warsaw",
    sources: ["https://www.podatki.gov.pl/podatki-osobiste/pit/informacje-podstawowe/co-jest-opodatkowane/zbycie-kryptowalut/"],
    periods: [period(2019, null, { ...flat(19), swapTaxable: false, incomeTaxEnabled: false, incomePurposes: [], zeroCostPurposes: ALL_INCOME },
      "Steuer fällt erst beim Wechsel in Fiat oder beim Bezahlen an. Polen zieht alle Kosten des Jahres ab, unabhängig vom verkauften Posten; hier wird je Posten gerechnet. Erträge sind mit Anschaffungskosten 0 angesetzt, bitte prüfen.")] },
  { countryCode: "PT", label: "Portugal", currency: "EUR", verified: true, timeZone: "Europe/Lisbon",
    sources: ["https://info.portaldasfinancas.gov.pt/pt/apoio_contribuinte/Folhetos_informativos/Documents/Criptoativos.pdf"],
    periods: [period(2023, null, { ...flat(28), ...holding(365, "days"), swapTaxable: false },
      "Verkäufe nach mindestens 365 Tagen sind ausgenommen, Tausch zwischen Kryptowerten ist steuerneutral. Beim Tausch wird hier das ursprüngliche Anschaffungsdatum fortgeführt, bitte prüfen.")] },
  { countryCode: "RO", label: "Rumänien", currency: "RON", verified: false, timeZone: "Europe/Bucharest",
    sources: ["https://cms.law/en/int/expert-guides/cms-expert-guide-on-taxation-of-crypto-assets/romania", "https://www.digi24.ro/digieconomic/macro/impozitul-pe-tranzactiile-cu-criptomonede-creste-la-16-in-2026-implicatii-pentru-investitori-si-piata-cripto-78195"],
    periods: [period(2020, 2025, flat(10), RO_NOTE), period(2026, null, flat(16), RO_NOTE)] },
  { countryCode: "ES", label: "Spanien", currency: "EUR", verified: true, timeZone: "Europe/Madrid",
    sources: ["https://www.raisin.com/es-es/tributacion/declaracion-de-la-renta/tramos-irpf/"],
    periods: [
      period(2021, 2022, { ...ES_RULES, ...scale([6000, 19], [50000, 21], [200000, 23], [null, 26]) }, ES_NOTE),
      period(2023, 2024, { ...ES_RULES, ...scale([6000, 19], [50000, 21], [200000, 23], [300000, 27], [null, 28]) }, ES_NOTE),
      period(2025, null, { ...ES_RULES, ...scale([6000, 19], [50000, 21], [200000, 23], [300000, 27], [null, 30]) }, ES_NOTE),
    ] },
  { countryCode: "SE", label: "Schweden", currency: "SEK", verified: true, timeZone: "Europe/Stockholm",
    sources: ["https://skatteverket.se/privat/skatter/vardepapper/andratillgangar/kryptovalutor"],
    periods: [period(2015, null, { ...flat(30), lossDeductionPercent: 70, costBasisMethod: "AVERAGE" },
      "Kapitaleinkommen mit Durchschnittsmethode, Verluste sind zu 70 % abziehbar. Mining kann als Erwerbseinkommen gelten.")] },
];

module.exports = { CATALOG, CATALOG_REVIEWED_AT: "2026-12-26" };
