import { useState } from "react";
import { api, ApiError } from "../lib/api";
import { rupees } from "../lib/format";
import { useToast } from "./ToastContext";

/**
 * "Pay ₹600 online": asks the API for the invoice's payment link (made or
 * reused server-side for the current balance) and opens the payment page.
 * `endpoint` is the role-specific pay route (student or guardian).
 */
export function PayButton({ endpoint, amount, label }: { endpoint: string; amount: string | number; label?: string }) {
  const [busy, setBusy] = useState(false);
  const showToast = useToast();

  async function pay() {
    setBusy(true);
    try {
      const { url } = await api.post<{ url: string }>(endpoint);
      window.location.assign(url);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Couldn't start the payment. Please try again.", "error");
      setBusy(false);
    }
  }

  return (
    <button type="button" className="btn btn-primary btn-sm" onClick={pay} disabled={busy}>
      {busy ? "Opening…" : label ?? `Pay ${rupees(amount)} online`}
    </button>
  );
}
