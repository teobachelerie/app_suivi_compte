import React, { useState, useMemo, useEffect, useCallback, useRef } from "react";
import {
  Search, Settings, Plus, X, ShoppingBag, ChevronDown, ChevronRight, RefreshCw, Target, TrendingUp, SlidersHorizontal,
  Home as HomeIcon, List, PieChart as PieChartIcon, ArrowDownLeft, ArrowUpRight, ArrowUp, ArrowDown,
} from "lucide-react";

// authLink doit rester importé en premier : il lit le fragment d'URL du lien email avant que
// supabase-js ne l'efface (voir lib/authLink.js).
import { RECOVERY_LINK, LINK_ERROR } from "../lib/authLink";
import { api } from "../lib/api";
import { supabaseClient } from "../lib/supabaseClient";
import { CATEGORY_ICON, PERIODS, DASHBOARD_LIMIT, LEGACY_CORE_NAMES, BANK_PRESETS } from "../lib/constants";
import { fmtEUR, fmtDateHeader, fmtTodayHeader, periodLabel, buildChart, fmtBucketLabel, inPeriod, categoryColor, paletteColor, categoryIconUrl, categoryIcon } from "../lib/format";

import { Card, Divider, Amount, ProgressBar } from "../components/ui/Primitives";
import { ListRow } from "../components/ui/ListRow";
import { NavBar, TabBar } from "../components/ui/Navigation";
import { StatTile, SegmentedControl, PeriodChips } from "../components/ui/Selectors";
import { OptionSheet } from "../components/ui/Sheets";
import { TransactionSheet } from "../components/TransactionSheet";
import { BucketChart } from "../components/ui/BucketChart";
import { Chip } from "../components/ui/Chip";
import { BottomSheet } from "../components/ui/BottomSheet";
import { Button } from "../components/ui/Button";
import { PickerField } from "../components/ui/PickerField";

const ACTIVITE_SORTS = [
  { value: "recent", label: "Plus récentes" },
  { value: "ancien", label: "Plus anciennes" },
  { value: "montant-desc", label: "Montant le plus élevé" },
  { value: "montant-asc", label: "Montant le plus faible" },
];
import { AccountCardStack, SavingsCard, BankBadge } from "../components/AccountCardStack";
import { GoalsScreen } from "../components/GoalsScreen";
import { PeaSimulatorScreen } from "../components/PeaSimulatorScreen";
import { ReglagesScreen } from "../components/ReglagesScreen";
import { SubscriptionsScreen } from "../components/SubscriptionsScreen";
import { AuthScreen } from "../components/AuthScreen";
import { ResetPasswordScreen } from "../components/ResetPasswordScreen";
import { Onboarding } from "../components/Onboarding";
import { Tutorial } from "../components/Tutorial";
import { Toast } from "../components/Toast";
import { LoadingScreen } from "../components/LoadingScreen";
import { BudgetSheet } from "../components/BudgetSheet";
import { TradeRepublicImportScreen } from "../components/TradeRepublicImportScreen";
import { PositionsCard } from "../components/PositionsCard";
import { haptic } from "../lib/haptics";
import { useAnimatedNumber } from "../lib/useAnimatedNumber";
import { useIntroDone } from "../lib/intro";
import { detectRecurring, monthSpendByFamily, budgetStatus, crossedThreshold, previousWindow, COMPARE_LABEL, percentChange } from "../lib/insights";

// Variante de l'écran de chargement après connexion : "skeleton" | "shimmer" | "logo".
const LOADING_VARIANT = "skeleton";
// Insère un élément à une position donnée sans muter le tableau (remise en place après annulation).
const insertAt = (arr, item, index) => [...arr.slice(0, index), item, ...arr.slice(index)];

