/**
 * Lo que el agente sabe del repo antes de empezar (spec 006).
 *
 * Dominio puro: recibe la lista que devolvio la siembra y arma texto. Va en
 * la tarea y no en el system prompt porque cambia en cada corrida.
 */

export const WORKSPACE_ROOT = '/workspace';

/** Mas que esto no le sirve al modelo y si le cuesta tokens. */
export const DEFAULT_MAX_TREE_ENTRIES = 300;

export interface WorkspaceContext {
  repo: string;
  ref: string;
  files: string[];
  /** Como quedaron las dependencias (ADR 0020). Sin esto no se dice nada. */
  dependencies?: { status: 'installed' | 'skipped' | 'failed'; offline: boolean };
}

/**
 * Lo que el agente tiene que saber de su entorno para no gastar iteraciones:
 * si ya hay node_modules y si hay red. Un `npm install` sin red tarda hasta el
 * timeout y no sirve para nada.
 */
function describeDependencies(deps: WorkspaceContext['dependencies']): string | null {
  if (!deps) return null;
  const net = deps.offline
    ? ' El sandbox NO tiene red: no corras npm install ni nada que descargue; usa lo que ya esta.'
    : '';
  switch (deps.status) {
    case 'installed':
      return `Las dependencias del repo ya estan instaladas (npm ci).${net}`;
    case 'failed':
      return `La instalacion de dependencias fallo; puede faltar node_modules.${net}`;
    case 'skipped':
      return net ? net.trim() : null;
  }
}

export function describeWorkspace(
  ctx: WorkspaceContext,
  maxEntries = DEFAULT_MAX_TREE_ENTRIES,
): string {
  const deps = describeDependencies(ctx.dependencies);
  const header =
    `El workspace (${WORKSPACE_ROOT}) ya tiene el repo ${ctx.repo} en ${ctx.ref}. ` +
    'Trabaja sobre esos archivos: leelos antes de modificarlos y cambia solo lo que la tarea pide.' +
    (deps ? `
${deps}` : '');

  if (ctx.files.length === 0) {
    return `${header}\nEl repo no tiene archivos todavia.`;
  }

  const shown = ctx.files.slice(0, maxEntries);
  const lines = [header, '', 'Archivos:', ...shown.map((f) => `- ${f}`)];
  const missing = ctx.files.length - shown.length;
  if (missing > 0) {
    lines.push(`- ... y ${missing} mas (usa bash para listarlos)`);
  }
  return lines.join('\n');
}

/**
 * Ruta relativa a la raiz del workspace, como la devuelve la siembra.
 *
 * El agente escribe `/workspace/src/a.js`, `./src/a.js` o `src/a.js` segun el
 * dia; la barandilla tiene que reconocer las tres como el mismo archivo. Una
 * ruta fuera del workspace devuelve null: no es un archivo sembrado.
 */
export function workspaceRelative(path: string): string | null {
  let p = path.trim().replace(/\\/g, '/');
  if (p === WORKSPACE_ROOT || p.startsWith(`${WORKSPACE_ROOT}/`)) {
    p = p.slice(WORKSPACE_ROOT.length + 1);
  } else if (p.startsWith('/')) {
    return null;
  }

  const parts: string[] = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.length > 0 ? parts.join('/') : null;
}
