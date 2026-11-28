Creá src/slugify.js y exportá slugify(texto) que convierte un título en un slug para URLs:
- todo en minúsculas,
- sin acentos ni diéresis ("Canción Ñandú" → "cancion-nandu"; la ñ pasa a n),
- cualquier secuencia de caracteres que no sean letras o números se convierte en un solo guion,
- sin guiones al principio ni al final.
Agregá test/slugify.test.js. Corré npm test y verificá que pase.
