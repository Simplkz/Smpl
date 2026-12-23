import { HttpException, Injectable, Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Database } from '../database';

type AuditAction = 'mfa_setup' | 'mfa_enrollment_started' | 'mfa_enrollment_completed'
  | 'mfa_recovery_started' | 'mfa_recovery_completed' | 'mfa_verify'
  | 'moderation_queue' | 'company_decision' | 'company_approve' | 'company_reject' | 'subscription_payment'
  | 'request_queue' | 'request_approve' | 'request_reject' | 'request_open_list' | 'request_candidates' | 'request_invite'
  | 'report_queue' | 'report_decision' | 'company_block' | 'company_unblock' | 'offer_view' | 'metrics_view'
  | 'risk_queue' | 'risk_decision' | 'appeal_queue' | 'appeal_decision' | 'review_queue' | 'review_decision'
  | 'privacy_queue' | 'privacy_decision' | 'plan_queue';
type Outcome = 'succeeded' | 'unchanged' | 'denied' | 'failed';

export async function recordModeratorAudit(client: PoolClient, action: AuditAction, outcome: Outcome, target: string | null) {
  await client.query('SELECT public.write_moderator_audit($1, $2, $3)', [action, outcome, target]);
}

@Injectable()
export class ModeratorAudit {
  private readonly logger = new Logger(ModeratorAudit.name);

  constructor(private readonly database: Database) {}

  async recordFailure<T>(actor: string, action: AuditAction, target: string | null, perform: () => T | Promise<T>) {
    try {
      return await perform();
    } catch (error) {
      const outcome = error instanceof HttpException && error.getStatus() < 500 ? 'denied' : 'failed';
      try {
        await this.database.withCompanyContext(actor, '', (client) => recordModeratorAudit(client, action, outcome, target));
      } catch {
        this.logger.error('Moderator audit write failed');
      }
      throw error;
    }
  }
}
