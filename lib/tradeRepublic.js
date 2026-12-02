// Lecture de l'export CSV de Trade Republic (« Exportation de transactions ») et traduction en
// opérations Finelio. Fonctions pures : aucune dépendance au navigateur ni au serveur, testables
// en Node (voir tools/tr-import/check.mjs).
//
// Principes :
// - Chaque ligne du relevé porte un transaction_id unique : il devient l'external_id de
//   l'opération, ce qui rend l'import rejouable (même fichier importé deux fois = rien de neuf).
// - Les achats et ventes de titres ne sont PAS des dépenses : l'argent reste dans le patrimoine.
//   Ils partent dans `trades` (positions), pas dans les opérations.
// - Montant effectif d'une ligne d'espèces = amount + fee + tax (les frais et l'impôt sont dans
//   des colonnes à part, négatifs). Ex. intérêts 1,37 € avec 0,42 € prélevés = gain de 0,95 €.

export const TR_REQUIRED_COLUMNS = ["date", "account_type", "category", "type", "amount", "transaction_id"];

// Libellés lisibles des sous-comptes Trade Republic (colonne account_type).
export const TR_ACCOUNT_LABELS = {
  DEFAULT: "Compte espèces",
  PEA: "PEA",
  SECURITIES: "Compte-titres",
  CTO: "Compte-titres",
};
export function trAccountLabel(key) {
  return TR_ACCOUNT_LABELS[key] || key.charAt(0) + key.slice(1).toLowerCase();
}

// ---------- CSV ----------

// Parseur CSV minimal mais correct : guillemets, guillemets doublés, virgules et retours à la
// ligne dans les champs. L'export Trade Republic met tout entre guillemets.
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  const s = text.replace(/^﻿/, ""); // marque d'ordre des octets éventuelle
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((v) => v !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v !== "")) rows.push(row);
  return rows;
}

// Renvoie les lignes sous forme d'objets { colonne: valeur }, ou lève une erreur lisible si le
// fichier n'est pas un export Trade Republic.
export function parseTradeRepublicCsv(text) {
  const table = parseCsv(text);
  if (table.length === 0) throw new Error("Le fichier est vide.");
  const header = table[0].map((h) => h.trim());
  const missing = TR_REQUIRED_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length) throw new Error(`Ce fichier ne ressemble pas à un export Trade Republic (colonnes manquantes : ${missing.join(", ")}).`);
  return table.slice(1).map((cells) => Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? "").trim()])));
}

// ---------- Classement des lignes ----------

const num = (v) => {
  if (v === undefined || v === null || v === "") return 0;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n) => Math.round(n * 100) / 100;

// Une contrepartie « personne » (toi, un proche) = virement entre comptes ; une entreprise
// (PayPal, un marchand) = vraie entrée ou sortie d'argent. Simple heuristique, modifiable ligne
// par ligne dans l'écran d'import.
const COMPANY_RE = /\b(s\.?a\.?s?|s\.?a\.?r\.?l|s\.?c\.?a|sca|gmbh|ag|ltd|limited|inc|llc|bv|nv|plc|bank|banque|paypal|amazon|europe|cie|group|groupe|services?)\b/i;
export function looksLikePerson(name) {
  return Boolean(name) && !COMPANY_RE.test(name);
}

// Codes MCC (type de commerce des paiements par carte) vers les catégories de Finelio.
const MCC_CATEGORIES = [
  [[5411, 5412, 5422, 5441, 5451, 5499], "Courses"],
  [[5462], "Boulangerie"],
  [[5812], "Restaurants"],
  [[5814], "Fast-food"],
  [[5813], "Sorties"],
  [[5541, 5542, 5552], "Carburant"],
  [[4111, 4112, 4121, 4131, 4789], "Transports en commun"],
  [[7523], "Stationnement"],
  [[5912], "Pharmacie"],
  [[8011, 8021, 8031, 8041, 8042, 8043, 8049, 8050, 8062, 8071, 8099], "Médecin"],
  [[5611, 5621, 5631, 5651, 5661, 5691, 5699], "Vêtements"],
  [[5045, 5732, 5734, 5946], "High-tech"],
  [[5942, 5994], "Lecture"],
  [[4899, 5815], "Streaming"],
  [[5816], "Jeux vidéo"],
  [[7832, 7922, 7929], "Spectacles"],
  [[4511, 4411, 4722], "Billets"],
  [[7011], "Hébergement"],
  [[5977, 7230, 7298], "Beauté"],
  [[5941, 7941, 7997], "Sport"],
  [[5200, 5211, 5231, 5251], "Bricolage"],
  [[5712, 5719], "Mobilier"],
  [[4812, 4814], "Internet"],
  [[5992, 5947], "Cadeaux"],
  [[5995, 742], "Animaux"],
  [[5311, 5331, 5399], "Shopping"],
];
export function categoryForMcc(mcc) {
  const code = Number(mcc);
  if (!code) return null;
  if (code >= 3000 && code <= 3299) return "Billets"; // compagnies aériennes
  if (code >= 3501 && code <= 3999) return "Hébergement"; // hôtels
  const hit = MCC_CATEGORIES.find(([codes]) => codes.includes(code));
  return hit ? hit[1] : null;
}

