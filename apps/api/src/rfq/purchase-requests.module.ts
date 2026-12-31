import {
  BadRequestException, Body, Controller, Delete, Get, Header, Headers, HttpCode, Injectable,
  Module, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { recordModeratorAudit } from '../auth/moderator-audit';
import { setPrivilegedSession } from '../auth/moderator-mfa';
import type { AuthSession } from '../auth/auth.types';
import { Database, DatabaseModule } from '../database';
import { databaseError } from '../database-error';
import { CompanyReviewsController, ReviewModerationController, ReviewsService } from './reviews';

// C2 / TAP-027: purchase requests of a buyer company and their moderation. The database functions
// (migration 049) check the company, the status transition, the fields and the contact filter; this layer maps
// their errors to HTTP and reads the results back under row-level security.
// C3: the supplier feed (a projection without the buyer) and operator invitations, also through database functions.
// C4: supplier offers (migration 051): the database checks every line and computes the amounts; a supplier reads only
// its own offers, the buyer reads the offers on its request without the supplier company.
// C5: the buyer's comparison table (migration 052): marks only, the system never picks a winner.
// C6: company contacts, the buyer's selection and the contact exchange after it (migration 053).
// C7: reports, company blocks, offer access by report with a reason, liquidity counters (migration 054).
// C10: pilot leads move into the platform only when the person confirms it with a one-time token (migration 056).
// C9: partial selection: the buyer splits lines and quantities between suppliers (migration 055), with an
// Idempotency-Key; the database checks the quantities under the request lock.
const statuses = ['draft', 'pending_moderation', 'open', 'closed', 'cancelled', 'expired'] as const;
const closeReasons = ['supplier_selected', 'not_needed', 'no_suitable_offers', 'other'] as const;
const uuid = new ParseUUIDPipe({ version: '4' });
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// M5: what a role may do in a company (rfq_role_allows, migration 064).
export type Permission = 'read' | 'act' | 'buy' | 'sell' | 'members';

// TAP-051: an offer, a request or its new revision needs a person who agreed, confirmed a phone and passed a second factor.
async function requirePublisher(client: PoolClient, auth: AuthSession) {
  await client.query('SELECT public.legal_require_publisher($1)', [auth.sessionId]);
}

function readForm(input: unknown) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException('Expected a request object');
  }
  // Only known fields reach the database; it checks every value.
  const allowed = ['title', 'categoryCode', 'description', 'neededBy', 'offersDueAt', 'budgetMinor', 'budgetVisible',
    'paymentTerms', 'vatRequired', 'deliveryMode', 'partialAllowed', 'items', 'visibility', 'purpose', 'cityCode',
    'warrantyMonths', 'documents', 'supplierNeeds', 'criteria'];
  const unknown = Object.keys(input).filter((key) => !allowed.includes(key));
  if (unknown.length) throw new BadRequestException({ message: 'Unknown field', field: unknown[0], statusCode: 400 });
  return JSON.stringify(input);
}

@Injectable()
export class PurchaseRequestsService {
  constructor(private readonly database: Database) {}

  async list(userId: string, companyId: string, status: string | undefined) {
    if (status !== undefined && !(statuses as readonly string[]).includes(status)) {
      throw new BadRequestException({ message: 'Invalid field', field: 'status', statusCode: 400 });
    }
    return this.buyer(userId, companyId, 'read', async (client) => {
      await client.query('SELECT public.rfq_expire_requests()');
      const { rows } = await client.query(
        `WITH p AS MATERIALIZED (SELECT * FROM purchase_requests WHERE buyer_company_id = $1 AND ($2::text IS NULL OR status = $2)
           ORDER BY created_at DESC, id DESC LIMIT 200)
         SELECT p.id, p.public_no AS "publicNo", p.title, p.category_code AS "categoryCode", p.status,
           p.needed_by::text AS "neededBy", p.offers_due_at AS "offersDueAt", p.current_revision AS revision,
           p.visibility, p.purpose, p.responsible, (SELECT count(*)::int FROM request_items i WHERE i.request_id = p.id AND i.revision_no = p.current_revision) AS "itemCount",
           coalesce(c.offers, 0) AS "offerCount", p.created_at AS "createdAt", p.updated_at AS "updatedAt"
         FROM p LEFT JOIN public.rfq_offer_counts(ARRAY(SELECT id FROM p)) c ON c.request_id = p.id
         ORDER BY p.created_at DESC, p.id DESC`,
        [companyId, status ?? null],
      );
      return { items: await this.named(client, rows) };
    });
  }

  /** Who is responsible, by the name the company knows; whoever may no longer buy is nobody here. */
  private async named<T extends { responsible: unknown }>(client: PoolClient, rows: T[]) {
    if (!rows.some((x) => x.responsible)) return rows;
    const { rows: [{ people }] } = await client.query<{ people: Array<{ id: string; name: string; me: boolean }> }>('SELECT public.request_people() AS people');
    return rows.map((x) => ({ ...x, responsible: people.find((p) => p.id === x.responsible) ?? null }));
  }

  get(userId: string, companyId: string, id: string) {
    return this.buyer(userId, companyId, 'read', async (client) => {
      await client.query('SELECT public.rfq_expire_requests()');
      return this.read(client, companyId, id);
    });
  }

