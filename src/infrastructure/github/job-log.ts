/**
 * Saca de un log de GitHub Actions el pedazo que explica por que fallo.
 *
 * Un log entero son cientos de lineas de setup (checkout, setup-node, cache).
 * Al agente le sirve solo la salida del paso que fallo, sin ruido, y empezando
 * por el primer error. Funcion pura: el log real se prueba como fixture.
 */

/** Techo del extracto. El dominio lo recorta otra vez al armar el prompt. */
const MAX_CHARS = 1_500;

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z ?/;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;
/** Frames de stack de Node que no son del codigo del repo. */
const INTERNAL_FRAME = /^#?\s*at .*(node:internal|\(node:)/;
/** Metadatos de TAP que no dicen nada del error. */
const TAP_NOISE = /^\s*(---|\.\.\.|duration_ms:|type:|signal:|exitCode:|location:|failureType:)/;
const PASSING = /^\s*(ok \d+|# Subtest:)/;
const FIRST_ERROR = /(Error\b|error:|not ok|✖|FAIL|AssertionError|ERR_[A-Z_]+|expected|Expected)/;
/** Ruta del checkout en el runner: /home/runner/work/<repo>/<repo>/ */
const RUNNER_PATH = /(file:\/\/)?\/home\/runner\/work\/[^/\s]+\/[^/\s]+\//g;

export function extractFailure(log: string): string | null {
  const lines = log
    .split(/\r?\n/)
    .map((l) => l.replace(TIMESTAMP, '').replace(ANSI, '').trimEnd());

  // El paso que fallo: desde el ultimo "##[group]Run" anterior al primer
  // "##[error]" hasta ese error.
  const errorAt = lines.findIndex((l) => l.startsWith('##[error]'));
  if (errorAt < 0) return null;
  let start = 0;
  for (let i = errorAt; i >= 0; i--) {
    if (lines[i]!.startsWith('##[group]Run ')) {
      start = i + 1;
      break;
    }
  }

  let step = lines
    .slice(start, errorAt)
    .filter((l) => !l.startsWith('##['))
    .filter((l) => !/^\s*shell: /.test(l))
    .filter((l) => !INTERNAL_FRAME.test(l) && !TAP_NOISE.test(l) && !PASSING.test(l))
    .map((l) => l.replace(RUNNER_PATH, ''))
    .filter((l) => l.trim() !== '' && l.trim() !== '#');

  // Arrancar unas lineas antes del primer error: el contexto (el archivo y la
  // linea que lo tiro) suele estar justo arriba.
  const first = step.findIndex((l) => FIRST_ERROR.test(l));
  if (first > 3) step = step.slice(first - 3);

  const text = step.join('\n').trim();
  if (!text) return null;
  return text.length <= MAX_CHARS ? text : `${text.slice(0, MAX_CHARS)}…`;
}
