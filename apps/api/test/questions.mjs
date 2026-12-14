// End-to-end checks for M2: questions to the seller, answers, limits, notifications and moderation.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { connect, createAccount, enableModerator, publishedSeller, request } from './helpers.mjs';

const { fixture, runtime } = await connect();

try {
  await assert.rejects(runtime.query('SELECT * FROM product_questions'), { code: '42501' });
  await assert.rejects(runtime.query('SELECT * FROM product_question_reports'), { code: '42501' });

  // Accounts are created one by one: the API limits concurrent password hashing.
  const accounts = [];
  for (const label of ['q-seller', 'q-staff', 'q-buyer', 'q-other', 'q-moderator']) accounts.push(await createAccount(label));
  const [seller, staff, buyer, other, moderator] = accounts;
  await enableModerator(fixture, moderator);
  const { company, path: companyPath, products: [first, second, draft] } =
    await publishedSeller(fixture, seller, moderator, ['Q-ONE', 'Q-TWO', 'Q-DRAFT']);
  await fixture.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'member')", [company.id, staff.userId]);
  await request('PATCH', companyPath + '/products/' + draft.id, 200, { cookie: seller.cookie, body: { status: 'archived' } });

  const questionsPath = (product) => '/v1/products/' + product.ref + '/questions';
  const ask = (account, product, text, expected = 201) =>
    request('POST', questionsPath(product), expected, { cookie: account?.cookie, body: { text } });

  // Asking: sign-in, product visibility, company members, length and contacts ------------------
  await request('POST', questionsPath(first), 401, { body: { text: 'Есть ли гарантия?' } });
  await ask(buyer, draft, 'Есть ли в наличии?', 404);
  await ask(buyer, { ref: randomUUID() }, 'Есть ли в наличии?', 404);
  await ask(seller, first, 'Вопрос себе', 403);
  await ask(staff, first, 'Вопрос своей компании', 403);
  await ask(buyer, first, '   ', 400);
  await ask(buyer, first, 'я'.repeat(501), 400);
  for (const text of ['Позвоните мне +7 701 123 45 67', 'Напишите на buyer@example.kz', 'Есть ли у вас WhatsApp?', 'Ссылка www.example.kz']) {
    assert.match((await ask(buyer, first, text, 400)).body.message, /телефоны/);
  }

  const { body: question } = await ask(buyer, first, '  Какая гарантия на товар?  ');
  assert.equal(question.text, 'Какая гарантия на товар?');
  assert.equal(question.answer, null);
  assert.deepEqual(Object.keys(question).sort(), ['answer', 'createdAt', 'hidden', 'id', 'text']);

  // Unanswered questions are private to the author and the seller.
  const publicQuestions = async (product = first) => (await request('GET', questionsPath(product), 200)).body;
  assert.deepEqual(await publicQuestions(), { total: 0, items: [], nextCursor: null });
  await request('GET', questionsPath(draft), 404);
  const mine = async (account, product = first) => (await request('GET', questionsPath(product) + '/mine', 200, { cookie: account.cookie })).body.items;
  assert.equal((await mine(buyer))[0].id, question.id);
  assert.deepEqual(await mine(other), []);
  await request('GET', questionsPath(first) + '/mine', 401);
  const productPage = async () => (await request('GET', '/products/' + first.ref, 200)).body;
  assert.ok(!(await productPage()).includes('Какая гарантия на товар?'));
  assert.ok((await productPage()).includes('/assets/product-questions.js'));

  // Notifications reach every company member, never the author.
  const notifications = async (account) => (await request('GET', '/v1/notifications', 200, { cookie: account.cookie })).body.items
    .filter((item) => item.questionId === question.id);
  for (const member of [seller, staff]) {
    const [notice] = await notifications(member);
    assert.equal(notice.kind, 'question_asked');
    assert.equal(notice.companyId, company.id);
    assert.deepEqual(notice.product, { ref: first.ref, name: 'Товар Q-ONE' });
  }
  assert.deepEqual(await notifications(buyer), []);
  assert.deepEqual(await notifications(other), []);

  // Seller list and answers -------------------------------------------------------------------
  const sellerList = async (account, state = 'unanswered') =>
    (await request('GET', companyPath + '/questions?state=' + state, 200, { cookie: account.cookie })).body;
  const unanswered = await sellerList(staff);
  assert.equal(unanswered.unansweredCount, 1);
  assert.equal(unanswered.items[0].product.sku, 'Q-ONE');
  assert.equal(JSON.stringify(unanswered).includes(buyer.userId), false, 'sellers do not see who asked');
  await request('GET', companyPath + '/questions?state=bogus', 400, { cookie: seller.cookie });
  await request('GET', companyPath + '/questions', 404, { cookie: other.cookie });

  const answerPath = companyPath + '/questions/' + question.id + '/answer';
  await request('PUT', answerPath, 404, { cookie: other.cookie, body: { text: 'Чужой ответ' } });
  await request('PUT', answerPath, 400, { cookie: seller.cookie, body: { text: 'Звоните 8 701 123 45 67' } });
  await request('PUT', answerPath, 400, { cookie: seller.cookie, body: { text: ' ' } });
  const { body: answered } = await request('PUT', answerPath, 200, { cookie: staff.cookie, body: { text: 'Гарантия 12 месяцев.' } });
  assert.equal(answered.answer.text, 'Гарантия 12 месяцев.');
  assert.equal(answered.answer.edited, false);
  let published = await publicQuestions();
  assert.equal(published.total, 1);
  assert.equal(published.items[0].text, 'Какая гарантия на товар?');
  assert.equal(JSON.stringify(published).includes(buyer.userId), false, 'public questions do not expose the author');
  assert.ok((await productPage()).includes('Гарантия 12 месяцев.'));
  const [answerNotice] = await notifications(buyer);
  assert.equal(answerNotice.kind, 'question_answered');
  assert.equal(answerNotice.companyId, null);
  assert.equal(answerNotice.product.ref, first.ref);

  // Editing the answer keeps the first answer time and does not notify again.
  await request('PUT', answerPath, 200, { cookie: seller.cookie, body: { text: 'Гарантия 12 месяцев от производителя.' } });
  published = await publicQuestions();
  assert.equal(published.items[0].answer.text, 'Гарантия 12 месяцев от производителя.');
  assert.equal(published.items[0].answer.edited, true);
  assert.equal(published.items[0].answer.at, answered.answer.at);
  assert.equal((await notifications(buyer)).length, 1);
  assert.equal((await sellerList(seller)).unansweredCount, 0);
  assert.equal((await sellerList(seller, 'answered')).items.length, 1);

  // Withdrawal: only own unanswered questions --------------------------------------------------
  await request('DELETE', '/v1/questions/' + question.id, 409, { cookie: buyer.cookie });
  const { body: pending } = await ask(buyer, first, 'Подойдёт ли к модели 2020 года?');
  await request('DELETE', '/v1/questions/' + pending.id, 404, { cookie: other.cookie });
  await request('DELETE', '/v1/questions/' + pending.id, 204, { cookie: buyer.cookie });
  await request('DELETE', '/v1/questions/' + pending.id, 404, { cookie: buyer.cookie });
  assert.equal((await mine(buyer)).some(({ id }) => id === pending.id), false);
  await request('PUT', companyPath + '/questions/' + pending.id + '/answer', 404, { cookie: seller.cookie, body: { text: 'Поздно' } });

  // Limits: three open questions per product, five per hour -----------------------------------
  for (const index of [1, 2, 3]) await ask(other, second, 'Открытый вопрос ' + index);
  assert.match((await ask(other, second, 'Четвёртый открытый вопрос', 409)).body.message, /не больше трёх/);
  await ask(other, first, 'Вопрос о другом товаре 1');
  await ask(other, first, 'Вопрос о другом товаре 2');
  assert.equal((await ask(other, first, 'Шестой вопрос за час', 429)).body.message, 'Слишком много вопросов подряд. Попробуйте позже.');

  // Reports and moderation --------------------------------------------------------------------
  const reportPath = '/v1/questions/' + question.id + '/report';
  await request('POST', reportPath, 401, { body: { reason: 'spam' } });
  await request('POST', reportPath, 409, { cookie: buyer.cookie, body: { reason: 'spam' } });
  await request('POST', reportPath, 400, { cookie: other.cookie, body: { reason: 'fake' } });
  const { rows: [{ id: hiddenFromPublic }] } = await fixture.query(
    'SELECT id FROM product_questions WHERE asker_id = $1 AND product_ref = $2 LIMIT 1', [other.userId, second.ref]);
  await request('POST', '/v1/questions/' + hiddenFromPublic + '/report', 404, { cookie: buyer.cookie, body: { reason: 'spam' } });
  await request('POST', reportPath, 200, { cookie: other.cookie, body: { reason: 'offensive' } });
  await request('GET', '/v1/moderation/questions', 403, { cookie: other.cookie });
  const queue = (await request('GET', '/v1/moderation/questions', 200, { cookie: moderator.cookie })).body.items;
  const queued = queue.find(({ id }) => id === question.id);
  assert.deepEqual(queued.reports, { offensive: 1 });
  assert.equal(queued.answer, 'Гарантия 12 месяцев от производителя.');
  const decide = (body, expected, account = moderator) =>
    request('PATCH', '/v1/moderation/questions/' + question.id, expected, { cookie: account.cookie, body });
  await decide({ decision: 'hide' }, 400);
  await decide({ decision: 'hide', reason: 'Проверка' }, 403, other);
  await decide({ decision: 'restore', reason: 'Проверка' }, 409);
  assert.equal((await decide({ decision: 'hide', reason: 'Оскорбление в ответе' }, 200)).body.hidden, true);
  assert.equal((await publicQuestions()).total, 0);
  assert.equal((await mine(buyer)).find(({ id }) => id === question.id).hidden, true);
  await request('PUT', answerPath, 409, { cookie: seller.cookie, body: { text: 'Новый ответ' } });
  await decide({ decision: 'restore', reason: 'Решение пересмотрено' }, 200);
  assert.equal((await publicQuestions()).total, 1);
  await fixture.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'member')", [company.id, moderator.userId]);
  await decide({ decision: 'hide', reason: 'Конфликт интересов' }, 403);
  await fixture.query('DELETE FROM company_members WHERE company_id = $1 AND user_id = $2', [company.id, moderator.userId]);
  const { rows: audit } = await fixture.query(
    "SELECT action, outcome FROM moderator_audit WHERE actor_user_id = $1 AND action LIKE 'question_%'", [moderator.userId]);
  assert.ok(audit.some(({ action, outcome }) => action === 'question_queue' && outcome === 'succeeded'));
  assert.equal(audit.filter(({ action, outcome }) => action === 'question_decision' && outcome === 'succeeded').length, 2);
  assert.ok(audit.some(({ action, outcome }) => action === 'question_decision' && outcome === 'denied'));

  // Paging of public answers ------------------------------------------------------------------
  const extra = await createAccount('q-extra');
  const seeded = [];
  for (let index = 0; index < 11; index++) {
    const { rows: [{ id }] } = await fixture.query(`INSERT INTO product_questions
      (product_ref, company_id, asker_id, body, created_at, answer, answered_at, answer_updated_at, answered_by)
      VALUES ($1, $2, $3, $4, now() - interval '2 days', 'Ответ ' || $5, now() - ($5 || ' minutes')::interval,
        now() - ($5 || ' minutes')::interval, $6) RETURNING id`,
      [second.ref, company.id, extra.userId, 'Вопрос для страниц ' + index, String(index + 1), seller.userId]);
    seeded.push(id);
  }
  const firstPage = await publicQuestions(second);
  assert.equal(firstPage.total, 11);
  assert.equal(firstPage.items.length, 10);
  assert.ok(firstPage.nextCursor);
  const secondPage = (await request('GET', questionsPath(second) + '?before=' + firstPage.nextCursor, 200)).body;
  assert.equal(secondPage.items.length, 1);
  assert.equal(secondPage.nextCursor, null);
  assert.equal(new Set([...firstPage.items, ...secondPage.items].map(({ id }) => id)).size, 11);
  const pagedHtml = (await request('GET', '/products/' + second.ref + '?questions=' + firstPage.nextCursor, 200)).body;
  assert.ok(pagedHtml.includes('К последним ответам'));

  console.log('Question checks passed: asking, privacy, limits, answers, notifications and moderation');
} finally {
  await fixture.end();
  await runtime.end();
}
