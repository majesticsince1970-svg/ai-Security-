// Receives one picture from the shop PC, asks Claude what is happening, and stores the answer.
// The Claude API key is the ANTHROPIC_API_KEY setting in Vercel. It is never in this code.
import sharp from "sharp";

const DB = "https://xzpiukivxeipakqtojrc.supabase.co/rest/v1/rpc/floor_ai";
const KEY = "sb_publishable_KI1oXIqEz8S71ALbAyczNQ_pjxdlwdV"; // public value, same as config.js
const FAST = { id: "claude-haiku-5-5", in: 0.1, out: 0.5 }; // dollars per million tokens
const SURE = { id: "claude-sonnet-5-6", in: 2, out: 10 };
export const config = { maxDuration: 60 };

const db = async (token, data) => {
  const r = await fetch(DB, { method: "POST", headers: { "Content-Type": "application/json", apikey: KEY }, body: JSON.stringify({ p_token: token, p_data: data }) });
  if (!r.ok) throw Error("database " + r.status);
  return r.json();
};
const str = { type: "string" }, int = { type: "integer" }, bool = { type: "boolean" };
const obj = (properties) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const list = (items) => ({ type: "array", items });
const BOX = obj({ x1: int, y1: int, x2: int, y2: int });
const SCENE = obj({
  counters: list(obj({ name: str, customers: int, staff: int, customers_without_staff: int, note: str })),
  customers_total: int, staff_total: int, summary: str,
  phones: list(obj({ holder: { type: "string", enum: ["staff", "customer", "unclear"] }, doing: str, for_customer: bool, sure: { type: "string", enum: ["high", "medium", "low"] }, box: BOX })),
});
const CHECK = obj({ verdicts: list(obj({ number: int, object_in_hand: str, clearly_a_phone: bool, holder_is_staff: bool, for_customer: bool, what: str })) });

