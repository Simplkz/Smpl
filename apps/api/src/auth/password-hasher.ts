import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';

const settings = { parallelism: 1, tagLength: 32, memory: 19456, passes: 2 };
const prefix = 'argon2id-v19-m19456-t2-p1';
const dummyHash = `${prefix}$${Buffer.alloc(16).toString('base64url')}$${Buffer.alloc(32).toString('base64url')}`;

@Injectable()
export class PasswordHasher {
  private active = 0;

  async hash(password: string): Promise<string> {
    const salt = randomBytes(16);
    const key = await this.derive(password, salt);
    return `${prefix}$${salt.toString('base64url')}$${key.toString('base64url')}`;
  }

  async verify(password: string, storedHash: string | undefined): Promise<boolean> {
    const [version, saltText, keyText] = (storedHash ?? dummyHash).split('$');
    if (version !== prefix || !saltText || !keyText) {
      return false;
    }
    const salt = Buffer.from(saltText, 'base64url');
    const expected = Buffer.from(keyText, 'base64url');
    if (salt.length !== 16 || expected.length !== settings.tagLength) {
      return false;
    }
    const key = await this.derive(password, salt);
    return timingSafeEqual(key, expected) && storedHash !== undefined;
  }

  private async derive(password: string, salt: Buffer): Promise<Buffer> {
    if (this.active >= 4) {
      throw new ServiceUnavailableException('Password processing is busy; retry shortly');
    }
    this.active++;
    try {
      return await new Promise<Buffer>((resolve, reject) => {
        argon2('argon2id', { ...settings, message: password, nonce: salt }, (error, key) => {
          if (error) {
            reject(error);
          } else {
            resolve(key);
          }
        });
      });
    } finally {
      this.active--;
    }
  }
}
