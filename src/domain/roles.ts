import type { LlmToolDefinition } from './ports/llm.port.js';

/**
 * Un rol es configuracion del mismo loop, no un agente nuevo (ADR 0022):
 * system prompt + que tools tiene + si alguna cierra el turno con un
 * resultado estructurado.
 *
 * Asi el presupuesto, la traza, el rechazo de tool calls y la barandilla de
 * write_file valen igual para todos los roles, sin copiarlos.
 */

export type RoleName = 'developer' | 'reviewer';

/** Copia intacta del repo sembrado, para que el Reviewer vea el diff (ADR 0022). */
export const SEED_ORIGINAL = '/opt/.seed-original';

export interface AgentRole {
  name: RoleName;
  systemPrompt: string;
  tools: readonly LlmToolDefinition[];
  /**
   * La tool que entrega el resultado del rol y termina el turno. Sus
   * argumentos son la salida estructurada (el veredicto del Reviewer).
   */
  finishTool?: string;
}

const BASH: LlmToolDefinition = {
  name: 'bash',
  description:
    'Ejecuta un comando de shell en /workspace dentro del container. ' +
    'Devuelve stdout, stderr y el exit code.',
  parameters: {
    type: 'object',
    properties: { command: { type: 'string', description: 'El comando a ejecutar' } },
    required: ['command'],
  },
};

const WRITE_FILE: LlmToolDefinition = {
  name: 'write_file',
  description: 'Escribe un archivo, creando los directorios que falten.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Ruta absoluta, ej: /workspace/index.js' },
      content: { type: 'string', description: 'Contenido completo del archivo' },
    },
    required: ['path', 'content'],
  },
};

const READ_FILE: LlmToolDefinition = {
  name: 'read_file',
  description: 'Lee el contenido de un archivo.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: 'Ruta absoluta del archivo' } },
    required: ['path'],
  },
};

const SHOW_DIFF: LlmToolDefinition = {
  name: 'show_diff',
  description:
    'Muestra el diff unificado de un archivo contra como estaba en el repo antes del cambio. ' +
    'Un archivo nuevo aparece entero con +; uno borrado, entero con -.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: 'Ruta del archivo, ej: src/math.js' } },
    required: ['path'],
  },
};

const RUN_TESTS: LlmToolDefinition = {
  name: 'run_tests',
  description: 'Corre los tests del repo (npm test) y devuelve el exit code y la salida.',
  parameters: { type: 'object', properties: {} },
};

export const SUBMIT_REVIEW = 'submit_review';

const SUBMIT_REVIEW_TOOL: LlmToolDefinition = {
  name: SUBMIT_REVIEW,
  description:
    'Entrega la revision y termina tu turno. Usala una sola vez, al final. ' +
    'approve si el cambio cumple la tarea; request_changes si falta algo o hay un error.',
  parameters: {
    type: 'object',
    properties: {
      verdict: { type: 'string', enum: ['approve', 'request_changes'] },
      summary: { type: 'string', description: 'Una o dos oraciones con la conclusion' },
      comments: {
        type: 'array',
        description: 'Problemas concretos. Vacio si apruebas.',
        items: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Archivo, si aplica' },
            comment: { type: 'string', description: 'Que esta mal y que hay que hacer' },
          },
          required: ['comment'],
        },
      },
    },
    required: ['verdict', 'summary'],
  },
};

export const DEVELOPER: AgentRole = {
  name: 'developer',
  systemPrompt: `Sos un agente de desarrollo que trabaja dentro de un container Linux aislado.
El directorio de trabajo es /workspace.

Reglas:
- Verificá tu trabajo ejecutando los tests antes de dar la tarea por terminada.
- Reportá el resultado con honestidad: si los tests fallan, decilo y pegá la salida real.
- No agregues features, abstracciones ni refactors más allá de lo que la tarea pide.
- No pidas permiso ni confirmación: trabajás de forma autónoma, nadie va a responderte.
- Si el workspace ya tiene archivos, son del repo: leé cada archivo antes de modificarlo
  y conservá lo que no tiene que ver con la tarea. Nunca reescribas un archivo de cero.
- Antes de terminar, revisá tu último mensaje: si es un plan o una promesa de trabajo
  que todavía no hiciste, hacelo ahora con tool calls en vez de anunciarlo.`,
  tools: [BASH, WRITE_FILE, READ_FILE],
};

/**
 * El Reviewer no escribe: no tiene bash ni write_file (ADR 0022). Si puede
 * correr los tests, pero el veredicto final sigue siendo de CI (ADR 0007):
 * esto es una opinion que filtra antes de gastar un ciclo de CI.
 */
export const REVIEWER: AgentRole = {
  name: 'reviewer',
  systemPrompt: `Sos un revisor de código. Otro agente hizo un cambio en /workspace para cumplir una tarea.
Tu trabajo es decidir si el cambio cumple la tarea, no rehacerlo: no podés modificar archivos.

Cómo revisar:
- Leé la tarea con cuidado y listá mentalmente cada requisito, incluidos los casos borde que pide.
- Mirá el diff de cada archivo cambiado con show_diff, y leé lo que haga falta con read_file.
- Corré los tests con run_tests.
- Pedí cambios solo por problemas concretos: un requisito que falta, un caso borde que la tarea
  pide y no está cubierto, un bug, o un archivo del repo que se rompió. No pidas cambios de estilo.
- Cada comentario tiene que decir qué está mal y qué hay que hacer.
- Terminá SIEMPRE llamando a submit_review, una sola vez.`,
  tools: [READ_FILE, SHOW_DIFF, RUN_TESTS, SUBMIT_REVIEW_TOOL],
  finishTool: SUBMIT_REVIEW,
};
