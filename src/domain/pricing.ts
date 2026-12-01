import type { UsageByModel } from './agent-runner.js';

/**
 * Cuánto cuesta una corrida, un ticket o un mes (backlog #20, ADR 0032).
 * Dominio puro: los precios entran como dato.
 *
 * Es la métrica "costo por ticket en DONE" de NEGOCIO.md: lo primero que
 * pregunta quien paga. Se calcula a PRECIO DE LISTA aunque la demo use el
 * free tier, porque es lo que pagaría un cliente con su propia key.
 */

/** USD por millón de tokens. */
export interface ModelPrice {
  input: number;
  output: number;
}

export type PriceTable = Record<string, ModelPrice>;

/**
 * Precios de lista on-demand de Groq, leídos el 2026-12-01 en
 * https://console.groq.com/docs/models (columna "PRICE PER 1M TOKENS") y en
 * la página de cada modelo. Cambian: pisalos con LLM_PRICES. Los modelos
 * locales (Ollama) cuestan 0 en tokens.
 */
export const DEFAULT_PRICES: PriceTable = {
  'openai/gpt-oss-120b': { input: 0.33, output: 0.71 },
  'openai/gpt-oss-20b': { input: 0.17, output: 0.36 },
  'qwen/qwen3.8-27b': { input: 0.8, output: 4.0 },
  'qwen2.5-coder:7b': { input: 0, output: 0 },
  'qwen2.5:3b': { input: 0, output: 0 },
};

/**
 * Los precios efectivos: los defaults pisados por LLM_PRICES, un JSON
 * {"modelo": {"input": n, "output": n}}. Un JSON roto no tira el proceso:
 * se ignora y quedan los defaults, que es mejor que no poder mostrar costos.
 */
export function readPrices(json: string | undefined): PriceTable {
  if (!json?.trim()) return { ...DEFAULT_PRICES };
  try {
    const parsed = JSON.parse(json) as Record<string, unknown>;
    const extra: PriceTable = {};
    for (const [model, p] of Object.entries(parsed)) {
      const { input, output } = (p ?? {}) as Record<string, unknown>;
      if (typeof input === 'number' && typeof output === 'number' && input >= 0 && output >= 0) {
        extra[model] = { input, output };
      }
    }
    return { ...DEFAULT_PRICES, ...extra };
  } catch {
    return { ...DEFAULT_PRICES };
  }
}

/** Lo que hace falta de una corrida para costearla. */
export interface CostableRun {
  model: string;
  inputTokens: number;
  outputTokens: number;
  usageByModel: UsageByModel | null;
}

export interface Cost {
  usd: number;
  /**
   * Hay corridas sin desglose por modelo (anteriores al backlog #20): se
   * costearon con su modelo principal, como si todo lo hubiera contestado él.
   */
  estimated: boolean;
  /** Modelos que gastaron tokens y no tienen precio: no suman, y se avisa. */
  unpriced: string[];
}

export const ZERO_COST: Cost = { usd: 0, estimated: false, unpriced: [] };

/**
 * El modelo principal de un nombre como "openai/gpt-oss-120b (respaldo:
 * qwen2.5-coder:7b)", que es lo que guardan las corridas con respaldo.
 */
export function primaryModel(name: string): string {
  return name.replace(/\s*\(respaldo:.*$/, '').trim();
}

export function costOfRun(run: CostableRun, prices: PriceTable): Cost {
  const usage: UsageByModel = run.usageByModel ?? {
    [primaryModel(run.model)]: { input: run.inputTokens, output: run.outputTokens },
  };
  let usd = 0;
  const unpriced: string[] = [];
  for (const [model, u] of Object.entries(usage)) {
    if (u.input + u.output === 0) continue;
    const price = prices[model];
    if (!price) {
      unpriced.push(model);
      continue;
    }
    usd += (u.input * price.input + u.output * price.output) / 1_000_000;
  }
  return { usd, estimated: run.usageByModel === null, unpriced };
}

/** Suma costos (corridas de un ticket, hijos de una épica, tickets de un mes). */
export function sumCosts(costs: readonly Cost[]): Cost {
  return {
    usd: costs.reduce((s, c) => s + c.usd, 0),
    estimated: costs.some((c) => c.estimated),
    unpriced: [...new Set(costs.flatMap((c) => c.unpriced))].sort(),
  };
}

/** "US$0,0123": con 4 decimales, porque una corrida cuesta centavos. */
export function formatUsd(usd: number): string {
  return `US$${usd.toFixed(usd >= 1 ? 2 : 4)}`;
}
