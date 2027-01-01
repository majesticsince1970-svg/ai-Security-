// Receives one picture from the shop PC, asks Claude what is happening, and stores the answer.
// The Claude API key is the ANTHROPIC_API_KEY setting in Vercel. It is never in this code.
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
const CHECK = obj({ verdicts: list(obj({ number: int, staff_using_phone: bool, for_customer: bool, what: str })) });

async function ask(m, schema, effort, img, text) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", signal: AbortSignal.timeout(40000),
    headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: m.id, max_tokens: 6000, output_config: { effort, format: { type: "json_schema", schema } },
      messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: img } }, { type: "text", text }] }] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(r.status === 401 ? "key_wrong" : /credit|billing/i.test(j.error?.message || "") ? "no_credit" : "claude_" + r.status);
  if (j.stop_reason !== "end_turn") throw Error("claude_" + j.stop_reason);
  const t = (j.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
  return { data: JSON.parse(t), usd: ((j.usage?.input_tokens || 0) * m.in + (j.usage?.output_tokens || 0) * m.out) / 1e6 };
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
      return `- ${clip(z.name, 30)} (${z.type === "staff" ? "where staff stand" : "customer chair"}): x ${Math.min(...x)}-${Math.max(...x)}, y ${Math.min(...y)}-${Math.max(...y)}`;
    }).join("\n");
    const a = await ask(FAST, SCENE, "medium", b.img, `This is one still picture from a ceiling camera in a jewellery shop in Kerala. The owner uses it to see whether customers are being looked after.

Staff wear a light pink or lilac shirt with dark trousers. Under the blue lights the shirt can look pale violet. Anyone else on the customer side of a counter is a customer. Someone in other clothes behind a counter may be a manager: count them as staff.

Areas marked by the owner, with x and y on a scale of 0 to 1000 from the top left corner:
${zones}

Report only what the picture shows. Do not guess who anyone is, and do not describe faces, age, religion or looks. Empty chairs, mirrors, posters and mannequin busts are not people.

- counters: one entry per staff area above, with the customers at it (sitting or standing) and the staff serving there. customers_without_staff is how many of them have no staff facing them. Keep note under 12 words, or empty.
- summary: one or two plain English sentences for the owner: where it is busy, who is waiting, which staff are free.
- phones: every person who visibly holds or looks at a mobile phone. Calculators, jewellery trays, price tags, bills, card machines and desk screens are not phones. Leave the list empty if there are none. for_customer is true when the phone is being used together with a customer, such as showing a design. box is around the whole person, on the 0 to 1000 scale.`);
    usd += a.usd;
    const s = a.data;
    let alerts = [];
    const sus = go.phone ? s.phones.filter((p) => p.holder !== "customer" && p.sure !== "low" && !p.for_customer).slice(0, 5) : [];
    if (sus.length) {
      const c = await ask(SURE, CHECK, "medium", b.img, `This is a ceiling camera picture from a jewellery shop. Staff wear a light pink or lilac shirt. A first check thought these people are staff using a mobile phone. Boxes are x1,y1,x2,y2 on a scale of 0 to 1000 from the top left.
${sus.map((p, i) => `${i + 1}. box ${pct(p.box.x1)},${pct(p.box.y1)},${pct(p.box.x2)},${pct(p.box.y2)}: ${clip(p.doing, 120)}`).join("\n")}

Look carefully at each one. staff_using_phone is true only if you can actually see a phone in the hand or at the ear of a staff member. A calculator, tray, jewellery box, paper, or hands that are just held together is false. If you cannot tell, answer false. for_customer is true if it is being used with a customer. what: under 15 words, describing only the action and place, not the person's looks.`);
      usd += c.usd;
      alerts = c.data.verdicts.filter((v) => v.staff_using_phone && !v.for_customer && sus[v.number - 1]).map((v) => {
        const x = sus[v.number - 1].box;
        return { kind: "phone", what: clip(v.what, 160), box: [pct(x.x1), pct(x.y1), pct(x.x2), pct(x.y2)] };
      });
    }
    const look = { summary: clip(s.summary, 500), customers: s.customers_total, staff: s.staff_total, seated_by_camera: Number(b.seated) || 0,
      counters: s.counters.slice(0, 12).map((c) => ({ name: clip(c.name, 30), customers: c.customers, staff: c.staff, waiting: c.customers_without_staff, note: clip(c.note, 120) })) };
    await db(token, { a: "save", cam: b.cam, look, usd, alerts, jpg: alerts.length ? b.small : null });
    return res.status(200).json({ ok: true, alerts: alerts.length });
  } catch (e) {
    const err = clip(e.message, 60);
    await db(token, { a: "save", cam: b.cam, look: { error: err }, usd, alerts: [] }).catch(() => {});
    return res.status(502).json({ error: err });
  }
}
