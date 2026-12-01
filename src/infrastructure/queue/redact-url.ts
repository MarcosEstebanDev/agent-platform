/**
 * Tapa la contraseña de una URL de conexion para poder loguearla.
 *
 * Desde que el worker corre contra el Redis de Railway por el proxy TCP, la
 * URL lleva una contraseña real y el log de arranque la imprimia entera.
 */
export function redactUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (!url.password) return raw;
    url.password = '***';
    return url.toString();
  } catch {
    // No es una URL parseable: mejor no mostrar nada que filtrar un secreto.
    return '<url invalida>';
  }
}