  save(userId: string, companyId: string, id: string | null, form: string) {
    return this.buyer(userId, companyId, 'buy', async (client) => {
      const { rows: [{ request }] } = await client.query<{ request: string }>(
        'SELECT public.rfq_save_request($1, $2::jsonb) AS request', [id, form]);
      await this.visibility(client, request, form);
      return this.read(client, companyId, request);
    });
  }

  act(auth: AuthSession, companyId: string, id: string, action: 'publish' | 'cancel' | 'close' | 'revise', argument?: string) {
    return this.buyer(auth.userId, companyId, 'buy', async (client) => {
      if (action === 'publish' || action === 'revise') await requirePublisher(client, auth);
      await client.query('SELECT public.rfq_expire_requests()');
      if (action === 'publish') await client.query('SELECT public.rfq_publish_request($1)', [id]);
      if (action === 'cancel') await client.query('SELECT public.rfq_cancel_request($1)', [id]);
      if (action === 'close') await client.query('SELECT public.rfq_close_request($1, $2)', [id, argument]);
      if (action === 'revise') {
        await client.query('SELECT public.rfq_revise_request($1, $2::jsonb)', [id, argument]);
        await this.visibility(client, id, argument ?? '{}');
      }
      return this.read(client, companyId, id);
    });
  }

  queue(auth: AuthSession, status: string | undefined) {
    if (status !== undefined && status !== 'pending_moderation' && status !== 'open') {
      throw new BadRequestException({ message: 'Invalid field', field: 'status', statusCode: 400 });
    }
    return this.moderator(auth, async (client) => {
      if (status === 'open') {
        const { rows: [{ items }] } = await client.query('SELECT public.rfq_operator_open_requests() AS items');
        await recordModeratorAudit(client, 'request_open_list', 'succeeded', null);
        return { items };
      }
      const { rows: [{ items }] } = await client.query('SELECT public.rfq_moderation_queue() AS items');
      await recordModeratorAudit(client, 'request_queue', 'succeeded', null);
      return { items };
    });
  }

  // P1 (069): how many suppliers suit the buyer's request. A count only, never which.
  reach(userId: string, companyId: string, id: string) {
    return this.buyer(userId, companyId, 'read', async (client) => {
      const { rows: [{ suppliers }] } = await client.query<{ suppliers: number }>('SELECT public.rfq_request_reach($1) AS suppliers', [id]);
      return { suppliers };
    });
  }

  // C3: suppliers that suit an open request, and inviting one of them. P1 (069): with the score and its parts, best first.
  candidates(auth: AuthSession, id: string) {
    return this.moderator(auth, async (client) => {
      const { rows: [{ items }] } = await client.query('SELECT public.rfq_invitation_candidates($1) AS items', [id]);
      await recordModeratorAudit(client, 'request_candidates', 'succeeded', id);
      return { items };
    });
  }

  invite(auth: AuthSession, id: string, supplierCompanyId: string) {
    return this.moderator(auth, async (client) => {
      const { rows: [{ result }] } = await client.query<{ result: string }>(
        'SELECT public.rfq_invite_supplier($1, $2) AS result', [id, supplierCompanyId]);
      await recordModeratorAudit(client, 'request_invite', result === 'invited' ? 'succeeded' : 'unchanged', id);
      return { requestId: id, supplierCompanyId, result };
    });
  }

  // C3: the supplier feed. The database returns only what a supplier may see.
  feed(userId: string, companyId: string, scope: string | undefined) {
    const value = scope ?? 'matching';
    if (!['matching', 'invited', 'saved', 'answered', 'finished'].includes(value)) {
      throw new BadRequestException({ message: 'Invalid field', field: 'scope', statusCode: 400 });
    }
    return this.buyer(userId, companyId, 'read', async (client) => {
      const { rows: [{ items }] } = value === 'saved' ? await client.query('SELECT public.rfq_saved_requests() AS items')
        : await client.query('SELECT public.rfq_supplier_feed($1) AS items', [value]);
      return { items };
    });
  }

  // TAP-055 (migration 076): a request saved for the whole supplier company, and the home page of a company.
  saveMark(userId: string, companyId: string, id: string, keep: boolean) {
    return this.buyer(userId, companyId, 'sell', async (client) => {
      await client.query('SELECT public.rfq_save_mark($1, $2)', [id, keep]);
      return { saved: keep };
    });
  }

  home(userId: string, companyId: string) {
    return this.buyer(userId, companyId, 'read', async (client) => {
      const { rows: [{ home }] } = await client.query('SELECT public.rfq_home() AS home');
      return home;
    });
  }

