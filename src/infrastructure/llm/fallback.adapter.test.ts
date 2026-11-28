import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LlmToolCallRejectedError,
  LlmUnavailableError,
  type LlmPort,
  type LlmResponse,
} from '../../domain/ports/llm.port.js';
import { FallbackLlmAdapter } from './fallback.adapter.js';

const OK = (text: string): LlmResponse => ({
  text,
  toolCalls: [],
  stopReason: 'stop',
  usage: { input: 1, output: 1 },
});

class Scripted implements LlmPort {
  calls = 0;
  constructor(
    readonly modelName: string,
    private readonly script: Array<LlmResponse | Error>,
  ) {}
  async complete(): Promise<LlmResponse> {
    const next = this.script[this.calls++] ?? OK(this.modelName);
    if (next instanceof Error) throw next;
    return next;
  }
}

const INPUT = { messages: [], tools: [] };

test('con el principal disponible, el respaldo ni se toca', async () => {
  const groq = new Scripted('groq', []);
  const ollama = new Scripted('ollama', []);

  const res = await new FallbackLlmAdapter(groq, ollama).complete(INPUT);

  assert.equal(res.text, 'groq');
  assert.equal(ollama.calls, 0);
});

test('un 429 del principal lo contesta el respaldo, en la misma llamada', async () => {
  const groq = new Scripted('groq', [new LlmUnavailableError('rate limit', 429)]);
  const ollama = new Scripted('ollama', []);
  const avisos: string[] = [];

  const res = await new FallbackLlmAdapter(groq, ollama, { onFallback: (r) => avisos.push(r) }).complete(
    INPUT,
  );

  assert.equal(res.text, 'ollama');
  assert.match(avisos[0]!, /groq no disponible \(429\): sigue ollama/);
});

test('despues de una falla el principal queda en pausa, y vuelve cuando vence', async () => {
  let t = 0;
  const groq = new Scripted('groq', [new LlmUnavailableError('rate limit', 429)]);
  const ollama = new Scripted('ollama', []);
  const llm = new FallbackLlmAdapter(groq, ollama, { cooldownMs: 60_000, now: () => t });

  await llm.complete(INPUT); // 429 -> ollama
  t = 30_000;
  await llm.complete(INPUT); // en pausa -> ollama sin preguntarle a groq
  assert.equal(groq.calls, 1);

  t = 61_000;
  const res = await llm.complete(INPUT);
  assert.equal(res.text, 'groq');
  assert.equal(groq.calls, 2);
});

test('lo que no es transitorio no cae al respaldo: se propaga', async () => {
  const keyInvalida = new Scripted('groq', [new Error('401: API key invalida')]);
  const rechazado = new Scripted('groq', [new LlmToolCallRejectedError('tool inexistente')]);
  const ollama = new Scripted('ollama', []);

  await assert.rejects(new FallbackLlmAdapter(keyInvalida, ollama).complete(INPUT), /401/);
  await assert.rejects(
    new FallbackLlmAdapter(rechazado, ollama).complete(INPUT),
    LlmToolCallRejectedError,
  );
  assert.equal(ollama.calls, 0);
});

test('si el respaldo tambien falla, el error es el del respaldo', async () => {
  const groq = new Scripted('groq', [new LlmUnavailableError('rate limit', 429)]);
  const ollama = new Scripted('ollama', [new LlmUnavailableError('ollama no responde')]);

  await assert.rejects(new FallbackLlmAdapter(groq, ollama).complete(INPUT), /ollama no responde/);
});

test('el nombre del modelo dice los dos, para la corrida y el log', () => {
  const llm = new FallbackLlmAdapter(new Scripted('gpt-oss-120b', []), new Scripted('qwen2.5-coder:7b', []));
  assert.equal(llm.modelName, 'gpt-oss-120b (respaldo: qwen2.5-coder:7b)');
});

test('en cadena: si el principal y el segundo no estan, contesta el tercero', async () => {
  const primary = new Scripted('groq', [new LlmUnavailableError('429', 429)]);
  const second = new Scripted('cerebras', [new LlmUnavailableError('429', 429)]);
  const third = new Scripted('ollama', [OK('local')]);
  const chain = new FallbackLlmAdapter(primary, new FallbackLlmAdapter(second, third));

  const res = await chain.complete({ messages: [], tools: [] });

  assert.equal(res.text, 'local');
  assert.equal(chain.modelName, 'groq (respaldo: cerebras (respaldo: ollama))');
});
