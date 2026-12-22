import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import nodemailer from 'nodemailer';

const messages = {
  ru: { subject: 'Подтвердите email для Proffer', instructions: 'Откройте ссылку и задайте пароль для Proffer.',
    confirm: 'Подтвердите адрес для Proffer. Если вы не регистрировались, не открывайте ссылку. Ссылка действительна ограниченное время.' },
  kk: { subject: 'Proffer үшін email мекенжайын растаңыз', instructions: 'Сілтемені ашып, Proffer үшін құпия сөз орнатыңыз.',
    confirm: 'Proffer үшін мекенжайыңызды растаңыз. Егер сіз тіркелмеген болсаңыз, сілтемені ашпаңыз. Сілтеме шектеулі уақыт жарамды.' },
  en: { subject: 'Verify your email for Proffer', instructions: 'Open the link and set your Proffer password.',
    confirm: 'Confirm your address for Proffer. If you did not sign up, do not open the link. The link is valid for a limited time.' },
};

export function verificationLocale(value: unknown): keyof typeof messages {
  return value === 'kk' || value === 'en' ? value : 'ru';
}

const resetMessages = {
  ru: { subject: 'Восстановление пароля Proffer', text: 'Откройте ссылку и задайте новый пароль. Ссылка действует 30 минут. Если вы не запрашивали сброс, проигнорируйте это письмо.' },
  kk: { subject: 'Proffer құпиясөзін қалпына келтіру', text: 'Сілтемені ашып, жаңа құпиясөз орнатыңыз. Сілтеме 30 минут жарамды. Қалпына келтіруді сұрамаған болсаңыз, бұл хатты елемеңіз.' },
  en: { subject: 'Reset your Proffer password', text: 'Open the link to set a new password. The link is valid for 30 minutes. If you did not request a reset, ignore this email.' },
};
// Invitation to a company team (M4, letter added after the M8 review). The link carries the one-time token in the
// address fragment, so the server never sees it in an address; it works only after signing in with this email.
const inviteRoles = {
  ru: { admin: 'администратор', member: 'закупки и продажи', procurement: 'закупки', sales: 'продажи', viewer: 'наблюдатель' },
  kk: { admin: 'әкімші', member: 'сатып алу және сату', procurement: 'сатып алу', sales: 'сату', viewer: 'бақылаушы' },
  en: { admin: 'admin', member: 'procurement and sales', procurement: 'procurement', sales: 'sales', viewer: 'viewer' },
} as const;
const inviteMessages = {
  ru: { subject: 'Приглашение в команду компании на Proffer',
    text: (company: string, role: string) => `Компания «${company}» приглашает вас в свою команду на Proffer. Роль: ${role}.\n\nОткройте ссылку и войдите с этой почтой (или зарегистрируйтесь с ней). Ссылка действует 7 дней. Если вы не ждали приглашения, проигнорируйте это письмо.` },
  kk: { subject: 'Proffer-дегі компания командасына шақыру',
    text: (company: string, role: string) => `«${company}» компаниясы сізді Proffer-дегі командасына шақырады. Рөлі: ${role}.\n\nСілтемені ашып, осы поштамен кіріңіз (немесе онымен тіркеліңіз). Сілтеме 7 күн жарамды. Шақыруды күтпеген болсаңыз, бұл хатты елемеңіз.` },
  en: { subject: 'Invitation to a company team on Proffer',
    text: (company: string, role: string) => `${company} invites you to its team on Proffer. Role: ${role}.\n\nOpen the link and sign in with this email (or sign up with it). The link is valid for 7 days. If you did not expect this, ignore this email.` },
};
export type InviteRole = keyof typeof inviteRoles.ru;
const codeMessages = {
  ru: { subject: 'Код подтверждения Proffer', text: (code: string) => `Код: ${code}. Никому не сообщайте код, он действует 5 минут. Если вы не запрашивали его, проигнорируйте письмо.` },
  kk: { subject: 'Proffer растау коды', text: (code: string) => `Код: ${code}. Кодты ешкімге айтпаңыз, ол 5 минут жарамды. Егер оны сұратпаған болсаңыз, хатты елемеңіз.` },
  en: { subject: 'Proffer confirmation code', text: (code: string) => `Code: ${code}. Do not share it; it is valid for 5 minutes. If you did not request it, ignore this email.` },
};
type MailPurpose = boolean | 'reset' | 'code' | { company: string; role: InviteRole };

@Injectable()
export class VerificationMail {
  private readonly logger = new Logger(VerificationMail.name);
  private send?: (email: string, token: string, locale: keyof typeof messages, confirm: MailPurpose) => Promise<void>;
  /** Local test mail: messages stay in a directory, so the interface may show the link itself. */
  readonly testLinks: boolean;

