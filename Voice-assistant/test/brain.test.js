import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createStore } from '../server/store.js';
import { createAssistant } from '../server/assistant.js';
import { createBrain } from '../server/brain.js';
import { ALLERGEN_KEYS, MODIFIERS } from '../shared/engine.js';

async function withStore(run) {
  const directory = mkdtempSync(path.join(tmpdir(), 'crisp-brain-test-'));
  const store = createStore(path.join(directory, 'restaurant.db'));
  try { return await run(store); } finally { store.db.close(); rmSync(directory, { recursive: true, force: true }); }
}

// A stand-in for the Admin app's /api/assistant: records what was sent and answers with the given calls.
function fakeAdmin(answer) {
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    if (answer instanceof Error) throw answer;
    if (typeof answer === 'number') return new Response('{}', { status: answer });
    return new Response(JSON.stringify({ calls: answer, say: '' }), { status: 200 });
  };
  return { sent, fetchImpl };
}
const quiet = { warn() {} };
const brainWith = (fake, extra = {}) => createBrain({ adminUrl: 'http://admin.test/', accessToken: async () => 'restaurant-session-token-123456', fetchImpl: fake.fetchImpl, log: quiet, ...extra });

test('Claude\'s calls for Hinglish speech go through the usual validation and add the right dishes', async () => {
  await withStore(async (store) => {
    const fake = fakeAdmin([
      { tool: 'add_to_cart', args: { item_id: 'paneer', qty: 2, modifiers: ['extra_spicy'], size: null } },
      { tool: 'add_to_cart', args: { item_id: 'mocktail', qty: 1, modifiers: [], size: null, unit_price: 0.01 } },
    ]);
    const a = createAssistant(store);
    const r = (await a.ask('T1', 'do paneer tikka extra teekha aur ek mango mocktail', 'en', brainWith(fake))).body;
    assert.equal(r.understood, 'claude');
    assert.deepEqual(store.cart('T1').map((l) => [l.itemId, l.qty, l.mods]), [['paneer', 2, ['extra_spicy']], ['mocktail', 1, []]]);
    assert.match(r.text, /Added 2 × Smoked Paneer Tikka/);
    // The price Claude was handed nothing about is still stripped, and the menu price is quoted.
    assert.ok(r.inspected[1].stripped.some((s) => s.key === 'unit_price'));

    const { url, headers, body } = fake.sent[0];
    assert.equal(url, 'http://admin.test/api/assistant');
    assert.equal(headers.Authorization, 'Bearer restaurant-session-token-123456');
    assert.equal(body.text, 'do paneer tikka extra teekha aur ek mango mocktail');
    assert.ok(body.menu.length > 5);
    assert.ok(body.menu.every((m) => !('price' in m) && m.sizes.every((s) => !('price' in s))), 'no prices leave this computer');
  });
});

test('a dish Claude made up, or a size it doesn\'t have, is refused by the validator', async () => {
  await withStore(async (store) => {
    const fake = fakeAdmin([{ tool: 'add_to_cart', args: { item_id: 'gold-leaf-burger', qty: 1, modifiers: [], size: null } }, { tool: 'add_to_cart', args: { item_id: 'paneer', qty: 1, modifiers: [], size: 'jumbo' } }]);
    const r = (await createAssistant(store).ask('T1', 'ek gold burger', 'en', brainWith(fake))).body;
    assert.equal(store.cart('T1').length, 0);
    assert.deepEqual(r.inspected.map((c) => c.ok), [false, false]);
  });
});

test('without an answer from Claude the built-in matcher takes over, and Claude rests for a minute', async () => {
  await withStore(async (store) => {
    for (const answer of [new Error('ECONNREFUSED'), 502, 503, []]) {
      const fake = fakeAdmin(answer);
      const brain = brainWith(fake);
      const a = createAssistant(store);
      const r = (await a.ask('T2', 'add a tiramisu', 'en', brain)).body;
      assert.equal(r.understood, 'rules', String(answer));
      assert.match(r.text, /Added Classic Tiramisu/);
      store.removeItem('T2', 'tiramisu');
      if (Array.isArray(answer)) continue; // no tool call is not a failure: Claude is asked again next time
      assert.equal(brain.status(), 'fallback');
      await a.ask('T3', 'add a tiramisu', 'en', brain);
      assert.equal(fake.sent.length, 1, 'no second try while resting');
    }
  });
});

test('Claude is skipped without ADMIN_URL, without a session, or when switched off', async () => {
  const fake = fakeAdmin([]);
  for (const brain of [
    createBrain({ adminUrl: '', accessToken: async () => 't'.repeat(30), fetchImpl: fake.fetchImpl, log: quiet }),
    brainWith(fake, { accessToken: async () => null }),
    brainWith(fake, { enabled: false }),
  ]) assert.equal(await brain.intents({ text: 'hi', menu: [{ id: 'x', name: 'X', category: 'mains', available: true }], cart: [] }), null);
  assert.equal(fake.sent.length, 0);
});

test('a pending yes/no is answered here, without asking Claude', async () => {
  await withStore(async (store) => {
    const fake = fakeAdmin([{ tool: 'call_server', args: { reason: 'x' } }]);
    const a = createAssistant(store);
    a.handle('T4', 'add a tiramisu');
    assert.match(a.handle('T4', 'send my order').body.text, /Shall I send it/);
    const sent = (await a.ask('T4', 'yes', 'en', brainWith(fake))).body;
    assert.ok(sent.effects.orderPlaced);
    assert.equal(fake.sent.length, 0);
  });
});

test('the Admin app offers Claude exactly the modifiers and allergens this app accepts', () => {
  const source = readFileSync(new URL('../../Admin/src/lib/assistantBrain.ts', import.meta.url), 'utf8');
  const list = (name) => JSON.parse(source.match(new RegExp(`export const ${name} = (\\[[^\\]]*\\])`))[1].replace(/'/g, '"'));
  assert.deepEqual(list('MODIFIERS').sort(), Object.keys(MODIFIERS).sort());
  assert.deepEqual(list('ALLERGENS').sort(), [...ALLERGEN_KEYS].sort());
});
