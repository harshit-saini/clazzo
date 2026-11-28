import { useEffect, useId, useState } from "react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../lib/api";
import { rupees } from "../lib/format";
import { Modal } from "./Modal";
import { useToast } from "./ToastContext";

/** wa.me wants the number as bare digits with the country code; Indian numbers are often saved without it. */
function waNumber(phone: string | null | undefined): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith("0")) return `91${digits.slice(1)}`;
  return digits;
}

/**
 * Creates (or fetches the existing) online payment link for one invoice and
 * offers ways to share it with the family: copy it, or open WhatsApp with a
 * ready-made message.
 */
export function PaymentLinkModal({
  invoiceId,
  studentName,
  guardianPhone,
  onClose,
}: {
  invoiceId: string;
  studentName: string;
  guardianPhone?: string | null;
  onClose: () => void;
}) {
  const showToast = useToast();
  const inputId = useId();
  const [link, setLink] = useState<{ url: string; amount: string } | null>(null);
  const [error, setError] = useState<{ message: string; status: number } | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .post<{ url: string; amount: string }>(`/api/invoices/${invoiceId}/payment-link`)
      .then((res) => {
        if (!cancelled) setLink(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(
          err instanceof ApiError
            ? { message: err.message, status: err.status }
            : { message: "Couldn't create the payment link.", status: 0 }
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [invoiceId]);

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      showToast("Payment link copied.");
    } catch {
      showToast("Couldn't copy automatically. Select the link and copy it by hand.", "error");
    }
  }

  const message = link
    ? `Hello, the fee of ${rupees(link.amount)} for ${studentName} is due. You can pay online here: ${link.url}`
    : "";
  const number = waNumber(guardianPhone);
  const waHref = `https://wa.me/${number}?text=${encodeURIComponent(message)}`;

  return (
    <Modal
      title="Payment link"
      onClose={onClose}
      cancelLabel="Close"
      actions={
        link && (
          <>
            <button type="button" className="btn btn-secondary" onClick={copy}>
              Copy link
            </button>
            <a className="btn btn-primary" href={waHref} target="_blank" rel="noopener noreferrer">
              Send on WhatsApp
            </a>
          </>
        )
      }
    >
      {loading && (
        <div aria-busy="true" aria-label="Creating payment link">
          <div className="skeleton-line" style={{ width: "70%" }} />
        </div>
      )}
      {error && (
        <div className="banner banner-warning" role="alert">
          <div>
            <p style={{ margin: 0 }}>{error.message}</p>
            {error.status === 409 && (
              <p style={{ margin: "6px 0 0" }}>
                Online payments are switched off or not set up. An owner can turn them on in{" "}
                <Link to="/dashboard/settings" onClick={onClose}>
                  Settings
                </Link>
                .
              </p>
            )}
          </div>
        </div>
      )}
      {link && (
        <div className="stack">
          <p style={{ margin: 0 }}>
            Share this link with {studentName}'s family to collect <strong>{rupees(link.amount)}</strong>. The payment is
            recorded automatically once it goes through.
          </p>
          <div className="field">
            <label htmlFor={inputId}>Link</label>
            <input id={inputId} className="input" readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} />
          </div>
          <p className="text-muted" style={{ margin: 0, fontSize: 13 }}>
            {number
              ? "“Send on WhatsApp” opens a chat with the guardian's number and a ready-made message."
              : "No guardian phone on file, so WhatsApp will ask you to pick a contact."}
          </p>
        </div>
      )}
    </Modal>
  );
}
