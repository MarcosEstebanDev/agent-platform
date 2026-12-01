'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { API_URL, ApiUnreachableError, type Ticket } from '@/lib/api';
import { OWNER_COOKIE, passwordMatches, sessionToken } from '@/lib/owner';
import { viewerIsOwner } from '@/lib/session';

/**
 * Server Actions: las escrituras salen del servidor de Next, no del navegador.
 *
 * Consecuencia practica: la API nunca queda expuesta al cliente. La API key
 * vive aca, del lado del servidor, y nunca llega al bundle. Y cada accion
 * vuelve a preguntar si el que la dispara es el dueño: esconder el boton no
 * alcanza, una server action se puede invocar a mano.
 */

export interface ActionState {
  error?: string;
}

const DEMO = 'Modo demo: solo lectura. Entrá para crear o correr tickets.';

async function post(path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = body ? { 'Content-Type': 'application/json' } : {};
  if (process.env.API_KEY) headers.Authorization = `Bearer ${process.env.API_KEY}`;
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
  if (!(await viewerIsOwner())) return { error: DEMO };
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
  if (!(await viewerIsOwner())) return { error: DEMO };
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
  if (!(await viewerIsOwner())) return { error: DEMO };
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
  if (!(await viewerIsOwner())) return { error: DEMO };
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
 * Entrar como dueño. La cookie guarda un HMAC de la contraseña, no la
 * contraseña (lib/owner.ts). Un segundo de espera ante un error: no frena a
 * un atacante decidido, pero si a un script que prueba miles por minuto.
 */
export async function login(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const password = process.env.DASHBOARD_PASSWORD || undefined;
  const given = String(formData.get('password') ?? '');
  if (!passwordMatches(given, password)) {
    await new Promise((r) => setTimeout(r, 1000));
    return { error: password ? 'Contraseña incorrecta.' : 'El login no está configurado.' };
  }
  const jar = await cookies();
  jar.set(OWNER_COOKIE, sessionToken(password!), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
  redirect('/');
}

export async function logout(): Promise<void> {
  const jar = await cookies();
  jar.delete(OWNER_COOKIE);
  redirect('/');
}