  // C4: offers. Each call is one transaction in the company context; the database decides everything.
  // TAP-051: the sender confirms that the terms are preliminary; the contact person may add their own consent (formId).
  offer(auth: AuthSession, companyId: string, request: string, action: 'get' | 'submit' | 'withdraw', input?: unknown) {
    let form: string | undefined;
    let formId: string | null = null;
    let preliminary = false;
    let expectedRevision: number | null = null;
    if (action === 'submit') {
      if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Expected an offer object');
      const allowed = ['deliveryMode', 'deliveryCostMinor', 'leadDays', 'vatIncluded', 'validUntil', 'comment', 'items',
        'warrantyMonths', 'paymentTerms', 'prepayPercent', 'paymentDays', 'kit', 'returnDays', 'documents', 'files'];
      const { formId: shown, preliminary: confirmed, requestRevision, ...offer } = input as Record<string, unknown>;
      if (requestRevision !== undefined) {
        if (typeof requestRevision !== 'number' || !Number.isInteger(requestRevision) || requestRevision < 1 || requestRevision > 2147483647) {
          throw new BadRequestException({ message: 'Invalid field', field: 'requestRevision', statusCode: 400 });
        }
        expectedRevision = requestRevision;
      }
      if (shown !== undefined && shown !== null && (typeof shown !== 'string' || !uuidPattern.test(shown))) {
        throw new BadRequestException({ message: 'Invalid field', field: 'formId', statusCode: 400 });
      }
      formId = typeof shown === 'string' ? shown : null;
      preliminary = confirmed === true;
      const unknown = Object.keys(offer).filter((key) => !allowed.includes(key));
      if (unknown.length) throw new BadRequestException({ message: 'Unknown field', field: unknown[0], statusCode: 400 });
      form = JSON.stringify(offer);
    }
    return this.buyer(auth.userId, companyId, action === 'get' ? 'read' : 'sell', async (client) => {
      if (action === 'submit') {
        await requirePublisher(client, auth);
        const { rows: [{ strict }] } = await client.query('SELECT public.legal_strict() AS strict');
        if (strict && !preliminary) throw new BadRequestException({ message: 'Invalid field', field: 'preliminary', statusCode: 400 });
        if (formId) await client.query('SELECT public.offer_consent_reserve($1)', [formId]);
      }
      const sql = action === 'submit' ? 'SELECT public.rfq_submit_offer($1, $2::jsonb, $3) AS offer'
        : action === 'withdraw' ? 'SELECT public.rfq_withdraw_offer($1) AS offer' : 'SELECT public.rfq_supplier_offer($1) AS offer';
      const { rows: [{ offer }] } = await client.query(sql, action === 'submit' ? [request, form, expectedRevision] : [request]);
      if (formId) await client.query('SELECT public.offer_consent_give($1, $2, $3)', [formId, request, auth.sessionId]);
      return offer;
    });
  }

  supplierOffers(userId: string, companyId: string) {
    return this.buyer(userId, companyId, 'read', async (client) => {
      const { rows: [{ items }] } = await client.query('SELECT public.rfq_supplier_offers() AS items');
      return { items };
    });
  }

  // C6: the company contact (read by members, changed by the owner).
  contact(userId: string, companyId: string, input?: unknown) {
    let form: string | undefined;
    if (input !== undefined) {
      if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Expected a contact object');
      const unknown = Object.keys(input).filter((key) => !['personName', 'phone', 'email'].includes(key));
      if (unknown.length) throw new BadRequestException({ message: 'Unknown field', field: unknown[0], statusCode: 400 });
      form = JSON.stringify(input);
    }
    return this.buyer(userId, companyId, 'read', async (client) => {
      const { rows: [{ contact }] } = form === undefined
        ? await client.query('SELECT public.rfq_company_contact() AS contact')
        : await client.query('SELECT public.rfq_save_company_contact($1::jsonb) AS contact', [form]);
      return { contact };
    });
  }

  // C6: the selection. The buyer selects (final) and reads the supplier card; the selected supplier reads the buyer card.
  // 'select' takes the offer id and the buyer's consent; 'outcome' takes the voluntary purchase outcome.
  selection(userId: string, companyId: string, request: string, side: 'buyer' | 'select' | 'supplier' | 'outcome',
    argument?: string, consent?: boolean) {
    const permission = side === 'select' || side === 'outcome' ? 'buy' : 'read';
    return this.buyer(userId, companyId, permission, async (client) => {
      const sql = side === 'select' ? 'SELECT public.rfq_select_offer($1, $2, $3) AS selection'
        : side === 'outcome' ? 'SELECT public.rfq_mark_purchase_outcome($1, $2) AS selection'
        : side === 'buyer' ? 'SELECT public.rfq_buyer_selection($1) AS selection' : 'SELECT public.rfq_supplier_selection($1) AS selection';
      const params = side === 'select' ? [request, argument, consent === true] : side === 'outcome' ? [request, argument] : [request];
      const { rows: [{ selection }] } = await client.query(sql, params);
      return selection;
    });
  }

  // C9: the buyer's split by lines. 'allocate' takes the form and the Idempotency-Key, 'cancel' the allocation and a reason.
  allocations(userId: string, companyId: string, request: string, action: 'read' | 'allocate' | 'cancel',
    argument?: string, extra?: string) {
    return this.buyer(userId, companyId, action === 'read' ? 'read' : 'buy', async (client) => {
      if (action === 'allocate') {
        const { rows: [{ allocation }] } = await client.query(
          'SELECT public.rfq_allocate($1, $2::jsonb, $3) AS allocation', [request, argument, extra ?? null]);
        return allocation;
      }
      if (action === 'cancel') {
        const { rows: [{ allocation }] } = await client.query(
          'SELECT public.rfq_cancel_allocation($1, $2, $3) AS allocation', [request, argument, extra]);
        return allocation;
      }
      const { rows: [{ allocations }] } = await client.query('SELECT public.rfq_buyer_allocations($1) AS allocations', [request]);
      return allocations;
    });
  }

