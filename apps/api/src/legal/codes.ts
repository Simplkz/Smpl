import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { VerificationMail, verificationLocale } from '../auth/verification-mail';

const sms = {
  ru: (code: string) => `Klick: код ${code}. Никому не сообщайте код. Если вы не запрашивали его, проигнорируйте сообщение`,
  kk: (code: string) => `Klick: код ${code}. Кодты ешкімге айтпаңыз. Егер оны сұратпаған болсаңыз, хабарламаны елемеңіз`,
  en: (code: string) => `Klick: code ${code}. Do not share it with anyone. If you did not request it, ignore this message`,
};

// One-time codes for a phone or a work email: six digits, five minutes, limited tries (migration 073). The key of the
// stored hash lives only in this process, so a copy of the database does not give codes away; a restart ends open codes.
// SMS may leave the server only through a contracted provider in Kazakhstan. There is none yet, so without the local
// development folder (SMS_DIRECTORY) the answer is 503, and production stays on hold.
@Injectable()
export class CodeSender {
  private readonly logger = new Logger(CodeSender.name);
  /** The closed site on Vercel (TAP-081): invented phones, so the code is shown instead of sent. Never in production. */
  readonly shown = process.env.NODE_ENV === 'demo' && process.env.DEMO_MODE === 'on';
  private readonly key = this.shown && process.env.DEMO_CODE_KEY ? Buffer.from(process.env.DEMO_CODE_KEY, 'hex') : randomBytes(32);
  private readonly directory = process.env.SMS_DIRECTORY;

  constructor(private readonly mail: VerificationMail) {
    if (this.directory && (process.env.NODE_ENV === 'production' || !isAbsolute(this.directory))) {
      throw new Error('SMS_DIRECTORY requires a local absolute path and non-production mode');
    }
  }

  create() {
    return String(randomInt(0, 1_000_000)).padStart(6, '0');
  }

  hash(userId: string, code: string) {
    return createHmac('sha256', this.key).update(`${userId}:${code}`).digest();
  }

  requireChannel(channel: 'phone' | 'email') {
    if (channel === 'phone' && !this.directory) throw new ServiceUnavailableException({ message: 'SMS_NOT_CONFIGURED', statusCode: 503 });
    if (channel === 'email') this.mail.requireTransport();
  }

  /** Never logs the code or the address. */
  async send(channel: 'phone' | 'email', to: string, code: string, locale: unknown) {
    const lang = verificationLocale(locale);
    try {
      if (channel === 'email') {
        await this.mail.deliverCode(to, code, lang);
        return;
      }
      await mkdir(this.directory!, { recursive: true, mode: 0o700 });
      const file = join(this.directory!, `${randomUUID()}.json`);
      await writeFile(`${file}.tmp`, JSON.stringify({ to, text: sms[lang](code) }), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      await rename(`${file}.tmp`, file);
    } catch {
      this.logger.warn('A one-time code was not delivered');
      throw new ServiceUnavailableException('Delivery is temporarily unavailable');
    }
  }
}
