import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Database } from '../database';
import { moderatorSessionActive } from '../auth/moderator-mfa';
import type { AuthSession } from '../auth/auth.types';
import { recordModeratorAudit } from '../auth/moderator-audit';
import type { readPayment } from '../payment-input';

type Status = 'draft' | 'pending' | 'approved' | 'rejected';
export type Decision = 'approved' | 'rejected';

interface Verification {
  status: Status;
  reason: string | null;
  submittedAt: Date | null;
  decidedAt: Date | null;
  storefrontStatus: 'draft' | 'published';
  storefrontSlug: string;
}

const verificationFields = `
  verification_status AS status, verification_reason AS reason,
  submitted_at AS "submittedAt", decided_at AS "decidedAt",
  CASE WHEN published_at IS NULL THEN 'draft' ELSE 'published' END AS "storefrontStatus",
  storefront_slug AS "storefrontSlug"
`;

@Injectable()
export class VerificationService {
  constructor(private readonly database: Database) {}

  read(userId: string, companyId: string) {
    return this.inContext(userId, companyId, false, async (client) => {
      await this.requireMembership(client, companyId);
      return this.find(client, companyId);
    });
  }

  submit(userId: string, companyId: string) {
    return this.inContext(userId, companyId, false, async (client) => {
      await this.requireMembership(client, companyId, true);
      const result = await client.query<Verification>(
        `UPDATE companies SET verification_status = 'pending',
           verification_reason = NULL, submitted_at = now(), decided_at = NULL
         WHERE id = $1 AND verification_status IN ('draft', 'rejected')
         RETURNING ${verificationFields}`, [companyId],
      );
      if (!result.rowCount) throw new ConflictException('Company cannot be submitted in its current state');
      return result.rows[0];
    });
  }

  async verifySubscriptionPayment(auth: AuthSession, companyId: string, payment: ReturnType<typeof readPayment>) {
    try {
      return await this.database.withCompanyContext(auth.userId, companyId, async (client) => {
        await this.requireModerator(client, auth);
        const { rows: [{ data }] } = await client.query(
          'SELECT public.verify_company_subscription_payment($1, $2, $3) AS data',
          [payment.reference, payment.amountMinor, payment.receivedOn],
        );
        return data;
      });
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error) {
        switch (error.code) {
          case 'SM087': throw new ForbiddenException('Требуется двухфакторная аутентификация модератора.');
          case 'SM071': throw new ForbiddenException('Оплату может подтвердить модератор, который не состоит в компании.');
          case 'SM072': throw new NotFoundException('Компания не найдена.');
          case 'SM073': throw new ConflictException('Перевод уже сверён с другими данными.');
          case 'SM074': throw new BadRequestException('Дата поступления не может быть в будущем.');
          case 'SM075': throw new ConflictException('Сумма должна совпадать с месячной стоимостью тарифа START.');
          case '23505':
            if ('constraint' in error && error.constraint === 'verified_subscription_payments_pkey') {
              throw new ConflictException('Перевод уже сверён с другими данными.');
            }
        }
      }
      throw error;
    }
  }

  queue(auth: AuthSession, status: Exclude<Status, 'draft'>) {
    return this.inContext(auth.userId, '', true, async (client) => {
      await this.requireModerator(client, auth);
      const { rows } = await client.query(
        `SELECT id AS "companyId", legal_name AS "legalName",
           commercial_name AS "commercialName", business_type AS "businessType", ${verificationFields}
         FROM companies WHERE verification_status = $1
           AND NOT EXISTS (SELECT 1 FROM company_members WHERE company_id = companies.id)
         ORDER BY submitted_at, id LIMIT 100`, [status],
      );
      await recordModeratorAudit(client, 'moderation_queue', 'succeeded', null);
      return { items: rows };
    });
  }

  decide(auth: AuthSession, companyId: string, decision: Decision, reason: string | null) {
    return this.inContext(auth.userId, companyId, true, async (client) => {
      await this.requireModerator(client, auth);
      const membership = await client.query('SELECT role FROM company_members WHERE company_id = $1', [companyId]);
      if (membership.rowCount) throw new ForbiddenException('Moderators cannot review their own companies');
      const current = await this.find(client, companyId);
      if (current.status !== 'pending') throw new ConflictException('Company is not awaiting verification');
      const result = await client.query<Verification>(
        `UPDATE companies SET verification_status = $2, verification_reason = $3, decided_at = now()
         WHERE id = $1 AND verification_status = 'pending' RETURNING ${verificationFields}`,
        [companyId, decision, reason],
      );
      if (!result.rowCount) throw new ConflictException('Company is not awaiting verification');
      return result.rows[0];
    });
  }

  publish(userId: string, companyId: string) {
    return this.inContext(userId, companyId, false, async (client) => {
      await this.requireMembership(client, companyId, true);
      const current = await this.find(client, companyId);
      if (current.status !== 'approved') throw new ConflictException('Storefront requires company approval');
      await client.query(
        `UPDATE companies SET published_at = now()
         WHERE id = $1 AND verification_status = 'approved' AND published_at IS NULL`, [companyId],
      );
      return { status: 'published' };
    });
  }

  private async find(client: PoolClient, companyId: string) {
    const result = await client.query<Verification>(
      `SELECT ${verificationFields} FROM companies WHERE id = $1`, [companyId],
    );
    if (!result.rowCount) throw new NotFoundException('Company not found');
    return result.rows[0];
  }

  private async requireMembership(client: PoolClient, companyId: string, ownerOnly = false) {
    const { rows: [membership] } = await client.query<{ role: string }>(
      'SELECT role FROM company_members WHERE company_id = $1', [companyId],
    );
    if (!membership) throw new NotFoundException('Company not found');
    if (ownerOnly && membership.role !== 'owner') {
      throw new ForbiddenException('Only company owners may perform this action');
    }
  }

  private async requireModerator(client: PoolClient, auth: AuthSession) {
    if (!await moderatorSessionActive(client, auth.token)) {
      throw new ForbiddenException('Требуется двухфакторная аутентификация модератора.');
    }
  }

  private async inContext<T>(
    userId: string, companyId: string, moderation: boolean, action: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.database.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true),
                set_config('smpl.moderation', $3, true)`, [userId, companyId, moderation ? 'on' : 'off'],
      );
      const result = await action(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
      }
      if (typeof error === 'object' && error && 'code' in error && error.code === 'SM002') {
        throw new ConflictException('Company verification transition is not allowed');
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }
}
