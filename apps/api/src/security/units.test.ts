// Small shared protections, without a server.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Request } from 'express';
import { clientIp, jsonReviver, limitAddress, safeMessage } from './http';
import { opensEntry } from '../connectors/tuya-inference';
import { emptyPlan, forbiddenKeywords, suggestWeek } from '../kitchen/engine';
import { applySuggestion } from '../kitchen/suggestions';
import { rankRecipesByCoverage } from '../kitchen/whatcanimake';
import { parseInvoiceText } from '../invoices/parse';
import { publicFetch } from '../kitchen/ssrf';
import { assertStrongPassword, verifyPassword as verify } from '../auth/password';
import { rateLimited, resetLimit } from '../auth/ratelimit';
import { extractJsonLdRecipe } from '../kitchen/import';
import { dropElements, elements, metaContent, stripTags } from '../kitchen/html-scan';
import { assertRealFillAllowed, buildCartPlan, SpendCapError } from '../kitchen/cart';
import { enrichLines } from '../kitchen/enrich';
import type { OrderLine } from '../kitchen/types';

const req = (peer: string, headers: Record<string, string>) => ({ socket: { remoteAddress: peer }, headers }) as unknown as Request;

test('client address: forwarding headers count only behind the local proxy', () => {
  assert.equal(clientIp(req('203.0.113.9', { 'x-forwarded-for': '1.1.1.1' })), '203.0.113.9');
  assert.equal(clientIp(req('127.0.0.1', { 'x-forwarded-for': '1.1.1.1, 203.0.113.9' })), '203.0.113.9');
  assert.equal(clientIp(req('::1', { 'x-forwarded-for': '1.1.1.1, 127.0.0.1', 'cf-connecting-ip': '203.0.113.7' })), '203.0.113.7');
  assert.equal(clientIp(req('::ffff:127.0.0.1', { 'x-forwarded-for': '192.168.1.5', 'cf-connecting-ip': '1.1.1.1' })), '192.168.1.5');
  assert.equal(clientIp(req('127.0.0.1', { 'x-forwarded-for': 'junk' })), '127.0.0.1');
});

test('JSON bodies cannot carry a prototype', () => {
  const o = JSON.parse('{"a":1,"__proto__":{"role":"admin"}}', jsonReviver);
  assert.deepEqual(Object.keys(o), ['a']);
  assert.equal(o.role, undefined);
});

test('error text loses query strings', () => {
  assert.equal(safeMessage(new Error('GET https://api.example.com/v1?key=abc failed')), 'GET https://api.example.com/v1 failed');
});

test('outbound fetch refuses a name that resolves to this machine, at connection time', async () => {
  const srv = createServer((_q, r) => r.end('inside')).listen(0, '127.0.0.1');
  await new Promise((ok) => srv.once('listening', ok));
  const { port } = srv.address() as AddressInfo;
  await assert.rejects(publicFetch(`http://localhost:${port}/`), /private address/);
  srv.close();
});

test('passwords: no account and oversized input both fail', async () => {
  assert.equal(await verify('anything at all', null), false);
  assert.equal(await verify('no such account', null), false);
  assert.throws(() => assertStrongPassword('x'.repeat(2000)));
});

test('rate limit counts, and a reset clears it', () => {
  assert.equal(rateLimited('t', 1, 1000), false);
  assert.equal(rateLimited('t', 1, 1000), true);
  resetLimit('t');
  assert.equal(rateLimited('t', 1, 1000), false);
});

test('a flood of one kind of key does not clear another limit', () => {
  assert.equal(rateLimited('ai:day:u1', 1, 60_000), false);
  for (let i = 0; i < 10_050; i++) rateLimited(`reset:email:${i}@example.test`, 3, 60_000);
  assert.equal(rateLimited('ai:day:u1', 1, 60_000), true);
});

test('page scanning reads normal pages and stays fast on hostile ones', () => {
  const page =
    `<html><head><title>Soup | Site</title><meta content='https://e.com/a.jpg' property='og:image'></head><body>` +
    `<SCRIPT type="application/ld+json">{"@graph":[{"@type":"WebPage"},{"@type":["Recipe"],"name":"Soup"}]}</SCRIPT><p>Hi</p></body></html>`;
  assert.equal(extractJsonLdRecipe(page)?.name, 'Soup');
  assert.equal(metaContent(page, 'og:image'), 'https://e.com/a.jpg');
  assert.equal(elements(page, 'title')[0].body, 'Soup | Site');
  assert.equal(stripTags(dropElements(page, 'script')).includes('Recipe'), false);

  const started = Date.now();
  for (const part of ['<script ', '<script type="application/ld+json">', '<meta property="og:image" ', '<title>', '<', '<style']) {
    const hostile = part.repeat(Math.ceil(2_000_000 / part.length));
    extractJsonLdRecipe(hostile);
    metaContent(hostile, 'og:image');
    elements(hostile, 'title');
    stripTags(dropElements(hostile, 'style'));
  }
  assert.ok(Date.now() - started < 10_000);
});

