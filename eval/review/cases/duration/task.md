Creá src/duration.js y exportá parseDuration(texto), que convierte una duración a segundos.
Formatos válidos: "45s", "2m", "1h", y combinaciones en orden horas-minutos-segundos como "1h30m" o "2m5s".
Un string vacío o con cualquier otro formato (por ejemplo "abc", "5x", "1.5h") tiene que lanzar un Error.
Agregá test/duration.test.js. Corré npm test y verificá que pase.
