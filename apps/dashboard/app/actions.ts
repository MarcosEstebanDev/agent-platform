'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { API_URL, ApiUnreachableError, type Ticket } from '@/lib/api';
import { can, type Permission } from '@/lib/roles';
import { getViewer, SESSION_COOKIE, sessionToken } from '@/lib/session';

/**
 * Server Actions: las escrituras salen del servidor de Next, no del navegador.
 *
 * Cada acción viaja a la API con el token de sesión del usuario (ADR 0033),
 * y la API decide con su rol. Además, cada acción vuelve a chequear el
 * permiso acá: esconder el botón no alcanza, una server action se puede
 * invocar a mano. Y la API lo vuelve a chequear, que es lo que vale.
 */

export interface ActionState {
  error?: string;
}

const DEMO = 'Modo demo: solo lectura. Entrá con tu usuario para crear o correr tickets.';

/** Null si el usuario puede; el mensaje de error si no. */
async function denied(permission: Permission): Promise<string | null> {
  const viewer = await getViewer();
  if (!viewer) return DEMO;
  return can(viewer, permission) ? null : 'Tu rol no puede hacer esto.';
}

async function post(path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = body ? { 'Content-Type': 'application/json' } : {};
  const token = await sessionToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    return await fetch(`${API_URL}${path}`, {
      method: 'POST',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
  } catch {
    throw new ApiUnreachableError(API_URL);
  }
}

export async function createTicket(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const no = await denied('ticket:create');
  if (no) return { error: no };
  const title = String(formData.get('title') ?? '').trim();
  const task = String(formData.get('task') ?? '').trim();
  const kind = formData.get('epic') ? 'EPIC' : 'TASK';

  if (!title || !task) return { error: 'Titulo y tarea son obligatorios.' };

  let ticket: Ticket;
  try {
    const res = await post('/tickets', { title, task, kind });
    if (!res.ok) return { error: `La API respondio ${res.status}: ${await res.text()}` };
    ticket = (await res.json()) as Ticket;
  } catch (err) {
    return { error: mensaje(err) };
  }

  // redirect() lanza: tiene que quedar FUERA del try o el catch se lo come y
  // la navegacion nunca ocurre.
  revalidatePath('/');
  redirect(`/tickets/${ticket.id}`);
}

export async function runTicket(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const no = await denied('ticket:run');
  if (no) return { error: no };
  const id = String(formData.get('id') ?? '');

  try {
    const res = await post(`/tickets/${id}/run`);

    // 503 significa "la cola no responde, volve a intentar", no "no sirve".
    // Merece un mensaje distinto porque la accion del usuario es distinta.
    if (res.status === 503) {
      return { error: 'La cola no responde. Levanta Redis (npm run db:up) y reintenta.' };
    }
    if (!res.ok) return { error: `La API respondio ${res.status}: ${await res.text()}` };
  } catch (err) {
    return { error: mensaje(err) };
  }

  revalidatePath(`/tickets/${id}`);
  revalidatePath('/');
  return {};
}

/** Una persona aprueba el plan del Tech Lead: se crean y arrancan los hijos (ADR 0028). */
export async function approvePlan(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return planDecision(String(formData.get('id') ?? ''), 'approve');
}

/**
 * Una persona corrige el plan antes de aprobarlo (backlog #5). Los campos
 * vienen como sub-<i>-key/title/task/dependsOn/remove; la API valida el plan
 * igual que el del Tech Lead.
 */
export async function editPlan(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const no = await denied('plan:decide');
  if (no) return { error: no };
  const id = String(formData.get('id') ?? '');
  const count = Number(formData.get('count') ?? 0);
  const subtickets = [];
  for (let i = 0; i < count; i++) {
    if (formData.get(`sub-${i}-remove`)) continue;
    const dependsOn = String(formData.get(`sub-${i}-dependsOn`) ?? '').trim();
    subtickets.push({
      key: String(formData.get(`sub-${i}-key`) ?? ''),
      title: String(formData.get(`sub-${i}-title`) ?? '').trim(),
      task: String(formData.get(`sub-${i}-task`) ?? '').trim(),
      ...(dependsOn ? { dependsOn } : {}),
    });
  }
  try {
    const res = await post(`/tickets/${id}/plan`, { summary: String(formData.get('summary') ?? ''), subtickets });
    if (!res.ok) return { error: `El plan no es válido: ${await res.text()}` };
  } catch (err) {
    return { error: mensaje(err) };
  }
  revalidatePath(`/tickets/${id}`);
  return {};
}

/** Una persona rechaza el plan: el Tech Lead vuelve a planificar con el motivo. */
export async function rejectPlan(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const feedback = String(formData.get('feedback') ?? '').trim();
  if (!feedback) return { error: 'Decí por qué lo rechazás: es lo que va a leer el Tech Lead.' };
  return planDecision(String(formData.get('id') ?? ''), 'reject', feedback);
}

async function planDecision(id: string, decision: 'approve' | 'reject', feedback?: string): Promise<ActionState> {
  const no = await denied('plan:decide');
  if (no) return { error: no };
  try {
    const res = await post(`/tickets/${id}/plan/${decision}`, feedback ? { feedback } : undefined);
    if (!res.ok) return { error: `La API respondio ${res.status}: ${await res.text()}` };
  } catch (err) {
    return { error: mensaje(err) };
  }
  revalidatePath(`/tickets/${id}`);
  revalidatePath('/');
  return {};
}

function mensaje(err: unknown): string {
  if (err instanceof ApiUnreachableError) {
    return `No se puede alcanzar la API en ${API_URL}. Levantala con "npm run api".`;
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * Entrar con email y contraseña (ADR 0033). La API valida y devuelve un token
 * opaco; acá se guarda en una cookie httpOnly. La traba por intentos fallidos
 * la aplica la API, por usuario.
 */
export async function login(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  if (!email || !password) return { error: 'Email y contraseña son obligatorios.' };
  let session: { token: string; expiresAt: string };
  try {
    const res = await post('/auth/login', { email, password });
    if (res.status === 401) return { error: errorText(await res.text(), 'Email o contraseña incorrectos.') };
    if (!res.ok) return { error: `La API respondio ${res.status}` };
    session = (await res.json()) as { token: string; expiresAt: string };
  } catch (err) {
    return { error: mensaje(err) };
  }
  const jar = await cookies();
  jar.set(SESSION_COOKIE, session.token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    expires: new Date(session.expiresAt),
  });
  redirect('/');
}

export async function logout(): Promise<void> {
  try {
    await post('/auth/logout');
  } catch {
    /* si la API no responde, igual se borra la cookie */
  }
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
  redirect('/');
}

export interface InviteState extends ActionState {
  /** El link se muestra una sola vez: la API guarda solo su hash. */
  link?: string;
}

/** Un Tech Lead invita (ADR 0033). Sin mail: el link se copia y se pasa a mano. */
export async function inviteUser(_prev: InviteState, formData: FormData): Promise<InviteState> {
  const no = await denied('users:manage');
  if (no) return { error: no };
  const email = String(formData.get('email') ?? '').trim();
  const role = String(formData.get('role') ?? 'DEV');
  try {
    const res = await post('/auth/invitations', { email, role });
    if (!res.ok) return { error: errorText(await res.text(), `La API respondio ${res.status}`) };
    const { token } = (await res.json()) as { token: string };
    const base = (process.env.DASHBOARD_URL ?? 'http://localhost:4000').replace(/\/+$/, '');
    revalidatePath('/users');
    return { link: `${base}/invite/${token}` };
  } catch (err) {
    return { error: mensaje(err) };
  }
}

/** La persona invitada elige nombre y contraseña, y después entra. */
export async function acceptInvitation(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const token = String(formData.get('token') ?? '');
  const name = String(formData.get('name') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  if (password !== String(formData.get('confirm') ?? '')) return { error: 'Las contraseñas no coinciden.' };
  try {
    const res = await post('/auth/invitations/accept', { token, name, password });
    if (!res.ok) return { error: errorText(await res.text(), `La API respondio ${res.status}`) };
  } catch (err) {
    return { error: mensaje(err) };
  }
  redirect('/login?invitado=1');
}

export async function changeRole(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const no = await denied('users:manage');
  if (no) return { error: no };
  const id = String(formData.get('id') ?? '');
  const role = String(formData.get('role') ?? '');
  try {
    const res = await post(`/users/${id}/role`, { role });
    if (!res.ok) return { error: errorText(await res.text(), `La API respondio ${res.status}`) };
  } catch (err) {
    return { error: mensaje(err) };
  }
  revalidatePath('/users');
  return {};
}

/** El "message" de un error de Nest, o el texto por default. */
function errorText(body: string, fallback: string): string {
  try {
    const m = (JSON.parse(body) as { message?: unknown }).message;
    return typeof m === 'string' ? m : fallback;
  } catch {
    return fallback;
  }
}