  // C10: preview a pilot transfer (any signed-in user with the token) and confirm it for a company (its owner).
  // The leads of the pilot are real people who agreed to something else: off in production (PILOT_REAL_IMPORT, TAP-051).
  pilotTransfer(userId: string, companyId: string, token: string, form?: string) {
    if (process.env.NODE_ENV === 'production') throw new NotFoundException('Transfer not found');
    return this.buyer(userId, companyId, form === undefined ? null : 'read', async (client) => {
      if (form === undefined) {
        const { rows: [{ preview }] } = await client.query('SELECT public.pilot_transfer_preview($1) AS preview', [token]);
        return preview;
      }
      const { rows: [{ result }] } = await client.query('SELECT public.pilot_claim_transfer($1, $2::jsonb) AS result', [token, form]);
      return result;
    });
  }

  // C7: a company files and reads its reports.
  reports(userId: string, companyId: string, input?: unknown) {
    let form: string | undefined;
    if (input !== undefined) {
      if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Expected a report object');
      const unknown = Object.keys(input).filter((key) => !['offerId', 'requestId', 'supplierOfferId', 'questionId', 'reviewId', 'category', 'details'].includes(key));
      if (unknown.length) throw new BadRequestException({ message: 'Unknown field', field: unknown[0], statusCode: 400 });
      form = JSON.stringify(input);
    }
    return this.buyer(userId, companyId, form === undefined ? 'read' : 'act', async (client) => {
      if (form === undefined) {
        const { rows: [{ items }] } = await client.query('SELECT public.rfq_company_reports() AS items');
        return { items };
      }
      const { rows: [{ report }] } = await client.query('SELECT public.rfq_file_report($1::jsonb) AS report', [form]);
      return report;
    });
  }

  // C7: moderator actions. Each is audited.
  reportQueue(auth: AuthSession, status: string | undefined) {
    return this.moderator(auth, async (client) => {
      const { rows: [{ items }] } = await client.query('SELECT public.rfq_report_queue($1) AS items', [status ?? 'open']);
      await recordModeratorAudit(client, 'report_queue', 'succeeded', null);
      return { items };
    });
  }

  decideReport(auth: AuthSession, id: string, input: Record<string, unknown>) {
    const flag = (key: string) => {
      const value = input[key];
      if (value !== undefined && typeof value !== 'boolean') throw new BadRequestException({ message: 'Invalid field', field: key, statusCode: 400 });
      return value === true;
    };
    const decision = typeof input.decision === 'string' ? input.decision : null;
    const reason = typeof input.reason === 'string' ? input.reason : null;
    const block = flag('blockCompany');
    const hide = flag('hideOffer');
    return this.moderator(auth, async (client) => {
      const { rows: [{ result }] } = await client.query<{ result: { subjectCompanyId: string; companyBlocked: string | null } }>(
        'SELECT public.rfq_decide_report($1, $2, $3, $4, $5) AS result', [id, decision, reason, block, hide]);
      await recordModeratorAudit(client, 'report_decision', 'succeeded', id);
      if (result.companyBlocked) {
        await recordModeratorAudit(client, 'company_block', result.companyBlocked === 'blocked' ? 'succeeded' : 'unchanged', result.subjectCompanyId);
      }
      return result;
    });
  }

  block(auth: AuthSession, companyId: string, reason: unknown, lift: boolean) {
    return this.moderator(auth, async (client) => {
      const { rows: [{ result }] } = await client.query<{ result: string }>(
        lift ? 'SELECT public.rfq_unblock_company($1, $2) AS result' : 'SELECT public.rfq_block_company($1, $2) AS result',
        [companyId, typeof reason === 'string' ? reason : null]);
      await recordModeratorAudit(client, lift ? 'company_unblock' : 'company_block', result === 'already' ? 'unchanged' : 'succeeded', companyId);
      return { companyId, result };
    });
  }

  offerAccess(auth: AuthSession, offerId: string, reportId: string, reason: unknown) {
    return this.moderator(auth, async (client) => {
      const { rows: [{ offer }] } = await client.query('SELECT public.rfq_moderator_offer($1, $2, $3) AS offer',
        [offerId, reportId, typeof reason === 'string' ? reason : null]);
      await recordModeratorAudit(client, 'offer_view', 'succeeded', offerId);
      return offer;
    });
  }

  metrics(auth: AuthSession) {
    return this.moderator(auth, async (client) => {
      const { rows: [{ metrics }] } = await client.query('SELECT public.rfq_liquidity_metrics() AS metrics');
      await recordModeratorAudit(client, 'metrics_view', 'succeeded', null);
      return metrics;
    });
  }

  pilot(auth: AuthSession) {
    return this.moderator(auth, async (client) => {
      const { rows: [{ report }] } = await client.query('SELECT public.pilot_report() AS report');
      await recordModeratorAudit(client, 'metrics_view', 'succeeded', null);
      return report;
    });
  }

  comparison(userId: string, companyId: string, request: string) {
    return this.buyer(userId, companyId, 'read', async (client) => {
      const { rows: [{ comparison }] } = await client.query('SELECT public.rfq_buyer_comparison($1) AS comparison', [request]);
      if (comparison?.offers?.length > 1) await client.query("SELECT public.product_mark('compared')");
      return comparison;
    });
  }

  buyerOffers(userId: string, companyId: string, request: string) {
    return this.buyer(userId, companyId, 'read', async (client) => {
      const { rows: [{ items }] } = await client.query('SELECT public.rfq_buyer_offers($1) AS items', [request]);
      return { items };
    });
  }

  feedItem(userId: string, companyId: string, id: string) {
    return this.buyer(userId, companyId, 'read', async (client) => {
      const { rows: [{ item }] } = await client.query('SELECT public.rfq_supplier_request($1) AS item', [id]);
      if (item) await client.query('SELECT public.product_look($1)', [id]);
      return item;
    });
  }