  constructor() {
    const directory = process.env.AUTH_MAIL_DIRECTORY;
    const smtpUrl = process.env.AUTH_SMTP_URL;
    this.testLinks = Boolean(directory);

    if (directory) {
      if (smtpUrl || process.env.NODE_ENV === 'production' || !isAbsolute(directory)) {
        throw new Error('AUTH_MAIL_DIRECTORY requires a local absolute path and non-production mode');
      }
      this.send = async (email, token, _locale, confirm) => {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const destination = join(directory, `${randomUUID()}.json`);
        const temporary = `${destination}.tmp`;
        try {
          const purpose = typeof confirm === 'object' ? { purpose: 'invite' } : confirm === 'code' ? { purpose: 'code' } : {};
          await writeFile(temporary, JSON.stringify({ email, token, ...purpose }), {
            encoding: 'utf8', flag: 'wx', mode: 0o600,
          });
          await rename(temporary, destination);
        } finally {
          await rm(temporary, { force: true });
        }
      };
    }

    if (smtpUrl) {
      const from = process.env.AUTH_EMAIL_FROM;
      const verificationUrl = process.env.AUTH_VERIFY_URL;
      let smtp: URL;
      let target: URL;
      try {
        smtp = new URL(smtpUrl);
        target = new URL(verificationUrl ?? '');
      } catch {
        throw new Error('AUTH_SMTP_URL and AUTH_VERIFY_URL must be URLs');
      }
      const secure = smtp.protocol === 'smtps:';
      if (!from || !smtp.hostname || (!secure && smtp.protocol !== 'smtp:')
        || !['https:', 'http:'].includes(target.protocol)
        || (process.env.NODE_ENV === 'production' && target.protocol !== 'https:')) {
        throw new Error('Invalid SMTP or verification configuration');
      }
      const transport = nodemailer.createTransport({
        host: smtp.hostname,
        port: smtp.port ? Number(smtp.port) : secure ? 465 : 587,
        secure,
        requireTLS: !secure,
        auth: smtp.username ? {
          user: decodeURIComponent(smtp.username),
          pass: decodeURIComponent(smtp.password),
        } : undefined,
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
      });
      this.send = async (email, token, locale, confirm) => {
        const url = new URL(target);
        if (typeof confirm === 'object') {
          url.hash = `/invite/${token}`;
          const { subject, text } = inviteMessages[locale];
          await transport.sendMail({ from, to: [{ address: email, name: '' }], subject,
            text: `${text(confirm.company, inviteRoles[locale][confirm.role])}\n\n${url.href}` });
          return;
        }
        if (confirm === 'code') {
          await transport.sendMail({ from, to: [{ address: email, name: '' }], subject: codeMessages[locale].subject, text: codeMessages[locale].text(token) });
          return;
        }
        if (confirm === 'reset') {
          url.hash = new URLSearchParams({ reset: token }).toString();
          const { subject, text } = resetMessages[locale];
          await transport.sendMail({ from, to: [{ address: email, name: '' }], subject, text: `${text}\n\n${url.href}` });
          return;
        }
        url.hash = new URLSearchParams({ token }).toString();
        const { subject, instructions, confirm: confirmText } = messages[locale];
        const text = confirm ? confirmText : instructions;
        await transport.sendMail({ from, to: [{ address: email, name: '' }], subject, text: `${text}\n\n${url.href}` });
      };
    }
  }

  requireTransport(): void {
    if (!this.send) {
      throw new ServiceUnavailableException('Email delivery is not configured');
    }
  }

  /** A one-time code for a work email; the caller handles a failure. */
  async deliverCode(email: string, code: string, locale: keyof typeof messages): Promise<void> {
    this.requireTransport();
    await this.send!(email, code, locale, 'code');
  }

  async deliverReset(email: string, token: string, locale: keyof typeof messages): Promise<boolean> {
    try {
      this.requireTransport();
      await this.send!(email, token, locale, 'reset');
      return true;
    } catch {
      this.logger.warn('Password reset email delivery failed');
      return false;
    }
  }

  /** Sends a team invitation; false when there is no mail or it failed (the inviter still has the link). */
  async deliverInvitation(email: string, token: string, locale: keyof typeof messages, company: string, role: InviteRole): Promise<boolean> {
    if (!this.send) return false;
    try {
      await this.send(email, token, locale, { company, role });
      return true;
    } catch {
      this.logger.warn('Invitation email delivery failed');
      return false;
    }
  }

  async deliver(email: string, token: string, locale: keyof typeof messages, confirm = false): Promise<void> {
    try {
      await this.send!(email, token, locale, confirm);
    } catch {
      this.logger.warn('Verification email delivery failed');
      throw new ServiceUnavailableException('Email delivery is temporarily unavailable');
    }
  }
}
