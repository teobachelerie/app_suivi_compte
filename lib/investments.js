import { supabase, toNumber } from "./db";
import { computePositions } from "./tradeRepublic";

// Placements (ETF, actions) importés depuis les relevés Trade Republic, et cours de marché.
// Comme partout dans lib/, chaque requête filtre explicitement par userId : le serveur utilise la
// clé service_role, qui ne passe pas par la RLS.

const QUOTE_TTL_MS = 10 * 60 * 1000; // un cours a au plus 10 minutes
const VALID_TYPES = ["Dépense", "Gain", "Virement"];
const MAX_ROWS = 3000;

// Migration 020 pas encore passée : la colonne ou la table manque. On le dit clairement au lieu
// de renvoyer une erreur Postgres incompréhensible.
function isMissingSchema(error) {
  return error && /external_id|investment_trades|security_quotes|does not exist|schema cache/i.test(error.message || "");
}
const MIGRATION_MSG = "La base n'est pas encore prête pour l'import Trade Republic : exécute la migration 020 dans Supabase.";

async function accountMaps(userId) {
  const { data, error } = await supabase.from("accounts").select("id, name").eq("user_id", userId);
  if (error) throw new Error(error.message);
  return {
    idByName: new Map(data.map((a) => [a.name.toLowerCase(), a.id])),
    nameById: new Map(data.map((a) => [a.id, a.name])),
  };
}

// ---------- Cours ----------

// Source : l'API publique (non officielle) de Yahoo Finance, gratuite et sans clé. Recherche du
// symbole par ISIN (ex. FR001400U5Q4 → DCAM.PA), en préférant la cotation parisienne, puis
// dernier cours. En cas d'échec, l'appelant retombe sur le prix du dernier achat.
async function fetchYahoo(isin, knownSymbol) {
  const headers = { "User-Agent": "Mozilla/5.0" };
  let symbol = knownSymbol;
  if (!symbol) {
    const r = await fetch(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(isin)}&quotesCount=5&newsCount=0`, { headers });
    if (!r.ok) return null;
    const quotes = (await r.json()).quotes || [];
    const pick = quotes.find((q) => q.exchange === "PAR") || quotes.find((q) => /^(GER|AMS|MIL|BRU)$/.test(q.exchange)) || quotes[0];
    symbol = pick?.symbol;
    if (!symbol) return null;
  }
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`, { headers });
  if (!r.ok) return null;
  const meta = (await r.json()).chart?.result?.[0]?.meta;
  if (!meta?.regularMarketPrice) return null;
  return { symbol, price: meta.regularMarketPrice, currency: meta.currency || "EUR" };
}

async function getQuotes(isins) {
  if (isins.length === 0) return new Map();
  const { data: cached } = await supabase.from("security_quotes").select("isin, symbol, price, currency, fetched_at").in("isin", isins);
  const byIsin = new Map((cached || []).map((q) => [q.isin, q]));
  const now = Date.now();
  const stale = isins.filter((i) => { const q = byIsin.get(i); return !q || !q.price || now - Date.parse(q.fetched_at) > QUOTE_TTL_MS; });
  // Délai court : la page ne doit pas attendre Yahoo si le service est lent.
  const fresh = await Promise.all(stale.map((isin) => Promise.race([
    fetchYahoo(isin, byIsin.get(isin)?.symbol).catch(() => null),
    new Promise((r) => setTimeout(() => r(null), 4000)),
  ]).then((q) => [isin, q])));
  const upserts = [];
  for (const [isin, q] of fresh) {
    if (!q) continue;
    const row = { isin, symbol: q.symbol, price: q.price, currency: q.currency, fetched_at: new Date().toISOString() };
    byIsin.set(isin, row);
    upserts.push(row);
  }
  if (upserts.length) await supabase.from("security_quotes").upsert(upserts, { onConflict: "isin" });
  return byIsin;
}

// ---------- Lecture ----------

export async function listInvestments(userId) {
  const { data: tradesRows, error } = await supabase
    .from("investment_trades")
    .select("external_id, account_id, date, isin, name, asset_class, side, shares, price, amount, fee")
    .eq("user_id", userId)
    .order("date", { ascending: true });
  if (isMissingSchema(error)) return { ready: false, message: MIGRATION_MSG, trades: [], positions: [], importedIds: [] };
  if (error) throw new Error(error.message);

  const { data: imported, error: impErr } = await supabase.from("transactions").select("external_id").eq("user_id", userId).not("external_id", "is", null);
  if (isMissingSchema(impErr)) return { ready: false, message: MIGRATION_MSG, trades: [], positions: [], importedIds: [] };
  if (impErr) throw new Error(impErr.message);

  const { nameById } = await accountMaps(userId);
  const trades = tradesRows.map((t) => ({
    externalId: t.external_id, compte: nameById.get(t.account_id) || "", date: t.date, isin: t.isin, name: t.name,
    assetClass: t.asset_class, side: t.side, shares: Number(t.shares), price: Number(t.price), amount: Number(t.amount), fee: Number(t.fee),
  }));
  const positions = computePositions(trades);
  const quotes = await getQuotes([...new Set(positions.map((p) => p.isin))]);
  const enriched = positions.map((p) => {
    const q = quotes.get(p.isin);
    const live = q?.price ? Number(q.price) : null;
    const price = live ?? p.lastPrice;
    const value = Math.round(p.shares * price * 100) / 100;
    return { ...p, price, priceSource: live ? "marche" : "dernier-achat", quotedAt: live ? q.fetched_at : null, symbol: q?.symbol || null, value, gain: Math.round((value - p.cost) * 100) / 100 };
  });
  return { ready: true, trades, positions: enriched, importedIds: imported.map((r) => r.external_id) };
}

