// Controllo rapido DOPO il deploy: il sito e il backend rispondono e sono protetti come previsto.
// Non serve accedere né inviare dati personali. Uso:
//   node scripts/smoke-test.mjs https://<backend> https://<sito>
const [apiArg, webArg] = process.argv.slice(2);
if (!apiArg) { console.error("Uso: node scripts/smoke-test.mjs <indirizzo-backend> [<indirizzo-sito>]"); process.exit(2); }
const api = apiArg.replace(/\/$/, "");
const web = webArg?.replace(/\/$/, "");
const apiHost = new URL(api).host;

let failed = 0, warned = 0;
const ok = (n) => console.log(`  ✓ ${n}`);
const ko = (n, why) => { failed++; console.log(`  ✗ ${n}${why ? ` — ${why}` : ""}`); };
const warn = (n, why) => { warned++; console.log(`  ⚠ ${n}${why ? ` — ${why}` : ""}`); };
async function check(name, fn) { try { const r = await fn(); if (r === true || r === undefined) ok(name); else if (r?.warn) warn(name, r.warn); else ko(name, r); } catch (e) { ko(name, e.message); } }
const get = (url, init) => fetch(url, { redirect: "manual", ...init });

console.log(`\nBackend: ${api}`);
await check("risponde (GET /api/health = 200 {ok:true})", async () => {
  const r = await get(`${api}/api/health`);
  const j = await r.json().catch(() => null);
  return r.status === 200 && j?.ok === true ? true : `stato ${r.status}`;
});
await check("intestazioni sicure sulle risposte (no-store, nosniff)", async () => {
  const r = await get(`${api}/api/health`);
  return /no-store/.test(r.headers.get("cache-control") ?? "") && r.headers.get("x-content-type-options") === "nosniff" ? true : "mancano no-store e/o nosniff";
});
const protectedCalls = [
  ["GET", "/api/notes"], ["GET", "/api/today"], ["GET", "/api/settings"], ["GET", "/api/people?q=a"],
  ["POST", "/api/transcribe"], ["POST", "/api/notes/x/extract"], ["POST", "/api/notes/x/confirm"], ["POST", "/api/notes/x/commit"],
  ["PUT", "/api/notes/x/text"], ["DELETE", "/api/notes/x"],
];
for (const [m, p] of protectedCalls) {
  await check(`${m} ${p} senza accesso → 401`, async () => {
    const r = await get(`${api}${p}`, { method: m });
    return r.status === 401 ? true : `stato ${r.status} (deve essere 401)`;
  });
}
await check("un token falso viene rifiutato (401)", async () => {
  const r = await get(`${api}/api/notes`, { headers: { Authorization: "Bearer abc.def.ghi" } });
  return r.status === 401 ? true : `stato ${r.status}`;
});
await check("un token 'senza firma' (alg none) viene rifiutato (401)", async () => {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const t = `${b({ alg: "none", typ: "JWT" })}.${b({ aud: "x", exp: 4102444800, scp: "access", oid: "u" })}.`;
  const r = await get(`${api}/api/notes`, { headers: { Authorization: `Bearer ${t}` } });
  return r.status === 401 ? true : `stato ${r.status}`;
});
await check("un file audio troppo grande (14 MB) viene rifiutato subito (413)", async () => {
  const r = await get(`${api}/api/transcribe`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: new Uint8Array(14 * 1024 * 1024) });
  return r.status === 413 || r.status === 401 ? (r.status === 413 ? true : { warn: "401 invece di 413: il limite è applicato dopo l'accesso (accettabile)" }) : `stato ${r.status}`;
});
await check("un sito estraneo NON è ammesso dal CORS", async () => {
  const r = await get(`${api}/api/notes`, { method: "OPTIONS", headers: { Origin: "https://sito-estraneo.example", "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization" } });
  const allow = r.headers.get("access-control-allow-origin");
  return allow === null || (allow !== "*" && !allow.includes("estraneo")) ? true : `ammette "${allow}"`;
});
if (web) {
  await check("il sito ammette il CORS (richiesta preliminare dal sito)", async () => {
    const r = await get(`${api}/api/notes`, { method: "OPTIONS", headers: { Origin: web, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization" } });
    return r.headers.get("access-control-allow-origin") === web ? true : `allow-origin = ${r.headers.get("access-control-allow-origin")}`;
  });
}

if (web) {
  console.log(`\nSito: ${web}`);
  const home = await get(`${web}/`).catch(() => null);
  const h = (n) => home?.headers.get(n) ?? "";
  await check("la pagina si apre (200)", () => (home?.status === 200 ? true : `stato ${home?.status}`));
  const csp = h("content-security-policy");
  await check("regole di sicurezza (CSP) presenti", () => (csp ? true : "manca"));
  await check("CSP: niente script/stili in linea né eval", () => (!/unsafe-inline|unsafe-eval/.test(csp) ? true : "contiene unsafe-inline/unsafe-eval"));
  await check("CSP: il sito non può essere incorporato in altre pagine", () => (/frame-ancestors 'none'/.test(csp) ? true : "manca frame-ancestors 'none'"));
  await check("CSP: ammette l'indirizzo esatto del backend", () => {
    if (csp.includes(apiHost)) return true;
    return /\*\.azurewebsites\.net/.test(csp) ? { warn: `usa ancora il jolly *.azurewebsites.net: sostituirlo con ${apiHost}` } : `il backend ${apiHost} non è ammesso: l'app non riuscirebbe a chiamarlo`;
  });
  await check("HSTS (solo HTTPS)", () => (/max-age=\d+/.test(h("strict-transport-security")) ? true : "manca"));
  await check("X-Content-Type-Options: nosniff", () => (h("x-content-type-options") === "nosniff" ? true : "manca"));
  await check("X-Frame-Options", () => (/deny|sameorigin/i.test(h("x-frame-options")) ? true : "manca"));
  await check("microfono consentito solo al sito (Permissions-Policy)", () => (/microphone=\(self\)/.test(h("permissions-policy")) ? true : "manca microphone=(self)"));
  await check("manifest dell'app installabile", async () => {
    const r = await get(`${web}/manifest.webmanifest`); const j = await r.json().catch(() => null);
    return r.status === 200 && j?.name ? true : `stato ${r.status}`;
  });
  await check("service worker presente", async () => { const r = await get(`${web}/sw.js`); return r.status === 200 && /javascript/.test(r.headers.get("content-type") ?? "") ? true : `stato ${r.status}`; });
  await check("un indirizzo interno qualsiasi riapre l'app (200)", async () => { const r = await get(`${web}/qualcosa/di/inesistente`); return r.status === 200 ? true : `stato ${r.status}`; });
}

console.log(`\n${failed ? `✗ ${failed} controlli falliti` : "✓ Tutto in ordine"}${warned ? `, ${warned} avvisi` : ""}.`);
process.exit(failed ? 1 : 0);