  // M6 (ADR-0003, migration 065): risk signals are only a reason for a human check; the moderator decides with a reason.
  riskQueue(auth: AuthSession) {
    return this.moderator(auth, async (client) => {
      const { rows: [{ items }] } = await client.query('SELECT public.rfq_risk_queue() AS items');
      await recordModeratorAudit(client, 'risk_queue', 'succeeded', null);
      return { items };
    });
  }

  decideRisk(auth: AuthSession, id: string, input: Record<string, unknown>) {
    const block = input.blockCompany;
    if (block !== undefined && typeof block !== 'boolean') throw new BadRequestException({ message: 'Invalid field', field: 'blockCompany', statusCode: 400 });
    return this.moderator(auth, async (client) => {
      const { rows: [{ result }] } = await client.query<{ result: { companyId: string; companyBlocked: string | null } }>(
        'SELECT public.rfq_decide_risk($1, $2, $3, $4) AS result',
        [id, typeof input.decision === 'string' ? input.decision : null, typeof input.reason === 'string' ? input.reason : null, block === true]);
      await recordModeratorAudit(client, 'risk_decision', 'succeeded', id);
      if (result.companyBlocked) {
        await recordModeratorAudit(client, 'company_block', result.companyBlocked === 'blocked' ? 'succeeded' : 'unchanged', result.companyId);
      }
      return result;
    });
  }

  appealQueue(auth: AuthSession) {
    return this.moderator(auth, async (client) => {
      const { rows: [{ items }] } = await client.query('SELECT public.rfq_appeal_queue() AS items');
      await recordModeratorAudit(client, 'appeal_queue', 'succeeded', null);
      return { items };
    });
  }

  decideAppeal(auth: AuthSession, id: string, input: Record<string, unknown>) {
    return this.moderator(auth, async (client) => {
      const { rows: [{ result }] } = await client.query<{ result: { companyId: string; status: string } }>(
        'SELECT public.rfq_decide_appeal($1, $2, $3) AS result',
        [id, typeof input.decision === 'string' ? input.decision : null, typeof input.reason === 'string' ? input.reason : null]);
      await recordModeratorAudit(client, 'appeal_decision', 'succeeded', id);
      if (result.status === 'lifted') await recordModeratorAudit(client, 'company_unblock', 'succeeded', result.companyId);
      return result;
    });
  }

  // M6: a company sees its block and files one appeal per block (owner or admin); works while the company is blocked.
  blockStatus(userId: string, companyId: string, text?: unknown) {
    return this.buyer(userId, companyId, text === undefined ? 'read' : 'members', async (client) => {
      if (text !== undefined) {
        await client.query('SELECT public.rfq_file_appeal($1)', [typeof text === 'string' ? text : null]);
      }
      const { rows: [{ status }] } = await client.query('SELECT public.rfq_company_block_status() AS status');
      return status;
    });
  }

  private async visibility(client: PoolClient, request: string, form: string) {
    const { visibility, purpose, cityCode } = JSON.parse(form) as Record<string, unknown>;
    if (cityCode !== undefined) await client.query('SELECT public.rfq_set_request_city($1, $2)', [request, typeof cityCode === 'string' ? cityCode : null]);
    if (visibility !== undefined) await client.query('SELECT public.rfq_set_request_visibility($1, $2)', [request, typeof visibility === 'string' ? visibility : null]);
    if (purpose !== undefined) await client.query('SELECT public.rfq_set_request_purpose($1, $2)', [request, typeof purpose === 'string' ? purpose : null]);
  }

  decide(auth: AuthSession, id: string, decision: 'approve' | 'reject', reason: string | null) {
    return this.moderator(auth, async (client) => {
      const { rows: [{ status }] } = await client.query<{ status: string }>(
        'SELECT public.rfq_moderate_request($1, $2, $3) AS status', [id, decision, reason]);
      await recordModeratorAudit(client, decision === 'approve' ? 'request_approve' : 'request_reject', 'succeeded', id);
      return { id, status };
    });
  }

  private async read(client: PoolClient, companyId: string, id: string) {
    const { rows: [request] } = await client.query(
      `SELECT p.id, p.public_no AS "publicNo", p.category_code AS "categoryCode", p.city_code AS "cityCode", p.status, p.visibility, p.purpose, p.responsible,
         p.current_revision AS revision, p.moderation_reason AS "moderationReason", p.close_reason AS "closeReason",
         p.created_at AS "createdAt", p.updated_at AS "updatedAt", p.published_at AS "publishedAt", p.closed_at AS "closedAt",
         r.title, r.description, r.needed_by::text AS "neededBy", r.offers_due_at AS "offersDueAt",
         r.budget_minor::text AS "budgetMinor", r.budget_visible AS "budgetVisible", r.payment_terms AS "paymentTerms",
         r.vat_required AS "vatRequired", r.delivery_mode AS "deliveryMode", r.partial_allowed AS "partialAllowed",
         r.warranty_months AS "warrantyMonths", r.documents, r.supplier_needs AS "supplierNeeds", r.criteria,
         r.submitted_at AS "submittedAt", public.request_files_own(p.id) AS files
       FROM purchase_requests p
       JOIN request_revisions r ON r.request_id = p.id AND r.revision_no = p.current_revision
       WHERE p.id = $1 AND p.buyer_company_id = $2`,
      [id, companyId],
    );
    if (!request) throw new NotFoundException('Request not found');
    const { rows: items } = await client.query(
      `SELECT line_no AS "lineNo", name, brand, model, specs, requested_qty::text AS qty, unit_code AS unit,
         analogs_allowed AS "analogsAllowed"
       FROM request_items WHERE request_id = $1 AND revision_no = $2 ORDER BY line_no`,
      [id, request.revision],
    );
    const { rows: history } = await client.query(
      `SELECT action, actor_kind AS "actorKind", from_status AS "fromStatus", to_status AS "toStatus",
         revision_no AS revision, reason, occurred_at AS "occurredAt"
       FROM request_events WHERE request_id = $1 ORDER BY id`,
      [id],
    );
    const [known] = await this.named(client, [request]);
    return { ...known, items: items.map((item) => ({ ...item, qty: item.qty.includes('.') ? item.qty.replace(/\.?0+$/, '') : item.qty })), history };
  }

