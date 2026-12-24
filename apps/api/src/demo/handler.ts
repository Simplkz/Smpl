import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { deviceLabel } from '../auth/device';
import type { AuthSession } from '../auth/auth.types';
import { demoCodes, demoEmail, demoEnvironment, demoGate, type DemoRole } from './demo-mode';

// The entry of the demo on Vercel (demo/build.mjs): one function that answers for the whole site.
type Handler = (request: IncomingMessage, response: ServerResponse) => void;
let site: Promise<Handler> | undefined;

async function start(): Promise<Handler> {
  // The settings come first: the modules below read them while they load.
  Object.assign(process.env, demoEnvironment(process.env));
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { createApp } = require('../main') as typeof import('../main');
  const { startSession } = require('../auth/auth.service') as typeof import('../auth/auth.service');
  const { ModeratorMfa } = require('../auth/moderator-mfa') as typeof import('../auth/moderator-mfa');
  const { sessionCookie, tokenHash } = require('../auth/auth-tokens') as typeof import('../auth/auth-tokens');
  const { Database } = require('../database') as typeof import('../database');
  const app = await createApp((created) => {
    // A ready person has no phone to read an SMS on: the code is asked for and given back by the same functions of the
    // database a real one goes through, for this session only.
    const confirmed = async (userId: string, token: string) => {
      await created.get(Database, { strict: false }).withCompanyContext(userId, '', async (client) => {
        const { rows: [session] } = await client.query<{ id: string }>('SELECT id FROM sessions WHERE token_hash = $1', [tokenHash(token)]);
        const hash = randomBytes(32);
        await client.query("SELECT public.channel_code_start('phone', 'second_factor', NULL, $1, $2)", [session.id, hash]);
        await client.query("SELECT public.channel_code_check('phone', 'second_factor', $1, $2)", [session.id, hash]);
      });
      return sessionCookie(token);
    };
    created.use(demoGate(process.env.APP_ORIGIN!, async (role: DemoRole, agent) => {
      // By the account itself, not its password: somebody may have changed or deleted it.
      const database = created.get(Database, { strict: false });
      const { rows: [user] } = await database.pool.query<{ id: string; email: string }>('SELECT id, email FROM users WHERE email = $1', [demoEmail(role)]);
      if (!user) return null;
      const token = await database.withCompanyContext(user.id, '', (client) => startSession(client, user.id, 'password', deviceLabel(agent)));
      if (role !== 'moderator') return confirmed(user.id, token);
      let problem: unknown;
      for (const code of demoCodes()) {
        try {
          return await confirmed(user.id, (await created.get(ModeratorMfa, { strict: false }).verify({ userId: user.id, email: user.email, token } as AuthSession, code)).token);
        } catch (error) { problem = error; }
      }
      throw problem;
    }));
  });
  await app.init();
  return app.getHttpAdapter().getInstance() as Handler;
}

module.exports = async (request: IncomingMessage, response: ServerResponse) => {
  try {
    site ??= start();
    (await site)(request, response);
  } catch (error) {
    site = undefined;
    console.error('The demo did not start:', error instanceof Error ? error.message : 'unknown');
    response.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '5' }).end('Демо сейчас не отвечает. Обновите страницу через несколько секунд.');
  }
};
