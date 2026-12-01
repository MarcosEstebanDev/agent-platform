/**
 * QA (fase 4b, ADR 0026): tests de aceptación que escribe un agente que NO
 * vio la implementación, y que el Developer no ve. Dominio puro.
 *
 * Es la versión automática de lo que el eval de la spec 008 hace a mano con
 * `hidden.test.mjs`: lo único que demostró separar un trabajo bueno de uno
 * malo, porque los tests del propio Developer casi siempre pasan.
 */

/** Dónde escribe QA. Fuera de src/ y test/: no lo levanta el `npm test` del repo. */
export const QA_DIR = '.qa-acceptance';

/**
 * Comando que corre los tests de QA desde /workspace (node:22 no acepta un
 * directorio). El techo por test hace que un cuelgue sea una falla con nombre
 * y no el timeout del exec entero.
 */
export const QA_TEST_COMMAND = `cd /workspace && node --test --test-reporter=tap --test-timeout=20000 ${QA_DIR}/*.test.mjs 2>&1`;

/** Más que esto en el feedback es ruido para el Developer y para el PR. */
const MAX_FAILURES = 10;
const MAX_DETAIL_CHARS = 400;
const MAX_QA_FILES = 10;
const MAX_QA_FILE_CHARS = 20_000;

export interface QaTestFile {
  /** Relativa a /workspace, siempre dentro de QA_DIR. */
  path: string;
  content: string;
}

export interface QaFailure {
  name: string;
  detail: string;
}

export interface QaResult {
  total: number;
  passed: number;
  failed: number;
  failures: QaFailure[];
}

/** La tarea de QA: la del ticket y qué hay en el repo. Todavía no hay implementación. */
export function qaTask(ticketTask: string, repoFiles: readonly string[]): string {
  const files = repoFiles.slice(0, 200);
  return [
    'La tarea que otro agente va a implementar:',
    '"""',
    ticketTask.trim(),
    '"""',
    '',
    'Archivos que hay hoy en el repo (relativos a /workspace):',
    ...(files.length > 0 ? files.map((f) => `- ${f}`) : ['- (repo vacío)']),
    ...(repoFiles.length > files.length ? [`- … y ${repoFiles.length - files.length} más`] : []),
    '',
    `Escribí los tests de aceptación en /workspace/${QA_DIR}/ y entregá con submit_qa.`,
  ].join('\n');
}

/** Los archivos que valen: dentro de QA_DIR, `.test.mjs`, con techo de cantidad y tamaño. */
export function acceptQaFiles(files: readonly QaTestFile[]): QaTestFile[] {
  return files
    .filter((f) => f.path.startsWith(`${QA_DIR}/`) && f.path.endsWith('.test.mjs'))
    .filter((f) => f.content.trim().length > 0 && f.content.length <= MAX_QA_FILE_CHARS)
    .sort((a, b) => a.path.localeCompare(b.path))
    .slice(0, MAX_QA_FILES);
}

/**
 * Lee la salida TAP de `node --test`. Los totales salen de los `# tests/pass/fail`
 * del final; las fallas, de cada `not ok`.
 *
 * Una suite que falla porque falló un hijo (`subtestsFailed`) no se cuenta
 * aparte: el hijo ya dice qué pasó. Un archivo que no carga (falta el módulo,
 * error de sintaxis) aparece como `not ok` con `error: 'test failed'`: ahí el
 * motivo real está en el comentario `# Error...` que lo precede.
 */
export function parseQaOutput(output: string): QaResult {
  const lines = output.split(/\r?\n/);
  const failures: QaFailure[] = [];
  let lastErrorComment = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const comment = /^\s*#\s*(\w*Error\b.*)$/.exec(line);
    if (comment) lastErrorComment = comment[1]!.trim();

    const notOk = /^(\s*)not ok \d+ - (.*)$/.exec(line);
    if (!notOk) continue;

    const block = yamlBlockAfter(lines, i, notOk[1]!.length);
    if (/failureType:\s*'subtestsFailed'/.test(block.join('\n'))) continue;

    let detail = errorOf(block);
    if (!detail || detail === 'test failed') detail = lastErrorComment || detail || 'falló sin detalle';
    failures.push({ name: notOk[2]!.trim(), detail: detail.slice(0, MAX_DETAIL_CHARS) });
    lastErrorComment = '';
  }

  const total = lastCount(lines, 'tests');
  const failed = lastCount(lines, 'fail') ?? failures.length;
  const passed = lastCount(lines, 'pass') ?? Math.max((total ?? 0) - failed, 0);
  return { total: total ?? passed + failed, passed, failed, failures: failures.slice(0, MAX_FAILURES) };
}

/** Lo que vuelve al Developer: qué falló y por qué, nunca el test. */
export function qaFeedback(result: QaResult): string {
  return [
    `QA corrió ${result.total} tests de aceptación que vos no ves, y fallaron ${result.failed}:`,
    ...result.failures.map((f) => `- ${f.name}: ${oneLine(f.detail)}`),
    'Son requisitos de la tarea. Revisá la tarea otra vez, corregí el código sobre el workspace',
    'actual (tu trabajo anterior sigue ahí) y volvé a correr tus tests.',
  ].join('\n');
}

function yamlBlockAfter(lines: string[], i: number, indent: number): string[] {
  const open = lines[i + 1];
  if (open === undefined || open.trim() !== '---') return [];
  const block: string[] = [];
  for (let j = i + 2; j < lines.length; j++) {
    const l = lines[j]!;
    if (l.trim() === '...' && l.length - l.trimStart().length <= indent + 2) break;
    block.push(l);
  }
  return block;
}

/** El campo `error:` del bloque YAML: en una línea ('...') o como bloque `|-`. */
function errorOf(block: string[]): string {
  const idx = block.findIndex((l) => /^\s*error:/.test(l));
  if (idx < 0) return '';
  const inline = block[idx]!.replace(/^\s*error:\s*/, '');
  if (!inline.startsWith('|') && !inline.startsWith('>')) return inline.replace(/^'(.*)'$/, '$1').trim();

  const baseIndent = block[idx]!.length - block[idx]!.trimStart().length;
  const body: string[] = [];
  for (let j = idx + 1; j < block.length; j++) {
    const l = block[j]!;
    if (l.trim() && l.length - l.trimStart().length <= baseIndent) break;
    body.push(l.trim());
  }
  return body.filter(Boolean).join(' ');
}

function lastCount(lines: string[], key: string): number | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = new RegExp(`^# ${key} (\\d+)$`).exec(lines[i]!.trim());
    if (m) return Number(m[1]);
  }
  return undefined;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
