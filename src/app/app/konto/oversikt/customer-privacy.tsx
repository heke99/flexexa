import { useEffect, useRef, useState } from "react";
import { isPrivacyRequestKind, personalProfileExport, privacyReceipt, type PrivacyRequestKind } from "@/lib/customer-privacy";

type PrivacyFetch = (path: string, body: object, signal: AbortSignal, key?: string) =>
  Promise<{ status: number; ok: boolean; data: unknown }>;

const unavailable = "Åtgärden kunde inte genomföras. Försök igen.";
const reauthenticate = "Logga ut och logga in igen innan du försöker på nytt.";

function saveProfile(data: object) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "flexexa-kontouppgifter.json";
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function CustomerPrivacy({ accountId, request }: { accountId: string; request: PrivacyFetch }) {
  const pending = useRef<AbortController | null>(null);
  const keys = useRef<Partial<Record<PrivacyRequestKind, string>>>({});
  const [kind, setKind] = useState<PrivacyRequestKind>("access");
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => () => pending.current?.abort(), []);

  async function submit(action: "export" | PrivacyRequestKind) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setWorking(true);
    setMessage("");
    const exporting = action === "export";
    try {
      const key = exporting ? undefined : (keys.current[action] ??= crypto.randomUUID());
      const response = await request(`/api/kundkonto/${accountId}/integritet/${exporting ? "utdrag" : "begaran"}`,
        exporting ? {} : { kind: action }, controller.signal, key);
      const { data } = response;
      if (controller.signal.aborted) return;
      if (!response.ok) {
        const error = data && typeof data === "object" && "error" in data ? data.error : null;
        setMessage(error === "REAUTHENTICATION_REQUIRED" || error === "UNAUTHENTICATED" ? reauthenticate : unavailable);
        return;
      }
      if (exporting) {
        const profile = personalProfileExport(data, accountId);
        if (!profile || response.status !== 200) throw Error(unavailable);
        saveProfile(profile);
        setMessage("Kontouppgifterna har hämtats.");
      } else {
        const receipt = privacyReceipt(data, action);
        if (!receipt || response.status !== 201) throw Error(unavailable);
        setMessage(`Begäran är registrerad för handläggning. Referens ${receipt.reference}.`);
      }
    } catch {
      if (!controller.signal.aborted) setMessage(unavailable);
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setWorking(false);
    }
  }

  return <section aria-labelledby="account-privacy-title" aria-busy={working}>
    <h3 id="account-privacy-title">Mina personuppgifter</h3>
    <p>Ladda ned dina grundläggande kontouppgifter eller skicka en begäran om fullständigt registerutdrag eller radering.</p>
    <button className="button" type="button" disabled={working} onClick={() => void submit("export")}>Ladda ned kontouppgifter</button>
    <form className="wizard-form" method="post" onSubmit={event => {
      event.preventDefault();
      void submit(kind);
    }}>
      <label>Typ av begäran<select value={kind} disabled={working} onChange={event => {
        if (isPrivacyRequestKind(event.target.value)) {
          setKind(event.target.value);
          setMessage("");
        }
      }}>
        <option value="access">Fullständigt registerutdrag</option>
        <option value="erasure">Radering av personuppgifter</option>
      </select></label>
      <button className="button" type="submit" disabled={working}>{working ? "Arbetar …" : "Skicka begäran"}</button>
    </form>
    <p className="fine" role="status">{message}</p>
  </section>;
}
