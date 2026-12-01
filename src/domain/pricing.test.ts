import test from 'node:test';
import assert from 'node:assert/strict';
import { costOfRun, DEFAULT_PRICES, formatUsd, primaryModel, readPrices, sumCosts } from './pricing.js';

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('con desglose por modelo, cada modelo paga lo suyo y el local no cuesta', () => {
  const cost = costOfRun(
    {
      model: 'openai/gpt-oss-120b (respaldo: qwen2.5-coder:7b)',
      inputTokens: 3_000_000,
      outputTokens: 1_000_000,
      usageByModel: {
        'openai/gpt-oss-120b': { input: 1_000_000, output: 1_000_000 },
        'qwen2.5-coder:7b': { input: 2_000_000, output: 0 },
      },
    },
    DEFAULT_PRICES,
  );
  close(cost.usd, 0.33 + 0.71);
  assert.equal(cost.estimated, false);
});

test('una corrida vieja sin desglose se estima con su modelo principal', () => {
  const cost = costOfRun(
    { model: 'openai/gpt-oss-120b (respaldo: qwen2.5-coder:7b)', inputTokens: 1_000_000, outputTokens: 0, usageByModel: null },
    DEFAULT_PRICES,
  );
  close(cost.usd, 0.33);
  assert.equal(cost.estimated, true);
});

test('un modelo sin precio no suma y se avisa', () => {
  const cost = costOfRun(
    { model: 'x', inputTokens: 0, outputTokens: 0, usageByModel: { 'modelo/raro': { input: 10, output: 10 } } },
    DEFAULT_PRICES,
  );
  assert.equal(cost.usd, 0);
  assert.deepEqual(cost.unpriced, ['modelo/raro']);
});

test('LLM_PRICES pisa y agrega precios; un JSON roto deja los defaults', () => {
  const prices = readPrices('{"openai/gpt-oss-120b":{"input":1,"output":2},"mio":{"input":0.5,"output":0.5},"malo":{"input":"x"}}');
  assert.deepEqual(prices['openai/gpt-oss-120b'], { input: 1, output: 2 });
  assert.deepEqual(prices.mio, { input: 0.5, output: 0.5 });
  assert.equal(prices.malo, undefined);
  assert.deepEqual(readPrices('{roto'), DEFAULT_PRICES);
  assert.deepEqual(readPrices(undefined), DEFAULT_PRICES);
});

test('sumar costos propaga el "estimado" y junta los modelos sin precio', () => {
  const total = sumCosts([
    { usd: 0.1, estimated: false, unpriced: ['b'] },
    { usd: 0.2, estimated: true, unpriced: ['a', 'b'] },
  ]);
  close(total.usd, 0.3);
  assert.equal(total.estimated, true);
  assert.deepEqual(total.unpriced, ['a', 'b']);
});

test('el modelo principal sale del nombre con respaldo, y el formato muestra centavos', () => {
  assert.equal(primaryModel('openai/gpt-oss-20b (respaldo: qwen2.5-coder:7b)'), 'openai/gpt-oss-20b');
  assert.equal(primaryModel('openai/gpt-oss-20b'), 'openai/gpt-oss-20b');
  assert.equal(formatUsd(0.00412), 'US$0.0041');
  assert.equal(formatUsd(12.5), 'US$12.50');
});
