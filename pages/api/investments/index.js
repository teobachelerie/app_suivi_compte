import { getUserId } from "../../../lib/db";
import { listInvestments } from "../../../lib/investments";

// GET : positions (avec cours à jour, au plus 10 min), ordres et identifiants déjà importés.
export default async function handler(req, res) {
  const userId = await getUserId(req);
  if (!userId) return res.status(401).json({ error: "Non authentifié." });
  if (req.method !== "GET") { res.setHeader("Allow", ["GET"]); return res.status(405).end(); }
  try {
    return res.status(200).json(await listInvestments(userId));
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}
