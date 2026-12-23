// Delivery of account messages (sign-in codes, password-reset links). These messages open accounts,
// so they have stricter rules than ordinary alerts:
//  - WhatsApp only to a number an admin entered. A number changed by another household member still
//    receives alerts, but never account messages; email always works.
//  - Without an email provider the text is NOT handed to the mailer, whose fallback writes it to the
//    log. Break-glass recovery stays available through AUTH_DEBUG_SECRETS (see config.ts).

import { config } from '../config';
import * as notify from '../notify';
import * as store from '../store';
import type { AuthUser } from '../store';

/** The built-in example number: never a place to send account messages. */
const EXAMPLE_NUMBER = '34612345197';

/** The WhatsApp number for account messages, or null when there is none that may be used. */
export function accountWhatsAppNumber(): string | null {
  const { number, setByMember } = store.get().channels.whatsapp;
  if (setByMember || !number || number.replace(/\D/g, '') === EXAMPLE_NUMBER) return null;
  return number;
}

async function email(user: AuthUser, subject: string, text: string): Promise<void> {
  if (!process.env.RESEND_API_KEY && !config.auth.debugSecrets) {
    console.log(`[auth] no email provider configured, not sent: ${subject}`);
    return;
  }
  await notify.sendEmail(user.email, subject, text);
}

/** Deliver a sign-in code over the user's 2FA channel (whatsapp or email). */
export async function deliverOtp(user: AuthUser, code: string): Promise<void> {
  const text = `Your Power login code is ${code}. It expires in 10 minutes.`;
  if (user.twoFactor.channel === 'whatsapp') {
    // ALWAYS fall back to email if WhatsApp isn't configured or the send fails — a misconfigured
    // provider must never lock a user out of their own account.
    const number = accountWhatsAppNumber();
    if (number && (await notify.sendWhatsApp(number, text)).sent) return;
  }
  await email(user, 'Power login code', text);
}

/** Send a reset link: always by email, and by WhatsApp in addition when a trusted number is set. */
export async function deliverResetLink(user: AuthUser, link: string): Promise<void> {
  const text = `Reset your Power password: ${link} (expires in 1 hour).`;
  const number = accountWhatsAppNumber();
  await Promise.all([email(user, 'Power password reset', text), number ? notify.sendWhatsApp(number, text) : null]);
}
