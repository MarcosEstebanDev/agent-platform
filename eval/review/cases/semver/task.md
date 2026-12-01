Creá src/semver.js y exportá compareSemver(a, b), que compara dos versiones SemVer 2.0.0 y devuelve -1, 0 o 1:
- formato MAJOR.MINOR.PATCH, con prerelease opcional ("1.0.0-alpha.1") y metadata de build opcional ("1.0.0+build.5");
- la metadata de build se ignora al comparar ("1.0.0+a" y "1.0.0+b" son iguales);
- una versión con prerelease es menor que la misma versión sin prerelease ("1.0.0-alpha" < "1.0.0");
- los identificadores de prerelease se comparan de a uno: los numéricos como números ("alpha.2" < "alpha.10"), los alfanuméricos en orden ASCII, y un identificador numérico siempre es menor que uno alfanumérico;
- si todos los identificadores coinciden, la que tiene más identificadores es mayor ("1.0.0-alpha" < "1.0.0-alpha.1");
- si alguna de las dos versiones no es válida (por ejemplo "1.2", "v1.0.0", o números con ceros a la izquierda como "01.0.0"), lanza un TypeError.
Agregá test/semver.test.js. Corré npm test y verificá que pase.