export default function Home() {
  const [session, setSession] = useState(undefined); // undefined = vérification en cours, null = déconnecté
  // true tant que l'utilisateur, arrivé par le lien « mot de passe oublié », n'a pas choisi son nouveau
  // mot de passe. Initialisé à false puis posé dans l'effet : lire window pendant le rendu ferait
  // diverger le HTML pré-rendu et le premier rendu navigateur.
  const [recovery, setRecovery] = useState(false);

  useEffect(() => {
    if (RECOVERY_LINK) setRecovery(true);
    supabaseClient.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = supabaseClient.auth.onAuthStateChange((event, s) => {
      if (event === "PASSWORD_RECOVERY") setRecovery(true);
      setSession(s);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  if (session === undefined) {
    return <LoadingScreen variant={LOADING_VARIANT} data={false} />;
  }
  if (recovery && session) {
    return (
      <ResetPasswordScreen
        onDone={() => setRecovery(false)}
        onCancel={() => { setRecovery(false); supabaseClient.auth.signOut(); }}
      />
    );
  }
  if (!session) {
    return <AuthScreen initialError={LINK_ERROR} />;
  }
  return <ExpensesApp session={session} />;
}

function ExpensesApp({ session }) {
  // Un virement doit apparaître dans l'historique des DEUX comptes qu'il relie, pas seulement le
  // compte source — sinon l'argent reçu par le compte cible n'a aucune ligne pour l'expliquer.
  // Icône réelle (SVG) de la catégorie si la taxonomie en fournit une pour ce nom — sinon null,
  // et l'icône Lucide générique prend le relais (catégories historiques, sans icône dédiée).
  function categoryIconFor(name) {
    return categoryIcon(categories, name);
  }

  function touchesAccount(t, accountName) {
    return t.compte === accountName || t.compteDestination === accountName;
  }

  function txSubtitle(t) {
    if (t.type === "Virement") return `${t.compte} → ${t.compteDestination}`;
    let s = t.splits?.length ? "Fractionné" : t.category;
    if (t.tags?.length) s += " · " + t.tags.map((tag) => `#${tag}`).join(" ");
    return s;
  }

  const onboardingKey = `expenses-onboarding-seen-${session.user.id}`;
  // Mode démo : ?presentation dans l'adresse rejoue la présentation (retiré du build de production).
  const forcePresentation = process.env.NEXT_PUBLIC_DEMO === "1" && typeof window !== "undefined" && window.location.search.includes("presentation");
  const [showOnboarding, setShowOnboarding] = useState(() => {
    if (typeof window === "undefined") return false;
    return forcePresentation || !window.localStorage.getItem(onboardingKey);
  });
  function dismissOnboarding() {
    if (typeof window !== "undefined") window.localStorage.setItem(onboardingKey, "1");
    setShowOnboarding(false);
    api("/api/onboarding/complete", { method: "POST" }).catch(() => {}); // best-effort : le localStorage suffit pour cette session, le serveur prend le relais pour les suivantes
  }

  // Après la présentation : le bouton « + » pulse jusqu'au premier ajout (rien de critique, état de
  // la session seulement). Le Raccourci peut aussi être ouvert directement depuis la présentation.
  const [addHint, setAddHint] = useState(false);
  const [reglagesSection, setReglagesSection] = useState(null);
  // Tutoriel des éléments importants, juste après la configuration (ou relancé depuis Réglages).
  const [showTutorial, setShowTutorial] = useState(false);
  function startTutorial() {
    setSavingsDetailAccount(null); setShowGoals(false); setShowSubscriptions(false); setShowSimulator(false);
    setView("dashboard"); setActiveTab("apercu");
    setTimeout(() => setShowTutorial(true), 450); // laisse l'accueil s'afficher (et l'onboarding se fermer)
  }
  function closeTutorial() {
    setShowTutorial(false);
    setAddHint(true); // à la fin (ou à l'arrêt), le « + » pulse jusqu'au premier ajout
  }
  function handleOnboardingDone(action) {
    dismissOnboarding();
    if (action === "shortcut") { setReglagesSection("Raccourci iOS"); setActiveTab("reglages"); }
    else startTutorial();
  }

  async function handleSignOut() {
    await supabaseClient.auth.signOut();
  }
  async function handleDeleteUserAccount() {
    await api("/api/account/delete", { method: "POST" });
    await supabaseClient.auth.signOut();
  }
  // D.A v3 : thème clair par défaut, sombre en option (Réglages). Même règle que le script de
  // démarrage de _document.js, pour éviter un éclair au premier rendu.
  const [themeMode, setThemeMode] = useState("light");
  useEffect(() => {
    const saved = typeof window !== "undefined" && window.localStorage.getItem("expenses-theme");
    if (saved === "light" || saved === "dark") setThemeMode(saved);
  }, []);
  function toggleThemeMode() {
    setThemeMode((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      if (typeof window !== "undefined") window.localStorage.setItem("expenses-theme", next);
      return next;
    });
  }
  const BG_COLORS = { light: "#E9E6E2", dark: "#161412" };
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.setAttribute("data-theme", themeMode === "dark" ? "dark" : "light");
    const bg = BG_COLORS[themeMode];
    document.body.style.background = bg;
    document.documentElement.style.background = bg;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", bg);
  }, [themeMode]);

  const [defaultPayment, setDefaultPayment] = useState("Carte bancaire");
  const [defaultAccount, setDefaultAccount] = useState("");
  const [showAccountFilter, setShowAccountFilter] = useState(true);
  const [groupBudgetByAccount, setGroupBudgetByAccount] = useState(true);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const p = window.localStorage.getItem("expenses-default-payment");
    const a = window.localStorage.getItem("expenses-default-account");
    const saf = window.localStorage.getItem("expenses-show-account-filter");
    const gba = window.localStorage.getItem("expenses-group-budget-by-account");
    if (p) setDefaultPayment(p);
    if (a) setDefaultAccount(a);
    if (saf !== null) setShowAccountFilter(saf === "true");
    if (gba !== null) setGroupBudgetByAccount(gba === "true");
  }, []);
  function updateDefaultPayment(v) {
    setDefaultPayment(v);
    if (typeof window !== "undefined") window.localStorage.setItem("expenses-default-payment", v);
  }
  function updateDefaultAccount(v) {
    setDefaultAccount(v);
    if (typeof window !== "undefined") window.localStorage.setItem("expenses-default-account", v);
  }
  function updateShowAccountFilter(v) {
    setShowAccountFilter(v);
    if (typeof window !== "undefined") window.localStorage.setItem("expenses-show-account-filter", String(v));
  }
  function updateGroupBudgetByAccount(v) {
    setGroupBudgetByAccount(v);
    if (typeof window !== "undefined") window.localStorage.setItem("expenses-group-budget-by-account", String(v));
  }

  const [transactions, setTransactions] = useState([]);
  const [categories, setCategories] = useState([]); // [{ id, name }]
  const [accounts, setAccounts] = useState([]); // [{ id, name }]
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Distingue "comptes principaux" (Courant/Pro) et "livrets d'épargne" par identifiant
  // plutôt que par nom, pour que renommer un compte ne le fasse pas changer de catégorie.
  const [coreAccountIds, setCoreAccountIds] = useState([]);
  const coreAccountIdsRef = useRef([]);
  useEffect(() => { coreAccountIdsRef.current = coreAccountIds; }, [coreAccountIds]);
  // Source de vérité : accounts.is_core en base (migration 019), car Safari peut effacer le
  // localStorage d'une PWA. Si aucun compte n'est encore marqué, on reprend l'ancien choix
  // (localStorage, puis noms historiques, puis les deux premiers) et on l'enregistre une fois.
  const coreSyncedRef = useRef(false);
  useEffect(() => {
    if (typeof window === "undefined" || accounts.length === 0) return;
    const fromServer = accounts.filter((a) => a.is_core).map((a) => a.id);
    if (fromServer.length > 0) { setCoreAccountIds(fromServer); return; }

    let ids = [];
    try {
      const saved = JSON.parse(window.localStorage.getItem("expenses-core-account-ids") || "[]");
      if (Array.isArray(saved)) ids = saved.filter((id) => accounts.some((a) => a.id === id));
    } catch {}
    if (ids.length === 0) {
      ids = accounts.filter((a) => LEGACY_CORE_NAMES.some((n) => n.toLowerCase() === a.name.toLowerCase())).map((a) => a.id); // « Compte Courant » compte aussi
      if (ids.length === 0) ids = accounts.slice(0, 2).map((a) => a.id); // filet de sécurité si les noms ont déjà divergé
    }
    try { window.localStorage.setItem("expenses-core-account-ids", JSON.stringify(ids)); } catch {} // utile tant que la migration 019 n'est pas passée
    setCoreAccountIds(ids);

    // La colonne n'existe que si la migration 019 a été exécutée : sans elle, rien à enregistrer.
    const serverKnowsCore = accounts.some((a) => "is_core" in a);
    if (!serverKnowsCore || coreSyncedRef.current) return;
    coreSyncedRef.current = true;
    Promise.all(ids.map((id) => api(`/api/accounts/${id}`, { method: "PATCH", body: { isCore: true } })))
      .then(() => setAccounts((prev) => prev.map((a) => (ids.includes(a.id) ? { ...a, is_core: true } : a))))
      .catch(() => { coreSyncedRef.current = false; }); // réessayé au prochain chargement
  }, [accounts]);

  const [activeTab, setActiveTab] = useState("apercu");
  const [view, setView] = useState("dashboard");
  const [savingsDetailAccount, setSavingsDetailAccount] = useState(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [period, setPeriod] = useState("1 mois");
  const [summaryType, setSummaryType] = useState("Dépense");
  const [pressedBucket, setPressedBucket] = useState(null);
  const [filterCategory, setFilterCategory] = useState("Toutes");
  const [filterAccount, setFilterAccount] = useState("Tous");
  const [activiteSort, setActiviteSort] = useState("recent");
  const [showActiviteFilters, setShowActiviteFilters] = useState(false);
  const [activiteFlux, setActiviteFlux] = useState("Tout");

  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState(null);
  const [optionSheet, setOptionSheet] = useState(null);
  useEffect(() => {
    if (typeof document === "undefined") return;
    const anyOverlayOpen = showActiviteFilters || showAdd || !!editing || !!optionSheet;
    document.body.style.overflow = anyOverlayOpen ? "hidden" : "";
    return () => { document.body.style.overflow = ""; };
  }, [showActiviteFilters, showAdd, editing, optionSheet]);
  const [newCatName, setNewCatName] = useState("");
  const [newAccName, setNewAccName] = useState("");
  const [saving, setSaving] = useState(false);

  const [subscriptions, setSubscriptions] = useState([]);
  const [showSubscriptions, setShowSubscriptions] = useState(false);
  const [goals, setGoals] = useState([]);
  const [categoryRules, setCategoryRules] = useState([]);
  const [plan, setPlan] = useState(null); // { tier, limits, stripeStatus, currentPeriodEnd } — null tant que pas chargé
  const [showGoals, setShowGoals] = useState(false);
  const [showSimulator, setShowSimulator] = useState(false);
  const [showTrImport, setShowTrImport] = useState(false);
  // Placements importés (positions avec cours à jour) : { ready, positions, trades, importedIds }.
  const [investments, setInvestments] = useState(null);
  const [archivedAccounts, setArchivedAccounts] = useState([]); // comptes fermés (Réglages › Archives)
  // Un écran secondaire (simulateur, objectifs, abonnements, livret) s'ouvre en haut de page : sans
  // ça il héritait du défilement de l'accueil et sa flèche de retour chevauchait le contenu. En
  // revenant, l'accueil retrouve la position qu'on avait quittée. Changer d'onglet remonte en haut.
  const subScreen = showTrImport ? "tr-import" : showSimulator ? "pea" : showGoals ? "goals" : showSubscriptions ? "subs" : savingsDetailAccount ? `livret-${savingsDetailAccount}` : null;
  const scrollBeforeSubRef = useRef(0);
  const prevSubScreenRef = useRef(null);
  useEffect(() => {
    const scroller = typeof document !== "undefined" ? document.getElementById("__next") : null;
    const prev = prevSubScreenRef.current;
    prevSubScreenRef.current = subScreen;
    if (!scroller || prev === subScreen) return;
    if (subScreen && !prev) scrollBeforeSubRef.current = scroller.scrollTop;
    scroller.scrollTo(0, subScreen ? 0 : scrollBeforeSubRef.current);
  }, [subScreen]);
  useEffect(() => {
    document.getElementById("__next")?.scrollTo(0, 0);
  }, [activeTab]);
  // Sens de la transition d'écran, comme la navigation iOS : un écran qu'on ouvre arrive par la
  // droite (push), le retour revient par la gauche (pop), un changement d'onglet est un fondu
  // montant (tab). Calculé une seule fois par changement d'écran : la classe ne doit plus changer
  // ensuite, sinon l'animation repartirait à chaque rendu.
  const screenKey = `${activeTab}-${view}-${subScreen || ""}`;
  const screenDepth = subScreen || view !== "dashboard" ? 1 : 0;
  const screenMotionRef = useRef({ key: screenKey, tab: activeTab, depth: screenDepth, motion: "tab" });
  if (screenMotionRef.current.key !== screenKey) {
    const prev = screenMotionRef.current;
    const motion = prev.tab !== activeTab ? "tab" : screenDepth >= prev.depth ? "push" : "pop";
    screenMotionRef.current = { key: screenKey, tab: activeTab, depth: screenDepth, motion };
  }
  const screenMotion = screenMotionRef.current.motion;
  const [savingGoal, setSavingGoal] = useState(false);
  const [savingSub, setSavingSub] = useState(false);
  const [budgets, setBudgets] = useState([]);
  const [budgetEditing, setBudgetEditing] = useState(null); // {} = nouveau plafond
  const [savingBudget, setSavingBudget] = useState(false);
  const [toast, setToast] = useState(null);
  // Suppression en attente pendant la fenêtre d'annulation : { tx, index }. La transaction est déjà
  // retirée de l'écran mais pas encore supprimée côté serveur.
  const pendingDeleteRef = useRef(null);
  const [dismissedRecurring, setDismissedRecurring] = useState([]);
  useEffect(() => {
    try { setDismissedRecurring(JSON.parse(window.localStorage.getItem("finelio-dismissed-recurring") || "[]")); } catch { /* sans effet */ }
  }, []);

  const loadAll = useCallback(async (opts) => {
    const silent = opts && opts.silent;
    if (!silent) setLoading(true);
    if (!silent) setError("");
    try {
      const [txs, meta] = await Promise.all([api("/api/transactions"), api("/api/meta")]);
      // Une transaction en cours de suppression annulable ne doit pas réapparaître à cause d'un
      // rafraîchissement (toutes les 2 min, ou au retour sur l'app) pendant la fenêtre d'annulation.
      setTransactions(pendingDeleteRef.current ? txs.filter((t) => t.id !== pendingDeleteRef.current.tx.id) : txs);
      setCategories(meta.categories);
      setAccounts(meta.accounts);
      setArchivedAccounts(meta.archivedAccounts || []);
      const coreIds = coreAccountIdsRef.current;
      const core = meta.accounts.filter((a) => coreIds.includes(a.id));
      setFilterAccount((prev) => (meta.accounts.some((a) => a.name === prev) || prev === "Tous" ? prev : (core[0]?.name || meta.accounts[0]?.name || "Tous")));
      // Chargés séparément : pas nécessaires pour afficher Aperçu/Activité, ne doivent pas
      // retarder le premier affichage. Erreur silencieuse si ça échoue (rechargé au prochain poll).
      api("/api/subscriptions").then(setSubscriptions).catch(() => {});
      api("/api/goals").then(setGoals).catch(() => {});
      api("/api/category-rules").then(setCategoryRules).catch(() => {});
      api("/api/budgets").then(setBudgets).catch(() => {});
      api("/api/investments").then(setInvestments).catch(() => {});
      api("/api/billing/plan").then((p) => {
        setPlan(p);
        // Le serveur est la source de vérité : s'il confirme que l'onboarding a déjà été vu, on le
        // ferme même si le localStorage local (effacé par Safari entre deux sessions PWA, par
        // exemple) laissait croire le contraire.
        if (p.onboardingSeen && !forcePresentation) {
          if (typeof window !== "undefined") window.localStorage.setItem(onboardingKey, "1");
          setShowOnboarding(false);
        }
      }).catch(() => {});
    } catch (e) {
      setError(e.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => { loadAll(); }, [loadAll]);

  useEffect(() => {
    let interval = null;
    function startPolling() {
      if (interval) return;
      // 2 min plutôt que 10s : l'app renvoie tout l'historique des transactions à chaque appel
      // (nécessaire pour calculer les soldes de comptes correctement), donc chaque poll a un coût
      // en bande passante qui grandit avec le nombre de transactions — voir la discussion sur
      // l'egress Supabase (5 Go/mois inclus sur le plan gratuit).
      interval = setInterval(() => loadAll({ silent: true }), 120000);
    }
    function stopPolling() {
      if (interval) clearInterval(interval);
      interval = null;
    }
    function handleVisibility() {
      if (document.visibilityState === "visible") {
        loadAll({ silent: true });
        startPolling();
      } else {
        stopPolling();
      }
    }
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("focus", handleVisibility);
    window.addEventListener("pageshow", handleVisibility);
    if (document.visibilityState === "visible") startPolling();
    return () => {
      stopPolling();
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("focus", handleVisibility);
      window.removeEventListener("pageshow", handleVisibility);
    };
  }, [loadAll]);

  const latestDate = useMemo(() => transactions.reduce((max, t) => (t.date > max ? t.date : max), ""), [transactions]);
  const periodFiltered = useMemo(() => transactions.filter((t) => inPeriod(t, period, latestDate)), [transactions, period, latestDate]);
  const fullyFiltered = useMemo(() => periodFiltered.filter((t) => {
    if (filterCategory !== "Toutes" && t.category !== filterCategory) return false;
    if (filterAccount !== "Tous" && !touchesAccount(t, filterAccount)) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const inTitle = t.title.toLowerCase().includes(q);
      const inTags = (t.tags || []).some((tag) => tag.toLowerCase().includes(q));
      if (!inTitle && !inTags) return false;
    }
    return true;
  }), [periodFiltered, filterCategory, filterAccount, searchQuery]);

  const summaryAmount = useMemo(() => periodFiltered.reduce((s, t) => {
    if (t.type !== summaryType) return s;
    if (filterCategory !== "Toutes" && t.category !== filterCategory) return s;
    if (filterAccount !== "Tous" && t.compte !== filterAccount) return s;
    return s + t.amount;
  }, 0), [periodFiltered, filterCategory, filterAccount, summaryType]);

  const chartData = useMemo(() => buildChart(transactions.filter((t) => (filterCategory === "Toutes" || t.category === filterCategory) && (filterAccount === "Tous" || t.compte === filterAccount)), period, latestDate, summaryType), [transactions, period, latestDate, filterCategory, filterAccount, summaryType]);

  const coreAccounts = useMemo(() => accounts.filter((a) => coreAccountIds.includes(a.id)), [accounts, coreAccountIds]);
  const savingsAccounts = useMemo(() => accounts.filter((a) => !coreAccountIds.includes(a.id)), [accounts, coreAccountIds]);
  const activeBankColor = useMemo(() => {
    if (filterAccount === "Tous") return null; // Patrimoine cumule plusieurs comptes — pas de banque unique à représenter
    const acc = accounts.find((a) => a.name === filterAccount);
    return BANK_PRESETS.find((b) => b.id === acc?.bank_id)?.primary || null;
  }, [accounts, filterAccount]);
  // Les catégories de la nouvelle taxonomie ont des sous-catégories obligatoires : leur en-tête de
  // famille (parent_id null, tier défini) n'est jamais sélectionnable directement, seules ses
  // sous-catégories (dont "Autre") le sont. Une catégorie historique (tier null) reste sélectionnable.
  const categoryNames = useMemo(() => categories.filter((c) => c.parent_id || !c.tier).map((c) => c.name), [categories]);
  const accountNames = useMemo(() => accounts.map((a) => a.name), [accounts]);
  // Plus-value latente des titres d'un compte : le solde (somme des opérations) compte les titres à
  // leur prix d'achat ; la valeur affichée y ajoute l'écart avec le cours du moment.
  const positionsByAccount = useMemo(() => {
    const map = new Map();
    for (const p of investments?.positions || []) map.set(p.compte, [...(map.get(p.compte) || []), p]);
    return map;
  }, [investments]);
  const latentGain = (acc) => (positionsByAccount.get(acc) || []).reduce((s, p) => s + p.gain, 0);

  function accountBalance(acc) {
    // Un virement interne ne change jamais le patrimoine total (l'argent reste "chez moi") — on
    // l'ignore simplement pour "Tous", ce qui revient exactement à compter -montant puis +montant.
    if (acc === "Tous") return transactions.reduce((s, t) => (t.type === "Virement" ? s : s + (t.type === "Gain" ? t.amount : -t.amount)), 0);
    return transactions.reduce((s, t) => {
      if (t.type === "Virement") {
        if (t.compte === acc) return s - t.amount;
        if (t.compteDestination === acc) return s + t.amount;
        return s;
      }
      return t.compte === acc ? s + (t.type === "Gain" ? t.amount : -t.amount) : s;
    }, 0);
  }
  const balanceTotal = useMemo(() => accountBalance(filterAccount), [transactions, filterAccount]);
  const savingsBalance = savingsDetailAccount ? accountBalance(savingsDetailAccount) : 0;

  // Revenus / dépenses de la période sélectionnée, pour le compte actif — additif, mêmes données que summaryAmount mais pour les deux sens à la fois (nécessaire pour les deux StatTile + le delta sous le solde)
  const revenusPeriode = useMemo(() => periodFiltered.reduce((s, t) => (t.type === "Gain" && (filterAccount === "Tous" || t.compte === filterAccount) ? s + t.amount : s), 0), [periodFiltered, filterAccount]);
  const depensesPeriode = useMemo(() => periodFiltered.reduce((s, t) => (t.type === "Dépense" && (filterAccount === "Tous" || t.compte === filterAccount) ? s + t.amount : s), 0), [periodFiltered, filterAccount]);

  // Montants qui défilent vers leur nouvelle valeur au lieu de sauter d'un coup.
  // Les montants de l'accueil restent à 0 pendant l'animation de lancement, puis comptent jusqu'à
  // leur valeur quand elle s'efface (plus lentement la première fois, comme dans la D.A).
  const introDone = useIntroDone();
  const animBalance = useAnimatedNumber(introDone ? balanceTotal : 0, 800);
  const animRevenus = useAnimatedNumber(introDone ? revenusPeriode : 0, 800);
  const animDepenses = useAnimatedNumber(introDone ? depensesPeriode : 0, 800);
  const animSummary = useAnimatedNumber(summaryAmount);

  // Variation par rapport à la fenêtre de même durée juste avant (mêmes filtres que summaryAmount).
  const comparison = useMemo(() => {
    const win = previousWindow(period, latestDate);
    if (!win) return null;
    const previousAmount = transactions.reduce((sum, t) => {
      if (t.date < win.start || t.date > win.end) return sum;
      if (t.type !== summaryType) return sum;
      if (filterCategory !== "Toutes" && t.category !== filterCategory) return sum;
      if (filterAccount !== "Tous" && t.compte !== filterAccount) return sum;
      return sum + t.amount;
    }, 0);
    const pct = percentChange(summaryAmount, previousAmount);
    return pct === null ? null : { pct, label: COMPARE_LABEL[period] };
  }, [transactions, period, latestDate, summaryType, filterCategory, filterAccount, summaryAmount]);

  // Plafonds : dépense du mois en cours par famille (indépendante du sélecteur de période).
  const monthFamilySpend = useMemo(() => monthSpendByFamily(transactions, categories, new Date()), [transactions, categories]);
  const budgetRows = useMemo(() => budgets.map((b) => {
    const spent = monthFamilySpend[b.category] || 0;
    return { ...b, spent, ...budgetStatus(spent, b.monthlyLimit) };
  }), [budgets, monthFamilySpend]);
  const budgetFamilies = useMemo(() => categories.filter((c) => !c.parent_id && !c.is_fallback && c.name !== "Revenus").map((c) => c.name), [categories]);

  // Récurrences : dépenses mensuelles régulières pas encore suivies comme abonnements.
  const recurringSuggestions = useMemo(
    () => detectRecurring(transactions, { subscriptions, dismissed: dismissedRecurring }),
    [transactions, subscriptions, dismissedRecurring],
  );
  const netPeriode = revenusPeriode - depensesPeriode;
  // Épargné = virements dont le compte cible est un livret, sur la même période/le même compte
  // source que le reste des totaux ci-dessus — jamais compté comme dépense ni revenu ailleurs.
  // Toujours calculé sur l'ensemble du patrimoine, jamais limité au compte sélectionné sur
  // Accueil : l'argent traverse souvent plusieurs comptes (pro -> courant -> livret) avant
  // d'être épargné, donc un taux "par compte" ne peut donner que des résultats absurdes (un
  // virement reçu d'un autre de tes comptes n'est pas un revenu de CE compte, mais fait bien
  // partie de ton revenu total).
  const epargnePeriode = useMemo(() => periodFiltered.reduce((s, t) => {
    if (t.type !== "Virement" || !t.compteDestination) return s;
    const isSavingsTarget = savingsAccounts.some((a) => a.name === t.compteDestination);
    return isSavingsTarget ? s + t.amount : s;
  }, 0), [periodFiltered, savingsAccounts]);
  const revenusGlobalPeriode = useMemo(() => periodFiltered.reduce((s, t) => (t.type === "Gain" ? s + t.amount : s), 0), [periodFiltered]);
  const tauxEpargne = revenusGlobalPeriode > 0 ? Math.round((epargnePeriode / revenusGlobalPeriode) * 100) : null;

  // Répartition des dépenses par catégorie sur la période — pour l'onglet Budgets (données réelles,
  // pas de plafond inventé). Regroupée par famille : chaque famille agrège le total de toutes ses
  // sous-catégories (+ ce qui est directement tagué sur la famille elle-même, sans sous-catégorie
  // précisée) ; le détail par sous-catégorie n'apparaît qu'au dépli. Le % est calculé sur le total
  // réel de toutes les dépenses, pas sur la plus grosse catégorie (l'ancien calcul faisait
  // afficher "100 %" sur la catégorie la plus dépensée, ce qui n'a pas de sens comme pourcentage).
  const categorySpend = useMemo(() => {
    const leafTotals = {};
    periodFiltered.forEach((t) => {
      if (t.type !== "Dépense") return;
      if (filterAccount !== "Tous" && t.compte !== filterAccount) return;
      if (t.splits?.length) {
        t.splits.forEach((s) => { leafTotals[s.category] = (leafTotals[s.category] || 0) + s.amount; });
      } else {
        leafTotals[t.category] = (leafTotals[t.category] || 0) + t.amount;
      }
    });
    const families = {}; // { familyName: { amount, subs: { subName: amount } } }
    Object.entries(leafTotals).forEach(([name, amount]) => {
      const cat = categories.find((c) => c.name === name);
      const parent = cat?.parent_id ? categories.find((p) => p.id === cat.parent_id) : null;
      const familyName = parent ? parent.name : name;
      if (!families[familyName]) families[familyName] = { amount: 0, subs: {} };
      families[familyName].amount += amount;
      if (parent) families[familyName].subs[name] = (families[familyName].subs[name] || 0) + amount;
    });
    const grandTotal = Math.max(1, Object.values(families).reduce((s, f) => s + f.amount, 0));
    return Object.entries(families)
      .sort((a, b) => b[1].amount - a[1].amount)
      .map(([familyName, f]) => ({
        category: familyName,
        amount: f.amount,
        pct: (f.amount / grandTotal) * 100,
        subs: Object.entries(f.subs).filter(([, amount]) => amount > 0).sort((a, b) => b[1] - a[1]).map(([name, amount]) => ({ category: name, amount })),
      }));
  }, [periodFiltered, filterAccount, categories]);

  // Répartition des dépenses par compte sur la période — pour l'onglet Budgets, activable dans Réglages.
  const accountSpend = useMemo(() => {
    const totals = {};
    periodFiltered.forEach((t) => {
      if (t.type !== "Dépense") return;
      if (filterAccount !== "Tous" && t.compte !== filterAccount) return;
      totals[t.compte] = (totals[t.compte] || 0) + t.amount;
    });
    const total = Math.max(1, Object.values(totals).reduce((s, v) => s + v, 0));
    return Object.entries(totals).sort((a, b) => b[1] - a[1]).map(([compte, amount]) => ({ compte, amount, pct: (amount / total) * 100 }));
  }, [periodFiltered, filterAccount]);

  const [budgetView, setBudgetView] = useState("categorie"); // "categorie" | "compte" — bascule locale, visible seulement si l'option est activée dans Réglages
  const [expandedFamily, setExpandedFamily] = useState(null);
  const budgetByAccount = groupBudgetByAccount && budgetView === "compte";
  const activeSpend = budgetByAccount ? accountSpend : categorySpend;
  const spendLabel = (d) => (budgetByAccount ? d.compte : d.category);
  const spendColor = (d) => (budgetByAccount ? paletteColor(d.compte) : categoryColor(categories, d.category));

  const [bucketSortMode, setBucketSortMode] = useState("chrono"); // "chrono" | "montant" — tri de la liste sous le graphique, une fois un mois sélectionné
  const pressedTransactions = useMemo(() => {
    if (!pressedBucket) return null;
    const { dateKey, granularity } = pressedBucket;
    return transactions.filter((t) => {
      if (t.type !== summaryType) return false;
      if (filterCategory !== "Toutes" && t.category !== filterCategory) return false;
      if (filterAccount !== "Tous" && t.compte !== filterAccount) return false;
      if (granularity === "day") return t.date === dateKey;
      if (granularity === "month") return t.date.slice(0, 7) === dateKey;
      return t.date.slice(0, 4) === dateKey;
    });
  }, [pressedBucket, transactions, summaryType, filterCategory, filterAccount]);
  const sortedPressedTransactions = useMemo(() => {
    if (!pressedTransactions) return null;
    if (bucketSortMode === "montant") return [...pressedTransactions].sort((a, b) => b.amount - a.amount);
    return pressedTransactions;
  }, [pressedTransactions, bucketSortMode]);

  function groupByDate(list) {
    const sorted = [...list].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const map = [];
    const index = {};
    sorted.forEach((t) => {
      if (index[t.date] == null) { index[t.date] = map.length; map.push([t.date, []]); }
      map[index[t.date]][1].push(t);
    });
    return map;
  }
  const dashboardList = useMemo(() => [...fullyFiltered].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, DASHBOARD_LIMIT), [fullyFiltered]);
  const activiteFiltered = useMemo(() => fullyFiltered.filter((t) => {
    if (activiteFlux === "Sorties") return t.type === "Dépense";
    if (activiteFlux === "Entrées") return t.type === "Gain";
    return true;
  }), [fullyFiltered, activiteFlux]);
  const allList = useMemo(() => groupByDate(activiteFiltered), [activiteFiltered]);
  // Tri de l'Activité : par date (groupé par jour, par défaut) ou liste à plat triée.
  const activiteSorted = useMemo(() => {
    const list = [...activiteFiltered];
    if (activiteSort === "ancien") return list.sort((a, b) => (a.date > b.date ? 1 : a.date < b.date ? -1 : 0));
    if (activiteSort === "montant-desc") return list.sort((a, b) => b.amount - a.amount);
    if (activiteSort === "montant-asc") return list.sort((a, b) => a.amount - b.amount);
    return list;
  }, [activiteFiltered, activiteSort]);
  const activiteFilterCount = (filterCategory !== "Toutes" ? 1 : 0) + (filterAccount !== "Tous" ? 1 : 0) + (activiteFlux !== "Tout" ? 1 : 0) + (activiteSort !== "recent" ? 1 : 0);
  const activiteSummary = [
    periodLabel(period, "Dépense").replace(/^Dépensé /, "").replace(/^./, (c) => c.toUpperCase()),
    filterCategory !== "Toutes" ? filterCategory : null,
    filterAccount !== "Tous" ? filterAccount : null,
    activiteFlux === "Sorties" ? "Dépenses" : activiteFlux === "Entrées" ? "Revenus" : null,
    ACTIVITE_SORTS.find((o) => o.value === activiteSort && o.value !== "recent")?.label || null,
  ].filter(Boolean).join(" · ");

  // Opération tout juste enregistrée : sa ligne entre en fondu avec un léger surlignage orange,
  // pour qu'on la retrouve d'un coup d'œil (le solde, lui, recompte jusqu'à sa nouvelle valeur).
  const [freshTxId, setFreshTxId] = useState(null);
  const freshTimerRef = useRef(null);
  function markFresh(id) {
    setFreshTxId(id);
    clearTimeout(freshTimerRef.current);
    freshTimerRef.current = setTimeout(() => setFreshTxId(null), 1800);
  }
  async function saveTransaction(tx) {
    setSaving(true);
    try {
      if (tx.id) {
        const updated = await api(`/api/transactions/${tx.id}`, { method: "PATCH", body: tx });
        setTransactions((prev) => prev.map((t) => (t.id === tx.id ? updated : t)));
        markFresh(tx.id);
      } else {
        const created = await api("/api/transactions", { method: "POST", body: tx });
        setTransactions((prev) => [created, ...prev]);
        checkBudgetAlert(created);
        markFresh(created.id);
      }
      setShowAdd(false);
      setEditing(null);
      haptic("success");
    } catch (e) { setError(e.message); } finally { setSaving(false); }
  }

  // Alerte uniquement au moment précis où une dépense fait franchir 80 % ou 100 % d'un plafond,
  // jamais à chaque ajout suivant.
  function checkBudgetAlert(created) {
    if (created.type !== "Dépense" || budgets.length === 0) return;
    const added = monthSpendByFamily([created], categories, new Date());
    let alert = null;
    Object.keys(added).forEach((family) => {
      const budget = budgets.find((b) => b.category === family);
      if (!budget) return;
      const before = monthFamilySpend[family] || 0;
      const after = before + added[family];
      const crossed = crossedThreshold(before, after, budget.monthlyLimit);
      if (crossed === "over") alert = { message: `Plafond « ${family} » dépassé de ${fmtEUR(after - budget.monthlyLimit)}` };
      else if (crossed === "warning" && !alert) alert = { message: `Plafond « ${family} » atteint à ${Math.round((after / budget.monthlyLimit) * 100)} %` };
    });
    if (!alert) return;
    commitPendingDelete();
    haptic("warning");
    setToast({ id: Date.now(), message: alert.message, duration: 5000 });
  }
  // Valide côté serveur la suppression en attente. En cas d'échec, la transaction n'a pas été
  // supprimée : on la remet à sa place plutôt que de laisser l'écran mentir.
  const commitPendingDelete = useCallback(() => {
    const pending = pendingDeleteRef.current;
    if (!pending) return;
    pendingDeleteRef.current = null;
    api(`/api/transactions/${pending.tx.id}`, { method: "DELETE" }).catch((e) => {
      setTransactions((prev) => (prev.some((t) => t.id === pending.tx.id) ? prev : insertAt(prev, pending.tx, pending.index)));
      setError(e.message);
    });
  }, []);

  function undoPendingDelete() {
    const pending = pendingDeleteRef.current;
    if (!pending) return;
    pendingDeleteRef.current = null;
    setTransactions((prev) => (prev.some((t) => t.id === pending.tx.id) ? prev : insertAt(prev, pending.tx, pending.index)));
    haptic("light");
  }

  // La transaction disparaît tout de suite de l'écran, mais n'est réellement supprimée qu'à la fin de
  // la fenêtre d'annulation (5 s), ou dès que l'app passe en arrière-plan.
  function deleteTransaction(id) {
    const index = transactions.findIndex((t) => t.id === id);
    if (index === -1) return;
    commitPendingDelete(); // une suppression précédente encore annulable est validée d'abord
    pendingDeleteRef.current = { tx: transactions[index], index };
    setTransactions((prev) => prev.filter((t) => t.id !== id));
    setEditing(null);
    haptic("warning");
    setToast({ id: Date.now(), message: "Transaction supprimée", actionLabel: "Annuler", onAction: undoPendingDelete, onExpire: commitPendingDelete, duration: 5000 });
  }

  useEffect(() => {
    function flushIfHidden() {
      // L'app passe en arrière-plan : la suppression est validée, donc le bouton "Annuler" ne servirait plus.
      if (document.visibilityState === "hidden" && pendingDeleteRef.current) { commitPendingDelete(); setToast(null); }
    }
    document.addEventListener("visibilitychange", flushIfHidden);
    return () => document.removeEventListener("visibilitychange", flushIfHidden);
  }, [commitPendingDelete]);

  const changePeriod = (p) => { haptic("light"); setPeriod(p); };

  async function saveBudget(b) {
    setSavingBudget(true);
    try {
      const saved = await api("/api/budgets", { method: "POST", body: b });
      setBudgets((prev) => [...prev.filter((x) => x.category !== saved.category), saved].sort((a, c) => a.category.localeCompare(c.category, "fr")));
      setBudgetEditing(null);
      haptic("success");
    } catch (e) { setError(e.message); } finally { setSavingBudget(false); }
  }
  async function removeBudget(id) {
    setSavingBudget(true);
    try {
      await api(`/api/budgets/${id}`, { method: "DELETE" });
      setBudgets((prev) => prev.filter((x) => x.id !== id));
      setBudgetEditing(null);
      haptic("warning");
    } catch (e) { setError(e.message); } finally { setSavingBudget(false); }
  }

  async function addRecurringSuggestion(sg) {
    const created = await createSubscription({
      title: sg.title, amount: sg.amount, category: sg.category, compte: sg.compte, payment: sg.payment,
      billingDay: sg.billingDay, skipCurrentMonth: sg.hasThisMonth,
    });
    if (created) haptic("success");
  }
  function dismissRecurring(key) {
    setDismissedRecurring((prev) => {
      const next = prev.includes(key) ? prev : [...prev, key];
      try { window.localStorage.setItem("finelio-dismissed-recurring", JSON.stringify(next)); } catch { /* sans effet */ }
      return next;
    });
    haptic("light");
  }

  async function createSubscription(s) {
    setSavingSub(true);
    try {
      const created = await api("/api/subscriptions", { method: "POST", body: s });
      setSubscriptions((prev) => [...prev, created].sort((a, b) => a.billingDay - b.billingDay));
      return created;
    } catch (e) { setError(e.message); } finally { setSavingSub(false); }
  }
  async function updateSubscriptionHandler(id, patch) {
    setSavingSub(true);
    try {
      const updated = await api(`/api/subscriptions/${id}`, { method: "PATCH", body: patch });
      setSubscriptions((prev) => prev.map((s) => (s.id === id ? updated : s)));
    } catch (e) { setError(e.message); } finally { setSavingSub(false); }
  }
  async function deleteSubscriptionHandler(id) {
    setSavingSub(true);
    try {
      await api(`/api/subscriptions/${id}`, { method: "DELETE" });
      setSubscriptions((prev) => prev.filter((s) => s.id !== id));
    } catch (e) { setError(e.message); } finally { setSavingSub(false); }
  }

  async function createGoalHandler(g) {
    setSavingGoal(true);
    try {
      const created = await api("/api/goals", { method: "POST", body: g });
      setGoals((prev) => [...prev, created]);
    } catch (e) { setError(e.message); } finally { setSavingGoal(false); }
  }
  async function updateGoalHandler(id, patch) {
    setSavingGoal(true);
    try {
      const updated = await api(`/api/goals/${id}`, { method: "PATCH", body: patch });
      setGoals((prev) => prev.map((g) => (g.id === id ? updated : g)));
    } catch (e) { setError(e.message); } finally { setSavingGoal(false); }
  }
  async function deleteGoalHandler(id) {
    setSavingGoal(true);
    try {
      await api(`/api/goals/${id}`, { method: "DELETE" });
      setGoals((prev) => prev.filter((g) => g.id !== id));
    } catch (e) { setError(e.message); } finally { setSavingGoal(false); }
  }

  async function createCategoryRuleHandler(r) {
    try {
      const created = await api("/api/category-rules", { method: "POST", body: r });
      setCategoryRules((prev) => [...prev, created]);
    } catch (e) { setError(e.message); }
  }
  async function deleteCategoryRuleHandler(id) {
    try {
      await api(`/api/category-rules/${id}`, { method: "DELETE" });
      setCategoryRules((prev) => prev.filter((r) => r.id !== id));
    } catch (e) { setError(e.message); }
  }

  async function saveOptions(property, options) {
    await api("/api/meta", { method: "PATCH", body: { property, options } });
  }
  async function deleteCategory(id) {
    const next = categories.filter((c) => c.id !== id);
    setCategories(next);
    try { await saveOptions("Category", next); } catch (e) { setError(e.message); }
  }
  async function renameCategory(id, newName) {
    const next = categories.map((c) => (c.id === id ? { id: c.id, name: newName, color: c.color } : c));
    setCategories(next);
    try { await saveOptions("Category", next); } catch (e) { setError(e.message); }
  }
  async function updateCategoryColorHandler(id, color) {
    setCategories((prev) => prev.map((c) => (c.id === id ? { ...c, color } : c)));
    try { await api(`/api/categories/${id}`, { method: "PATCH", body: { color } }); } catch (e) { setError(e.message); }
  }
  async function addCategory(nameArg) {
    const name = (typeof nameArg === "string" ? nameArg : newCatName).trim();
    if (!name || categories.some((c) => c.name === name)) return;
    const next = [...categories, { name }];
    setCategories(next);
    setNewCatName("");
    try {
      await saveOptions("Category", next);
      await loadAll({ silent: true }); // récupère l'id assigné à la nouvelle catégorie
    } catch (e) { setError(e.message); }
  }
  // Archiver = fermer un compte sans rien effacer : il quitte l'accueil et les choix, ses opérations
  // restent dans l'historique, et il se réactive depuis Réglages › Archives.
  async function archiveAccount(id, archived = true) {
    const acc = accounts.find((a) => a.id === id) || archivedAccounts.find((a) => a.id === id);
    if (archived) {
      setAccounts((prev) => prev.filter((a) => a.id !== id));
      if (acc) setArchivedAccounts((prev) => [...prev, acc]);
      if (acc && filterAccount === acc.name) setFilterAccount("Tous");
    } else {
      setArchivedAccounts((prev) => prev.filter((a) => a.id !== id));
      if (acc) setAccounts((prev) => [...prev, acc]);
    }
    try {
      await api(`/api/accounts/${id}`, { method: "PATCH", body: { archived } });
    } catch (e) { setError(e.message); }
    await loadAll({ silent: true });
  }
  const deleteAccount = (id) => archiveAccount(id, true);
  async function renameAccount(id, newName) {
    const old = accounts.find((a) => a.id === id);
    const next = accounts.map((a) => (a.id === id ? { ...a, name: newName } : a));
    setAccounts(next);
    try {
      await saveOptions("Compte", next);
      // Le compte par défaut du raccourci iOS est mémorisé par nom : on le garde synchronisé.
      if (old && defaultAccount === old.name) updateDefaultAccount(newName);
    } catch (e) { setError(e.message); }
  }
  async function updateAccountBankHandler(id, bankId) {
    setAccounts((prev) => prev.map((a) => (a.id === id ? { ...a, bank_id: bankId } : a)));
    try { await api(`/api/accounts/${id}`, { method: "PATCH", body: { bankId } }); } catch (e) { setError(e.message); }
  }
  // Déplace un compte entre les cartes de l'accueil (principaux) et l'épargne. L'effet qui lit
  // is_core recalcule coreAccountIds à partir de la nouvelle liste.
  async function updateAccountCoreHandler(id, isCore) {
    // Sans la migration 019, le choix ne vit que sur cet appareil (localStorage), comme avant.
    if (!accounts.some((a) => "is_core" in a)) {
      const ids = isCore ? [...new Set([...coreAccountIdsRef.current, id])] : coreAccountIdsRef.current.filter((x) => x !== id);
      try { window.localStorage.setItem("expenses-core-account-ids", JSON.stringify(ids)); } catch {}
      setCoreAccountIds(ids);
      return;
    }
    setAccounts((prev) => prev.map((a) => (a.id === id ? { ...a, is_core: isCore } : a)));
    try { await api(`/api/accounts/${id}`, { method: "PATCH", body: { isCore } }); } catch (e) { setError(e.message); }
  }
  // `core` : le compte rejoint les cartes de l'accueil (comptes principaux) au lieu de l'épargne.
  async function addAccount(nameArg, { core = false } = {}) {
    const name = (typeof nameArg === "string" ? nameArg : newAccName).trim();
    if (!name || accounts.some((a) => a.name === name)) return;
    const serverKnowsCore = accounts.some((a) => "is_core" in a);
    // Sans la colonne is_core (migration 019 pas encore exécutée), ne pas marquer le compte en
    // local : l'effet des comptes principaux ne verrait plus que lui.
    const next = [...accounts, core && serverKnowsCore ? { name, is_core: true } : { name }];
    setAccounts(next);
    setNewAccName("");
    try {
      await saveOptions("Compte", next);
      if (core) {
        const meta = await api("/api/meta");
        const created = meta.accounts.find((a) => a.name === name);
        if (created && serverKnowsCore) {
          await api(`/api/accounts/${created.id}`, { method: "PATCH", body: { isCore: true } });
        } else if (created) {
          // Avant la migration : le choix reste mémorisé sur l'appareil, comme auparavant.
          const ids = [...coreAccountIdsRef.current, created.id];
          try { window.localStorage.setItem("expenses-core-account-ids", JSON.stringify(ids)); } catch {}
          setCoreAccountIds(ids);
        }
      }
      await loadAll({ silent: true }); // récupère l'id assigné au nouveau compte
    } catch (e) { setError(e.message); }
  }

  function renderList(groups, emptyText) {
    if (groups.length === 0) return <div style={{ textAlign: "center", color: "var(--text-tertiary)", padding: "40px 0", fontSize: 14 }}>{emptyText}</div>;
    return groups.map(([date, txs]) => (
      <div key={date} style={{ marginBottom: "var(--space-4)" }}>
        <div style={{ color: "var(--text-tertiary)", font: "var(--text-caption-font)", marginBottom: 6 }}>{fmtDateHeader(date)}</div>
        <Card padding="var(--space-1) var(--space-4)">
          {txs.map((t, i) => {
            const Icon = t.type === "Virement" ? RefreshCw : CATEGORY_ICON[t.category] || ShoppingBag;
            const direction = t.type === "Virement" ? "neutral" : t.type === "Gain" ? "income" : "expense";
            return (
              <React.Fragment key={t.id}>
                {i > 0 ? <Divider /> : null}
                <ListRow dense className={t.id === freshTxId ? "fin-row-fresh" : undefined} Icon={Icon} iconImage={categoryIconFor(t.category)} title={t.title} subtitle={txSubtitle(t)} onClick={() => setEditing(t)} trailing={<Amount value={fmtEUR(t.amount)} direction={direction} showSign={direction !== "neutral"} style={{ flexShrink: 0 }} />} />
              </React.Fragment>
            );
          })}
        </Card>
      </div>
    ));
  }

  function renderFlatList(list, emptyText) {
    if (list.length === 0) return <div style={{ textAlign: "center", color: "var(--text-tertiary)", padding: "24px 0", fontSize: 14 }}>{emptyText}</div>;
    return (
      <Card padding="var(--space-1) var(--space-4)">
        {list.map((t, i) => {
          const Icon = t.type === "Virement" ? RefreshCw : CATEGORY_ICON[t.category] || ShoppingBag;
          const direction = t.type === "Virement" ? "neutral" : t.type === "Gain" ? "income" : "expense";
          return (
            <React.Fragment key={t.id}>
              {i > 0 ? <Divider /> : null}
              <ListRow dense className={t.id === freshTxId ? "fin-row-fresh" : undefined} Icon={Icon} iconImage={categoryIconFor(t.category)} title={t.title} subtitle={txSubtitle(t)} onClick={() => setEditing(t)} trailing={<Amount value={fmtEUR(t.amount)} direction={direction} showSign={direction !== "neutral"} style={{ flexShrink: 0 }} />} />
            </React.Fragment>
          );
        })}
      </Card>
    );
  }

  if (loading) {
    return <LoadingScreen variant={LOADING_VARIANT} />;
  }

  const todayHeader = fmtTodayHeader();

  return (
    <div style={{ background: "var(--surface-base)", minHeight: "100dvh", color: "var(--text-primary)", fontFamily: "var(--font-core)", paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 116px)", position: "relative" }}>
      {/* Fond D.A (grille + ombres de fenêtre), dans les deux thèmes. */}
      <div className="fin-backdrop" aria-hidden="true" />
      <div style={{ maxWidth: 420, margin: "0 auto", padding: "calc(env(safe-area-inset-top, 0px) + 20px) var(--gutter-screen) 0", position: "relative", zIndex: 1 }}>

        {error && (
          <div style={{ background: "var(--surface-danger)", color: "var(--red)", borderRadius: "var(--radius-control)", padding: "10px 14px", fontSize: 13, marginBottom: 16, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            {error}
            <button onClick={() => setError("")} style={{ background: "transparent", border: "none", color: "var(--red)", cursor: "pointer" }}><X size={14} /></button>
          </div>
        )}

        {/* Chaque écran (onglet, sous-écran) entre en fondu avec une petite montée : plus d'affichage sec. */}
        <div key={screenKey} className={`fin-screen-enter fin-screen-enter--${screenMotion}`}>
        {showTrImport ? (
          <TradeRepublicImportScreen
            onBack={() => setShowTrImport(false)}
            accounts={accounts} categories={categories} coreAccounts={coreAccounts}
            transactions={transactions} investments={investments}
            onCreateAccount={(name) => addAccount(name)}
            onImported={() => loadAll({ silent: true })}
          />
        ) : savingsDetailAccount ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
            <NavBar back title={savingsDetailAccount} onBack={() => setSavingsDetailAccount(null)} />
            <Card depth="raised-lg" padding="lg" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span style={{ color: "var(--text-tertiary)", font: "var(--text-caption-font)" }}>{positionsByAccount.has(savingsDetailAccount) ? "VALEUR ACTUELLE" : "SOLDE ACTUEL"}</span>
              <Amount value={fmtEUR(savingsBalance + latentGain(savingsDetailAccount))} size="xl" />
            </Card>
            {archivedAccounts.some((a) => a.name === savingsDetailAccount) ? (
              <Card padding="md" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                <span style={{ font: "400 14px var(--font-core)", color: "var(--text-secondary)" }}>Compte archivé : il n'apparaît plus dans l'app.</span>
                <Button size="sm" variant="secondary" onClick={() => { const a = archivedAccounts.find((x) => x.name === savingsDetailAccount); if (a) archiveAccount(a.id, false); }}>Réactiver</Button>
              </Card>
            ) : null}
            {positionsByAccount.has(savingsDetailAccount) ? (
              <PositionsCard positions={positionsByAccount.get(savingsDetailAccount)} cash={savingsBalance - positionsByAccount.get(savingsDetailAccount).reduce((s, p) => s + p.cost, 0)} />
            ) : null}
            {accounts.find((a) => a.name === savingsDetailAccount)?.bank_id === "trade-republic" ? (
              <Button variant="secondary" block onClick={() => setShowTrImport(true)}>Importer un relevé Trade Republic</Button>
            ) : null}
            {renderList(groupByDate(transactions.filter((t) => touchesAccount(t, savingsDetailAccount))), "Aucun mouvement pour ce livret.")}
          </div>
        ) : activeTab === "apercu" ? (
          showGoals ? (
            <GoalsScreen
              goals={goals.map((g) => ({ ...g, currentBalance: accountBalance(g.compte) }))}
              accounts={accountNames}
              onBack={() => setShowGoals(false)}
              onCreate={createGoalHandler} onUpdate={updateGoalHandler} onDelete={deleteGoalHandler}
              saving={savingGoal}
            />
          ) : showSimulator ? (
            <PeaSimulatorScreen onBack={() => setShowSimulator(false)} />
          ) : view === "dashboard" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
              <NavBar large title={todayHeader.dateLabel} subtitle={todayHeader.weekday} />

              <div data-tour="cartes">
              <AccountCardStack
                accounts={[
                  ...coreAccounts.map((a) => ({ key: a.name, name: a.name.replace("Compte ", ""), bankId: a.bank_id })),
                  { key: "Tous", name: "Patrimoine", bankId: null },
                ]}
                active={filterAccount}
                onSelect={(k) => { haptic("medium"); setFilterAccount(k); }}
                bankPresets={BANK_PRESETS}
                balanceValue={fmtEUR(animBalance)}
                balanceLabel={`sur ${periodLabel(period, "Gain").replace("Reçu ", "")}`}
                variationDirection={netPeriode >= 0 ? "up" : "down"}
                variationText={`${netPeriode >= 0 ? "+" : "−"}${fmtEUR(Math.abs(netPeriode))}`}
                themeMode={themeMode}
              />
              </div>

              <div data-tour="periode">
              <PeriodChips value={period} onChange={changePeriod} onOpenMore={() => setOptionSheet({ title: "Période", options: PERIODS, value: period, onSelect: changePeriod })} />
              </div>

              <div data-tour="tuiles" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-3)" }}>
                <StatTile label="REVENUS" value={fmtEUR(animRevenus)} direction="income" Icon={ArrowDownLeft} onClick={() => { setSummaryType("Gain"); setView("flow"); }} />
                <StatTile label="DÉPENSES" value={fmtEUR(animDepenses)} direction="expense" Icon={ArrowUpRight} onClick={() => { setSummaryType("Dépense"); setView("flow"); }} />
              </div>

              {/* Ordre : transactions récentes d'abord (le plus consulté), puis épargne, puis outils. */}
              <div>
                <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: "var(--space-3)" }}>
                  <span style={{ font: "600 20px var(--font-display)", letterSpacing: "var(--tracking-title)" }}>Récent</span>
                  <span onClick={() => setActiveTab("activite")} style={{ font: "500 15px var(--font-core)", color: "var(--text-tertiary)", cursor: "pointer" }}>Tout</span>
                </div>
                {renderFlatList(dashboardList, "Aucune dépense pour ces filtres.")}
              </div>

              {savingsAccounts.length > 0 && (
                <div>
                  <span style={{ display: "block", color: "var(--text-tertiary)", font: "var(--text-caption-font)", marginBottom: "var(--space-3)" }}>ÉPARGNE</span>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-3)" }}>
                    {savingsAccounts.map((acc) => (
                      <SavingsCard
                        key={acc.id}
                        name={acc.name}
                        balance={fmtEUR(accountBalance(acc.name) + latentGain(acc.name))}
                        bankId={acc.bank_id}
                        bankPresets={BANK_PRESETS}
                        onClick={() => setSavingsDetailAccount(acc.name)}
                      />
                    ))}
                  </div>
                </div>
              )}

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-3)" }}>
                <Card padding="md" onClick={() => setShowGoals(true)} style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
                  <Target size={18} color="var(--icon-secondary)" style={{ flexShrink: 0 }} />
                  <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                    <span style={{ font: "500 14px var(--font-core)" }}>Objectifs</span>
                    <span style={{ font: "400 12px var(--font-core)", color: "var(--text-tertiary)" }}>{goals.length} en cours</span>
                  </span>
                </Card>
                <Card padding="md" onClick={() => setShowSimulator(true)} style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
                  <TrendingUp size={18} color="var(--icon-secondary)" style={{ flexShrink: 0 }} />
                  <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                    <span style={{ font: "500 14px var(--font-core)" }}>Simulateur PEA</span>
                    <span style={{ font: "400 12px var(--font-core)", color: "var(--text-tertiary)" }}>Projection</span>
                  </span>
                </Card>
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
              <NavBar back title={summaryType === "Gain" ? "Revenus" : "Dépenses"} subtitle={filterAccount === "Tous" ? "Patrimoine" : filterAccount} onBack={() => setView("dashboard")} />
              <PeriodChips value={period} onChange={changePeriod} onOpenMore={() => setOptionSheet({ title: "Période", options: PERIODS, value: period, onSelect: changePeriod })} />

              <Card depth="raised-lg" padding="lg" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)", borderTop: activeBankColor ? `3px solid ${activeBankColor}` : "none" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  {pressedBucket ? (
                    <span style={{ flex: 1, minWidth: 0, color: "var(--text-tertiary)", font: "var(--text-caption-font)" }}>{fmtBucketLabel(pressedBucket.dateKey, pressedBucket.granularity).toUpperCase()}</span>
                  ) : (
                    <span style={{ flex: 1, minWidth: 0, color: "var(--text-tertiary)", font: "var(--text-caption-font)" }}>{periodLabel(period, summaryType).toUpperCase()}</span>
                  )}
                  <SegmentedControl options={["Dépenses", "Revenus"]} value={summaryType === "Gain" ? "Revenus" : "Dépenses"} onChange={(v) => { setPressedBucket(null); setSummaryType(v === "Revenus" ? "Gain" : "Dépense"); }} style={{ width: 200, flexShrink: 0 }} />
                </div>
                <Amount value={fmtEUR(pressedBucket ? pressedBucket.value : animSummary)} direction={summaryType === "Gain" ? "income" : "expense"} size="xl" showSign={false} />
                {!pressedBucket && comparison && (() => {
                  const up = comparison.pct >= 0;
                  const flat = Math.abs(comparison.pct) < 0.5;
                  // Pour des dépenses, une baisse est une bonne nouvelle ; pour des revenus, une hausse.
                  const good = summaryType === "Dépense" ? !up : up;
                  const shown = comparison.pct > 999 ? "> +999 %" : `${up ? "+" : "−"}${Math.abs(comparison.pct).toFixed(0)} %`;
                  return (
                    <div style={{ display: "flex", alignItems: "center", gap: 6, font: "500 13px var(--font-core)" }}>
                      {flat ? (
                        <span style={{ color: "var(--text-tertiary)" }}>≈ stable</span>
                      ) : (
                        <span style={{ display: "flex", alignItems: "center", gap: 3, color: good ? "var(--green)" : "var(--red)", fontWeight: 600 }}>
                          {up ? <ArrowUp size={13} /> : <ArrowDown size={13} />}{shown}
                        </span>
                      )}
                      <span style={{ color: "var(--text-tertiary)" }}>{comparison.label}</span>
                    </div>
                  );
                })()}
                <div style={{ marginTop: 8 }}>
                  <BucketChart data={chartData} selectedKey={pressedBucket?.dateKey || null} onSelect={setPressedBucket} color={summaryType === "Gain" ? "var(--income)" : "var(--expense)"} />
                </div>
                {!pressedBucket && chartData.length > 1 ? (
                  <span style={{ color: "var(--text-tertiary)", font: "var(--text-caption-font)", textAlign: "center" }}>Touche ou glisse sur le graphique pour voir le détail</span>
                ) : null}
              </Card>

              {pressedBucket && (
                <>
                  <SegmentedControl
                    options={["Chronologie", "Montant"]}
                    value={bucketSortMode === "montant" ? "Montant" : "Chronologie"}
                    onChange={(v) => setBucketSortMode(v === "Montant" ? "montant" : "chrono")}
                  />
                  {bucketSortMode === "montant"
                    ? renderFlatList(sortedPressedTransactions || [], "Aucune transaction ce mois-là.")
                    : renderList(groupByDate(sortedPressedTransactions || []), "Aucune transaction ce jour-là.")}
                </>
              )}
            </div>
          )
        ) : activeTab === "activite" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
            <NavBar large title="Activité" subtitle={`${activiteFiltered.length} opération${activiteFiltered.length > 1 ? "s" : ""} · ${filterAccount === "Tous" ? "Patrimoine" : filterAccount}`} />
            <div style={{ display: "flex", alignItems: "center", gap: 10, background: "var(--surface-inset)", boxShadow: "var(--elev-inset-sm)", borderRadius: "var(--radius-control)", padding: "12px 16px" }}>
              <Search size={16} color="var(--text-tertiary)" />
              <input value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder="Rechercher par titre ou tag" style={{ flex: 1, background: "transparent", border: "none", color: "var(--text-primary)", fontSize: 15, outline: "none", fontFamily: "var(--font-core)" }} />
              {searchQuery && <button onClick={() => setSearchQuery("")} aria-label="Effacer la recherche" style={{ background: "transparent", border: "none", cursor: "pointer" }}><X size={16} color="var(--text-tertiary)" /></button>}
            </div>
            {/* Un seul point d'entrée pour filtrer et trier ; le résumé dit ce qui s'applique. */}
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
              <button type="button" className="fin-chip" aria-pressed={activiteFilterCount > 0} onClick={() => setShowActiviteFilters(true)} style={{ minHeight: 40, flexShrink: 0 }}>
                <SlidersHorizontal size={15} aria-hidden="true" /> Filtrer et trier{activiteFilterCount > 0 ? ` · ${activiteFilterCount}` : ""}
              </button>
              <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: "var(--text-tertiary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{activiteSummary}</span>
            </div>
            {activiteSort === "recent" ? renderList(allList, "Aucune transaction ne correspond.") : renderFlatList(activiteSorted, "Aucune transaction ne correspond.")}
          </div>
        ) : activeTab === "budgets" ? (
          showSubscriptions ? (
            <SubscriptionsScreen
              subscriptions={subscriptions} categories={categoryNames} accounts={accountNames}
              defaultPayment={defaultPayment} defaultAccount={defaultAccount}
              onBack={() => setShowSubscriptions(false)}
              onCreate={createSubscription} onUpdate={updateSubscriptionHandler} onDelete={deleteSubscriptionHandler}
              saving={savingSub}
              suggestions={recurringSuggestions} onAddSuggestion={addRecurringSuggestion} onDismissSuggestion={dismissRecurring}
            />
          ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
            <NavBar large title="Budgets" subtitle={periodLabel(period, "Dépense")} />

            {/* Ordre voulu (benchmark UX du 28 octobre 2026) : les plafonds d'abord, c'est le budget ;
                puis où part l'argent ; enfin les raccourcis vers abonnements et taux d'épargne. */}
            <Card padding="md" style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ color: "var(--text-tertiary)", font: "var(--text-caption-font)" }}>PLAFONDS · CE MOIS</span>
                <button onClick={() => setBudgetEditing({})} style={{ background: "none", border: "none", padding: "2px 0", font: "600 13px var(--font-core)", color: "var(--accent-orange)", cursor: "pointer" }}>+ Ajouter</button>
              </div>
              {budgetRows.length === 0 ? (
                <span style={{ fontSize: 13, color: "var(--text-tertiary)" }}>Fixe un plafond mensuel sur une catégorie pour suivre ton budget en temps réel.</span>
              ) : budgetRows.map((b) => (
                <div key={b.id} onClick={() => setBudgetEditing(b)} style={{ display: "flex", flexDirection: "column", gap: 6, cursor: "pointer" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span style={{ width: 9, height: 9, borderRadius: "50%", background: categoryColor(categories, b.category), flexShrink: 0 }} />
                    <span style={{ flex: 1, minWidth: 0, fontSize: 14 }}>{b.category}</span>
                    <span className="ds-tabular" style={{ fontSize: 13, color: "var(--text-secondary)" }}>{fmtEUR(b.spent)} / {fmtEUR(b.monthlyLimit)}</span>
                  </div>
                  {/* Plafond : encre tant que tout va bien, orange à l'approche, rouge une fois dépassé (doublé du texte « Dépassé de »). */}
                  <ProgressBar value={Math.min(100, b.pct)} tone={b.state === "over" ? "danger" : b.state === "warning" ? "income" : "expense"} />
                  <span style={{ fontSize: 12, color: b.state === "over" ? "var(--red)" : "var(--text-tertiary)" }}>
                    {b.state === "over" ? `Dépassé de ${fmtEUR(-b.remaining)}` : `Il reste ${fmtEUR(b.remaining)}`}
                  </span>
                </div>
              ))}
            </Card>

            <Card padding="md" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
              <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
                <span style={{ color: "var(--text-tertiary)", font: "var(--text-caption-font)" }}>{budgetByAccount ? "DÉPENSES PAR COMPTE" : "DÉPENSES PAR CATÉGORIE"}</span>
                <Amount value={fmtEUR(depensesPeriode)} size="sm" direction="expense" showSign={false} />
              </div>
              {groupBudgetByAccount && <SegmentedControl options={["Catégorie", "Compte"]} value={budgetView === "compte" ? "Compte" : "Catégorie"} onChange={(v) => setBudgetView(v === "Compte" ? "compte" : "categorie")} />}
              {activeSpend.length === 0 ? (
                <span style={{ fontSize: 13, color: "var(--text-tertiary)" }}>Aucune dépense sur cette période.</span>
              ) : activeSpend.map((d) => {
                const hasSubs = !budgetByAccount && d.subs?.length > 0;
                const isOpen = expandedFamily === spendLabel(d);
                const icon = budgetByAccount ? null : categoryIcon(categories, d.category);
                return (
                  <div key={spendLabel(d)}>
                    <div
                      onClick={hasSubs ? () => { haptic("light"); setExpandedFamily(isOpen ? null : spendLabel(d)); } : undefined}
                      style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 44, cursor: hasSubs ? "pointer" : "default" }}
                    >
                      {budgetByAccount ? (
                        // Un compte se reconnaît à sa carte (couleurs de sa banque), pas à un rond de couleur.
                        <span style={{ width: 40, display: "flex", justifyContent: "center", flexShrink: 0 }}>
                          <BankBadge bankId={accounts.find((a) => a.name === spendLabel(d))?.bank_id} bankPresets={BANK_PRESETS} />
                        </span>
                      ) : (
                        <span style={{ width: 34, height: 34, borderRadius: 10, border: "1px solid var(--border-token)", background: "var(--surface-raised)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                          {icon ? <img src={icon} alt="" width={20} height={20} /> : <span style={{ width: 10, height: 10, borderRadius: "50%", background: spendColor(d) }} />}
                        </span>
                      )}
                      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
                        <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                          <span style={{ flex: 1, minWidth: 0, fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{spendLabel(d)}</span>
                          <span className="ds-tabular" style={{ fontSize: 12, color: "var(--text-tertiary)" }}>{d.pct.toFixed(0)} %</span>
                          <Amount value={fmtEUR(d.amount)} size="sm" direction="expense" showSign={false} />
                        </div>
                        {/* Part du total : une seule couleur, la longueur suffit à comparer. */}
                        <div style={{ height: 4, borderRadius: 2, background: "var(--surface-highlight)", overflow: "hidden" }}>
                          <div style={{ width: `${Math.max(2, d.pct)}%`, height: "100%", borderRadius: 2, background: "var(--expense)", opacity: 0.85 }} />
                        </div>
                      </div>
                      {hasSubs ? <ChevronRight size={16} color="var(--grey-3)" style={{ transform: isOpen ? "rotate(90deg)" : "none", transition: "transform var(--duration-micro) var(--ease-standard)", flexShrink: 0 }} /> : <span style={{ width: 16, flexShrink: 0 }} />}
                    </div>
                    {isOpen && d.subs.map((sub) => (
                      <div key={sub.category} style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 26px 6px 44px" }}>
                        <span style={{ flex: 1, fontSize: 13, color: "var(--text-secondary)" }}>{sub.category}</span>
                        <Amount value={fmtEUR(sub.amount)} size="sm" direction="expense" showSign={false} />
                      </div>
                    ))}
                  </div>
                );
              })}
            </Card>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-3)" }}>
              <Card padding="md" onClick={() => setShowSubscriptions(true)} style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)", cursor: "pointer" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                  <RefreshCw size={14} color="var(--icon-secondary)" />
                  <span style={{ color: "var(--text-tertiary)", font: "var(--text-caption-font)", flex: 1 }}>ABONNEMENTS</span>
                  <ChevronRight size={16} color="var(--grey-3)" />
                </div>
                <Amount value={fmtEUR(subscriptions.filter((x) => x.active).reduce((t, x) => t + x.amount, 0))} direction="expense" size="md" showSign={false} />
                <span style={{ font: "400 12px var(--font-core)", color: recurringSuggestions.length ? "var(--accent-orange)" : "var(--text-tertiary)" }}>
                  {recurringSuggestions.length ? `${recurringSuggestions.length} à vérifier` : `${subscriptions.filter((x) => x.active).length} par mois`}
                </span>
              </Card>
              <Card padding="md" style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                <span style={{ color: "var(--text-tertiary)", font: "var(--text-caption-font)" }}>TAUX D'ÉPARGNE</span>
                <span className="ds-tabular" style={{ font: "600 22px var(--font-display)", color: "var(--text-primary)" }}>{tauxEpargne === null ? "—" : `${tauxEpargne} %`}</span>
                <span style={{ font: "400 12px var(--font-core)", color: "var(--text-tertiary)" }}>{fmtEUR(epargnePeriode)} mis de côté</span>
              </Card>
            </div>
          </div>
          )
        ) : (
          <ReglagesScreen
            onStartTutorial={startTutorial}
            initialSection={reglagesSection}
            onInitialSectionShown={() => setReglagesSection(null)}
            categories={categories} coreAccounts={coreAccounts} savingsAccounts={savingsAccounts} accountNames={accountNames}
            onDeleteCategory={deleteCategory} onAddCategory={addCategory} onRenameCategory={renameCategory}
            newCatName={newCatName} setNewCatName={setNewCatName}
            onAddAccount={addAccount} onDeleteAccount={deleteAccount} onRenameAccount={renameAccount} onChangeAccountBank={updateAccountBankHandler} onChangeAccountCore={updateAccountCoreHandler} onOpenTradeRepublicImport={() => setShowTrImport(true)}
            archivedAccounts={archivedAccounts} onArchiveAccount={archiveAccount} onOpenAccount={(name) => setSavingsDetailAccount(name)} balanceOf={accountBalance}
            newAccName={newAccName} setNewAccName={setNewAccName}
            themeMode={themeMode} onToggleTheme={toggleThemeMode}
            defaultPayment={defaultPayment} defaultAccount={defaultAccount}
            onChangeDefaultPayment={updateDefaultPayment} onChangeDefaultAccount={updateDefaultAccount}
            showAccountFilter={showAccountFilter} onToggleShowAccountFilter={updateShowAccountFilter}
            groupBudgetByAccount={groupBudgetByAccount} onToggleGroupBudgetByAccount={updateGroupBudgetByAccount}
            categoryRules={categoryRules} onCreateCategoryRule={createCategoryRuleHandler} onDeleteCategoryRule={deleteCategoryRuleHandler}
            onChangeCategoryColor={updateCategoryColorHandler}
            transactions={transactions} plan={plan}
            openOptions={setOptionSheet}
            userEmail={session.user.email} onSignOut={handleSignOut} onDeleteUserAccount={handleDeleteUserAccount}
            onImportComplete={loadAll}
          />
        )}
        </div>
      </div>

      <TabBar
        value={activeTab}
        onChange={(v) => { haptic("light"); setActiveTab(v); setView("dashboard"); setSavingsDetailAccount(null); setShowTrImport(false); }}
        items={[
          { value: "apercu", label: "Accueil", Icon: HomeIcon },
          { value: "activite", label: "Activité", Icon: List },
          { value: "budgets", label: "Budgets", Icon: PieChartIcon },
          { value: "reglages", label: "Réglages", Icon: Settings },
        ]}
        trailing={
          <button
            onClick={() => { haptic("light"); setAddHint(false); setShowAdd(true); }}
            aria-label="Ajouter une opération"
            className={`fin-pressable${addHint ? " fin-add-hint" : ""}`}
            style={{ width: 52, height: 52, borderRadius: "var(--radius-round)", border: "none", background: "var(--accent-bg)", boxShadow: "var(--elev-raised-lg)", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", flexShrink: 0, WebkitTapHighlightColor: "transparent" }}
          >
            {/* Pilule encre de la D.A : l'action principale, jamais d'orange plein. */}
            <Plus size={24} color="var(--accent-text)" strokeWidth={2.5} />
          </button>
        }
      />

      {(showAdd || editing) && (
        // Un seul écran pour l'ajout et l'édition. Le compte proposé par défaut est celui de la carte
        // affichée sur l'accueil (sauf Patrimoine, qui regroupe plusieurs comptes).
        <TransactionSheet
          key={editing?.id || "new"}
          tx={editing}
          categories={categories}
          accounts={accounts}
          transactions={transactions}
          categoryRules={categoryRules}
          saving={saving}
          defaultPayment={defaultPayment}
          defaultAccount={filterAccount !== "Tous" ? filterAccount : defaultAccount}
          onClose={() => { setShowAdd(false); setEditing(null); }}
          onSave={saveTransaction}
          onDelete={editing ? () => deleteTransaction(editing.id) : undefined}
        />
      )}

      {showActiviteFilters && (
        <BottomSheet
          title="Filtrer et trier"
          zIndex={60}
          onClose={() => setShowActiviteFilters(false)}
          footer={
            <div style={{ display: "flex", gap: "var(--space-3)" }}>
              <Button variant="secondary" onClick={() => { setFilterCategory("Toutes"); setFilterAccount("Tous"); setActiviteFlux("Tout"); setActiviteSort("recent"); }} disabled={activiteFilterCount === 0}>Réinitialiser</Button>
              <Button block onClick={() => setShowActiviteFilters(false)}>Voir {activiteFiltered.length} opération{activiteFiltered.length > 1 ? "s" : ""}</Button>
            </div>
          }
        >
          <div className="fin-section-label" style={{ marginTop: 0 }}>Période</div>
          <div className="fin-chip-row" style={{ flexWrap: "wrap" }}>
            {PERIODS.map((p) => <Chip key={p} selected={period === p} onClick={() => changePeriod(p)}>{p}</Chip>)}
          </div>
          <div className="fin-section-label">Trier par</div>
          <div className="fin-chip-row" style={{ flexWrap: "wrap" }}>
            {ACTIVITE_SORTS.map((o) => <Chip key={o.value} selected={activiteSort === o.value} onClick={() => setActiviteSort(o.value)}>{o.label}</Chip>)}
          </div>
          <div className="fin-section-label">Type</div>
          <div className="fin-chip-row" style={{ flexWrap: "wrap" }}>
            {[["Tout", "Tout"], ["Sorties", "Dépenses"], ["Entrées", "Revenus"]].map(([v, l]) => <Chip key={v} selected={activiteFlux === v} onClick={() => setActiviteFlux(v)}>{l}</Chip>)}
          </div>
          <div style={{ height: "var(--space-4)" }} />
          <PickerField label="Catégorie" value={filterCategory} options={["Toutes", ...categoryNames]} onChange={setFilterCategory} zIndex={70} />
          {showAccountFilter ? <PickerField label="Compte" value={filterAccount} options={["Tous", ...accountNames]} onChange={setFilterAccount} zIndex={70} /> : null}
        </BottomSheet>
      )}

      {optionSheet && (
        <OptionSheet title={optionSheet.title} options={optionSheet.options} value={optionSheet.value} onSelect={(v) => optionSheet.onSelect(v)} onClose={() => setOptionSheet(null)} />
      )}

      {budgetEditing && (
        <BudgetSheet
          budget={budgetEditing.id ? budgetEditing : null}
          availableFamilies={budgetFamilies.filter((f) => !budgets.some((b) => b.category === f)).map((f) => ({ value: f, icon: categoryIconFor(f) }))}
          saving={savingBudget}
          onClose={() => setBudgetEditing(null)}
          onSave={saveBudget}
          onDelete={budgetEditing.id ? () => removeBudget(budgetEditing.id) : null}
        />
      )}

      <Toast toast={toast} onDismiss={(id) => setToast((cur) => (cur && cur.id === id ? null : cur))} />

      {showTutorial && <Tutorial onClose={closeTutorial} />}
      {showOnboarding && <Onboarding account={coreAccounts[0] || accounts[0]} onChangeAccountBank={updateAccountBankHandler} onDone={handleOnboardingDone} />}
    </div>
  );
}