// ---------- Import ----------

// Écrit les opérations et les ordres choisis dans l'écran d'import. Tout est validé avant la
// moindre écriture. Les lignes déjà importées (même external_id) sont ignorées sans erreur :
// réimporter le même relevé ne crée aucun doublon.
export async function importTradeRepublic(userId, { operations = [], trades = [] }) {
  if (!Array.isArray(operations) || !Array.isArray(trades)) throw new Error("Format invalide.");
  if (operations.length + trades.length === 0) return { imported: 0, trades: 0, skipped: 0, errors: [] };
  if (operations.length + trades.length > MAX_ROWS) throw new Error(`Trop de lignes en une fois (${MAX_ROWS} maximum).`);

  const { data: categories, error: catErr } = await supabase.from("categories").select("id, name").eq("user_id", userId);
  if (catErr) throw new Error(catErr.message);
  const categoryIdByName = new Map(categories.map((c) => [c.name.toLowerCase(), c.id]));
  const { idByName } = await accountMaps(userId);
  const accountId = (name) => idByName.get(String(name || "").toLowerCase()) || null;

  const errors = [];
  const txRows = [];
  operations.forEach((o, i) => {
    const where = `Ligne ${i + 1} (${o.title || "sans titre"})`;
    const amount = toNumber(o.amount);
    if (!o.externalId) errors.push(`${where} : identifiant manquant.`);
    if (!VALID_TYPES.includes(o.type)) errors.push(`${where} : type invalide.`);
    if (!(amount > 0)) errors.push(`${where} : montant invalide.`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(o.date || "")) errors.push(`${where} : date invalide.`);
    const account_id = accountId(o.compte);
    if (!account_id) errors.push(`${where} : compte « ${o.compte || "?"} » introuvable.`);
    let to_account_id = null;
    if (o.type === "Virement") {
      to_account_id = accountId(o.compteDestination);
      if (!to_account_id) errors.push(`${where} : compte de destination « ${o.compteDestination || "?"} » introuvable.`);
      if (to_account_id && to_account_id === account_id) errors.push(`${where} : départ et arrivée sur le même compte.`);
    }
    let category_id = null;
    if (o.type !== "Virement") {
      category_id = categoryIdByName.get(String(o.category || "").toLowerCase()) || null;
      if (!category_id) errors.push(`${where} : catégorie « ${o.category || "?"} » introuvable.`);
    }
    txRows.push({
      user_id: userId, external_id: String(o.externalId), title: String(o.title || "").slice(0, 200) || "Opération", amount, date: o.date, type: o.type,
      category_id, account_id, to_account_id, payment_method: o.payment || "Virement", notes: o.notes || null, tags: ["Trade Republic"],
    });
  });

  const tradeRows = [];
  trades.forEach((t, i) => {
    const where = `Ordre ${i + 1} (${t.name || t.isin || "?"})`;
    const account_id = accountId(t.compte);
    if (!account_id) errors.push(`${where} : compte « ${t.compte || "?"} » introuvable.`);
    if (!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(t.isin || "")) errors.push(`${where} : code ISIN invalide.`);
    if (!["BUY", "SELL"].includes(t.side)) errors.push(`${where} : sens invalide.`);
    if (!(toNumber(t.shares) > 0)) errors.push(`${where} : quantité invalide.`);
    tradeRows.push({
      user_id: userId, account_id, external_id: String(t.externalId), date: t.date, isin: t.isin, name: String(t.name || t.isin).slice(0, 200),
      asset_class: t.assetClass || null, side: t.side, shares: toNumber(t.shares), price: toNumber(t.price) || 0, amount: Math.abs(toNumber(t.amount)) || 0, fee: Math.abs(toNumber(t.fee)) || 0,
    });
  });

  if (errors.length) return { imported: 0, trades: 0, skipped: 0, errors };

  let imported = 0;
  if (txRows.length) {
    const { data, error } = await supabase.from("transactions").upsert(txRows, { onConflict: "user_id,external_id", ignoreDuplicates: true }).select("id");
    if (isMissingSchema(error)) throw new Error(MIGRATION_MSG);
    if (error) throw new Error(error.message);
    imported = data.length;
  }
  let tradesImported = 0;
  if (tradeRows.length) {
    const { data, error } = await supabase.from("investment_trades").upsert(tradeRows, { onConflict: "user_id,external_id", ignoreDuplicates: true }).select("id");
    if (isMissingSchema(error)) throw new Error(MIGRATION_MSG);
    if (error) throw new Error(error.message);
    tradesImported = data.length;
  }
  return { imported, trades: tradesImported, skipped: txRows.length - imported + tradeRows.length - tradesImported, errors: [] };
}