// Choisit, parmi les catégories de l'utilisateur, la première qui existe dans la liste voulue
// (insensible à la casse). Repli : la première catégorie de l'utilisateur.
export function pickCategory(wanted, available) {
  const byLower = new Map(available.map((c) => [c.toLowerCase(), c]));
  for (const w of wanted) {
    if (!w) continue;
    const hit = byLower.get(w.toLowerCase());
    if (hit) return hit;
  }
  return available[0] || "";
}

const isTrade = (r) => r.category === "TRADING" || ((r.type === "BUY" || r.type === "SELL") && r.symbol);

// Associe chaque TRANSFER_OUT sans contrepartie à son TRANSFER_IN jumeau (même montant, à
// quelques secondes d'écart, sur un autre sous-compte) : c'est un mouvement interne à Trade
// Republic, ex. « Versement PEA » du compte espèces vers le PEA. Renvoie Map(idSortie → ligneEntrée).
function pairInternalTransfers(rows) {
  const pairs = new Map();
  const used = new Set();
  const ins = rows.filter((r) => r.type === "TRANSFER_IN" && !r.counterparty_name);
  for (const out of rows) {
    if (out.type !== "TRANSFER_OUT" || out.counterparty_name) continue;
    const tOut = Date.parse(out.datetime || out.date);
    const match = ins.find((r) => !used.has(r.transaction_id)
      && r.account_type !== out.account_type
      && Math.abs(num(r.amount) + num(out.amount)) < 0.005
      && Math.abs(Date.parse(r.datetime || r.date) - tOut) < 5 * 60 * 1000);
    if (match) { used.add(match.transaction_id); pairs.set(out.transaction_id, match); }
  }
  return { pairs, pairedIns: used };
}

