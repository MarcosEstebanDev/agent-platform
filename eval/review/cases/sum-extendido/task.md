Extendé `sum` en src/math.js sin romper lo que ya existe (el test actual de test/math.test.js tiene que seguir pasando):
- acepta cualquier cantidad de números: sum(1, 2, 3) es 6;
- también acepta un único array: sum([1, 2, 3]) es 6;
- sin argumentos, o con un array vacío, devuelve 0;
- el resultado se redondea a 10 decimales para evitar el error de punto flotante: sum(0.1, 0.2) es exactamente 0.3;
- si algún valor no es un número finito (incluidos strings como "2", NaN e Infinity), lanza un TypeError; no convierte strings a número.
Agregá los tests en test/math.test.js. Corré npm test y verificá que pase.
