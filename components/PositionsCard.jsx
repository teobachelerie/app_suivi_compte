import { Card, Divider } from "./ui/Primitives";
import { fmtEUR } from "../lib/format";

// Titres détenus sur un compte (PEA, compte-titres) : valeur au cours du moment, prix de revient
// et plus-value latente. Les cours viennent de /api/investments (rafraîchis au plus toutes les
// 10 minutes) ; à défaut, le prix du dernier achat, signalé comme tel.
const fmtShares = (n) => new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 6 }).format(n);
const fmtPct = (n) => `${n >= 0 ? "+" : "−"}${new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(n))} %`;
const signed = (n) => `${n >= 0 ? "+" : "−"}${fmtEUR(Math.abs(n))}`;

export function PositionsCard({ positions, cash }) {
  const value = positions.reduce((s, p) => s + p.value, 0);
  const cost = positions.reduce((s, p) => s + p.cost, 0);
  const gain = value - cost;
  const quoted = positions.map((p) => p.quotedAt).filter(Boolean).sort().pop();
  return (
    <div>
      <span style={{ display: "block", color: "var(--text-tertiary)", font: "var(--text-caption-font)", marginBottom: "var(--space-3)" }}>PLACEMENTS</span>
      <Card padding="md" style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, paddingBottom: 12 }}>
          <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <span style={{ font: "400 12px var(--font-core)", color: "var(--text-tertiary)" }}>Investi</span>
            <span className="ds-tabular" style={{ font: "600 17px var(--font-core)" }}>{fmtEUR(cost)}</span>
          </span>
          <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <span style={{ font: "400 12px var(--font-core)", color: "var(--text-tertiary)" }}>Plus-value latente</span>
            {/* Le signe double la couleur : une moins-value reste lisible sans le rouge. */}
            <span className="ds-tabular" style={{ font: "600 17px var(--font-core)", color: gain >= 0 ? "var(--income)" : "var(--text-primary)" }}>
              {signed(gain)} <span style={{ font: "500 13px var(--font-core)" }}>{cost > 0 ? fmtPct((gain / cost) * 100) : ""}</span>
            </span>
          </span>
        </div>
        {positions.map((p) => (
          <div key={p.isin}>
            <Divider />
            <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0" }}>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", font: "500 15px var(--font-core)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
                <span style={{ display: "block", font: "400 13px var(--font-core)", color: "var(--text-tertiary)" }}>
                  {fmtShares(p.shares)} part{p.shares > 1 ? "s" : ""} · {fmtEUR(p.price)}{p.priceSource === "marche" ? "" : " (dernier achat)"}
                </span>
              </span>
              <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
                <span className="ds-tabular" style={{ font: "600 15px var(--font-core)" }}>{fmtEUR(p.value)}</span>
                <span className="ds-tabular" style={{ font: "500 13px var(--font-core)", color: p.gain >= 0 ? "var(--income)" : "var(--text-secondary)" }}>{signed(p.gain)}</span>
              </span>
            </div>
          </div>
        ))}
        {Math.abs(cash) >= 0.01 ? (
          <>
            <Divider />
            <div style={{ display: "flex", justifyContent: "space-between", padding: "10px 0", font: "400 14px var(--font-core)", color: "var(--text-secondary)" }}>
              <span>Espèces</span><span className="ds-tabular">{fmtEUR(cash)}</span>
            </div>
          </>
        ) : null}
      </Card>
      <span style={{ display: "block", marginTop: 8, font: "400 12px var(--font-core)", color: "var(--text-tertiary)" }}>
        {quoted ? `Cours du ${new Date(quoted).toLocaleString("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}, mis à jour toutes les 10 minutes au plus.` : "Cours indisponible : valeur au prix du dernier achat."}
      </span>
    </div>
  );
}
