"use client";

import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { accountRoleLabels, type CustomerAccount } from "@/lib/customer-accounts";
import type { RequestedProductKey } from "@/lib/customer-product-access";
import type { CustomerVehiclePage } from "@/lib/customer-vehicles";
import type { CustomerSessionPage } from "@/lib/customer-sessions";
import { CustomerPrivacy, type PrivacyAction } from "./customer-privacy";
import { CustomerProducts, type ProductSelection } from "./customer-products";
import { CustomerOrdersPanel, type OrderSelection } from "./customer-orders";
import { CustomerVehiclesPanel, type VehicleSelection } from "./customer-vehicles";
import { CustomerSessionsPanel, type SessionSelection } from "./customer-sessions";

const unavailable = "Kontona kunde inte hämtas. Försök igen eller öppna kundportalen.";
const productsUnavailable = "Produkterna kunde inte hämtas. Försök igen eller öppna kundportalen.";
const expired = "Sessionen har löpt ut. Logga in igen.";
const accessDenied = "Åtgärden nekades. Kontolistan har hämtats på nytt.";
const invalidCode = "Koden kunde inte bekräftas. Försök igen.";
const emailCodeNotice = "Om adressen har ett konto och en kod kan skickas får du ett mejl.";
const emailCodeCooldownMs = 60_000;
type CustomerLogin = { client: SupabaseClient; session: Session };
type ProductRequest = { request: AbortController; revalidate: boolean };
type ProductConfirmation = { account: CustomerAccount; selection: ProductSelection; mutation: ProductRequest };
function accountRequest(login: CustomerLogin, signal: AbortSignal) {
  return { headers: { Authorization: `Bearer ${login.session.access_token}` },
    credentials: "omit", cache: "no-store", redirect: "error", signal } as const;
}
type VerificationFactor = { id: string; name: string };
type EmailCodeStep = "address" | { address: string };

function customerAuth(authUrl: string, publishableKey: string) {
  return createClient(authUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, {
      ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
    }) },
  });
}

async function releaseCustomerAuth(client?: SupabaseClient) {
  if (!client) return null;
  try {
    return await client.auth.signOut({ scope: "local" });
  } catch {
    return null;
  } finally {
    client.auth.dispose();
  }
}

function sessionDuration(session: Session) {
  return Math.max(0, session.expires_at === undefined
    ? session.expires_in * 1000 : session.expires_at * 1000 - Date.now());
}

function accountError(code: string) {
  switch (code) {
    case "MFA_REQUIRED":
    case "RECOVERY_REQUIRED":
      return "Inloggningen behöver bekräftas. Se Hjälp med inloggning för dina alternativ.";
    case "VERIFIED_EMAIL_REQUIRED":
      return "Bekräfta din e-postadress och logga in igen.";
    case "UNAUTHENTICATED":
      return expired;
    case "ACCESS_DENIED":
      return "Kontona är inte tillgängliga för den här inloggningen.";
    case "RATE_LIMITED":
      return "För många försök. Vänta en stund och försök igen.";
    default:
      return unavailable;
  }
}

