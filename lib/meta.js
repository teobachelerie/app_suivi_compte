import { supabase } from "./db";
import { getUserPlan } from "./billing";
import { DEFAULT_PAYMENTS, TIER_RANK } from "./constants";

// Lit les comptes avec is_core (migration 019). Tant que la migration n'a pas été exécutée, la
// colonne n'existe pas : on relit sans elle plutôt que de casser l'app et les Raccourcis.
async function selectAccounts(userId) {
  const withCore = await supabase.from("accounts").select("id, name, bank_id, is_core").eq("archived", false).eq("user_id", userId).order("created_at", { ascending: true });
  if (!withCore.error || !/is_core/.test(withCore.error.message || "")) return withCore;
  return supabase.from("accounts").select("id, name, bank_id").eq("archived", false).eq("user_id", userId).order("created_at", { ascending: true });
}

export async function getSchema(userId) {
  const [{ data: categories, error: catErr }, { data: accounts, error: accErr }, plan, { data: archivedAccounts }] = await Promise.all([
    supabase.from("categories").select("id, name, color, parent_id, tier, icon, is_fallback").eq("archived", false).eq("user_id", userId).order("created_at", { ascending: true }),
    selectAccounts(userId),
    getUserPlan(userId),
    // Comptes archivés (fermés) : absents des choix et des Raccourcis, listés seulement dans
    // Réglages › Archives. Leurs opérations restent dans l'historique.
    supabase.from("accounts").select("id, name, bank_id").eq("archived", true).eq("user_id", userId).order("name", { ascending: true }),
  ]);
  if (catErr) throw new Error(catErr.message);
  if (accErr) throw new Error(accErr.message);

  // Une catégorie sans palier (tier = null) est une catégorie "historique" créée avant la
  // taxonomie fixe — toujours visible pour son propriétaire, jamais restreinte. Une catégorie de
  // la taxonomie n'est visible que si son palier est couvert par celui de l'utilisateur.
  const visibleCategories = categories.filter((c) => !c.tier || TIER_RANK[c.tier] <= TIER_RANK[plan.tier]);

  // Structure hiérarchique pour le Raccourci iOS : la liste des familles, puis pour chaque
  // famille la liste de ses sous-catégories AVEC LA FAMILLE ELLE-MÊME EN PREMIER (choisir ce
  // premier élément = appliquer la famille seule, sans sous-catégorie précise) — exactement le
  // même principe que le sélecteur de catégorie de l'app.
  const families = visibleCategories.filter((c) => !c.parent_id);
  const subcategoriesByFamily = {};
  families.forEach((fam) => {
    const subs = visibleCategories.filter((c) => c.parent_id === fam.id).map((c) => c.name);
    subcategoriesByFamily[fam.name] = [fam.name, ...subs].join(",");
  });

  return {
    categories: visibleCategories, accounts, archivedAccounts: archivedAccounts || [], payments: DEFAULT_PAYMENTS,
    // Versions "texte simple" pour le Raccourci iOS : une chaîne unique, noms séparés par des
    // virgules, à découper avec le bloc "Découper le texte" — plus fiable dans l'éditeur Raccourcis
    // que d'extraire une clé sur chaque élément d'une liste de dictionnaires.
    categoryNames: visibleCategories.map((c) => c.name).join(","),
    categoryFamilies: families.map((c) => c.name).join(","),
    categorySubcategoriesByFamily: JSON.stringify(subcategoriesByFamily),
    accountNames: accounts.map((a) => a.name).join(","),
    paymentNames: DEFAULT_PAYMENTS.join(","),
  };
}

