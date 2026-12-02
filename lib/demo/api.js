// API simulée du mode démo (npm run demo) : mêmes réponses que les routes /api/*, gardées en
// mémoire dans l'onglet. Aucune base, aucun réseau. Recharger la page remet les données d'origine.
// Jamais embarquée en production : lib/api.js ne l'importe que si NEXT_PUBLIC_DEMO vaut "1".
import seed from "./data.json";
import { computePositions } from "../tradeRepublic";

const state = JSON.parse(JSON.stringify(seed));
state.trades = [{ externalId: "demo-tr-1", compte: "PEA", date: state.txs[0]?.date || "2026-12-02", isin: "FR001400U5Q4", name: "Pea Monde MSCI World EUR (Acc)", assetClass: "FUND", side: "BUY", shares: 7, price: 6.299, amount: 44.09, fee: 0 }];
state.importedIds = [];
let nextId = 1;
const newId = (p) => `${p}-demo${nextId++}`;
const pause = () => new Promise((r) => setTimeout(r, 120)); // un léger délai, comme un vrai réseau

function patchItem(list, id, body) {
  const i = list.findIndex((x) => x.id === id);
  if (i > -1) list[i] = { ...list[i], ...body };
  return list[i] || {};
}

async function handle(url, options = {}) {
  const m = (options.method || "GET").toUpperCase();
  const body = options.body || {};
  const [p] = url.split("?");
  const id = p.split("/").pop();

  if (p === "/api/transactions" && m === "GET") return state.txs;
  if (p === "/api/transactions" && m === "POST") {
    // L'id passe après le corps : la feuille de saisie envoie « id: undefined » à la création, qui
    // écrasait l'id généré (transaction sans id, donc rouverte en ajout et dupliquée à l'enregistrement).
    const t = { tags: [], splits: null, notes: null, compteDestination: null, ...body, id: newId("tx") };
    state.txs.unshift(t);
    return t;
  }
  if (p.startsWith("/api/transactions/") && m === "PATCH") return patchItem(state.txs, id, body);
  if (p.startsWith("/api/transactions/") && m === "DELETE") { state.txs = state.txs.filter((t) => t.id !== id); return { ok: true }; }

  if (p === "/api/meta" && m === "GET") return state.meta;
  if (p === "/api/meta" && m === "PATCH") {
    // Même logique que updateSelectOptions : un id garde la ligne (renommée), sans id elle est créée.
    const key = body.property === "Category" ? "categories" : "accounts";
    state.meta[key] = body.options.map((o) => {
      const prev = state.meta[key].find((x) => x.id === o.id);
      return prev ? { ...prev, name: o.name } : { id: newId(key === "categories" ? "cat" : "acc"), name: o.name, color: null, parent_id: null, bank_id: null };
    });
    return { ok: true };
  }
  if (p.startsWith("/api/accounts/") && m === "PATCH") {
    const a = state.meta.accounts.find((x) => x.id === id);
    if (a && body.bankId !== undefined) a.bank_id = body.bankId;
    if (a && body.isCore !== undefined) a.is_core = body.isCore;
    if (body.archived === true && a) {
      state.meta.accounts = state.meta.accounts.filter((x) => x.id !== id);
      state.meta.archivedAccounts = [...(state.meta.archivedAccounts || []), a];
    }
    if (body.archived === false) {
      const back = (state.meta.archivedAccounts || []).find((x) => x.id === id);
      if (back) { state.meta.archivedAccounts = state.meta.archivedAccounts.filter((x) => x.id !== id); state.meta.accounts.push(back); }
    }
    return { ok: true };
  }
  if (p.startsWith("/api/categories/") && m === "PATCH") { patchItem(state.meta.categories, id, body); return { ok: true }; }

  for (const [route, key, prefix] of [["/api/subscriptions", "subs", "sub"], ["/api/goals", "goals", "goal"], ["/api/budgets", "budgets", "bud"], ["/api/category-rules", "rules", "rule"], ["/api/api-keys", "keys", "key"]]) {
    if (p === route && m === "GET") return state[key];
    if (p === route && m === "POST") {
      const item = { active: true, ...body, id: newId(prefix) }; // même raison : un id vide du corps ne doit pas gagner
      state[key].push(item);
      return key === "keys" ? { token: "eak_demo_fictif" } : item;
    }
    if (p.startsWith(`${route}/`) && m === "PATCH") return patchItem(state[key], id, body);
    if (p.startsWith(`${route}/`) && m === "DELETE") { state[key] = state[key].filter((x) => x.id !== id); return { ok: true }; }
  }

  // Placements fictifs : un ETF sur le PEA de démo, cours figé (aucun appel réseau en démo).
  if (p === "/api/investments" && m === "GET") {
    const positions = computePositions(state.trades).map((x) => {
      const price = x.isin === "FR001400U5Q4" ? 6.342 : x.lastPrice;
      const value = Math.round(x.shares * price * 100) / 100;
      return { ...x, price, priceSource: "marche", quotedAt: new Date().toISOString(), value, gain: Math.round((value - x.cost) * 100) / 100 };
    });
    return { ready: true, trades: state.trades, positions, importedIds: state.importedIds };
  }
  if (p === "/api/investments/import" && m === "POST") {
    let imported = 0;
    let trades = 0;
    for (const o of body.operations || []) {
      if (state.importedIds.includes(o.externalId)) continue;
      state.importedIds.push(o.externalId);
      state.txs.unshift({ tags: ["Trade Republic"], splits: null, ...o, id: newId("tx") });
      imported++;
    }
    for (const t of body.trades || []) {
      if (state.trades.some((x) => x.externalId === t.externalId)) continue;
      state.trades.push(t);
      trades++;
    }
    return { imported, trades, skipped: 0, errors: [] };
  }

  if (p === "/api/billing/plan") return state.plan;
  if (p === "/api/onboarding/complete") return { ok: true };
  if (p === "/api/transactions/import") return { imported: 0, errors: ["Import désactivé en mode démo."] };
  throw new Error("Indisponible en mode démo.");
}

// Authentification factice : toujours connecté avec l'utilisateur fictif.
const session = { access_token: "demo", user: seed.user };
export const demoAuth = {
  getSession: async () => ({ data: { session } }),
  onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
  signOut: async () => ({ error: null }),
  signInWithPassword: async () => ({ data: { session }, error: null }),
  signUp: async () => ({ data: { session }, error: null }),
  resetPasswordForEmail: async () => ({ error: null }),
  updateUser: async () => ({ data: {}, error: null }),
  resend: async () => ({ error: null }),
};

// Chaque réponse est une copie, comme après un vrai aller-retour réseau. Renvoyer les tableaux
// internes faisait partager le même objet à React et à l'API : un ajout (unshift) apparaissait
// alors deux fois dans la liste.
export async function demoApi(url, options) {
  await pause();
  const res = await handle(url, options);
  return res === undefined ? res : structuredClone(res);
}
