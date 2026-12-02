import { getUserId } from "../../../lib/db";
import { importTradeRepublic } from "../../../lib/investments";

// POST { operations, trades } : écrit ce qui a été validé dans l'écran d'import Trade Republic.
export const config = { api: { bodyParser: { sizeLimit: "2mb" } } };

export default async function handler(req, res) {
  const userId = await getUserId(req);
  if (!userId) return res.status(401).json({ error: "Non authentifié." });
  if (req.method !== "POST") { res.setHeader("Allow", ["POST"]); return res.status(405).end(); }
  try {
    return res.status(200).json(await importTradeRepublic(userId, req.body || {}));
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}
