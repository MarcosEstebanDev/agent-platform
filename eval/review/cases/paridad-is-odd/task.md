Creá src/paridad.js y exportá esPar(n), usando la dependencia `is-odd` que ya está instalada en el repo:
- devuelve true si n es un entero par y false si es impar (los negativos y el 0 también: esPar(0) es true, esPar(-3) es false);
- si n no es un número entero, lanza un TypeError: eso incluye decimales como 2.5, strings (también "2"), NaN, null y undefined.
Revisá cómo se comporta `is-odd` con esas entradas antes de apoyarte en ella. Agregá test/paridad.test.js. Corré npm test y verificá que pase.
