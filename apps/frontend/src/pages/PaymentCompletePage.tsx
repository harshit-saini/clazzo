import { Link, useSearchParams } from "react-router-dom";
import { HOME_FOR, useAuth } from "../auth/AuthContext";
import { useDocumentTitle } from "../lib/useDocumentTitle";

/**
 * Where the payment gateway sends the payer back. The payment itself is
 * recorded by the gateway's webhook, not by this page, so it only explains
 * what happens next.
 */
export function PaymentCompletePage() {
  useDocumentTitle("Payment");
  const [params] = useSearchParams();
  const { identity } = useAuth();
  const status = params.get("razorpay_payment_link_status");
  const paid = status === "paid";
  const home = identity ? HOME_FOR[identity.kind] : "/login";

  return (
    <div className="auth-canvas">
      <div className="card card-lg elev-md" style={{ width: "min(440px, 100%)", textAlign: "center", alignItems: "center", gap: 14 }}>
        <span className={`subject-icon ${paid ? "tone-mint" : "tone-lemon"}`} style={{ width: 64, height: 64, fontSize: 28 }} aria-hidden="true">
          {paid ? "✓" : "…"}
        </span>
        <h1 className="auth-title">{paid ? "Payment received" : "Payment not completed"}</h1>
        <p className="text-muted" style={{ margin: 0 }}>
          {paid
            ? "Thank you. Your payment is being recorded — it can take a minute to show up, with a receipt you can print."
            : "The payment wasn't finished. Nothing has been charged — you can try again from the fees page."}
        </p>
        <Link to={home} className="btn btn-primary">
          {identity ? "Back to Clazzo" : "Log in"}
        </Link>
      </div>
    </div>
  );
}
