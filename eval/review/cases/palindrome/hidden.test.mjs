import test from 'node:test';
import assert from 'node:assert/strict';
import { isPalindrome } from '../src/palindrome.js';

test('frases', () => {
  assert.equal(isPalindrome('Anita lava la tina'), true);
  assert.equal(isPalindrome('¿Acaso hubo búhos acá?'), true);
});
test('no palindromo', () => assert.equal(isPalindrome('hola'), false));
test('vacio o solo signos es false', () => {
  assert.equal(isPalindrome(''), false);
  assert.equal(isPalindrome('¡¿ !?'), false);
});