// `options`: tableau de { id?, name } représentant l'état final voulu pour "categories" ou
// "accounts" de CET utilisateur (propertyName: "Category" ou "Compte", pour rester compatible
// avec l'appel existant côté front). Un id transmis renomme la ligne en place (donc les
// transactions déjà liées affichent le nouveau nom automatiquement, via la jointure). Sans id,
// une nouvelle ligne est créée. Une ligne existante absente du tableau est archivée (pas
// supprimée) : elle disparaît des choix futurs, mais les transactions qui la référencent encore
// l'affichent normalement.
export async function updateSelectOptions(userId, propertyName, options) {
  const table = propertyName === "Category" ? "categories" : "accounts";

  const { data: current, error: readErr } = await supabase.from(table).select("id").eq("archived", false).eq("user_id", userId);
  if (readErr) throw new Error(readErr.message);

  const keptIds = new Set(options.filter((o) => o.id).map((o) => o.id));
  const toArchive = current.filter((row) => !keptIds.has(row.id)).map((row) => row.id);
  const toRename = options.filter((o) => o.id);
  const toCreate = options.filter((o) => !o.id);

  if (table === "accounts" && toCreate.length) {
    const plan = await getUserPlan(userId);
    const futureTotal = current.length - toArchive.length + toCreate.length;
    if (plan.limits.accounts !== null && futureTotal > plan.limits.accounts) {
      throw new Error(`Palier ${plan.limits.label} : ${plan.limits.accounts} compte(s) maximum. Passe à un palier supérieur pour en ajouter davantage.`);
    }
  }

  if (toArchive.length) {
    const { error } = await supabase.from(table).update({ archived: true }).in("id", toArchive).eq("user_id", userId);
    if (error) throw new Error(error.message);
  }
  for (const o of toRename) {
    // .eq("user_id", userId) empêche de renommer la ligne d'un autre utilisateur en devinant son id.
    const { error } = await supabase.from(table).update({ name: o.name }).eq("id", o.id).eq("user_id", userId);
    if (error) throw new Error(error.message);
  }
  if (toCreate.length) {
    const { error } = await supabase.from(table).insert(toCreate.map((o) => ({ name: o.name, user_id: userId })));
    if (error) throw new Error(error.message);
  }
  return true;
}

export async function updateCategoryColor(userId, id, color) {
  const plan = await getUserPlan(userId);
  if (!plan.limits.customColors) throw new Error(`Palier ${plan.limits.label} : les couleurs personnalisées ne sont pas incluses. Passe à un palier supérieur pour en profiter.`);
  const { error } = await supabase.from("categories").update({ color }).eq("id", id).eq("user_id", userId);
  if (error) throw new Error(error.message);
  return true;
}

export async function updateAccountBank(userId, id, bankId) {
  const { error } = await supabase.from("accounts").update({ bank_id: bankId }).eq("id", id).eq("user_id", userId);
  if (error) throw new Error(error.message);
  return true;
}

// Marque un compte comme principal (carte de l'accueil) ou non. Filtré par userId : un id deviné ne
// permet pas de toucher le compte d'un autre utilisateur.
export async function updateAccountCore(userId, id, isCore) {
  const { error } = await supabase.from("accounts").update({ is_core: Boolean(isCore) }).eq("id", id).eq("user_id", userId);
  if (error) throw new Error(error.message);
  return true;
}

// Archive (ferme) ou réactive un compte. Archiver ne supprime rien : les opérations restent liées
// au compte et visibles dans l'historique. Réactiver compte dans la limite de comptes du palier.
export async function updateAccountArchived(userId, id, archived) {
  if (!archived) {
    const plan = await getUserPlan(userId);
    if (plan.limits.accounts !== null) {
      const { count, error } = await supabase.from("accounts").select("id", { count: "exact", head: true }).eq("archived", false).eq("user_id", userId);
      if (error) throw new Error(error.message);
      if (count >= plan.limits.accounts) throw new Error(`Palier ${plan.limits.label} : ${plan.limits.accounts} compte(s) actif(s) maximum. Archive un autre compte ou passe à un palier supérieur.`);
    }
  }
  const { error } = await supabase.from("accounts").update({ archived: Boolean(archived) }).eq("id", id).eq("user_id", userId);
  if (error) throw new Error(error.message);
  return true;
}
