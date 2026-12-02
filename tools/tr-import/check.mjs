// Vérification du lecteur d'export Trade Republic sur un fichier fictif (aucune donnée réelle).
// Lancer : node tools/tr-import/check.mjs [chemin.csv]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { parseTradeRepublicCsv, buildImportPlan, markExisting, computePositions } from "../../lib/tradeRepublic.js";

const path = process.argv[2] || fileURLToPath(new URL("./exemple-fictif.csv", import.meta.url));
const rows = parseTradeRepublicCsv(readFileSync(path, "utf8"));
const categories = ["Courses", "Boulangerie", "Frais bancaires", "Placements", "Cadeaux reçus", "Remboursements", "Revenus", "Finances", "Shopping"];
const plan = buildImportPlan(rows, { accountFor: { DEFAULT: "Trade Republic", PEA: "PEA" }, externalAccount: "Compte courant", categories });
const ops = markExisting(plan.operations, [{ id: "x", type: "Virement", amount: 200, date: "2026-11-25", compte: "Compte courant", compteDestination: "Trade Republic", title: "Vers TR" }]);

for (const o of ops) console.log(`${o.date}  ${o.type.padEnd(8)} ${o.amount.toFixed(2).padStart(8)}  ${o.compte}${o.compteDestination ? " → " + o.compteDestination : ""}  [${o.category || "-"}]  ${o.title}  (${o.kind}, ${o.status})`);
const positions = computePositions(plan.trades);
console.log("Positions :", positions.map((p) => `${p.name} ${p.shares} parts, PRU total ${p.cost} €, réalisé ${p.realized} €`).join(" | "));

if (!process.argv[2]) {
  const by = (id) => ops.find((o) => o.externalId === id);
  assert.equal(by("demo-0001").type, "Virement");
  assert.equal(by("demo-0001").status, "doublon");
  assert.equal(by("demo-0003").amount, 5);
  assert.equal(by("demo-0004").category, "Boulangerie");
  assert.equal(by("demo-0005").type, "Gain");
  assert.equal(by("demo-0006").amount, 0.95);
  assert.equal(by("demo-0009").compteDestination, "PEA");
  assert.equal(ops.filter((o) => o.externalId === "demo-0010").length, 0);
  assert.equal(by("demo-0011:frais").amount, 1);
  assert.equal(by("demo-0011:pv").type, "Gain");
  assert.equal(by("demo-0011:pv").amount, 0.40); // 13 − 2 × 6,30
  assert.equal(plan.trades.length, 2);
  assert.equal(positions[0].shares, 5);
  // Solde PEA (somme des opérations) = espèces + prix de revient des titres restants.
  const peaBalance = ops.reduce((s, o) => s + (o.type === "Virement" ? (o.compteDestination === "PEA" ? o.amount : o.compte === "PEA" ? -o.amount : 0) : o.compte === "PEA" ? (o.type === "Gain" ? o.amount : -o.amount) : 0), 0);
  // Espèces du PEA : +43,09 versés +1 prime −44,09 achat +13 vente −1 frais = 12 €.
  assert.equal(Math.round(peaBalance * 100) / 100, Math.round((12 + positions[0].cost) * 100) / 100);
  console.log("OK : toutes les vérifications passent.");
}
