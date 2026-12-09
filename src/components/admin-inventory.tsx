"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

type Inventory = {
 companies: { tenant_id: string; label: string; asset_count: number }[];
 has_more: boolean;
 next_cursor?: string | null;
};

export function AdminInventory() {
 const [challenge,setChallenge] = useState("");
 const [inventory,setInventory] = useState<Inventory | null>(null);
 const [message,setMessage] = useState("");
 const [busy,setBusy] = useState(false);
 const pending = useRef<AbortController | null>(null);
 useEffect(() => () => pending.current?.abort(), []);

 const mfa = (body: object, signal: AbortSignal) => fetch("/api/admin/session/mfa", {
  method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body), cache:"no-store", signal,
 });
 async function run(action: (signal: AbortSignal) => Promise<void>, { keepPage = false } = {}) {
  if (pending.current) return;
  const request = new AbortController();
  pending.current = request;
  setBusy(true);
  setMessage("");
  if (!keepPage) setInventory(null);
  try { await action(request.signal); }
  catch {
   if (!request.signal.aborted) setMessage("Laddinventeringen kunde inte hämtas. Försök igen.");
  } finally {
   if (pending.current === request) {
    pending.current = null;
    setBusy(false);
   }
  }
 }

 async function load(signal: AbortSignal, cursor?: string) {
  const query = cursor ? `?${new URLSearchParams({ cursor })}` : "";
  const response = await fetch(`/api/admin/charging-inventory${query}`, { cache:"no-store", signal });
  if (!response.ok) return response.status;
  const data: Inventory = await response.json();
  if (signal.aborted) return 0;
  setInventory(data);
  return 200;
 }

 async function open(signal: AbortSignal) {
  const status = await load(signal);
  if (status === 200 || signal.aborted) return;
  if (status !== 401) {
   setMessage(status === 403 ? "Du saknar åtkomst till laddinventeringen." : "Laddinventeringen kunde inte hämtas. Försök igen.");
   return;
  }
  const response = await mfa({action:"challenge"},signal);
  const data = await response.json();
  if (signal.aborted) return;
  if (response.ok && typeof data.challenge === "string") {
   setChallenge(data.challenge);
  } else if (data.error === "TOTP_REQUIRED") {
   setMessage("Laddinventeringen kräver en verifierad kodapp för ditt adminkonto.");
  } else {
   setMessage("Åtkomsten kunde inte verifieras. Logga in igen och försök på nytt.");
  }
 }

 async function nextPage(cursor: string) {
  await run(async signal => {
   const status = await load(signal, cursor);
   if (status === 200 || signal.aborted) return;
   if (status === 401 || status === 403) setInventory(null);
   if (status === 401) setMessage("Verifiera åtkomsten igen för att öppna laddinventeringen.");
   else if (status === 403) setMessage("Du saknar åtkomst till laddinventeringen.");
   else setMessage("Laddinventeringen kunde inte hämtas. Försök igen.");
  }, { keepPage: true });
 }

 async function confirm(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  const form = event.currentTarget;
  const code = new FormData(form).get("code");
  form.reset();
  await run(async signal => {
   const response = await mfa({action:"verify",challenge,code},signal);
   const data = await response.json();
   if (signal.aborted) return;
   if (response.ok) {
    setChallenge("");
    if (await load(signal) !== 200 && !signal.aborted) setMessage("Du saknar åtkomst till laddinventeringen.");
   } else if (data.error === "INVALID_CODE") {
    setMessage("Koden kunde inte verifieras. Försök igen.");
   } else {
    setChallenge("");
    setMessage("Verifieringen har avbrutits. Öppna laddinventeringen igen.");
   }
  });
 }

 function cancel() {
  pending.current?.abort();
  pending.current = null;
  setChallenge("");
  setInventory(null);
  setMessage("");
  setBusy(false);
 }

 return <section className="contact-form" aria-labelledby="admin-inventory-title" aria-busy={busy}>
  <h2 id="admin-inventory-title">Laddinventering</h2>
  {message && <p role="status">{message}</p>}
  {challenge ? <form className="admin-login" onSubmit={confirm}>
   <label>Kod från kodappen<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></label>
   <div className="actions">
    <button className="button primary" disabled={busy}>Verifiera kod</button>
    <button className="button" type="button" onClick={cancel}>Avbryt</button>
   </div>
  </form> : <button className="button" disabled={busy} onClick={() => void run(open)}>Visa laddinventering</button>}
  {inventory && <>
   {inventory.companies.length ? <div className="table-scroll admin-table"><table>
    <thead><tr><th>Företag</th><th>Laddresurser</th></tr></thead>
    <tbody>{inventory.companies.map(row=><tr key={row.tenant_id}><td>{row.label}</td><td>{row.asset_count}</td></tr>)}</tbody>
   </table></div> : <p>Det finns inga företag att visa.</p>}
   {inventory.next_cursor ? <button className="button" disabled={busy}
    onClick={() => { if (inventory.next_cursor) void nextPage(inventory.next_cursor); }}>Nästa sida</button>
    : inventory.has_more && <p>Fler företag finns i registret.</p>}
  </>}
 </section>;
}
