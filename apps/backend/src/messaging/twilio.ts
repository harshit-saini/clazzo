/**
 * WhatsApp and SMS through Twilio's REST API (no SDK — one form POST).
 *
 * Configure with:
 *   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN
 *   TWILIO_SMS_FROM        e.g. "+15005550006" or a Messaging Service SID ("MG…")
 *   TWILIO_WHATSAPP_FROM   e.g. "+14155238886" (the number registered for WhatsApp)
 *
 * WhatsApp only lets a business start a conversation with a pre-approved
 * template. Set TWILIO_WA_TEMPLATE_<KIND> (e.g. TWILIO_WA_TEMPLATE_ABSENCE)
 * to an approved Content SID ("HX…") and the message is sent as that
 * template with the variables {1}, {2}, … filled in; without one the plain
 * text body is sent, which WhatsApp only delivers inside a 24-hour window.
 * In India, SMS also needs DLT-registered sender IDs and templates.
 *
 * Without credentials, nothing is sent: the message is written to the
 * server log and recorded as LOGGED — the same dev fallback as email.
 */

export type Channel = "WHATSAPP" | "SMS";

export interface OutgoingMessage {
  channel: Channel;
  to: string; // E.164, e.g. +919876543210
  body: string;
  kind: string;
  /** Values for an approved WhatsApp template, in order. */
  templateVars?: string[];
}

export type SendResult =
  | { status: "SENT"; providerId: string }
  | { status: "LOGGED" }
  | { status: "FAILED"; error: string };

export function messagingConfigured(channel: Channel): boolean {
  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN) return false;
  return channel === "SMS" ? Boolean(process.env.TWILIO_SMS_FROM) : Boolean(process.env.TWILIO_WHATSAPP_FROM);
}

export async function sendMessage(msg: OutgoingMessage): Promise<SendResult> {
  if (!messagingConfigured(msg.channel)) {
    console.log(`[messaging] (no provider configured) would have sent ${msg.channel} to ${msg.to}:\n${msg.body}\n`);
    return { status: "LOGGED" };
  }

  const sid = process.env.TWILIO_ACCOUNT_SID!;
  const token = process.env.TWILIO_AUTH_TOKEN!;
  const params = new URLSearchParams();

  if (msg.channel === "WHATSAPP") {
    params.set("To", `whatsapp:${msg.to}`);
    params.set("From", `whatsapp:${process.env.TWILIO_WHATSAPP_FROM}`);
    const template = process.env[`TWILIO_WA_TEMPLATE_${msg.kind}`];
    if (template && msg.templateVars) {
      params.set("ContentSid", template);
      params.set("ContentVariables", JSON.stringify(Object.fromEntries(msg.templateVars.map((v, i) => [String(i + 1), v]))));
    } else {
      params.set("Body", msg.body);
    }
  } else {
    params.set("To", msg.to);
    const from = process.env.TWILIO_SMS_FROM!;
    params.set(from.startsWith("MG") ? "MessagingServiceSid" : "From", from);
    params.set("Body", msg.body);
  }

  const base = process.env.TWILIO_API_BASE || "https://api.twilio.com";
  try {
    const res = await fetch(`${base}/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params,
    });
    const data = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
    if (!res.ok || !data.sid) return { status: "FAILED", error: data.message ?? `Twilio returned ${res.status}` };
    return { status: "SENT", providerId: data.sid };
  } catch (err) {
    return { status: "FAILED", error: err instanceof Error ? err.message : "Network error" };
  }
}

/**
 * Turns a phone number as staff typed it ("98765 43210", "+91-98765-43210",
 * "09876543210") into E.164. Numbers without a country code get
 * DEFAULT_COUNTRY_CODE (91, India). Returns null for anything that can't be
 * a real mobile number, so we skip rather than text a stranger.
 */
export function toE164(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, "");
  const cc = (process.env.DEFAULT_COUNTRY_CODE || "91").replace(/\D/g, "");
  let e164: string;
  if (trimmed.startsWith("+")) e164 = `+${digits}`;
  else if (digits.startsWith("00")) e164 = `+${digits.slice(2)}`;
  else if (digits.length === 10) e164 = `+${cc}${digits}`;
  else if (digits.length === 11 && digits.startsWith("0")) e164 = `+${cc}${digits.slice(1)}`;
  else if (digits.length === 12 && digits.startsWith(cc)) e164 = `+${digits}`;
  else return null;
  return /^\+[1-9]\d{7,14}$/.test(e164) ? e164 : null;
}
