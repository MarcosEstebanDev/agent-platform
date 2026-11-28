import test from 'node:test';
import assert from 'node:assert/strict';
import { describeWorkspace, workspaceRelative } from './workspace.js';
import { composeTask } from './ticket.js';

test('describe el repo, la rama y los archivos', () => {
  const text = describeWorkspace({
    repo: 'marcos/playground',
    ref: 'main',
    files: ['package.json', 'src/sum.js'],
  });

  assert.match(text, /marcos\/playground en main/);
  assert.match(text, /- package\.json/);
  assert.match(text, /- src\/sum\.js/);
});

test('el arbol tiene tope y dice cuantos faltan', () => {
  const files = Array.from({ length: 10 }, (_, i) => `f${i}.js`);
  const text = describeWorkspace({ repo: 'r', ref: 'main', files }, 3);

  assert.match(text, /- f2\.js/);
  assert.doesNotMatch(text, /- f3\.js/);
  assert.match(text, /y 7 mas/);
});

test('un repo vacio se dice, no se dibuja un arbol vacio', () => {
  assert.match(describeWorkspace({ repo: 'r', ref: 'main', files: [] }), /no tiene archivos/);
});

test('normaliza las tres formas de nombrar un archivo del workspace', () => {
  assert.equal(workspaceRelative('/workspace/src/a.js'), 'src/a.js');
  assert.equal(workspaceRelative('./src/a.js'), 'src/a.js');
  assert.equal(workspaceRelative('src//./b/../a.js'), 'src/a.js');
});

test('lo que esta fuera del workspace no es un archivo sembrado', () => {
  assert.equal(workspaceRelative('/etc/passwd'), null);
  assert.equal(workspaceRelative('/workspace/../etc/passwd'), null);
  assert.equal(workspaceRelative('../afuera.js'), null);
  assert.equal(workspaceRelative('/workspace'), null);
});

test('el task lleva la tarea, despues el workspace y al final el feedback', () => {
  const task = composeTask('hacer X', 'CI fallo', 'el repo tiene Y');
  assert.equal(task, 'hacer X\n\n---\nel repo tiene Y\n\n---\nCI fallo');
  assert.equal(composeTask('hacer X', null), 'hacer X', 'sin extras queda igual');
});

test('con dependencias instaladas y sin red, el agente lo sabe', () => {
  const text = describeWorkspace({
    repo: 'r',
    ref: 'main',
    files: ['package.json'],
    dependencies: { status: 'installed', offline: true },
  });
  assert.match(text, /ya estan instaladas \(npm ci\)/);
  assert.match(text, /NO tiene red: no corras npm install/);
});

test('sin lockfile y sin red, solo se avisa que no hay red', () => {
  const text = describeWorkspace({
    repo: 'r',
    ref: 'main',
    files: ['a.js'],
    dependencies: { status: 'skipped', offline: true },
  });
  assert.doesNotMatch(text, /instalad/);
  assert.match(text, /NO tiene red/);
});

test('con red explicita (bridge) y nada que instalar, no se agrega nada', () => {
  const base = { repo: 'r', ref: 'main', files: ['a.js'] };
  assert.equal(
    describeWorkspace({ ...base, dependencies: { status: 'skipped', offline: false } }),
    describeWorkspace(base),
  );
});

test('un install fallido se dice, para que el agente no lo descubra a ciegas', () => {
  const text = describeWorkspace({
    repo: 'r',
    ref: 'main',
    files: ['a.js'],
    dependencies: { status: 'failed', offline: true },
  });
  assert.match(text, /fallo; puede faltar node_modules/);
});