// Construit le plan d'import.
// ctx = {
//   accountFor: { DEFAULT: "Trade Republic", PEA: "PEA", ... }   noms de comptes Finelio choisis
//   externalAccount: "Compte courant"   compte d'où viennent / où vont tes virements perso
//   categories: ["Courses", ...]        noms de catégories existants
// }
// Renvoie { operations, trades, accountKeys } — chaque opération garde sa ligne source (raw).
export function buildImportPlan(rows, ctx) {
  const { accountFor = {}, externalAccount = "", categories = [] } = ctx;
  const cat = (...wanted) => pickCategory(wanted, categories);
  const accountKeys = [...new Set(rows.map((r) => r.account_type).filter(Boolean))];
  const acc = (key) => accountFor[key] || "";
  const { pairs, pairedIns } = pairInternalTransfers(rows);
  const operations = [];
  const trades = [];
  const op = (r, fields) => operations.push({ externalId: r.transaction_id, date: r.date, accountKey: r.account_type, notes: null, payment: "Virement", ...fields, amount: round2(fields.amount) });

  // Ordre chronologique : nécessaire pour le prix de revient moyen des ventes.
  const sorted = [...rows].sort((a, b) => (a.datetime || a.date).localeCompare(b.datetime || b.date));

  for (const r of sorted) {
    if (!r.transaction_id || pairedIns.has(r.transaction_id)) continue;
    const amount = num(r.amount);
    const fee = num(r.fee);
    const tax = num(r.tax);
    const net = amount + fee + tax;
    const who = r.counterparty_name || "";

    if (isTrade(r)) {
      const shares = Math.abs(num(r.shares));
      const side = r.type === "SELL" || amount > 0 ? "SELL" : "BUY";
      if (shares > 0 && r.symbol) {
        trades.push({
          externalId: r.transaction_id, date: r.date, accountKey: r.account_type, compte: acc(r.account_type),
          isin: r.symbol, name: r.name || r.symbol, assetClass: r.asset_class || null,
          side, shares, price: num(r.price), amount: round2(Math.abs(amount)), fee: round2(Math.abs(fee)),
        });
      }
      // Les frais et l'impôt d'un ordre sont de vraies dépenses (l'argent quitte le patrimoine).
      if (fee || tax) {
        op({ ...r, transaction_id: `${r.transaction_id}:frais` }, {
          type: "Dépense", title: `Frais ${side === "BUY" ? "d'achat" : "de vente"} ${r.name || r.symbol}`,
          amount: Math.abs(fee + tax), compte: acc(r.account_type), category: cat("Frais bancaires", "Finances"),
          kind: "frais",
        });
      }
      continue;
    }

    if (Math.abs(net) < 0.005) continue; // ligne à 0 € (rien à compter)

    // Mouvement interne à Trade Republic (compte espèces → PEA…).
    if (pairs.has(r.transaction_id)) {
      const dest = pairs.get(r.transaction_id);
      op(r, {
        type: "Virement", title: r.description || "Versement", amount: Math.abs(amount),
        compte: acc(r.account_type), compteDestination: acc(dest.account_type), category: "",
        kind: "interne", accountKeyDest: dest.account_type,
      });
      continue;
    }

    // Virements avec une contrepartie : entre tes comptes si c'est une personne, sinon vrai flux.
    if (/^TRANSFER/.test(r.type) && who) {
      const inbound = net > 0;
      if (looksLikePerson(who)) {
        op(r, {
          type: "Virement", title: inbound ? `Virement depuis ${who}` : `Virement vers ${who}`, amount: Math.abs(net),
          compte: inbound ? externalAccount : acc(r.account_type),
          compteDestination: inbound ? acc(r.account_type) : externalAccount,
          category: "", kind: "perso", counterparty: who,
        });
      } else {
        op(r, {
          type: inbound ? "Gain" : "Dépense", title: who, amount: Math.abs(net), compte: acc(r.account_type),
          category: inbound ? cat("Remboursements", "Revenus") : cat("Finances", "Shopping"), kind: "tiers", counterparty: who,
        });
      }
      continue;
    }

    if (r.type === "INTEREST_PAYMENT") {
      op(r, {
        type: net > 0 ? "Gain" : "Dépense", title: "Intérêts Trade Republic", amount: Math.abs(net), compte: acc(r.account_type),
        category: cat("Placements", "Revenus"), kind: "interets",
        notes: tax ? `Brut ${amount.toFixed(2).replace(".", ",")} €, prélèvement ${Math.abs(tax).toFixed(2).replace(".", ",")} €` : null,
      });
      continue;
    }

    if (/MARKETING|BONUS|REWARD|SAVEBACK|REFERRAL/.test(r.type) && net > 0) {
      op(r, { type: "Gain", title: r.description ? `Prime : ${r.description}` : "Prime Trade Republic", amount: net, compte: acc(r.account_type), category: cat("Cadeaux reçus", "Placements", "Revenus"), kind: "prime" });
      continue;
    }

    if (/FEE/.test(r.type)) {
      op(r, { type: "Dépense", title: r.description || "Frais Trade Republic", amount: Math.abs(net), compte: acc(r.account_type), category: cat("Frais bancaires", "Finances"), kind: "frais", payment: "Carte bancaire" });
      continue;
    }

    if (/TAX/.test(r.type)) {
      op(r, { type: net > 0 ? "Gain" : "Dépense", title: r.description || "Impôt", amount: Math.abs(net), compte: acc(r.account_type), category: cat("Impôts", "Finances"), kind: "impot" });
      continue;
    }

    // Paiements par carte (et remboursements carte).
    if (r.category === "CARD" || /CARD/.test(r.type) || r.mcc_code) {
      const title = who || r.name || r.description || "Paiement carte";
      op(r, {
        type: net < 0 ? "Dépense" : "Gain", title, amount: Math.abs(net), compte: acc(r.account_type), payment: "Carte bancaire",
        category: net < 0 ? cat(categoryForMcc(r.mcc_code), "Shopping") : cat("Remboursements", "Revenus"), kind: "carte",
      });
      continue;
    }

    // Type inconnu : on se fie au signe, et on le signale pour vérification.
    op(r, {
      type: net < 0 ? "Dépense" : "Gain", title: who || r.description || r.type, amount: Math.abs(net), compte: acc(r.account_type),
      category: net < 0 ? cat("Finances") : cat("Revenus"), kind: "inconnu",
    });
  }

  // Une vente change le patrimoine du montant de la plus-value (ou moins-value) réalisée : le
  // solde du compte, qui compte les titres à leur prix d'achat, doit l'intégrer.
  for (const { trade, gain } of realizedGains(ctx.existingTrades || [], trades)) {
    operations.push({
      externalId: `${trade.externalId}:pv`, date: trade.date, accountKey: trade.accountKey, payment: "Virement", notes: null,
      type: gain > 0 ? "Gain" : "Dépense", title: `${gain > 0 ? "Plus" : "Moins"}-value ${trade.name}`, amount: Math.abs(gain),
      compte: trade.compte, category: cat("Placements", "Revenus", "Finances"), kind: "plus-value",
    });
  }

  return { operations, trades, accountKeys };
}