export function CustomerAccounts({ authUrl, publishableKey, emailOtpEnabled, startEmailCode, sandboxGlobalLogout, readOnly = false }: {
  authUrl: string; publishableKey: string; emailOtpEnabled: boolean; startEmailCode: boolean; sandboxGlobalLogout: boolean;
  readOnly?: boolean;
}) {
  const active = useRef<CustomerLogin | null>(null);
  const pending = useRef<{ login: CustomerLogin; factors: VerificationFactor[] } | null>(null);
  const operation = useRef<AbortController | null>(null);
  const personalAccountCreation = useRef<AbortController | null>(null);
  const privacyRequestKeys = useRef(new Map<string, string>());
  const globalLogoutRequest = useRef<AbortController | null>(null);
  const productRequest = useRef<ProductRequest | null>(null);
  const expiration = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const accountHeading = useRef<HTMLHeadingElement | null>(null);
  const personalName = useRef<HTMLInputElement | null>(null);
  const email = useRef<HTMLInputElement | null>(null);
  const password = useRef<HTMLInputElement | null>(null);
  const code = useRef<HTMLInputElement | null>(null);
  const factor = useRef<HTMLSelectElement | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [working, setWorking] = useState(false);
  const [creatingPersonal, setCreatingPersonal] = useState(false);
  const [message, setMessage] = useState("");
  const [accounts, setAccounts] = useState<CustomerAccount[] | null>(null);
  const [products, setProducts] = useState<ProductSelection | null>(null);
  const [orders, setOrders] = useState<OrderSelection | null>(null);
  const [vehicles, setVehicles] = useState<VehicleSelection | null>(null);
  const [sessions, setSessions] = useState<SessionSelection | null>(null);
  const [factors, setFactors] = useState<VerificationFactor[] | null>(null);
  const [emailStep, setEmailStep] = useState<EmailCodeStep | null>(emailOtpEnabled && startEmailCode ? "address" : null);
  const [emailRetryAt, setEmailRetryAt] = useState(0);

  const [confirmGlobalLogout, setConfirmGlobalLogout] = useState(false);
  const [revokingAll, setRevokingAll] = useState(false);

  const clear = useCallback((reason = "", alreadyRevoked = false) => {
    const client = active.current?.client ?? pending.current?.login.client;
    operation.current?.abort();
    operation.current = null;
    personalAccountCreation.current = null;
    privacyRequestKeys.current.clear();
    globalLogoutRequest.current = null;
    productRequest.current = null;
    clearTimeout(expiration.current);
    active.current = null;
    pending.current = null;
    setEmailStep(null);
    setFactors(null);
    setAccounts(null);
    setProducts(null);
    setOrders(null);
    setVehicles(null);
    setSessions(null);
    setSignedIn(false);
    setWorking(false);
    setCreatingPersonal(false);
    setConfirmGlobalLogout(false);
    setRevokingAll(false);
    setMessage(reason);
    if (!alreadyRevoked) return releaseCustomerAuth(client);
    client?.auth.dispose();
    return Promise.resolve(null);
  }, []);

  const beginVerification = useCallback(async (login: CustomerLogin, request: AbortController) => {
    const auth = login.client.auth;
    try {
      const assurance = await auth.mfa.getAuthenticatorAssuranceLevel(login.session.access_token);
      if (operation.current !== request) return;
      if (assurance.data?.currentLevel === "aal1" && assurance.data.nextLevel === "aal2") {
        const result = await auth.mfa.listFactors();
        if (operation.current !== request) return;
        const verified = result.data?.totp.filter(item => item.status === "verified").map((item, index) => ({
          id: item.id, name: item.friendly_name || `Kodapp ${index + 1}`,
        }));
        if (verified?.length) {
          active.current = null;
          pending.current = { login, factors: verified };
          setSignedIn(false);
          setFactors(verified);
          return;
        }
      }
    } catch {
      if (operation.current !== request) return;
    }
    void clear(accountError("MFA_REQUIRED"));
  }, [clear]);

  const load = useCallback(async (notice = "", createdAccount?: string, productConfirmation?: ProductConfirmation) => {
    const login = active.current;
    if (!login) return;
    operation.current?.abort();
    const request = new AbortController();
    operation.current = request;
    if (productConfirmation) productConfirmation.mutation.request = request;
    if (notice || (productConfirmation && document.activeElement?.id === "account-products-title")) accountHeading.current?.focus();
    setAccounts(null);
    setConfirmGlobalLogout(false);
    setProducts(null);
    setOrders(null);
    setVehicles(null);
    setSessions(null);
    setMessage("");
    setWorking(true);
    setCreatingPersonal(false);
    try {
      const response = await fetch("/api/kundkonto", {
        headers: { Authorization: `Bearer ${login.session.access_token}` },
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: request.signal,
      });
      const result = await response.json();
      if (operation.current !== request) return;
      if (response.status === 403 && result.error === "MFA_REQUIRED") {
        await beginVerification(login, request);
      } else if (response.status === 401 || response.status === 403) {
        void clear(accountError(result.error));
      } else {
        setSignedIn(true);
        if (response.ok) {
          const items: CustomerAccount[] = result.items;
          setAccounts(items);
          const available = !createdAccount || items.some(account => account.id === createdAccount &&
            account.kind === "personal" && account.role === "owner");
          setMessage(available ? notice : "Privatkontot kunde inte bekräftas i kontolistan.");
          if (productConfirmation) {
            const { account, selection } = productConfirmation;
            const current = items.find(item => item.id === account.id && item.kind === account.kind && item.role === account.role);
            if (current) setProducts({ ...selection, accountName: current.name });
            else setMessage("Din åtkomst till kontot har ändrats. Kontolistan har hämtats på nytt.");
          }
        } else setMessage(accountError(result.error));
      }
    } catch {
      if (operation.current === request) {
        setSignedIn(true);
        setMessage(unavailable);
      }
    } finally {
      if (operation.current === request) {
        operation.current = null;
        setWorking(false);
      }
    }
  }, [beginVerification, clear]);

  useEffect(() => {
    const revalidate = () => {
      if (document.visibilityState !== "visible" || personalAccountCreation.current || globalLogoutRequest.current) return;
      const pendingProduct = productRequest.current;
      if (pendingProduct && operation.current === pendingProduct.request) {
        pendingProduct.revalidate = true;
        return;
      }
      void load();
    };
    const leave = () => { void clear(); };
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", revalidate);
    return () => {
      const client = active.current?.client ?? pending.current?.login.client;
      operation.current?.abort();
      operation.current = null;
      personalAccountCreation.current = null;
      globalLogoutRequest.current = null;
      productRequest.current = null;
      clearTimeout(expiration.current);
      active.current = null;
      pending.current = null;
      void releaseCustomerAuth(client);
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", revalidate);
    };
  }, [clear, load]);

  useEffect(() => {
    if (!emailRetryAt) return;
    const timer = setTimeout(() => setEmailRetryAt(0), Math.max(0, emailRetryAt - Date.now()));
    return () => clearTimeout(timer);
  }, [emailRetryAt]);

  async function createPersonal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const login = active.current;
    if (!login || operation.current || !accounts || accounts.some(account => account.kind === "personal" && account.role === "owner")) return;
    const name = personalName.current?.value.trim() ?? "";
    if (!name || name.length > 160) {
      setMessage("Ange ett namn på privatkontot.");
      return;
    }

    const request = new AbortController();
    operation.current = request;
    personalAccountCreation.current = request;
    setCreatingPersonal(true);
    setMessage("");
    const uncertain = "Privatkontot kunde inte bekräftas. Försök igen eller uppdatera kontolistan.";
    try {
      const options = accountRequest(login, request.signal);
      const response = await fetch("/api/kundkonto", { ...options, method: "POST",
        headers: { ...options.headers, "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
      const result = await response.json();
      if (operation.current !== request) return;
      if (response.status === 201) {
        await load("Ditt privatkonto är klart.", result.id);
      } else if (response.status === 401 || (response.status === 403 && result.error !== "ACCESS_DENIED")) {
        void clear(accountError(result.error));
      } else if (response.status === 403) {
        await load(accessDenied);
      } else if (response.status === 409) {
        setMessage("Privatkontot är inte tillgängligt för den här inloggningen. Kontakta kundsupport.");
      } else {
        setMessage(response.status === 429 ? accountError(result.error) : uncertain);
      }
    } catch {
      if (operation.current === request) setMessage(uncertain);
    } finally {
      if (personalAccountCreation.current === request) personalAccountCreation.current = null;
      if (operation.current === request) {
        operation.current = null;
        setCreatingPersonal(false);
      }
    }
  }

  async function showProducts(account: CustomerAccount, productKey?: RequestedProductKey) {
    const login = active.current;
    if (!login || working || creatingPersonal) return;
    operation.current?.abort();
    const request = new AbortController();
    operation.current = request;
    const mutation: ProductRequest | null = productKey ? { request, revalidate: false } : null;
    if (mutation) productRequest.current = mutation;
    const selection = { accountId: account.id, accountName: account.name };
    let outcome: ProductSelection | null = null;
    setMessage("");
    setOrders(null);
    setVehicles(null);
    setSessions(null);
    setProducts({ ...selection, status: "loading", sending: !!productKey });
    try {
      const path = `/api/kundkonto/${encodeURIComponent(account.id)}/produkter`;
      const options = accountRequest(login, request.signal);
      const submission = productKey ? await fetch(`${path}/${productKey}`, { ...options, method: "POST" }) : null;
      if (operation.current !== request) return;
      const response = submission && !submission.ok ? submission : await fetch(path, options);
      const result = await response.json();
      if (operation.current !== request) return;
      if (response.status === 401 || (response.status === 403 && result.error !== "ACCESS_DENIED")) {
        void clear(accountError(result.error));
      } else if (response.status === 403) {
        void load(accessDenied);
      } else if (response.ok) {
        outcome = { ...selection, status: "ready", access: result };
      } else {
        outcome = { ...selection, status: "error", message: response.status === 429 ? accountError(result.error) :
          productKey ? "Begäran kunde inte bekräftas. Läs om produkterna för att se om den registrerades." : productsUnavailable };
      }
    } catch {
      outcome = { ...selection, status: "error", message: productKey
        ? "Begäran kunde inte bekräftas. Läs om produkterna för att se om den registrerades." : productsUnavailable };
    } finally {
      if (operation.current === request) {
        if (mutation?.revalidate && outcome) {
          await load("", undefined, { account, selection: outcome, mutation });
        } else {
          operation.current = null;
          if (outcome) setProducts(outcome);
        }
      }
      if (productRequest.current === mutation) productRequest.current = null;
    }
  }

  async function showOrders(account: CustomerAccount) {
    const login = active.current;
    if (!login || working || creatingPersonal || account.role === "driver") return;
    operation.current?.abort();
    const request = new AbortController();
    operation.current = request;
    const selection = { accountId: account.id, accountName: account.name };
    const unavailableOrders = "Beställningarna kunde inte hämtas. Försök igen eller öppna kundportalen.";
    setMessage("");
    setProducts(null);
    setVehicles(null);
    setSessions(null);
    setOrders({ ...selection, status: "loading" });
    try {
      const response = await fetch(`/api/kundkonto/${encodeURIComponent(account.id)}/bestallningar`, accountRequest(login, request.signal));
      const result = await response.json();
      if (operation.current !== request) return;
      if (response.status === 401 || (response.status === 403 && result.error !== "ACCESS_DENIED")) {
        void clear(accountError(result.error));
      } else if (response.status === 403) {
        void load(accessDenied);
      } else if (response.ok) {
        setOrders({ ...selection, status: "ready", orders: result });
      } else {
        const message = response.status === 429 ? accountError(result.error) : unavailableOrders;
        setOrders({ ...selection, status: "error", message });
      }
    } catch {
      if (operation.current === request) setOrders({ ...selection, status: "error", message: unavailableOrders });
    } finally {
      if (operation.current === request) operation.current = null;
    }
  }

  async function showVehicles(account: CustomerAccount, previous?: CustomerVehiclePage) {
    const login = active.current;
    if (!login || working || creatingPersonal) return;
    operation.current?.abort();
    const request = new AbortController();
    operation.current = request;
    const selection = { accountId: account.id, accountName: account.name };
    const unavailableVehicles = "Fordonen kunde inte hämtas. Försök igen eller öppna kundportalen.";
    const showError = (message: string) => setVehicles(previous
      ? { ...selection, status: "ready", vehicles: previous, pageError: message }
      : { ...selection, status: "error", message });
    setMessage("");
    setProducts(null);
    setOrders(null);
    setSessions(null);
    setVehicles(previous ? { ...selection, status: "ready", vehicles: previous, paging: true } : { ...selection, status: "loading" });
    try {
      const query = previous?.nextCursor ? `?after=${encodeURIComponent(previous.nextCursor)}` : "";
      const response = await fetch(`/api/kundkonto/${encodeURIComponent(account.id)}/fordon${query}`, accountRequest(login, request.signal));
      const result = await response.json();
      if (operation.current !== request) return;
      if (response.status === 401 || (response.status === 403 && result.error !== "ACCESS_DENIED")) {
        void clear(accountError(result.error));
      } else if (response.status === 403) {
        void load(accessDenied);
      } else if (response.ok) {
        const page: CustomerVehiclePage = result;
        setVehicles({ ...selection, status: "ready", vehicles: {
          items: [...(previous?.items ?? []), ...page.items], nextCursor: page.nextCursor,
        } });
      } else if (response.status === 400 && result.error === "INVALID_CURSOR") {
        setVehicles({ ...selection, status: "error", message: "Fordonslistan har ändrats. Hämta listan på nytt." });
      } else {
        const message = response.status === 429 ? accountError(result.error) : unavailableVehicles;
        showError(message);
      }
    } catch {
      if (operation.current === request) showError(unavailableVehicles);
    } finally {
      if (operation.current === request) operation.current = null;
    }
  }

  async function showSessions(account: CustomerAccount, sessionId?: string, previous?: CustomerSessionPage) {
    const login = active.current;
    if (!login || working || creatingPersonal) return;
    operation.current?.abort();
    const request = new AbortController();
    operation.current = request;
    const selection = { accountId: account.id, accountName: account.name, sessionId };
    const unavailableSessions = "Laddningarna kunde inte hämtas. Försök igen eller öppna kundportalen.";
    const showError = (message: string) => setSessions(previous
      ? { ...selection, status: "list", page: previous, pageError: message }
      : { ...selection, status: "error", message });
    setMessage("");
    setProducts(null);
    setOrders(null);
    setVehicles(null);
    setSessions(previous ? { ...selection, status: "list", page: previous, paging: true } : { ...selection, status: "loading" });
    try {
      const detail = sessionId ? `/${encodeURIComponent(sessionId)}` : "";
      const query = previous?.nextCursor ? `?after=${encodeURIComponent(previous.nextCursor)}` : "";
      const response = await fetch(`/api/kundkonto/${encodeURIComponent(account.id)}/laddningar${detail}${query}`, accountRequest(login, request.signal));
      const result = await response.json();
      if (operation.current !== request) return;
      if (response.status === 401 || (response.status === 403 && result.error !== "ACCESS_DENIED")) {
        void clear(accountError(result.error));
      } else if (response.status === 403) {
        void load(accessDenied);
      } else if (response.ok) {
        if (sessionId) setSessions({ ...selection, status: "detail", session: result });
        else {
          const page: CustomerSessionPage = result;
          const seen = new Set(previous?.items.map(session => session.id.toLowerCase()));
          if (page.items.some(session => seen.has(session.id.toLowerCase()))) showError(unavailableSessions);
          else setSessions({ ...selection, status: "list", page: { ...page, items: [...(previous?.items ?? []), ...page.items] } });
        }
      } else {
        const message = response.status === 404 && result.error === "NOT_FOUND" ? "Laddningen är inte tillgänglig på det här kontot."
          : response.status === 429 ? accountError(result.error) : unavailableSessions;
        showError(message);
      }
    } catch {
      if (operation.current === request) showError(unavailableSessions);
    } finally {
      if (operation.current === request) operation.current = null;
    }
  }

  function openSession(client: SupabaseClient, session: Session) {
    active.current = { client, session };
    clearTimeout(expiration.current);
    expiration.current = setTimeout(() => { void clear(expired); }, sessionDuration(session));
    void load();
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (operation.current || active.current || pending.current) return;
    const form = event.currentTarget;
    const credentials = { email: email.current?.value.trim() ?? "", password: password.current?.value ?? "" };
    form.reset();
    const request = new AbortController();
    operation.current = request;
    setWorking(true);
    setMessage("");
    let client: SupabaseClient | undefined;
    let handedOff = false;
    try {
      client = customerAuth(authUrl, publishableKey);
      const { data, error } = await client.auth.signInWithPassword(credentials);
      if (operation.current !== request) return;
      if (error || !data.session) {
        setMessage(error?.status === 429 ? accountError("RATE_LIMITED") : "Inloggningen lyckades inte. Kontrollera dina uppgifter eller fortsätt i kundportalen.");
        return;
      }
      handedOff = true;
      openSession(client, data.session);
    } catch {
      if (operation.current === request) setMessage("Inloggningen kunde inte slutföras. Försök igen eller öppna kundportalen.");
    } finally {
      if (!handedOff) void releaseCustomerAuth(client);
      if (operation.current === request) {
        operation.current = null;
        setWorking(false);
      }
    }
  }

  async function requestEmailCode() {
    if (!emailOtpEnabled || !emailStep || operation.current || active.current || pending.current || Date.now() < emailRetryAt) return;
    const address = (emailStep === "address" ? email.current?.value : emailStep.address)?.trim().toLowerCase();
    if (!address || address.length > 254 || !/^[^@\s]+@[^@\s]+$/.test(address)) return;
    const request = new AbortController();
    operation.current = request;
    setWorking(true);
    setMessage("");
    setEmailRetryAt(Date.now() + emailCodeCooldownMs);
    let client: SupabaseClient | undefined;
    try {
      client = customerAuth(authUrl, publishableKey);
      await client.auth.signInWithOtp({ email: address, options: { shouldCreateUser: false } });
    } catch {
      // Delivery and account existence are both unknown to this screen.
    } finally {
      client?.auth.dispose();
      if (operation.current === request) {
        operation.current = null;
        setWorking(false);
        setEmailStep({ address });
        setMessage(emailCodeNotice);
      }
    }
  }

  async function confirmEmailCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!emailOtpEnabled || !emailStep || emailStep === "address" || operation.current || active.current || pending.current) return;
    const digits = code.current?.value ?? "";
    event.currentTarget.reset();
    if (!/^[0-9]{6}$/.test(digits)) {
      setMessage(invalidCode);
      return;
    }
    const request = new AbortController();
    operation.current = request;
    setWorking(true);
    setMessage("");
    let client: SupabaseClient | undefined;
    let handedOff = false;
    try {
      client = customerAuth(authUrl, publishableKey);
      const { data, error } = await client.auth.verifyOtp({ email: emailStep.address, token: digits, type: "email" });
      if (operation.current !== request) return;
      const session = data.session;
      if (error || !session || session.user.email?.trim().toLowerCase() !== emailStep.address) {
        setMessage(invalidCode);
        return;
      }
      handedOff = true;
      setEmailStep(null);
      openSession(client, session);
    } catch {
      if (operation.current === request) setMessage(invalidCode);
    } finally {
      if (!handedOff) void releaseCustomerAuth(client);
      if (operation.current === request) {
        operation.current = null;
        setWorking(false);
      }
    }
  }

  async function confirmVerification(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const verification = pending.current;
    if (!verification || operation.current) return;
    const factorId = factor.current?.value ?? verification.factors[0]?.id ?? "";
    const digits = code.current?.value ?? "";
    if (code.current) code.current.value = "";
    if (!/^[0-9]{6}$/.test(digits) || !verification.factors.some(item => item.id === factorId)) {
      setMessage(invalidCode);
      return;
    }

    const request = new AbortController();
    operation.current = request;
    setWorking(true);
    setMessage("");
    const { login } = verification;
    const auth = login.client.auth;
    let upgraded = false;
    try {
      const result = await auth.mfa.challengeAndVerify({ factorId, code: digits });
      if (operation.current !== request) {
        if (result.data) void releaseCustomerAuth(login.client);
        return;
      }
      if (result.error || !result.data) {
        setMessage(invalidCode);
        return;
      }
      upgraded = true;
      const { data: { session } } = await auth.getSession();
      if (operation.current !== request) {
        void releaseCustomerAuth(login.client);
        return;
      }
      const assurance = session && await auth.mfa.getAuthenticatorAssuranceLevel(session.access_token);
      if (operation.current !== request) {
        void releaseCustomerAuth(login.client);
        return;
      }
      if (!session || session.user.id !== login.session.user.id || session.access_token !== result.data.access_token ||
        assurance?.data?.currentLevel !== "aal2") {
        void clear(accountError("MFA_REQUIRED"));
        return;
      }
      pending.current = null;
      setFactors(null);
      openSession(login.client, session);
    } catch {
      if (operation.current === request) {
        if (upgraded) {
          void clear(accountError("MFA_REQUIRED"));
        } else setMessage(invalidCode);
      }
    } finally {
      if (operation.current === request) {
        operation.current = null;
        setWorking(false);
      }
    }
  }

  async function signOut() {
    const signingOut = clear("Du är utloggad.");
    const request = new AbortController();
    operation.current = request;
    setWorking(true);
    const result = await signingOut;
    if (operation.current !== request) return;
    operation.current = null;
    setWorking(false);
    if (!result || result.error) {
      setMessage("Du är utloggad här. Inloggningstjänsten kunde inte bekräfta utloggningen.");
    }
  }

  const privateAccount = accounts?.find(account => account.kind === "personal" && account.role === "owner");
  async function requestPrivacy(action: PrivacyAction, signal: AbortSignal, replaces?: string) {
    const login = active.current;
    if (!login || !privateAccount) throw Error(expired);
    const exporting = action === "export";
    const path = `/api/kundkonto/${privateAccount.id}/integritet/${exporting ? "utdrag" : "begaran"}`;
    const options = accountRequest(login, signal);
    const reading = action === "status";
    let key: string | undefined;
    if (!exporting && !reading) {
      // Retain uncertain submission keys across account-list revalidation.
      const scope = `${privateAccount.id}:${action}:${replaces ?? ""}`;
      key = privacyRequestKeys.current.get(scope) ?? crypto.randomUUID();
      privacyRequestKeys.current.set(scope, key);
    }
    const response = await fetch(path, reading ? options : { ...options, method: "POST",
      headers: { ...options.headers, "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
      body: JSON.stringify(exporting ? {} : { kind: action, ...(replaces ? { replaces } : {}) }),
    });
    const data: unknown = await response.json();
    if (active.current !== login) throw Error(expired);
    if (response.status === 401) void clear(expired);
    return { status: response.status, ok: response.ok, data };
  }

  async function revokeAllSessions() {
    const login = active.current;
    if (!sandboxGlobalLogout || accounts === null || !login || working || creatingPersonal || globalLogoutRequest.current || !confirmGlobalLogout) return;
    operation.current?.abort();
    const request = new AbortController();
    operation.current = request;
    globalLogoutRequest.current = request;
    setConfirmGlobalLogout(false);
    setRevokingAll(true);
    setWorking(true);
    setMessage("");
    try {
      const response = await fetch("/api/kundkonto/sakerhet/logga-ut-alla", {
        ...accountRequest(login, request.signal), method: "POST",
      });
      const result = await response.json();
      if (operation.current !== request) return;
      if (response.ok && result.revoked === true) {
        void clear("Du har loggats ut på alla enheter.", true);
      } else if (response.status === 401) {
        void clear(accountError("UNAUTHENTICATED"), true);
      } else if (result.error === "REAUTHENTICATION_REQUIRED") {
        setMessage("Logga in på nytt innan du loggar ut alla enheter.");
      } else if (result.error === "MFA_REQUIRED" || result.error === "RATE_LIMITED") {
        setMessage(accountError(result.error));
      } else {
        setMessage("Det gick inte att bekräfta utloggning på alla enheter.");
      }
    } catch {
      if (operation.current === request) setMessage("Det gick inte att bekräfta utloggning på alla enheter.");
    } finally {
      if (globalLogoutRequest.current === request) globalLogoutRequest.current = null;
      if (operation.current === request) {
        operation.current = null;
        setRevokingAll(false);
        setWorking(false);
      }
    }
  }

  const canRevokeAll = sandboxGlobalLogout && accounts !== null;
  const selected = accounts?.find(account => account.id === products?.accountId);
  const orderAccount = accounts?.find(account => account.id === orders?.accountId && account.role !== "driver");
  const vehicleAccount = accounts?.find(account => account.id === vehicles?.accountId);
  const sessionAccount = accounts?.find(account => account.id === sessions?.accountId);

  return <section id="produkter" className="wizard-panel" style={{ maxWidth: 680, overflowWrap: "anywhere" }}>
    {signedIn ? <>
      <h2 ref={accountHeading} tabIndex={-1}>Mina konton</h2>
      {working && <p role="status">{revokingAll ? "Avslutar inloggningar …" : "Hämtar dina konton …"}</p>}
      {accounts?.length === 0 && <p>Du har inga konton att visa ännu.</p>}
      {!!accounts?.length && <ul>{accounts.map(account => <li key={account.id}>
        <strong>{account.name}</strong> <span>· {account.kind === "business" ? "Företag" : "Privat"} · {accountRoleLabels[account.role]}</span>
        <div className="actions"><button type="button" className="button" aria-pressed={account.id === products?.accountId}
          onClick={() => showProducts(account)}>Visa produkter för {account.name}</button>
          {account.role !== "driver" && <button type="button" className="button" aria-pressed={account.id === orders?.accountId}
            onClick={() => showOrders(account)}>Visa beställningar för {account.name}</button>}
          <button type="button" className="button" aria-pressed={account.id === vehicles?.accountId}
            onClick={() => showVehicles(account)}>Visa fordon för {account.name}</button>
          <button type="button" className="button" aria-pressed={account.id === sessions?.accountId}
            onClick={() => showSessions(account)}>Visa laddningar för {account.name}</button></div>
      </li>)}</ul>}
      {products && selected && <CustomerProducts account={selected} products={products}
        retry={() => void showProducts(selected)} requestAccess={readOnly ? undefined : key => void showProducts(selected, key)} />}
      {orders && orderAccount && <CustomerOrdersPanel selection={orders} business={orderAccount.kind === "business"}
        refresh={() => void showOrders(orderAccount)} />}
      {vehicles && vehicleAccount && <CustomerVehiclesPanel selection={vehicles}
        retry={() => void showVehicles(vehicleAccount)} loadMore={page => void showVehicles(vehicleAccount, page)} />}
      {sessions && sessionAccount && <CustomerSessionsPanel selection={sessions} open={id => void showSessions(sessionAccount, id)}
        loadMore={page => void showSessions(sessionAccount, undefined, page)} />}
      {!readOnly && privateAccount && <CustomerPrivacy key={privateAccount.id} accountId={privateAccount.id} request={requestPrivacy} />}
      {!readOnly && accounts && !privateAccount &&
        <form className="wizard-form" method="post" onSubmit={createPersonal} aria-busy={creatingPersonal}>
          <h3>Skapa privatkonto</h3>
          <label>Kontonamn<input ref={personalName} maxLength={160} required disabled={creatingPersonal} /></label>
          <button type="submit" className="button primary" disabled={creatingPersonal}>
            {creatingPersonal ? "Skapar privatkonto …" : "Skapa privatkonto"}
          </button>
        </form>}
      <div className="actions">
        <button type="button" className="button" onClick={() => { void load(); }} disabled={working || creatingPersonal}>Uppdatera</button>
        <button type="button" className="button" onClick={signOut} disabled={revokingAll}>Logga ut</button>
        {canRevokeAll && !confirmGlobalLogout &&
          <button type="button" className="button" onClick={() => setConfirmGlobalLogout(true)} disabled={working || creatingPersonal}>Logga ut alla enheter</button>}
      </div>
      {canRevokeAll && confirmGlobalLogout && <>
        <p>Du loggas ut på alla enheter och i andra appar där du är inloggad med samma konto.</p>
        <div className="actions">
          <button type="button" className="button" onClick={revokeAllSessions} disabled={working || creatingPersonal}>Bekräfta utloggning av alla</button>
          <button type="button" className="button" onClick={() => setConfirmGlobalLogout(false)}>Avbryt</button>
        </div>
      </>}
    </> : factors ? <form className="wizard-form" method="post" onSubmit={confirmVerification} aria-busy={working}>
      <h2>Tvåstegsverifiering</h2>
      {factors.length > 1 && <label>Kodapp<select ref={factor} disabled={working}>
        {factors.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>}
      <label>Sexsiffrig kod<input id="account-totp" ref={code} type="text" inputMode="numeric" autoComplete="one-time-code"
        pattern="[0-9]{6}" maxLength={6} required disabled={working} /></label>
      <div className="actions">
        <button type="submit" className="button primary" disabled={working}>{working ? "Bekräftar …" : "Bekräfta kod"}</button>
        <button type="button" className="button" onClick={() => { void clear(); }}>Avbryt</button>
      </div>
    </form> : emailStep === "address" ? <form key="email-address" className="wizard-form" method="post" onSubmit={event => {
      event.preventDefault();
      void requestEmailCode();
    }} aria-busy={working}>
      <h2>Logga in med e-postkod</h2>
      <label>E-post<input id="account-otp-email" ref={email} type="email" autoComplete="username" maxLength={254} required disabled={working} /></label>
      <div className="actions">
        <button type="submit" className="button primary" disabled={working || emailRetryAt > 0}>Skicka kod</button>
        <button type="button" className="button" onClick={() => { void clear(); }}>Avbryt</button>
      </div>
      {emailRetryAt > 0 && !working && <p>Vänta en minut mellan kodförfrågningar.</p>}
    </form> : emailStep ? <form key="email-code" className="wizard-form" method="post" onSubmit={confirmEmailCode} aria-busy={working}>
      <h2>Bekräfta e-postkoden</h2>
      <label>Kod från e-post<input id="account-email-code" ref={code} type="text" inputMode="numeric" autoComplete="one-time-code"
        pattern="[0-9]{6}" maxLength={6} required disabled={working} /></label>
      <div className="actions">
        <button type="submit" className="button primary" disabled={working}>Bekräfta e-postkod</button>
        <button type="button" className="button" disabled={working || emailRetryAt > 0} onClick={() => { void requestEmailCode(); }}>Skicka ny kod</button>
        <button type="button" className="button" onClick={() => { void clear(); }}>Avbryt</button>
      </div>
      {emailRetryAt > 0 && !working && <p>Vänta en minut mellan kodförfrågningar.</p>}
    </form> : <form key="password" className="wizard-form" method="post" onSubmit={signIn} aria-busy={working}>
      <h2>Logga in</h2>
      {/* Unnamed inputs stay out of native form submissions before hydration. */}
      <label>E-post<input id="account-email" ref={email} type="email" autoComplete="username" maxLength={254} required disabled={working} /></label>
      <label>Lösenord<input id="account-password" ref={password} type="password" autoComplete="current-password" required disabled={working} /></label>
      <button type="submit" className="button primary" disabled={working}>{working ? "Loggar in …" : "Logga in"}</button>
      {emailOtpEnabled && <button type="button" className="button" disabled={working} onClick={() => {
        setMessage("");
        setEmailStep("address");
      }}>Logga in med e-postkod</button>}
    </form>}
    {message && <p className="fine" role="status">{message}</p>}
    {!signedIn && <p><Link className="text-link" href={readOnly ? "/app/konto/hjalp?pilot=1" : "/app/konto/hjalp"} prefetch={false}>Hjälp med inloggning</Link></p>}
  </section>;
}