test('spend cap: price covers the shipped quantity, and recent fills count', async () => {
  const line: OrderLine = { id: 'a', source: 'recipe', ingredientKey: 'k', label: 'meat', productId: '1', qty: 40, unit: 'count', checked: true };
  const product = { unitPrice: 50, packSize: { qty: 1, unit: 'kg' } } as never;
  await enrichLines([line], {}, async () => product);
  const plan = buildCartPlan([line]);
  assert.equal(plan.items[0].quantity, 40);
  assert.equal(plan.totalEur, 2000);
  assert.throws(() => assertRealFillAllowed(plan, 100), SpendCapError);
  assert.doesNotThrow(() => assertRealFillAllowed(plan, 2500));
  assert.throws(() => assertRealFillAllowed(plan, 2500, 600), SpendCapError);
});

test('spend cap: a line without a positive price never reaches the payload', () => {
  const base = { source: 'staple', ingredientKey: 'k', unit: 'count', qty: 1, checked: true } as const;
  const plan = buildCartPlan([
    { ...base, id: 'a', label: 'big', productId: '1', priceEur: 900 },
    { ...base, id: 'b', label: 'neg', productId: '2', priceEur: -890 },
  ] as OrderLine[]);
  assert.deepEqual(plan.items.map((i) => i.product_id), ['1']);
  assert.equal(plan.totalEur, 900);
});

test('limits treat one IPv6 network as one address', () => {
  assert.equal(limitAddress('2001:db8:1:2:3:4:5:6'), limitAddress('2001:DB8:1:2::9'));
  assert.notEqual(limitAddress('2001:db8:1:2::1'), limitAddress('2001:db8:1:3::1'));
  assert.equal(limitAddress('10.0.0.1'), '10.0.0.1');
});

test('locks and garage openers count as entry, child locks and plugs do not', () => {
  assert.ok(opensEntry('ckmkzq', { kind: 'switch', dp: 'switch_1' }));
  assert.ok(opensEntry('xx', { kind: 'action', dp: 'unlock_request' }));
  assert.ok(!opensEntry('cz', { kind: 'switch', dp: 'child_lock' }));
  assert.ok(!opensEntry('sgbj', { kind: 'action', dp: 'alarm_trigger' }));
});

test('free diet text is only ever text', () => {
  assert.deepEqual(forbiddenKeywords({ allergies: [], dietRestrictions: ['constructor'] }), ['constructor']);
});

test('text handling stays fast on long input', () => {
  const t0 = Date.now();
  safeMessage(new Error('http://'.repeat(50_000)));
  parseInvoiceText(`rmino Energxa P1 ${'1'.repeat(20_000)}`);
  const ing = Array.from({ length: 100 }, (_, i) => ({ name: `word${i} `.repeat(25), es: `otro${i}`, qty: 1, unit: 'g' }));
  const recipes = Array.from({ length: 100 }, (_, i) => ({ id: `r${i}`, ingredients: ing }));
  rankRecipesByCoverage(recipes as never, Array.from({ length: 20 }, (_, i) => `term${i} word${i}`));
  assert.ok(Date.now() - t0 < 5000);
});

test('numbers outside the range are refused', () => {
  assert.throws(() => JSON.parse('{"a":1e999}', jsonReviver));
  assert.deepEqual(JSON.parse('{"a":-1.5e3}', jsonReviver), { a: -1500 });
});

test('a swapped product does not keep the previous price', () => {
  const line = { id: 'l', productId: '1', unitEur: 1, priceEur: 1, label: 'x', qty: 1, unit: 'count', checked: true };
  applySuggestion({ lines: [line] } as never, { apply: { action: 'switch-product', lineId: 'l', productId: '2' } } as never);
  assert.equal(line.productId, '2');
  assert.equal(line.unitEur, undefined);
  assert.equal(line.priceEur, null);
});

test('planning a week stays fast with many long recipes', () => {
  const ingredients = () => Array.from({ length: 100 }, (_, i) => ({ name: `veg ${i} `.repeat(8).slice(0, 60), es: `verdura ${i} `.repeat(8).slice(0, 60), qty: 1, unit: 'g' }));
  const recipes = Array.from({ length: 200 }, (_, i) => ({ id: `r${i}`, title: `r${i}`, cuisine: 'global', tags: [], prepMin: 5, cookMin: 5, servingsBase: 4, ingredients: ingredients() }));
  const words = Array.from({ length: 30 }, (_, i) => `woord${i}`);
  const household = {
    adults: 2, kids: 0, allergies: words, dietRestrictions: ['vegan'], dislikes: words, loves: words, boostIngredients: words, seasonalLocal: true,
    weeknightMaxMin: 60, cuisineWeights: {}, goals: { mode: null, kcalPerDinner: null }, nutritionScales: { calories: 5, carbs: 5, fish: 5, veg: 9, protein: 5 },
  };
  const t0 = Date.now();
  const plan = suggestWeek(emptyPlan('2026-06-01', 2), recipes as never, household as never, new Date('2026-06-01T12:00:00'));
  assert.ok(plan.days.some((d) => d.recipeId));
  assert.ok(Date.now() - t0 < 4000);
});