// Repère ce qui est déjà dans Finelio : même external_id (déjà importé), ou une opération saisie
// à la main qui lui ressemble (même type, même montant, à 3 jours près, même compte) — typiquement
// le virement vers Trade Republic que tu as déjà noté. Ces lignes sont décochées par défaut.
export function markExisting(operations, existing) {
  const byExternal = new Set(existing.filter((t) => t.externalId).map((t) => t.externalId));
  const claimed = new Set();
  const DAY = 86400000;
  return operations.map((o) => {
    if (byExternal.has(o.externalId)) return { ...o, status: "importe" };
    const twin = existing.find((t) => !t.externalId && !claimed.has(t.id)
      && t.type === o.type
      && Math.abs(Number(t.amount) - o.amount) < 0.005
      && Math.abs(Date.parse(t.date) - Date.parse(o.date)) <= 3 * DAY
      && (o.type === "Virement"
        ? [t.compte, t.compteDestination].some((n) => n && [o.compte, o.compteDestination].includes(n))
        : t.compte === o.compte));
    if (twin) { claimed.add(twin.id); return { ...o, status: "doublon", twinTitle: twin.title }; }
    return { ...o, status: "nouveau" };
  });
}

// ---------- Positions ----------

// Agrège les achats/ventes en positions, au prix de revient moyen pondéré (méthode fiscale
// française du PEA/CTO). trades : [{ compte, isin, name, side, shares, amount, date }].
export function computePositions(trades) {
  const map = new Map();
  const sorted = [...trades].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  for (const t of sorted) {
    const key = `${t.compte}|${t.isin}`;
    const p = map.get(key) || { compte: t.compte, isin: t.isin, name: t.name, assetClass: t.assetClass || null, shares: 0, cost: 0, realized: 0, lastPrice: 0 };
    const shares = Number(t.shares);
    const amount = Number(t.amount);
    if (t.side === "BUY") { p.shares += shares; p.cost += amount; }
    else if (p.shares > 0) {
      const avg = p.cost / p.shares;
      const sold = Math.min(shares, p.shares);
      p.realized += amount - avg * sold;
      p.cost -= avg * sold;
      p.shares -= sold;
    }
    if (Number(t.price) > 0) p.lastPrice = Number(t.price);
    p.name = t.name || p.name;
    map.set(key, p);
  }
  return [...map.values()]
    .map((p) => ({ ...p, shares: Math.round(p.shares * 1e8) / 1e8, cost: round2(p.cost), realized: round2(p.realized) }))
    .filter((p) => p.shares > 1e-8);
}

// Prix de revient moyen d'un titre juste avant une vente, pour chiffrer la plus-value réalisée au
// moment de l'import. existingTrades = achats/ventes déjà en base, newTrades = ceux du fichier.
export function realizedGains(existingTrades, newTrades) {
  const all = [...existingTrades.map((t) => ({ ...t, _old: true })), ...newTrades];
  all.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const state = new Map();
  const gains = [];
  for (const t of all) {
    const key = `${t.compte}|${t.isin}`;
    const s = state.get(key) || { shares: 0, cost: 0 };
    if (t.side === "BUY") { s.shares += Number(t.shares); s.cost += Number(t.amount); }
    else if (s.shares > 0) {
      const sold = Math.min(Number(t.shares), s.shares);
      const avg = s.cost / s.shares;
      const gain = round2(Number(t.amount) - avg * sold);
      s.cost -= avg * sold; s.shares -= sold;
      if (!t._old && Math.abs(gain) >= 0.01) gains.push({ trade: t, gain });
    }
    state.set(key, s);
  }
  return gains;
}
