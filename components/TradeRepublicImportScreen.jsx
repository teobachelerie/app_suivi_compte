import { useMemo, useRef, useState } from "react";
import { Upload, Check, ArrowLeftRight, TrendingUp } from "lucide-react";
import { Card, Divider } from "./ui/Primitives";
import { NavBar } from "./ui/Navigation";
import { Button } from "./ui/Button";
import { Chip } from "./ui/Chip";
import { PickerField } from "./ui/PickerField";
import { BottomSheet } from "./ui/BottomSheet";
import { api } from "../lib/api";
import { fmtEUR } from "../lib/format";
import { parseTradeRepublicCsv, buildImportPlan, markExisting, trAccountLabel } from "../lib/tradeRepublic";

// Import d'un export CSV Trade Republic. Tout le classement se fait dans le navigateur (aperçu
// immédiat, modifiable ligne par ligne) ; le serveur ne reçoit que ce qui a été validé, et ignore
// ce qui a déjà été importé (même identifiant de ligne). Le fichier lui-même n'est jamais envoyé.

const caption = { display: "block", color: "var(--text-tertiary)", font: "var(--text-caption-font)", marginBottom: "var(--space-3)" };
const fmtDate = (d) => new Date(`${d}T00:00:00`).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });

// Comptes Finelio proposés par défaut pour chaque sous-compte Trade Republic.
function guessAccount(key, accounts) {
  const tr = accounts.filter((a) => a.bank_id === "trade-republic");
  if (key === "PEA") return (accounts.find((a) => /\bpea\b/i.test(a.name)) || {}).name || "";
  if (key === "SECURITIES" || key === "CTO") return (accounts.find((a) => /titre|cto/i.test(a.name)) || {}).name || "";
  const cash = tr.find((a) => !/pea|titre|cto/i.test(a.name)) || accounts.find((a) => /trade/i.test(a.name));
  return cash?.name || "";
}

// Nom proposé quand le compte n'existe pas encore dans Finelio.
const newAccountName = (key) => (key === "DEFAULT" ? "Trade Republic" : trAccountLabel(key));

function OperationEditor({ op, accountNames, categoryNames, onChange }) {
  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", gap: 8, marginBottom: "var(--space-4)" }}>
        {["Dépense", "Gain", "Virement"].map((t) => (
          <Chip key={t} selected={op.type === t} onClick={() => onChange({ type: t })}>{t === "Gain" ? "Revenu" : t}</Chip>
        ))}
      </div>
      <PickerField label={op.type === "Virement" ? "Depuis" : "Compte"} title="Compte" value={op.compte} options={accountNames} onChange={(v) => onChange({ compte: v })} />
      {op.type === "Virement" ? (
        <PickerField label="Vers" title="Compte de destination" value={op.compteDestination || ""} options={accountNames} onChange={(v) => onChange({ compteDestination: v })} />
      ) : (
        <PickerField label="Catégorie" title="Catégorie" value={op.category} options={categoryNames} onChange={(v) => onChange({ category: v })} />
      )}
      <div style={{ font: "400 13px var(--font-core)", color: "var(--text-tertiary)" }}>
        Ligne du relevé du {fmtDate(op.date)} : {op.counterparty && !op.title.includes(op.counterparty) ? `${op.title} (${op.counterparty})` : op.title}
      </div>
    </div>
  );
}

