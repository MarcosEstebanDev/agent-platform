# ADR 0026 — QA escribe los tests antes del código, y el Developer no los ve

**Estado:** Aceptada · 2026-12-01 · Extiende el [ADR 0022](0022-roles-como-configuracion.md) · [Spec 009](../specs/009-qa.md)

## Contexto

El eval de la spec 008 dejó dos aprendizajes:

- Lo que separa un trabajo bueno de uno malo son **los tests de aceptación
  que el agente no vio**. Los tests que escribe el propio Developer casi
  siempre pasan.
- El Reviewer detecta problemas, pero no rescata a un Developer débil, y con
  uno fuerte aprueba siempre y cuesta un 50 % más.

La fase 4 promete un QA. Había que decidir **cuándo** escribe sus tests,
**qué** ve el Developer de ellos y **adónde** van.

## Decisión

1. **QA es un rol más** (ADR 0022) y escribe **antes** que el Developer.
   Todavía no hay implementación que mirar, así que sus tests salen de la
   tarea y no del código. Tiene `read_file`, `write_file` y `submit_qa`, sin
   `bash`.
2. **Solo escribe en `/workspace/.qa-acceptance/`.** `AgentRole.writableRoot`
   lo aplica el runner después de normalizar la ruta, así que un `..` no
   sirve para salir. Sin `bash`, esto sí es una frontera, no una barandilla.
3. **El orquestador se lleva los tests.** Los lee, los guarda en memoria y
   borra el directorio antes del Developer. Los vuelve a poner solo para
   correrlos y los borra al terminar. El Developer no los encuentra ni con
   `bash`, y el export no los ve.
4. **Al Developer le llega qué falló y por qué**, a partir de la salida TAP
   de `node --test`: el nombre del test y el error. Nunca el código del test.
   Si lo viera, lo copiaría en vez de cumplir la tarea.
5. **Los tests de QA no van en el PR.** Quedan en la traza y en el cuerpo del
   PR, que dice cuántos pasaron.
6. Hay un tope de corridas (`QA_MAX_ROUNDS`). Al llegar, el PR se abre igual y
   **CI decide** (ADR 0007). Sale apagado (`QA_ENABLED`) hasta que el eval
   muestre que vale lo que cuesta.

## Consecuencias

- ✅ Lo que el eval hace a mano pasa a ser parte de la plataforma.
- ✅ Un test de QA equivocado cuesta como máximo `QA_MAX_ROUNDS - 1` rondas
  del Developer, nunca un PR trabado ni un bucle de CI, porque no va al repo.
- ⚠️ **Un test equivocado no se detecta.** Si QA inventa un requisito, el
  Developer recibe una falla que no puede cumplir sin romper la tarea. El
  prompt le pide a QA probar solo lo que la tarea fija, y el tope de rondas
  limita el costo, pero no hay un chequeo.
- ⚠️ Suma una corrida de QA a cada ticket y, si fallan tests, rondas del
  Developer. Con el free tier de Groq, eso son más 429.
- ⚠️ Solo sirve para repos de Node (`node:test`), que hoy son los únicos que
  soporta el sandbox.

**Descartadas:**

- *Correr los tests de QA contra el repo sin cambios y descartar los que
  pasan.* Era la propuesta original para detectar tests equivocados, pero no
  detecta ninguno. Un test equivocado de una función nueva **también falla**
  sin cambios, porque la función no existe. Los que pasan sin cambios prueban
  comportamiento viejo: no molestan y no cuestan una ronda. El chequeo agrega
  una corrida y no filtra nada útil.
- *QA después del Developer, leyendo su código.* Es el problema del Reviewer:
  el test copia la implementación, incluidos sus errores.
- *Darle al Developer los tests.* Los copia o los ajusta para que pasen, y se
  pierde que sean una verificación independiente.
- *Los tests de QA dentro del PR.* CI los aplicaría siempre, pero un test
  equivocado haría fallar CI en cada reintento. El ticket quedaría en un
  bucle por culpa del verificador y no del código.
- *QA con `bash` o `run_tests`.* No hay implementación contra la cual correr
  los tests, y con `bash` podría escribir fuera de su directorio.
