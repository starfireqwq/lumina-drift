import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

/** Hooks called behind a condition or after an early return: React throws #300/#310 when the count changes */
function findUnsafeHooks(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const line = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const isFunction = (node: ts.Node): node is ts.FunctionLikeDeclaration =>
    ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isMethodDeclaration(node);
  const hookName = (call: ts.CallExpression): string | null => {
    const target = call.expression;
    const name = ts.isIdentifier(target) ? target.text
      : ts.isPropertyAccessExpression(target) && target.expression.getText() === 'React' ? target.name.text : '';
    return /^use[A-Z]/.test(name) ? name : null;
  };
  const scan = (fn: ts.FunctionLikeDeclaration) => {
    if (!fn.body || !ts.isBlock(fn.body)) return;
    let earlyReturn = 0;
    const visit = (node: ts.Node, conditional: boolean) => {
      if (isFunction(node)) return;
      if (ts.isReturnStatement(node) && conditional && !earlyReturn) earlyReturn = line(node);
      if (ts.isCallExpression(node)) {
        const hook = hookName(node);
        if (hook && (conditional || earlyReturn)) {
          found.push(`${path.relative(SRC, file)}:${line(node)} ${hook} ${conditional ? 'is conditional' : `follows the return on line ${earlyReturn}`}`);
        }
      }
      ts.forEachChild(node, (child) => visit(child, conditional
        || (ts.isIfStatement(node) && child !== node.expression)
        || (ts.isConditionalExpression(node) && child !== node.condition)
        || (ts.isBinaryExpression(node) && child === node.right && ['&&', '||', '??'].includes(node.operatorToken.getText()))
        || ts.isIterationStatement(node, false) || ts.isSwitchStatement(node) || ts.isTryStatement(node)));
    };
    visit(fn.body, false);
  };
  const all = (node: ts.Node) => { if (isFunction(node)) scan(node); ts.forEachChild(node, all); };
  all(source);
  return found;
}

test('the scanner notices a hook after an early return', () => {
  assert.equal(findUnsafeHooks('a.tsx', 'const A = (p) => { useState(0); if (!p.x) return null; useMemo(() => 1, []); return null; };').length, 1);
  assert.equal(findUnsafeHooks('a.tsx', 'const A = (p) => { useState(0); useMemo(() => 1, []); if (!p.x) return null; return null; };').length, 0);
});

test('no component or custom hook changes its hook count between renders', () => {
  const files = (fs.readdirSync(SRC, { recursive: true }) as string[]).filter((name) => /\.tsx?$/.test(name));
  assert.ok(files.length > 100);
  assert.deepEqual(files.flatMap((name) => findUnsafeHooks(path.join(SRC, name), fs.readFileSync(path.join(SRC, name), 'utf8'))), []);
});
