import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

// CloudPrice snapshot storage.
// One row: id='current', data = {
//   models: { [normalizedId]: { contextWindow, maxOutput, modalities?, hasPricing? } },
//   pricing: { [normalizedId]: { input, output, cached, reasoning, cache_creation } },
//   fetchedAt, source, modelCount, pricedCount
// }
// Every alias (CloudPrice `ids[]`, litellm key, `cloudprice_model_id`) is written
// under the same normalized key, so any provider-flavored model name resolves.
// Older snapshots stored `pricing.aliases[id] -> canonical`; the lookups below
// still honor that shape.

const ROW_ID = "current";

export async function getCloudPriceSnapshot() {
  const db = await getAdapter();
  const row = db.get(`SELECT data, fetchedAt FROM cloudPriceCache WHERE id = ?`, [ROW_ID]);
  if (!row) return null;
  const data = parseJson(row.data, null);
  if (!data) return null;
  return { ...data, fetchedAt: row.fetchedAt };
}

export async function saveCloudPriceSnapshot(snapshot) {
  const db = await getAdapter();
  const fetchedAt = snapshot?.fetchedAt || new Date().toISOString();
  db.run(
    `INSERT INTO cloudPriceCache (id, data, fetchedAt) VALUES (?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET data = excluded.data, fetchedAt = excluded.fetchedAt`,
    [ROW_ID, stringifyJson(snapshot || {}), fetchedAt]
  );
  return fetchedAt;
}

export async function clearCloudPriceSnapshot() {
  const db = await getAdapter();
  db.run(`DELETE FROM cloudPriceCache WHERE id = ?`, [ROW_ID]);
}

// Normalize a provider/model id to the base key CloudPrice uses everywhere:
// strip vendor prefix, lowercase, drop ":free"/":cloud" style generation suffix,
// and fold version dots into dashes ("muse-ember-1.1" -> "muse-ember-1-1").
// "anthropic/claude-fable-5.2" -> "claude-fable-5-2"; "gpt-5" -> "gpt-5".
export function cloudPriceBaseId(model) {
  if (!model) return "";
  let s = String(model).toLowerCase();
  if (s.includes("/")) s = s.split("/").pop();
  s = s.split(":")[0];
  s = s.replace(/_/g, "-").replace(/\.(?=\d)/g, "-");
  return s;
}

// Version suffix stripped fallback: "muse-ember-1-1" -> "muse-ember".
function stripVersionSuffix(base) {
  return base.replace(/(?:-\d+){1,2}$/, "");
}

/**
 * Resolve pricing for a model id against a saved snapshot.
 * @returns {{input:number, output:number, cached:number, reasoning:number, cache_creation:number}|null}
 */
export function lookupCloudPricePricing(snapshot, model) {
  if (!snapshot || !model) return null;
  const pricing = snapshot.pricing;
  if (!pricing || typeof pricing !== "object") return null;
  const base = cloudPriceBaseId(model);
  if (!base) return null;

  const fromKey = (key) => {
    if (!key) return null;
    const direct = pricing[key];
    if (direct && typeof direct === "object" && typeof direct.input === "number") return direct;
    const alias = pricing.aliases?.[key];
    if (alias) {
      if (pricing[alias] && typeof pricing[alias].input === "number") return pricing[alias];
      if (snapshot.pricing?.aliases?.[alias]) return pricing[alias] || null;
    }
    return null;
  };

  return fromKey(base) || fromKey(stripVersionSuffix(base));
}

/**
 * Resolve context-window limits for a model id against a saved snapshot.
 * @returns {{contextWindow?:number, maxOutput?:number, modalities?:object}|null}
 */
export function lookupCloudPriceModel(snapshot, model) {
  if (!snapshot || !model) return null;
  const models = snapshot.models;
  if (!models || typeof models !== "object") return null;
  const base = cloudPriceBaseId(model);
  if (!base) return null;
  return models[base] || models[stripVersionSuffix(base)] || null;
}
