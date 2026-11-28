import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "../../auth/AuthContext";
import { ApiError, api, apiUrl, fieldErrors } from "../../lib/api";
import { useApiData } from "../../lib/useApiData";
import { AsyncState } from "../../components/AsyncState";
import { DataTable } from "../../components/DataTable";
import { FormField, Select, TextInput } from "../../components/FormField";
import { useToast } from "../../components/ToastContext";

type Channel = "WHATSAPP" | "SMS";

export interface InstituteSettingsData {
  id: string;
  name: string;
  type: string;
  timezone: string;
  logoUrl: string | null;
  notifyChannel: Channel;
  notifyAbsence: boolean;
  notifyFeeReminders: boolean;
  notifyCancellations: boolean;
  onlinePaymentsEnabled: boolean;
  providers: { whatsapp: boolean; sms: boolean; onlinePayments: boolean };
}

type Patch = Partial<
  Pick<
    InstituteSettingsData,
    "name" | "timezone" | "notifyChannel" | "notifyAbsence" | "notifyFeeReminders" | "notifyCancellations" | "onlinePaymentsEnabled"
  >
>;

interface NotificationRow {
  id: string;
  createdAt: string;
  kind: string;
  channel: Channel;
  to: string;
  studentName: string | null;
  status: "SENT" | "LOGGED" | "SKIPPED" | "FAILED" | string;
  error: string | null;
  body: string;
}

const TIME_ZONES: { value: string; label: string }[] = [
  { value: "Asia/Kolkata", label: "India (Asia/Kolkata)" },
  { value: "Asia/Dubai", label: "UAE (Asia/Dubai)" },
  { value: "Asia/Kathmandu", label: "Nepal (Asia/Kathmandu)" },
  { value: "Asia/Dhaka", label: "Bangladesh (Asia/Dhaka)" },
  { value: "Asia/Singapore", label: "Singapore (Asia/Singapore)" },
  { value: "Europe/London", label: "UK (Europe/London)" },
  { value: "America/New_York", label: "US East (America/New_York)" },
  { value: "America/Los_Angeles", label: "US West (America/Los_Angeles)" },
  { value: "Australia/Sydney", label: "Australia East (Australia/Sydney)" },
];
const OTHER = "__other__";

function isValidTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function localTimeIn(tz: string): string {
  return new Date().toLocaleString(undefined, { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

/** Re-renders every 30 s so a "current time" readout stays current. */
function useClock() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
}

const MAX_LOGO_BYTES = 300 * 1024;
const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"];

/**
 * Institute-wide settings for staff. Owners can change everything; an
 * accountant only sees the parent-notification log; teachers see nothing here.
 */
export function InstituteSettings({ role }: { role: "OWNER" | "TEACHER" | "ACCOUNTANT" }) {
  if (role === "TEACHER") return null;
  if (role === "ACCOUNTANT") {
    return (
      <div className="stack-lg">
        <NotificationLogCard />
      </div>
    );
  }
  return <OwnerSettings />;
}

function OwnerSettings() {
  const { refresh } = useAuth();
  const { data, loading, error, reload } = useApiData<InstituteSettingsData>(() => api.get<InstituteSettingsData>("/api/institute"));
  const [inst, setInst] = useState<InstituteSettingsData | null>(null);
  useEffect(() => {
    if (data) setInst(data);
  }, [data]);

  /** Applies a server response; refreshes the shell when sidebar-visible fields changed. */
  function apply(next: InstituteSettingsData, affectsShell: boolean) {
    setInst(next);
    if (affectsShell) refresh().catch(() => {});
  }

  return (
    <AsyncState loading={loading} error={error} data={inst} onRetry={reload}>
      {(current) => (
        <div className="stack-lg">
          <InstituteCard inst={current} onSaved={(n) => apply(n, true)} />
          <LogoCard inst={current} onSaved={(n) => apply(n, true)} />
          <NotificationsCard inst={current} onSaved={(n) => apply(n, false)} />
          <NotificationLogCard canRunTools />
          <PaymentsCard inst={current} onSaved={(n) => apply(n, false)} />
        </div>
      )}
    </AsyncState>
  );
}

/** PATCHes a subset of fields with a busy flag and toasts. */
function usePatch(onSaved: (next: InstituteSettingsData) => void) {
  const showToast = useToast();
  const [busy, setBusy] = useState(false);
  async function patch(body: Patch, successMessage = "Saved.") {
    setBusy(true);
    try {
      const next = await api.patch<InstituteSettingsData>("/api/institute", body);
      onSaved(next);
      showToast(successMessage);
      return true;
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not save.", "error");
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, patch };
}

function Switch({
  checked,
  onChange,
  disabled,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
  hint?: ReactNode;
}) {
  return (
    <label className="st-switch">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="st-switch-track" aria-hidden="true" />
      <span className="st-switch-text">
        <span>{label}</span>
        {hint && <span className="st-switch-hint">{hint}</span>}
      </span>
    </label>
  );
}

// ── a) Institute name & time zone ─────────────────────────────────────
function InstituteCard({ inst, onSaved }: { inst: InstituteSettingsData; onSaved: (n: InstituteSettingsData) => void }) {
  useClock();
  const showToast = useToast();
  const curated = TIME_ZONES.some((z) => z.value === inst.timezone);
  const [name, setName] = useState(inst.name);
  const [zoneChoice, setZoneChoice] = useState(curated ? inst.timezone : OTHER);
  const [otherZone, setOtherZone] = useState(curated ? "" : inst.timezone);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  const timezone = zoneChoice === OTHER ? otherZone.trim() : zoneChoice;
  const zoneValid = isValidTimeZone(timezone);
  const dirty = name.trim() !== inst.name || timezone !== inst.timezone;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!zoneValid) return;
    setBusy(true);
    setError(null);
    setFields({});
    try {
      const body: Patch = {};
      if (name.trim() !== inst.name) body.name = name.trim();
      if (timezone !== inst.timezone) body.timezone = timezone;
      const next = await api.patch<InstituteSettingsData>("/api/institute", body);
      onSaved(next);
      showToast("Institute details saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save.");
      if (err instanceof ApiError) setFields(fieldErrors(err.issues));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card card-md" onSubmit={handleSubmit} aria-labelledby="st-institute-heading">
      <h2 className="section-title" id="st-institute-heading">
        Your institute
      </h2>
      <p className="text-muted" style={{ margin: 0 }}>
        The name appears in the sidebar, on invites, receipts and the messages parents receive.
      </p>
      <FormField label="Institute name" required error={fields.name}>
        <TextInput required maxLength={120} autoComplete="organization" value={name} onChange={(e) => setName(e.target.value)} />
      </FormField>
      <FormField label="Time zone" required error={fields.timezone}>
        <Select value={zoneChoice} onChange={(e) => setZoneChoice(e.target.value)}>
          {TIME_ZONES.map((z) => (
            <option key={z.value} value={z.value}>
              {z.label}
            </option>
          ))}
          <option value={OTHER}>Other…</option>
        </Select>
      </FormField>
      {zoneChoice === OTHER && (
        <FormField
          label="Time zone name"
          required
          error={otherZone.trim() && !zoneValid ? "Unknown time zone. Use a name like Africa/Nairobi." : undefined}
        >
          <TextInput required placeholder="e.g. Africa/Nairobi" value={otherZone} onChange={(e) => setOtherZone(e.target.value)} />
        </FormField>
      )}
      {zoneValid && (
        <p className="text-muted" style={{ margin: 0, fontSize: 13.5 }} aria-live="polite">
          It is now <strong>{localTimeIn(timezone)}</strong> there.
        </p>
      )}
      <p className="text-muted" style={{ margin: 0, fontSize: 13 }}>
        The time zone decides what counts as “today” for attendance, when a fee becomes overdue, and when reminders go out.
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div>
        <button type="submit" className="btn btn-primary" disabled={busy || !dirty || !zoneValid || !name.trim()}>
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  );
}

// ── b) Logo ──────────────────────────────────────────────────────────
function LogoCard({ inst, onSaved }: { inst: InstituteSettingsData; onSaved: (n: InstituteSettingsData) => void }) {
  const showToast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function readAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(null);
    if (!LOGO_TYPES.includes(file.type)) {
      setError("Choose a PNG, JPG or WebP image.");
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setError(`That image is ${Math.round(file.size / 1024)} KB. The logo must be under 300 KB.`);
      return;
    }
    setBusy(true);
    try {
      const dataUrl = await readAsDataUrl(file);
      const next = await api.put<InstituteSettingsData>("/api/institute/logo", { dataUrl });
      onSaved(next);
      showToast("Logo updated.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not upload the logo.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      const next = await api.delete<InstituteSettingsData>("/api/institute/logo");
      onSaved(next);
      showToast("Logo removed.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not remove the logo.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card card-md" aria-labelledby="st-logo-heading">
      <h2 className="section-title" id="st-logo-heading">
        Logo &amp; branding
      </h2>
      <div className="row" style={{ alignItems: "center", gap: 16 }}>
        {inst.logoUrl ? (
          <img className="st-logo" src={apiUrl(inst.logoUrl)} alt={`${inst.name} logo`} />
        ) : (
          <div className="st-logo st-logo-empty" aria-hidden="true">
            No logo
          </div>
        )}
        <p className="text-muted" style={{ margin: 0, fontSize: 13.5, flex: "1 1 220px" }}>
          Shown in the sidebar, on receipts and in the parent portal. Use a square PNG, JPG or WebP under 300 KB.
        </p>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={handleFile}
      />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => fileRef.current?.click()}>
          {busy ? "Working…" : inst.logoUrl ? "Replace logo" : "Upload logo"}
        </button>
        {inst.logoUrl && (
          <button type="button" className="btn btn-ghost btn-sm btn-ghost-danger" disabled={busy} onClick={remove}>
            Remove logo
          </button>
        )}
      </div>
    </section>
  );
}

// ── c) Parent notifications ──────────────────────────────────────────
function NotificationsCard({ inst, onSaved }: { inst: InstituteSettingsData; onSaved: (n: InstituteSettingsData) => void }) {
  const { busy, patch } = usePatch(onSaved);
  const showToast = useToast();
  const [phone, setPhone] = useState("");
  const [testBusy, setTestBusy] = useState(false);
  const [runBusy, setRunBusy] = useState(false);
  const configured = inst.notifyChannel === "WHATSAPP" ? inst.providers.whatsapp : inst.providers.sms;
  const channelName = inst.notifyChannel === "WHATSAPP" ? "WhatsApp" : "SMS";

  async function sendTest(e: React.FormEvent) {
    e.preventDefault();
    setTestBusy(true);
    try {
      const res = await api.post<{ status: string; error?: string }>("/api/institute/notifications/test", { phone: phone.trim() });
      const label: Record<string, string> = {
        SENT: `Test message sent by ${channelName}.`,
        LOGGED: "Test message logged. It wasn't sent because messaging isn't set up on the server yet.",
        SKIPPED: "Test message skipped: that number couldn't be used.",
        FAILED: `Test message failed${res.error ? `: ${res.error}` : "."}`,
      };
      showToast(label[res.status] ?? `Result: ${res.status}`, res.status === "FAILED" || res.status === "SKIPPED" ? "error" : "success");
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not send the test message.", "error");
    } finally {
      setTestBusy(false);
    }
  }

  async function runReminders() {
    setRunBusy(true);
    try {
      const res = await api.post<{ queued: number }>("/api/institute/notifications/run-reminders");
      showToast(res.queued === 0 ? "No reminders are due right now." : `${res.queued} reminder${res.queued === 1 ? "" : "s"} queued.`);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not run reminders.", "error");
    } finally {
      setRunBusy(false);
    }
  }

  return (
    <section className="card card-md" aria-labelledby="st-notify-heading">
      <h2 className="section-title" id="st-notify-heading">
        Parent notifications
      </h2>
      <p className="text-muted" style={{ margin: 0, fontSize: 13.5 }}>
        Messages go to the guardian phone number on each student's record.
      </p>

      {!configured && (
        <div className="banner banner-warning" role="note">
          <span>
            {channelName} sending isn't set up on the server yet, so messages are only <strong>logged</strong> below, not
            delivered. Whoever runs the Clazzo server needs to add the Twilio keys (the <code>TWILIO_*</code> environment
            variables). WhatsApp also needs approved message templates, and SMS to Indian numbers needs DLT registration.
          </span>
        </div>
      )}

      <fieldset className="st-fieldset">
        <legend className="st-legend">Send by</legend>
        <div className="row" style={{ gap: 20 }}>
          {(["WHATSAPP", "SMS"] as const).map((c) => (
            <label key={c} className="radio">
              <input
                type="radio"
                name="notifyChannel"
                value={c}
                checked={inst.notifyChannel === c}
                disabled={busy}
                onChange={() => patch({ notifyChannel: c }, `Messages will go by ${c === "WHATSAPP" ? "WhatsApp" : "SMS"}.`)}
              />
              <span className="dot" />
              {c === "WHATSAPP" ? "WhatsApp" : "SMS"}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="stack">
        <Switch
          label="Absent alerts"
          hint="When a student is marked absent."
          checked={inst.notifyAbsence}
          disabled={busy}
          onChange={(v) => patch({ notifyAbsence: v }, v ? "Absent alerts on." : "Absent alerts off.")}
        />
        <Switch
          label="Fee reminders"
          hint="3 days before the due date, then 1 and 7 days after if still unpaid, at 9 AM your time."
          checked={inst.notifyFeeReminders}
          disabled={busy}
          onChange={(v) => patch({ notifyFeeReminders: v }, v ? "Fee reminders on." : "Fee reminders off.")}
        />
        <Switch
          label="Class cancellations"
          hint="When a class is cancelled."
          checked={inst.notifyCancellations}
          disabled={busy}
          onChange={(v) => patch({ notifyCancellations: v }, v ? "Cancellation alerts on." : "Cancellation alerts off.")}
        />
      </div>

      <form className="inline-form" onSubmit={sendTest} aria-label="Send a test message">
        <div style={{ flex: "1 1 200px" }}>
          <FormField label="Send a test message to">
            <TextInput
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="e.g. 98765 43210"
              required
              minLength={6}
              maxLength={20}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </FormField>
        </div>
        <button type="submit" className="btn btn-secondary" disabled={testBusy || phone.trim().length < 6} style={{ alignSelf: "flex-end" }}>
          {testBusy ? "Sending…" : "Send test"}
        </button>
      </form>

      <div className="row">
        <button type="button" className="btn btn-secondary btn-sm" disabled={runBusy} onClick={runReminders}>
          {runBusy ? "Sending…" : "Send due reminders now"}
        </button>
        <span className="text-muted" style={{ fontSize: 13 }}>
          Reminders run on their own every day; this sends any that are due right away. Nobody gets the same reminder twice.
        </span>
      </div>
    </section>
  );
}

const STATUS_TAG: Record<string, { label: string; variant: string }> = {
  SENT: { label: "Sent", variant: "tag-accent-2" },
  LOGGED: { label: "Logged", variant: "tag-neutral" },
  SKIPPED: { label: "Skipped", variant: "tag-warning" },
  FAILED: { label: "Failed", variant: "tag-danger" },
};

const KIND_LABEL: Record<string, string> = {
  ABSENCE: "Absent alert",
  FEE_DUE: "Fee reminder",
  FEE_OVERDUE: "Overdue fee",
  CANCELLATION: "Class cancelled",
  TEST: "Test",
};

const LOG_PAGE = 20;

function NotificationLogCard({ canRunTools }: { canRunTools?: boolean }) {
  const [page, setPage] = useState(0);
  const { data, loading, error, reload } = useApiData(
    () => api.get<{ items: NotificationRow[]; total: number }>(`/api/institute/notifications?take=${LOG_PAGE}&skip=${page * LOG_PAGE}`),
    [page]
  );

  return (
    <section className="card card-md" aria-labelledby="st-log-heading">
      <div className="row-between">
        <h2 className="section-title" id="st-log-heading" style={{ margin: 0 }}>
          Notification log
        </h2>
        <button type="button" className="btn btn-ghost btn-sm" onClick={reload} disabled={loading}>
          Refresh
        </button>
      </div>
      <p className="text-muted" style={{ margin: 0, fontSize: 13.5 }}>
        Every message sent (or attempted) to parents, newest first.
        {canRunTools ? "" : " Only an owner can change notification settings."}
      </p>
      <AsyncState loading={loading} error={error} data={data} onRetry={reload}>
        {({ items, total }) => (
          <>
            <DataTable
              caption="Notification log"
              rows={items}
              rowKey={(n) => n.id}
              emptyMessage="No messages yet."
              columns={[
                {
                  header: "When",
                  primary: true,
                  render: (n) =>
                    new Date(n.createdAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }),
                },
                { header: "Type", render: (n) => KIND_LABEL[n.kind] ?? n.kind },
                { header: "To", render: (n) => <span title={n.channel === "WHATSAPP" ? "WhatsApp" : "SMS"}>{n.studentName ? `${n.studentName} · ` : ""}{n.to || "—"}</span> },
                {
                  header: "Status",
                  render: (n) => {
                    const t = STATUS_TAG[n.status] ?? { label: n.status, variant: "tag-neutral" };
                    return (
                      <span className={`tag ${t.variant}`} title={n.error ?? undefined}>
                        {t.label}
                      </span>
                    );
                  },
                },
                {
                  header: "Message",
                  render: (n) => (
                    <details className="st-log-details">
                      <summary>View</summary>
                      <p className="st-log-body">{n.body}</p>
                      {n.error && <p className="st-log-body">Reason: {n.error}</p>}
                    </details>
                  ),
                },
              ]}
            />
            {total > LOG_PAGE && (
              <nav className="row-between" aria-label="Notification log pages">
                <span className="text-muted" style={{ fontSize: 13 }}>
                  {page * LOG_PAGE + 1}–{Math.min(total, (page + 1) * LOG_PAGE)} of {total}
                </span>
                <span className="row">
                  <button type="button" className="btn btn-secondary btn-sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                    Previous
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={(page + 1) * LOG_PAGE >= total}
                    onClick={() => setPage((p) => p + 1)}
                  >
                    Next
                  </button>
                </span>
              </nav>
            )}
          </>
        )}
      </AsyncState>
    </section>
  );
}

// ── d) Online payments ───────────────────────────────────────────────
function PaymentsCard({ inst, onSaved }: { inst: InstituteSettingsData; onSaved: (n: InstituteSettingsData) => void }) {
  const { busy, patch } = usePatch(onSaved);
  return (
    <section className="card card-md" aria-labelledby="st-pay-heading">
      <h2 className="section-title" id="st-pay-heading">
        Online payments
      </h2>
      {!inst.providers.onlinePayments && (
        <div className="banner banner-warning" role="note">
          <span>
            Razorpay isn't set up on the server yet, so families can't pay online. Whoever runs the Clazzo server needs to add{" "}
            <code>RAZORPAY_KEY_ID</code>, <code>RAZORPAY_KEY_SECRET</code> and <code>RAZORPAY_WEBHOOK_SECRET</code>.
          </span>
        </div>
      )}
      <Switch
        label="Accept online payments"
        hint="Families get a “Pay online” button in the parent portal, and fee reminders include the payment link. Payments are recorded against the invoice automatically, with a receipt."
        checked={inst.onlinePaymentsEnabled}
        disabled={busy}
        onChange={(v) => patch({ onlinePaymentsEnabled: v }, v ? "Online payments on." : "Online payments off.")}
      />
    </section>
  );
}