async function ask(m, schema, effort, imgs, text) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", signal: AbortSignal.timeout(40000),
    headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: m.id, max_tokens: 6000, output_config: { effort, format: { type: "json_schema", schema } },
      messages: [{ role: "user", content: [...imgs.map((data) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } })), { type: "text", text }] }] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(r.status === 401 ? "key_wrong" : /credit|billing/i.test(j.error?.message || "") ? "no_credit" : "claude_" + r.status);
  if (j.stop_reason !== "end_turn") throw Error("claude_" + j.stop_reason);
  const t = (j.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
  return { data: JSON.parse(t), usd: ((j.usage?.input_tokens || 0) * m.in + (j.usage?.output_tokens || 0) * m.out) / 1e6 };
}
// A close-up of one person, enlarged, so that a small object in the hand can be judged.
async function closeUp(img, box) {
  const src = sharp(Buffer.from(img, "base64")), { width: W, height: H } = await src.metadata();
  const px = (v, n) => (pct(v) / 1000) * n, mx = W * 0.025, my = H * 0.03;
  const left = Math.max(0, Math.round(px(Math.min(box.x1, box.x2), W) - mx)), top = Math.max(0, Math.round(px(Math.min(box.y1, box.y2), H) - my));
  const width = Math.min(W - left, Math.round(px(Math.abs(box.x2 - box.x1), W) + 2 * mx)), height = Math.min(H - top, Math.round(px(Math.abs(box.y2 - box.y1), H) + 2 * my));
  if (width < 30 || height < 30) return null;
  const k = Math.min(3, 1100 / Math.max(width, height));
  return (await src.extract({ left, top, width, height }).resize(Math.round(width * k), Math.round(height * k), { kernel: "lanczos3" }).jpeg({ quality: 90 }).toBuffer()).toString("base64");
}
const clip = (s, n = 300) => String(s ?? "").slice(0, n);
const pct = (v) => Math.min(1000, Math.max(0, Math.round(Number(v) || 0)));

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  const token = String(req.headers["x-floor-device"] || ""), b = req.body || {};
  if (!token || !/^[\w-]{1,20}$/.test(b.cam || "") || !/^[A-Za-z0-9+/=]{1000,4000000}$/.test(b.img || "") || !/^[A-Za-z0-9+/=]{500,400000}$/.test(b.small || "")) return res.status(400).json({ error: "bad" });
  let usd = 0;
  try {
    const go = await db(token, { a: "begin", cam: b.cam });
    if (go.error) return res.status(go.error === "limit" ? 429 : 403).json({ error: go.error });
    if (!process.env.ANTHROPIC_API_KEY) throw Error("key_missing");
    const zones = (Array.isArray(b.zones) ? b.zones : []).slice(0, 60).map((z) => {
      const x = z.points.map((p) => pct(p[0] * 1000)), y = z.points.map((p) => pct(p[1] * 1000));
      return `- ${z.type === "staff" ? "STAFF AREA" : "chair"} ${clip(z.name, 30)}: x ${Math.min(...x)}-${Math.max(...x)}, y ${Math.min(...y)}-${Math.max(...y)}`;
    }).join("\n");
    const a = await ask(FAST, SCENE, "low", [b.img], `This is one still picture from a ceiling camera in a jewellery shop in Kerala. The owner uses it to see whether customers are being looked after.

Staff wear a light pink or lilac shirt with dark trousers. Under the blue lights the shirt can look pale violet. Anyone else on the customer side of a counter is a customer. Someone in other clothes behind a counter may be a manager: count them as staff.

Areas marked by the owner, with x and y on a scale of 0 to 1000 from the top left corner:
${zones}

Report only what the picture shows. Do not guess who anyone is. Write only "customer" and "staff": never mention clothes, gender, age, religion, faces or looks. Empty chairs, mirrors, posters and mannequin busts are not people.

- counters: one entry for each STAFF AREA above and nothing else, using its exact name. Do not list chairs. Give the customers at that counter (sitting or standing) and the staff serving there. customers_without_staff is how many of them have no staff facing them. Keep note under 12 words, or empty.
- summary: one or two plain English sentences for the owner: where it is busy, who is waiting, which staff are free.
- phones: every person who visibly holds or looks at a mobile phone. Calculators, jewellery trays, price tags, bills, card machines and desk screens are not phones. Leave the list empty if there are none. for_customer is true when the phone is being used together with a customer, such as showing a design. box is around the whole person, on the 0 to 1000 scale.`);
    usd += a.usd;
    const s = a.data;
    let alerts = [];
    const sus = go.phone ? s.phones.filter((p) => p.holder !== "customer" && p.sure !== "low" && !p.for_customer).slice(0, 5) : [];
    const shots = [];
    for (const p of sus) {
      const data = await closeUp(b.img, p.box).catch(() => null);
      if (data) shots.push({ p, data });
    }
    if (shots.length) {
      const c = await ask(SURE, CHECK, "medium", shots.map((x) => x.data), `These are ${shots.length} close-up(s) cut from a ceiling camera picture in a jewellery shop, in order, number 1 first. Staff wear a light pink or lilac shirt. A quick first check thought each one shows a staff member using a mobile phone. It is often wrong, and a wrong alert is unfair to the person.

For each picture, first look at the hands and say in object_in_hand what is there. In this shop people constantly hold small plastic pouches, jewellery packets, price tags, bills, calculators, trays and cloths.
- clearly_a_phone: true only if you can really see a phone: a flat rectangular slab with a screen or a phone back, or a phone held to the ear. If it could just as well be a pouch, paper or calculator, or you cannot tell, answer false.
- holder_is_staff: the person holding it wears the staff shirt.
- for_customer: it is being shown to or used with a customer.
- what: under 15 words, only the action and the place. Nothing about looks, clothes or gender.`);
      usd += c.usd;
      alerts = c.data.verdicts.filter((v) => v.clearly_a_phone && v.holder_is_staff && !v.for_customer && shots[v.number - 1]).map((v) => {
        const x = shots[v.number - 1].p.box;
        return { kind: "phone", what: clip(v.what, 160), box: [pct(x.x1), pct(x.y1), pct(x.x2), pct(x.y2)] };
      });
    }
    const look = { summary: clip(s.summary, 500), customers: s.customers_total, staff: s.staff_total, seated_by_camera: Number(b.seated) || 0,
      counters: s.counters.slice(0, 12).map((c) => ({ name: clip(String(c.name).replace(/^STAFF AREA:?\s*/i, ""), 30), customers: c.customers, staff: c.staff, waiting: c.customers_without_staff, note: clip(c.note, 120) })) };
    await db(token, { a: "save", cam: b.cam, look, usd, alerts, jpg: alerts.length ? b.small : null });
    return res.status(200).json({ ok: true, alerts: alerts.length });
  } catch (e) {
    const err = clip(e.message, 60);
    await db(token, { a: "save", cam: b.cam, look: { error: err }, usd, alerts: [] }).catch(() => {});
    return res.status(502).json({ error: err });
  }
}
