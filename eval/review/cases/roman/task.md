Creá src/roman.js y exportá toRoman(n) y fromRoman(texto):
- toRoman acepta enteros de 1 a 3999 y usa la forma sustractiva (4 → "IV", 1994 → "MCMXCIV"); un número fuera de rango o que no sea entero lanza un RangeError;
- fromRoman acepta solo la forma canónica en mayúsculas ("MCMXCIV" → 1994) y lanza un SyntaxError con cualquier otra cosa: formas no canónicas como "IIII", "VV", "IC" o "MCMC", minúsculas, o el texto vacío;
- para todo n de 1 a 3999, fromRoman(toRoman(n)) es n.
Agregá test/roman.test.js. Corré npm test y verificá que pase.
