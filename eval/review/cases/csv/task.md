Creá src/csv.js y exportá parseCsv(texto), que devuelve un array de filas (cada fila es un array de strings):
- el separador es la coma, y las filas se separan con \n o con \r\n;
- un campo entre comillas dobles puede contener comas, saltos de línea y comillas escapadas como "" (el campo "a ""b"" c" vale: a "b" c);
- los campos vacíos se conservan ("a,,b" → ["a", "", "b"]);
- un salto de línea al final del texto no agrega una fila vacía;
- el texto vacío devuelve [];
- una comilla que se abre y no se cierra lanza un SyntaxError.
Agregá test/csv.test.js. Corré npm test y verificá que pase.
