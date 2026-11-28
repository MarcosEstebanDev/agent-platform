import test from 'node:test';
import assert from 'node:assert/strict';
import { slugify } from '../src/slugify.js';

test('basico', () => assert.equal(slugify('Hola Mundo'), 'hola-mundo'));
test('acentos y enie', () => assert.equal(slugify('Canción Ñandú'), 'cancion-nandu'));
test('secuencias de simbolos son un guion', () => assert.equal(slugify('a  --  b!!c'), 'a-b-c'));
test('sin guiones en los bordes', () => assert.equal(slugify('  ¡Hola!  '), 'hola'));
