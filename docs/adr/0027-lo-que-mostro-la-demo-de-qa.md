# ADR 0027 — Lo que mostró la primera demo con QA y Reviewer juntos

**Estado:** Aceptada · 2026-12-01 · Modifica el [ADR 0022](0022-roles-como-configuracion.md) y el [ADR 0026](0026-qa-escribe-antes-y-a-ciegas.md)

## Contexto

El 2026-12-01 corrió el primer ticket real con QA y Reviewer prendidos
(números romanos, ticket `bb1e0e02`, PR #15 del playground). Se verificó el
camino "fallan los tests de QA, el Developer vuelve a correr", y aparecieron
tres problemas:

1. **El Reviewer figuraba como "aprobado" cuando había pedido cambios.**
   Mandó `request_changes` con el resumen *"El código no cumple
   completamente la tarea. Falta implementar toRoman y fromRoman…"*, pero sin
   `comments`. La regla del ADR 0022 ("pedir cambios sin decir cuáles cuenta
   como aprobado") lo convirtió en `approve`. La consola y el PR decían
   "aprobado" junto a un texto que decía lo contrario.
2. **QA volvió a escribir sus tests en el reintento de CI.** Fue otra llamada
   al LLM, y además otros tests: el segundo intento se midió contra una vara
   distinta que el primero.
3. La consola decía "Corrida 1 terminada" al final de **cada rol**, cuando la
   corrida seguía.

## Decisión

1. **Un resumen alcanza para pedir cambios.** `request_changes` con resumen
   y sin comentarios sigue siendo `request_changes`, y el resumen le llega al
   Developer. Solo cuenta como aprobado un pedido de cambios **sin nada**: ni
   comentarios ni resumen.
2. **Los tests de QA se escriben una vez por ticket.** El evento `qa_tests`
   guarda su contenido. En el próximo intento del ticket (reintento de CI o
   reintento manual), el caso de uso busca los tests de la corrida anterior
   más reciente y los reusa: QA no corre. El evento lleva `reused: true`.
   Si no se pueden leer, QA corre como siempre.
3. **El `done` de cada rol lleva el rol.** La consola dice "QA terminó de
   escribir sus tests", "el Reviewer terminó la revisión" o "el Developer da
   su parte por hecha". Las trazas viejas, sin rol, se narran como antes.

## Consecuencias

- ✅ La traza y el PR dejan de contradecir lo que dijo el Reviewer.
- ✅ Un reintento cuesta solo al Developer, y todos los intentos se miden
  contra los mismos tests de aceptación.
- ⚠️ **Un test de QA equivocado se reusa en cada intento.** Igual que antes,
  no va al PR y CI decide: el costo sigue acotado por el tope de rondas de
  QA dentro de cada corrida.
- ⚠️ El contenido de los tests queda en la traza, que se lee por la API
  pública. No es secreto para las personas. Para el Developer sí lo es,
  porque corre sin red.
- ⚠️ Un resumen vago ("meh") ahora cuesta una ronda del Developer, cuando
  antes se aprobaba. Es mejor eso que perder un pedido de cambios real.

**Descartadas:**

- *Convertir el resumen en un comentario.* Duplicaría el texto en el PR y en
  la consola. `reviewFeedback` ya le pasa el resumen al Developer.
- *Guardar los tests de QA en una tabla o en el artefacto.* Pide una
  migración para algo que la traza ya registra.
- *Que QA reescriba los tests solo cuando falló el intento anterior.* Es la
  misma tarea y los mismos requisitos. Cambiar la vara entre intentos no
  ayuda a converger.
