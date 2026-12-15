import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import nodemailer from 'nodemailer';

const messages = {
  ru: { subject: 'Подтвердите email для Smpl', instructions: 'Откройте ссылку и задайте пароль для Smpl.',
    confirm: 'Откройте ссылку, чтобы подтвердить почту и войти в Smpl. Ссылка действует 30 минут.' },
  kk: { subject: 'Smpl үшін email мекенжайын растаңыз', instructions: 'Сілтемені ашып, Smpl үшін құпия сөз орнатыңыз.',
    confirm: 'Поштаны растап, Smpl-ге кіру үшін сілтемені ашыңыз. Сілтеме 30 минут жарамды.' },
  en: { subject: 'Verify your email for Smpl', instructions: 'Open the link and set your Smpl password.',
    confirm: 'Open the link to confirm your email and sign in to Smpl. The link is valid for 30 minutes.' },
};

export function verificationLocale(value: unknown): keyof typeof messages {
  return value === 'kk' || value === 'en' ? value : 'ru';
}

const resetMessages = {
  ru: { subject: 'Восстановление пароля Smpl', text: 'Откройте ссылку и задайте новый пароль. Ссылка действует 30 минут. Если вы не запрашивали сброс, проигнорируйте это письмо.' },
  kk: { subject: 'Smpl құпиясөзін қалпына келтіру', text: 'Сілтемені ашып, жаңа құпиясөз орнатыңыз. Сілтеме 30 минут жарамды. Қалпына келтіруді сұрамаған болсаңыз, бұл хатты елемеңіз.' },
  en: { subject: 'Reset your Smpl password', text: 'Open the link to set a new password. The link is valid for 30 minutes. If you did not request a reset, ignore this email.' },
};
type MailPurpose = boolean | 'reset';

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
      this.send = async (email, token) => {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const destination = join(directory, `${randomUUID()}.json`);
        const temporary = `${destination}.tmp`;
        try {
          await writeFile(temporary, JSON.stringify({ email, token }), {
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

  async deliver(email: string, token: string, locale: keyof typeof messages, confirm = false): Promise<void> {
    try {
      await this.send!(email, token, locale, confirm);
    } catch {
      this.logger.warn('Verification email delivery failed');
      throw new ServiceUnavailableException('Email delivery is temporarily unavailable');
    }
  }
}
