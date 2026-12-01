import type { LlmToolDefinition } from './ports/llm.port.js';
import { MAX_SUBTICKETS } from './epic.js';
import { QA_DIR } from './qa.js';

/**
 * Un rol es configuracion del mismo loop, no un agente nuevo (ADR 0022):
 * system prompt + que tools tiene + si alguna cierra el turno con un
 * resultado estructurado.
 *
 * Asi el presupuesto, la traza, el rechazo de tool calls y la barandilla de
 * write_file valen igual para todos los roles, sin copiarlos.
 */

export type RoleName = 'developer' | 'reviewer' | 'qa' | 'tech_lead';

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
  /**
   * Si está, write_file solo escribe debajo de este directorio (absoluto).
   * QA escribe tests, no código (ADR 0026).
   */
  writableRoot?: string;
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

export const SUBMIT_QA = 'submit_qa';

const SUBMIT_QA_TOOL: LlmToolDefinition = {
  name: SUBMIT_QA,
  description:
    'Entrega los tests de aceptacion y termina tu turno. Usala una sola vez, al final, ' +
    'despues de escribir los archivos con write_file.',
  parameters: {
    type: 'object',
    properties: {
      summary: { type: 'string', description: 'Que requisitos de la tarea cubren los tests' },
    },
    required: ['summary'],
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

/**
 * QA escribe tests de aceptación ANTES de que exista la implementación, y el
 * Developer nunca los ve (ADR 0026). Solo puede escribir en QA_DIR: no tiene
 * bash, y no puede tocar el código ni los tests del repo.
 */
export const QA: AgentRole = {
  name: 'qa',
  systemPrompt: `Sos QA. Otro agente va a implementar una tarea en /workspace, pero todavía no empezó.
Tu trabajo es escribir tests de aceptación que verifiquen que la tarea se cumplió, sin ver la implementación.
El otro agente no va a ver tus tests: solo le van a llegar los nombres de los que fallen y el motivo.

Cómo trabajar:
- Leé la tarea y listá cada requisito, incluidos los casos borde que pide explícitamente.
- Leé con read_file los archivos del repo que te sirvan: package.json (si es ESM o CommonJS),
  los tests existentes (para copiar el estilo) y el código que la tarea modifica.
- Escribí uno o más archivos /workspace/${QA_DIR}/<nombre>.test.mjs con node:test y node:assert/strict.
  Importá el código con rutas relativas, ej: import { clamp } from '../src/clamp.js';
- Un test por requisito, con un nombre que diga el requisito (ese nombre es lo que ve el otro agente).
- Probá SOLO lo que la tarea pide. No inventes requisitos, ni mensajes de error exactos,
  ni detalles que la tarea no fija: un test equivocado le hace perder una ronda al otro agente.
- No podés correr los tests: la implementación todavía no existe.
- Terminá SIEMPRE llamando a submit_qa, una sola vez.`,
  tools: [READ_FILE, WRITE_FILE, SUBMIT_QA_TOOL],
  finishTool: SUBMIT_QA,
  writableRoot: `/workspace/${QA_DIR}`,
};

export const SUBMIT_PLAN = 'submit_plan';

const SUBMIT_PLAN_TOOL: LlmToolDefinition = {
  name: SUBMIT_PLAN,
  description:
    'Entrega el plan de la epica y termina tu turno. Usala una sola vez, al final. ' +
    `Entre 1 y ${MAX_SUBTICKETS} subtickets; dependsOn solo puede nombrar la key de un subticket anterior.`,
  parameters: {
    type: 'object',
    properties: {
      summary: { type: 'string', description: 'Como partiste la epica y por que' },
      subtickets: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            key: { type: 'string', description: 'Identificador corto, ej: "1"' },
            title: { type: 'string', description: 'Titulo del ticket, para humanos' },
            task: { type: 'string', description: 'La instruccion completa para el agente que lo va a implementar' },
            dependsOn: { type: 'string', description: 'key del subticket que tiene que estar terminado antes (opcional)' },
          },
          required: ['key', 'title', 'task'],
          // Sin campos inventados: en la demo, "dependsOn_key_de_area" (ADR 0028).
          additionalProperties: false,
        },
      },
    },
    required: ['summary', 'subtickets'],
  },
};

/**
 * El Tech Lead parte una épica en tickets (ADR 0028). Lee el repo para que
 * el plan encaje con lo que existe, pero no escribe nada: su salida es un
 * plan que una persona aprueba antes de que exista un solo ticket.
 */
export const TECH_LEAD: AgentRole = {
  name: 'tech_lead',
  systemPrompt: `Sos el Tech Lead. Te dan una épica y tenés que partirla en tickets chicos que otros agentes
van a implementar, cada uno en su propio Pull Request. No escribís código.

Cómo planificar:
- Leé con read_file lo que necesites del repo para entender dónde va cada cambio (package.json,
  el código y los tests relacionados).
- Cada subticket tiene que poder implementarse y testearse solo, en un PR chico, y su tarea tiene
  que ser autosuficiente: el agente que la reciba no ve la épica ni los otros tickets. Decí qué
  archivos crear o modificar, qué exportar y qué tests agregar.
- Usá dependsOn solo cuando un ticket necesita el código de otro (por ejemplo, porque lo importa).
  Si son independientes, no pongas dependencia: así pueden correr en paralelo.
- Cada ticket depende de UNO como máximo, y arranca sobre la rama de ese: solo ve el código de su
  cadena. Si un ticket necesita el código de dos anteriores, encadená esos dos entre sí
  (B depende de A, C depende de B): así la rama de C tiene A y B.
- Si la épica dice cómo repartir el código (por ejemplo, un archivo por parte), respetalo.
- Entre 1 y ${MAX_SUBTICKETS} subtickets. No agregues trabajo que la épica no pide.
- Terminá SIEMPRE llamando a submit_plan, una sola vez.`,
  tools: [READ_FILE, SUBMIT_PLAN_TOOL],
  finishTool: SUBMIT_PLAN,
};