  // M5 (ADR-0003): every company action first checks membership and the role (migration 064); the database functions
  // behind it still check the company, its status and its type. null: no company yet (a pilot transfer preview).
  private async buyer<T>(userId: string, companyId: string, permission: Permission | null,
    operation: (client: PoolClient) => Promise<T>) {
    try {
      return await this.database.withCompanyContext(userId, companyId, async (client) => {
        if (permission) await client.query('SELECT public.rfq_require($1::uuid, $2)', [companyId, permission]);
        return operation(client);
      });
    } catch (error) {
      return databaseError(error);
    }
  }

  private async moderator<T>(auth: AuthSession, operation: (client: PoolClient) => Promise<T>) {
    const client = await this.database.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', '', true),
                set_config('smpl.moderation', 'on', true)`, [auth.userId]);
      await setPrivilegedSession(client, auth.token);
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
      }
      return databaseError(error);
    } finally {
      client.release(discard);
    }
  }
}

@Controller('v1/companies/:companyId/requests')
@UseGuards(AuthGuard)
class PurchaseRequestsController {
  constructor(private readonly requests: PurchaseRequestsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Query('status') status?: string) {
    return this.requests.list(request.auth.userId, companyId, status);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  create(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Body() input: unknown) {
    return this.requests.save(request.auth.userId, companyId, null, readForm(input));
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  get(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string) {
    return this.requests.get(request.auth.userId, companyId, id);
  }

  @Get(':id/reach')
  @Header('Cache-Control', 'no-store')
  reach(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string) {
    return this.requests.reach(request.auth.userId, companyId, id);
  }

  @Get(':id/offers')
  @Header('Cache-Control', 'no-store')
  offers(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string) {
    return this.requests.buyerOffers(request.auth.userId, companyId, id);
  }

  @Get(':id/selection')
  @Header('Cache-Control', 'no-store, private')
  selection(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string) {
    return this.requests.selection(request.auth.userId, companyId, id, 'buyer');
  }

  @Post(':id/selection')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  select(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string,
    @Body() input: unknown) {
    const offerId = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).offerId : undefined;
    if (typeof offerId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(offerId)) {
      throw new BadRequestException({ message: 'Invalid field', field: 'offerId', statusCode: 400 });
    }
    const consent = (input as Record<string, unknown>).consent;
    return this.requests.selection(request.auth.userId, companyId, id, 'select', offerId.toLowerCase(), consent === true);
  }

  @Post(':id/selection/outcome')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  outcome(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string,
    @Body() input: unknown) {
    const outcome = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).outcome : undefined;
    if (outcome !== 'purchased' && outcome !== 'not_purchased') {
      throw new BadRequestException({ message: 'Invalid field', field: 'outcome', statusCode: 400 });
    }
    return this.requests.selection(request.auth.userId, companyId, id, 'outcome', outcome);
  }

  @Get(':id/allocations')
  @Header('Cache-Control', 'no-store, private')
  allocations(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string) {
    return this.requests.allocations(request.auth.userId, companyId, id, 'read');
  }

  @Post(':id/allocations')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  allocate(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string,
    @Headers('idempotency-key') key: string | undefined, @Body() input: unknown) {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Expected an allocation object');
    const unknown = Object.keys(input).filter((field) => !['offerId', 'lineNo', 'qty', 'consent'].includes(field));
    if (unknown.length) throw new BadRequestException({ message: 'Unknown field', field: unknown[0], statusCode: 400 });
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(key)) {
      throw new BadRequestException({ message: 'Invalid field', field: 'idempotencyKey', statusCode: 400 });
    }
    return this.requests.allocations(request.auth.userId, companyId, id, 'allocate', JSON.stringify(input), key);
  }

  @Post(':id/allocations/:allocationId/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  cancelAllocation(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string,
    @Param('allocationId', uuid) allocationId: string, @Body() input: unknown) {
    const reason = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).reason : undefined;
    if (typeof reason !== 'string') throw new BadRequestException({ message: 'Invalid field', field: 'reason', statusCode: 400 });
    return this.requests.allocations(request.auth.userId, companyId, id, 'cancel', allocationId, reason);
  }

  @Get(':id/comparison')
  @Header('Cache-Control', 'no-store')
  comparison(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string) {
    return this.requests.comparison(request.auth.userId, companyId, id);
  }

  @Put(':id')
  @Header('Cache-Control', 'no-store')
  save(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string,
    @Body() input: unknown) {
    return this.requests.save(request.auth.userId, companyId, id, readForm(input));
  }

  @Post(':id/publish')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  publish(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string) {
    return this.requests.act(request.auth, companyId, id, 'publish');
  }

  @Post(':id/revisions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  revise(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string,
    @Body() input: unknown) {
    return this.requests.act(request.auth, companyId, id, 'revise', readForm(input));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  cancel(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string) {
    return this.requests.act(request.auth, companyId, id, 'cancel');
  }

  @Post(':id/close')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  close(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string,
    @Body() input: unknown) {
    const reason = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).reason : undefined;
    if (typeof reason !== 'string' || !(closeReasons as readonly string[]).includes(reason)) {
      throw new BadRequestException({ message: 'Invalid field', field: 'reason', statusCode: 400 });
    }
    return this.requests.act(request.auth, companyId, id, 'close', reason);
  }
}

@Controller('v1/moderation/requests')
@UseGuards(AuthGuard)
class RequestModerationController {
  constructor(private readonly requests: PurchaseRequestsService) {}

  @Get()
  @Header('Cache-Control', 'no-store, private')
  queue(@Req() request: AuthenticatedRequest, @Query('status') status?: string) {
    return this.requests.queue(request.auth, status);
  }

  @Get(':id/suppliers')
  @Header('Cache-Control', 'no-store, private')
  candidates(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string) {
    return this.requests.candidates(request.auth, id);
  }

  @Post(':id/invitations')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  invite(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string, @Body() input: unknown) {
    const supplier = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).supplierCompanyId : undefined;
    if (typeof supplier !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(supplier)) {
      throw new BadRequestException({ message: 'Invalid field', field: 'supplierCompanyId', statusCode: 400 });
    }
    return this.requests.invite(request.auth, id, supplier.toLowerCase());
  }

  @Post(':id/decision')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  decide(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string, @Body() input: unknown) {
    const data = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {};
    if (data.decision !== 'approve' && data.decision !== 'reject') {
      throw new BadRequestException({ message: 'Invalid field', field: 'decision', statusCode: 400 });
    }
    if (data.reason !== undefined && data.reason !== null && typeof data.reason !== 'string') {
      throw new BadRequestException({ message: 'Invalid field', field: 'reason', statusCode: 400 });
    }
    return this.requests.decide(request.auth, id, data.decision, (data.reason as string | null | undefined) ?? null);
  }
}

// C3: what a supplier company sees: open requests that suit it ('matching') or it was invited to ('invited').
@Controller('v1/companies/:companyId/feed')
@UseGuards(AuthGuard)
class SupplierFeedController {
  constructor(private readonly requests: PurchaseRequestsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Query('scope') scope?: string) {
    return this.requests.feed(request.auth.userId, companyId, scope);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  get(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string) {
    return this.requests.feedItem(request.auth.userId, companyId, id);
  }

  // TAP-055: saved requests of the supplier company.
  @Put(':id/saved')
  @Header('Cache-Control', 'no-store')
  save(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string) {
    return this.requests.saveMark(request.auth.userId, companyId, id, true);
  }

  @Delete(':id/saved')
  @Header('Cache-Control', 'no-store')
  unsave(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string) {
    return this.requests.saveMark(request.auth.userId, companyId, id, false);
  }

  // C4: the supplier's own offer on a request from its feed.
  @Get(':id/offer')
  @Header('Cache-Control', 'no-store')
  offer(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string) {
    return this.requests.offer(request.auth, companyId, id, 'get');
  }

  @Put(':id/offer')
  @Header('Cache-Control', 'no-store')
  submit(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string,
    @Body() input: unknown) {
    return this.requests.offer(request.auth, companyId, id, 'submit', input);
  }

  // C6: the buyer card with contact, only for the selected supplier.
  @Get(':id/offer/contacts')
  @Header('Cache-Control', 'no-store, private')
  contacts(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string) {
    return this.requests.selection(request.auth.userId, companyId, id, 'supplier');
  }

  @Post(':id/offer/withdraw')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  withdraw(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string) {
    return this.requests.offer(request.auth, companyId, id, 'withdraw');
  }
}

// TAP-055: what the company has to do now.
@Controller('v1/companies/:companyId/home')
@UseGuards(AuthGuard)
class CompanyHomeController {
  constructor(private readonly requests: PurchaseRequestsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string) {
    return this.requests.home(request.auth.userId, companyId);
  }
}

// C6: the company contact shared after a selection.
@Controller('v1/companies/:companyId/contact')
@UseGuards(AuthGuard)
class CompanyContactController {
  constructor(private readonly requests: PurchaseRequestsService) {}

  @Get()
  @Header('Cache-Control', 'no-store, private')
  get(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string) {
    return this.requests.contact(request.auth.userId, companyId);
  }

  @Put()
  @Header('Cache-Control', 'no-store, private')
  save(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Body() input: unknown) {
    return this.requests.contact(request.auth.userId, companyId, input ?? null);
  }
}

// C7: reports filed by a company. The target is an offer on its own request or a request it can see or answered.
// C10: the token travels in the body, never in a URL.
function readTransfer(input: unknown) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Expected a transfer object');
  const { token, ...rest } = input as Record<string, unknown>;
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) {
    throw new BadRequestException({ message: 'Invalid field', field: 'token', statusCode: 400 });
  }
  return { token, rest };
}

@Controller('v1')
@UseGuards(AuthGuard)
class PilotTransfersController {
  constructor(private readonly requests: PurchaseRequestsService) {}

  @Post('pilot-transfers/preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  preview(@Req() request: AuthenticatedRequest, @Body() input: unknown) {
    return this.requests.pilotTransfer(request.auth.userId, '', readTransfer(input).token);
  }

  @Post('companies/:companyId/pilot-transfers/claim')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  claim(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Body() input: unknown) {
    const { token, rest } = readTransfer(input);
    return this.requests.pilotTransfer(request.auth.userId, companyId, token, JSON.stringify(rest));
  }
}

@Controller('v1/companies/:companyId/reports')
@UseGuards(AuthGuard)
class CompanyReportsController {
  constructor(private readonly requests: PurchaseRequestsService) {}

  @Get()
  @Header('Cache-Control', 'no-store, private')
  list(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string) {
    return this.requests.reports(request.auth.userId, companyId);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  file(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Body() input: unknown) {
    return this.requests.reports(request.auth.userId, companyId, input ?? null);
  }
}

// C7: the admin and trust tools of a moderator with an active second factor.
@Controller('v1/moderation')
@UseGuards(AuthGuard)
class TrustModerationController {
  constructor(private readonly requests: PurchaseRequestsService) {}

  @Get('reports')
  @Header('Cache-Control', 'no-store, private')
  reports(@Req() request: AuthenticatedRequest, @Query('status') status?: string) {
    return this.requests.reportQueue(request.auth, status);
  }

  @Post('reports/:id/decision')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  decide(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string, @Body() input: unknown) {
    return this.requests.decideReport(request.auth, id, typeof input === 'object' && input !== null ? input as Record<string, unknown> : {});
  }

  @Post('companies/:id/block')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  block(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string, @Body() input: unknown) {
    return this.requests.block(request.auth, id, (input as Record<string, unknown> | null)?.reason, false);
  }

  @Post('companies/:id/unblock')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  unblock(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string, @Body() input: unknown) {
    return this.requests.block(request.auth, id, (input as Record<string, unknown> | null)?.reason, true);
  }

  // An offer is read only for an open report about it, with a reason (POST: the reason is not put in a URL).
  @Post('offers/:id/access')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  offer(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string, @Body() input: unknown) {
    const body = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {};
    if (typeof body.reportId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.reportId)) {
      throw new BadRequestException({ message: 'Invalid field', field: 'reportId', statusCode: 400 });
    }
    return this.requests.offerAccess(request.auth, id, body.reportId.toLowerCase(), body.reason);
  }

  @Get('metrics')
  @Header('Cache-Control', 'no-store, private')
  metrics(@Req() request: AuthenticatedRequest) {
    return this.requests.metrics(request.auth);
  }

  @Get('pilot')
  @Header('Cache-Control', 'no-store, private')
  pilot(@Req() request: AuthenticatedRequest) {
    return this.requests.pilot(request.auth);
  }
}

// M6: the company's block and its appeal.
@Controller('v1/companies/:companyId/block')
@UseGuards(AuthGuard)
class CompanyBlockController {
  constructor(private readonly requests: PurchaseRequestsService) {}

  @Get()
  @Header('Cache-Control', 'no-store, private')
  status(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string) {
    return this.requests.blockStatus(request.auth.userId, companyId);
  }

  @Post('appeal')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  appeal(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Body() input: unknown) {
    const text = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).text : undefined;
    if (typeof text !== 'string') throw new BadRequestException({ message: 'Invalid field', field: 'text', statusCode: 400 });
    return this.requests.blockStatus(request.auth.userId, companyId, text);
  }
}

// M6: the moderator's risk queue and appeals (second factor required, every view and decision audited).
@Controller('v1/moderation')
@UseGuards(AuthGuard)
class RiskModerationController {
  constructor(private readonly requests: PurchaseRequestsService) {}

  @Get('risk')
  @Header('Cache-Control', 'no-store, private')
  risk(@Req() request: AuthenticatedRequest) {
    return this.requests.riskQueue(request.auth);
  }

  @Post('risk/:id/decision')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  decideRisk(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string, @Body() input: unknown) {
    return this.requests.decideRisk(request.auth, id, typeof input === 'object' && input !== null ? input as Record<string, unknown> : {});
  }

  @Get('appeals')
  @Header('Cache-Control', 'no-store, private')
  appeals(@Req() request: AuthenticatedRequest) {
    return this.requests.appealQueue(request.auth);
  }

  @Post('appeals/:id/decision')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  decideAppeal(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string, @Body() input: unknown) {
    return this.requests.decideAppeal(request.auth, id, typeof input === 'object' && input !== null ? input as Record<string, unknown> : {});
  }
}

// C4: all offers of a supplier company.
@Controller('v1/companies/:companyId/offers')
@UseGuards(AuthGuard)
class SupplierOffersController {
  constructor(private readonly requests: PurchaseRequestsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string) {
    return this.requests.supplierOffers(request.auth.userId, companyId);
  }
}

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [PurchaseRequestsController, PilotTransfersController, RequestModerationController, SupplierFeedController, SupplierOffersController, CompanyHomeController,
    CompanyContactController, CompanyReportsController, TrustModerationController, CompanyBlockController, RiskModerationController,
    CompanyReviewsController, ReviewModerationController],
  providers: [PurchaseRequestsService, ReviewsService],
})
export class PurchaseRequestsModule {}