export function TradeRepublicImportScreen({ onBack, accounts, categories, coreAccounts, transactions, investments, onCreateAccount, onImported }) {
  const inputRef = useRef(null);
  const [rows, setRows] = useState(null);
  const [fileError, setFileError] = useState(null);
  const [mapping, setMapping] = useState({});
  const [externalAccount, setExternalAccount] = useState(null);
  const [overrides, setOverrides] = useState({}); // externalId → { checked, type, compte, … }
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);

  const accountNames = accounts.map((a) => a.name);
  const categoryNames = categories.map((c) => c.name);
  const defaultExternal = (coreAccounts.find((a) => a.bank_id !== "trade-republic") || accounts.find((a) => a.bank_id !== "trade-republic") || {}).name || "";
  const extAccount = externalAccount ?? defaultExternal;
  const importedIds = useMemo(() => new Set(investments?.importedIds || []), [investments]);
  const knownTradeIds = useMemo(() => new Set((investments?.trades || []).map((t) => t.externalId)), [investments]);

  const accountFor = useMemo(() => {
    if (!rows) return {};
    const keys = [...new Set(rows.map((r) => r.account_type).filter(Boolean))];
    return Object.fromEntries(keys.map((k) => [k, mapping[k] ?? guessAccount(k, accounts)]));
  }, [rows, mapping, accounts]);

  const plan = useMemo(() => {
    if (!rows) return null;
    const p = buildImportPlan(rows, { accountFor, externalAccount: extAccount, categories: categoryNames, existingTrades: investments?.trades || [] });
    // Les opérations importées portent leur identifiant côté serveur ; on les réinjecte ici pour que
    // markExisting les reconnaisse comme « déjà importées ».
    const existing = [...transactions, ...[...importedIds].map((id) => ({ externalId: id }))];
    const ops = markExisting(p.operations, existing).map((o) => {
      const base = { ...o, checked: o.status === "nouveau" };
      return { ...base, ...(overrides[o.externalId] || {}) };
    });
    return { ...p, operations: ops, trades: p.trades.filter((t) => !knownTradeIds.has(t.externalId)) };
  }, [rows, accountFor, extAccount, categoryNames, transactions, importedIds, knownTradeIds, overrides, investments]);

  const missingAccounts = plan ? plan.accountKeys.filter((k) => !accountFor[k]) : [];
  const visibleOps = plan ? plan.operations.filter((o) => o.status !== "importe") : [];
  const alreadyCount = plan ? plan.operations.length - visibleOps.length : 0;
  const selected = visibleOps.filter((o) => o.checked);
  const incomplete = selected.filter((o) => !o.compte || (o.type === "Virement" ? !o.compteDestination || o.compteDestination === o.compte : !o.category));
  const tradesReady = plan ? plan.trades.filter((t) => t.compte) : [];

  async function readFile(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setFileError(null); setResult(null); setOverrides({});
    try {
      setRows(parseTradeRepublicCsv(await file.text()));
    } catch (err) {
      setRows(null);
      setFileError(err.message);
    }
  }

  const patch = (id, change) => setOverrides((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), ...change } }));

  async function submit() {
    setSaving(true); setResult(null);
    try {
      const operations = selected.map(({ externalId, date, type, title, amount, compte, compteDestination, category, payment, notes }) => ({ externalId, date, type, title, amount, compte, compteDestination: type === "Virement" ? compteDestination : null, category, payment, notes }));
      const res = await api("/api/investments/import", { method: "POST", body: { operations, trades: tradesReady } });
      setResult(res);
      if (!res.errors?.length) { setOverrides({}); onImported?.(); }
    } catch (err) {
      setResult({ errors: [err.message] });
    } finally {
      setSaving(false);
    }
  }

  const editingOp = editing ? visibleOps.find((o) => o.externalId === editing) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
      <NavBar back title="Trade Republic" subtitle="Importer un relevé" onBack={onBack} />

      {investments && investments.ready === false ? (
        <Card padding="md" style={{ font: "400 14px var(--font-core)", color: "var(--red)" }}>{investments.message}</Card>
      ) : null}

      <input ref={inputRef} type="file" accept=".csv,text/csv" onChange={readFile} style={{ display: "none" }} />

      {!rows ? (
        <Card padding="lg" style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
          <span className="fin-black" style={{ fontSize: 26, lineHeight: 1.1 }}>Ton relevé, <span className="fin-strong-word">rangé</span> tout seul</span>
          <span style={{ font: "400 15px/1.45 var(--font-core)", color: "var(--text-secondary)" }}>
            Exporte tes transactions depuis Trade Republic (fichier CSV), puis choisis-le ici. Virements, intérêts, frais, achats d'ETF et d'actions : tout est classé, et tu valides avant l'import.
          </span>
          <span style={{ font: "400 13px/1.45 var(--font-core)", color: "var(--text-tertiary)" }}>
            Réimporte le même fichier chaque mois sans crainte : ce qui est déjà dans Finelio est reconnu et ignoré. Le fichier reste sur ton téléphone.
          </span>
          <Button block onClick={() => inputRef.current?.click()}><Upload size={18} aria-hidden="true" /> Choisir le fichier CSV</Button>
          {fileError ? <span className="fin-error" role="alert">{fileError}</span> : null}
        </Card>
      ) : (
        <>
          <div>
            <span style={caption}>COMPTES</span>
            <Card padding="md">
              {plan.accountKeys.map((k) => (
                <div key={k}>
                  <PickerField label={`Trade Republic · ${trAccountLabel(k)}`} title={trAccountLabel(k)} value={accountFor[k]} options={accountNames} placeholder="Choisir un compte" onChange={(v) => setMapping((m) => ({ ...m, [k]: v }))} />
                  {!accountFor[k] && onCreateAccount ? (
                    <Button variant="secondary" size="sm" style={{ marginTop: -8, marginBottom: "var(--space-4)" }} onClick={async () => { const name = newAccountName(k); await onCreateAccount(name); setMapping((m) => ({ ...m, [k]: name })); }}>
                      Créer le compte « {newAccountName(k)} »
                    </Button>
                  ) : null}
                </div>
              ))}
              <PickerField label="Tes virements perso viennent de" title="Ton autre banque" value={extAccount} options={accountNames.filter((n) => !Object.values(accountFor).includes(n))} onChange={setExternalAccount} />
              <span style={{ font: "400 13px var(--font-core)", color: "var(--text-tertiary)" }}>Modifiable ligne par ligne ci-dessous.</span>
            </Card>
          </div>

          {plan.trades.length > 0 ? (
            <div>
              <span style={caption}>ORDRES DE BOURSE · {plan.trades.length}</span>
              <Card padding="md">
                {plan.trades.map((t, i) => (
                  <div key={t.externalId}>
                    {i > 0 ? <Divider /> : null}
                    <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0" }}>
                      <TrendingUp size={18} color="var(--icon-secondary)" aria-hidden="true" style={{ flexShrink: 0 }} />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: "block", font: "500 15px var(--font-core)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.side === "BUY" ? "Achat" : "Vente"} · {t.name}</span>
                        <span style={{ display: "block", font: "400 13px var(--font-core)", color: "var(--text-tertiary)" }}>{fmtDate(t.date)} · {String(t.shares).replace(".", ",")} part{t.shares > 1 ? "s" : ""} à {fmtEUR(t.price)} · {t.compte || "compte à choisir"}</span>
                      </span>
                      <span className="ds-tabular" style={{ font: "600 15px var(--font-core)" }}>{fmtEUR(t.amount)}</span>
                    </div>
                  </div>
                ))}
              </Card>
              <span style={{ display: "block", marginTop: 8, font: "400 13px var(--font-core)", color: "var(--text-tertiary)" }}>Pas des dépenses : l'argent reste à toi, sous forme de titres. Leur valeur suit les cours.</span>
            </div>
          ) : null}

          <div>
            <span style={caption}>OPÉRATIONS · {selected.length} SUR {visibleOps.length}{alreadyCount ? ` · ${alreadyCount} DÉJÀ IMPORTÉE${alreadyCount > 1 ? "S" : ""}` : ""}</span>
            {visibleOps.length === 0 ? (
              <Card padding="md" style={{ font: "400 15px var(--font-core)", color: "var(--text-secondary)" }}>Rien de nouveau dans ce fichier.</Card>
            ) : (
              <Card padding="md">
                {visibleOps.map((o, i) => {
                  const sign = o.type === "Gain" ? "+" : o.type === "Dépense" ? "−" : "";
                  const where = o.type === "Virement" ? `${o.compte || "?"} → ${o.compteDestination || "?"}` : `${o.compte || "?"} · ${o.category || "catégorie ?"}`;
                  return (
                    <div key={o.externalId}>
                      {i > 0 ? <Divider /> : null}
                      <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", opacity: o.checked ? 1 : 0.55 }}>
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={o.checked}
                          aria-label={`Importer ${o.title}`}
                          onClick={() => patch(o.externalId, { checked: !o.checked })}
                          style={{ width: 26, height: 26, flexShrink: 0, borderRadius: 8, border: o.checked ? "none" : "1.5px solid var(--grey-3)", background: o.checked ? "var(--accent-bg)" : "transparent", display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}
                        >
                          {o.checked ? <Check size={16} color="var(--accent-text)" aria-hidden="true" /> : null}
                        </button>
                        <button type="button" onClick={() => setEditing(o.externalId)} style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 12, background: "none", border: 0, padding: 0, textAlign: "left", color: "inherit", cursor: "pointer" }}>
                          <span style={{ flex: 1, minWidth: 0 }}>
                            <span style={{ display: "flex", alignItems: "center", gap: 6, font: "500 15px var(--font-core)" }}>
                              {o.type === "Virement" ? <ArrowLeftRight size={14} color="var(--icon-secondary)" aria-hidden="true" style={{ flexShrink: 0 }} /> : null}
                              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{o.title}</span>
                            </span>
                            <span style={{ display: "block", font: "400 13px var(--font-core)", color: "var(--text-tertiary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{fmtDate(o.date)} · {where}</span>
                            {o.status === "doublon" ? <span style={{ display: "block", font: "500 12px var(--font-core)", color: "var(--accent-orange)" }}>Déjà saisie ? « {o.twinTitle} »</span> : null}
                          </span>
                          <span className="ds-tabular" style={{ font: "600 15px var(--font-core)", color: o.type === "Gain" ? "var(--income)" : "var(--text-primary)", whiteSpace: "nowrap" }}>{sign}{fmtEUR(o.amount)}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </Card>
            )}
          </div>

          {result ? (
            <Card padding="md" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {result.errors?.length ? (
                <>
                  <span style={{ font: "600 14px var(--font-core)", color: "var(--red)" }}>Rien n'a été importé :</span>
                  {result.errors.slice(0, 8).map((e) => <span key={e} style={{ font: "400 13px var(--font-core)", color: "var(--text-secondary)" }}>{e}</span>)}
                </>
              ) : (
                <span style={{ font: "600 15px var(--font-core)" }}>
                  <Check size={16} aria-hidden="true" style={{ verticalAlign: -3 }} /> {result.imported} opération{result.imported > 1 ? "s" : ""} et {result.trades} ordre{result.trades > 1 ? "s" : ""} importé{result.imported + result.trades > 1 ? "s" : ""}.
                </span>
              )}
            </Card>
          ) : null}

          {missingAccounts.length ? (
            <span className="fin-error" role="alert">Choisis un compte Finelio pour : {missingAccounts.map(trAccountLabel).join(", ")}.</span>
          ) : incomplete.length ? (
            <span className="fin-error" role="alert">{incomplete.length} ligne{incomplete.length > 1 ? "s" : ""} à compléter (compte ou catégorie) : touche-la pour la modifier.</span>
          ) : null}

          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)", paddingBottom: "var(--space-6)" }}>
            {selected.length > 0 || tradesReady.length > 0 ? <Button block loading={saving} disabled={missingAccounts.length > 0 || incomplete.length > 0 || (selected.length === 0 && tradesReady.length === 0)} onClick={submit}>
              Importer {selected.length} opération{selected.length > 1 ? "s" : ""}{tradesReady.length ? ` et ${tradesReady.length} ordre${tradesReady.length > 1 ? "s" : ""}` : ""}
            </Button> : null}
            <Button block variant="secondary" onClick={() => inputRef.current?.click()}>Choisir un autre fichier</Button>
          </div>
        </>
      )}

      {editingOp ? (
        <BottomSheet title={editingOp.title} onClose={() => setEditing(null)}>
          <OperationEditor op={editingOp} accountNames={accountNames} categoryNames={categoryNames} onChange={(c) => patch(editingOp.externalId, c)} />
        </BottomSheet>
      ) : null}
    </div>
  );
}
