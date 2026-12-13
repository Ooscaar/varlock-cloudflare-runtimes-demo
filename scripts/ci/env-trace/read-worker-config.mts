import {
  isArrayLiteralExpression, isBinaryExpression, isBlock, isCallExpression, isCaseClause, isConditionalExpression, isDefaultClause, isIdentifier, isIfStatement,
  isObjectLiteralExpression, isParenthesizedExpression, isPropertyAccessExpression, isPropertyAssignment, isPropertyDeclaration,
  isReturnStatement, isSourceFile, isSpreadAssignment, isStringLiteral, isSwitchStatement, isThrowStatement, isVariableStatement,
  type Expression, type Node, type ObjectLiteralExpression, type SourceFile, type Statement,
} from 'typescript-api/ast';

import type { Declared } from '@/scripts/ci/env-trace/discover-runtimes.mts';

const DEPLOYED_MODE = 'production';
const VAR_BINDING_KINDS = new Set(['text', 'secret', 'json']);
const MODE_TEST = /^mode\s*(===|!==|==|!=)\s*['"]([\w-]+)['"]$/;

const propertyName = (node: Node): string => node.getText().replace(/['"]/g, '');
const sameNode = (a: Node | undefined, b: Node): boolean => a !== undefined && a.pos === b.pos && a.end === b.end;

// Whether `mode === 'x'` (or !==) holds in production; null when the condition does not test mode.
function holdsInProduction(condition: Expression): boolean | null {
  const match = MODE_TEST.exec(condition.getText().trim());
  if (!match) return null;
  return match[1].startsWith('=') === (match[2] === DEPLOYED_MODE);
}

function exits(statement: Statement): boolean {
  if (isReturnStatement(statement) || isThrowStatement(statement)) return true;
  const last = isBlock(statement) ? statement.statements.at(-1) : undefined;
  return last !== undefined && exits(last);
}

function isSkippedSwitchClause(clause: Node): boolean {
  if (!isCaseClause(clause) && !isDefaultClause(clause)) return false;
  const switchStatement = clause.parent.parent;
  if (!isSwitchStatement(switchStatement) || switchStatement.expression.getText() !== 'mode') return false;
  const isProductionCase = (node: Node): boolean => isCaseClause(node) && isStringLiteral(node.expression) && node.expression.text === DEPLOYED_MODE;
  return isCaseClause(clause) ? !isProductionCase(clause) : switchStatement.caseBlock.clauses.some(isProductionCase);
}

function isSkippedBranch(child: Node, parent: Node): boolean {
  if (!isIfStatement(parent) && !isConditionalExpression(parent)) return isSkippedSwitchClause(parent);
  const holds = holdsInProduction(isIfStatement(parent) ? parent.expression : parent.condition);
  if (holds === null) return false;
  const [whenTrue, whenFalse] = isIfStatement(parent) ? [parent.thenStatement, parent.elseStatement] : [parent.whenTrue, parent.whenFalse];
  return holds ? sameNode(whenFalse, child) : sameNode(whenTrue, child);
}

// Code after `if (mode === 'production') return …` runs only in the other modes.
function followsProductionExit(child: Node, parent: Node): boolean {
  if (!isBlock(parent) && !isSourceFile(parent)) return false;
  return parent.statements.some((statement) => statement.end <= child.pos && isIfStatement(statement)
    && holdsInProduction(statement.expression) === true && exits(statement.thenStatement));
}

function runsInProduction(node: Node): boolean {
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (isSkippedBranch(child, parent) || followsProductionExit(child, parent)) return false;
  }
  return true;
}

function topLevelInitializer({ source, name }: { source: SourceFile; name: string }): Expression | undefined {
  for (const statement of source.statements) {
    if (!isVariableStatement(statement)) continue;
    const declaration = statement.declarationList.declarations.find((item) => isIdentifier(item.name) && item.name.text === name);
    if (declaration) return declaration.initializer;
  }
  return undefined;
}

function unreadable({ source, node }: { source: SourceFile; node: Node }): Error {
  const text = source.getText();
  const line = text.slice(0, node.pos + text.slice(node.pos).search(/\S/)).split('\n').length;
  return new Error(`${source.fileName}:${line}: env-trace cannot read \`${node.getText().trim()}\`. `
    + 'Write production bindings as `NAME: bindings.x(...)` in an object literal, a top-level const, or a ternary or `&&` of those.');
}

// The object literals an env value or spread stands for: inline, through parentheses, `cond && {…}`, `a ?? b`, a ternary
// (only its production side when it tests mode), or a top-level const of this file.
function objectLiteralsOf({ source, expression }: { source: SourceFile; expression: Expression }): ObjectLiteralExpression[] {
  if (isObjectLiteralExpression(expression)) return [expression];
  if (isParenthesizedExpression(expression)) return objectLiteralsOf({ source, expression: expression.expression });
  if (isConditionalExpression(expression)) {
    const holds = holdsInProduction(expression.condition);
    return [
      ...(holds === false ? [] : objectLiteralsOf({ source, expression: expression.whenTrue })),
      ...(holds === true ? [] : objectLiteralsOf({ source, expression: expression.whenFalse })),
    ];
  }
  if (isBinaryExpression(expression) && ['&&', '||', '??'].includes(expression.operatorToken.getText())) {
    const sides = expression.operatorToken.getText() === '&&' ? [expression.right] : [expression.left, expression.right];
    return sides.flatMap((side) => objectLiteralsOf({ source, expression: side }));
  }
  const initializer = isIdentifier(expression) ? topLevelInitializer({ source, name: expression.text }) : undefined;
  return initializer ? objectLiteralsOf({ source, expression: initializer }) : [];
}

function bindingKind(value: Expression): string | null {
  if (!isCallExpression(value) || !isPropertyAccessExpression(value.expression)) return null;
  return value.expression.expression.getText() === 'bindings' ? value.expression.name.text : null;
}

function addBindings({ source, value, declared }: { source: SourceFile; value: Expression; declared: Declared }): void {
  const blocks = objectLiteralsOf({ source, expression: value });
  if (!blocks.length) throw unreadable({ source, node: value });
  for (const property of blocks.flatMap((block) => block.properties)) {
    if (isSpreadAssignment(property)) {
      addBindings({ source, value: property.expression, declared });
      continue;
    }
    const kind = isPropertyAssignment(property) ? bindingKind(property.initializer) : null;
    if (!isPropertyAssignment(property) || kind === null) throw unreadable({ source, node: property });
    (VAR_BINDING_KINDS.has(kind) ? declared.vars : declared.resources).add(propertyName(property.name));
  }
}

// cf/config builds one config per --mode and only the production one is deployed, so only code that runs for it counts.
export function readWorkerConfig(source: SourceFile): { entrypoint: string | null; declared: Declared } {
  const declared: Declared = { vars: new Set(), resources: new Set() };
  let entrypoint: string | null = null;
  const visit = (node: Node): void => {
    if (isPropertyAssignment(node) && runsInProduction(node)) {
      const name = propertyName(node.name);
      if (name === 'entrypoint' && isStringLiteral(node.initializer)) entrypoint = node.initializer.text;
      if (name === 'env') addBindings({ source, value: node.initializer, declared });
    }
    node.forEachChild(visit);
  };
  visit(source);
  return { entrypoint, declared };
}

function topLevelStringArray({ source, name }: { source: SourceFile; name: string }): string[] {
  const strings: string[] = [];
  topLevelInitializer({ source, name })?.forEachChild(function collect(child: Node): void {
    if (isStringLiteral(child)) strings.push(child.text);
    else child.forEachChild(collect);
  });
  return strings;
}

// The container process sees only what the Worker class puts in `envVars`: names it copies from its own bindings
// (an object literal's keys, or a top-level list of names), and names it sets itself (`['CONTAINER_INSTANCE', id]`).
export function readContainerEnv(workerEntry: SourceFile): { forwarded: Set<string>; setByWorker: Set<string> } {
  const forwarded = new Set<string>();
  const setByWorker = new Set<string>();
  const visit = (node: Node): void => {
    if (isPropertyDeclaration(node) && propertyName(node.name) === 'envVars' && node.initializer) {
      node.initializer.forEachChild(function collect(child: Node): void {
        if (isPropertyAssignment(child)) forwarded.add(propertyName(child.name));
        if (isIdentifier(child)) topLevelStringArray({ source: workerEntry, name: child.text }).forEach((name) => forwarded.add(name));
        if (isArrayLiteralExpression(child) && child.elements[0] && isStringLiteral(child.elements[0]) && /^[A-Z][A-Z0-9_]*$/.test(child.elements[0].text)) {
          setByWorker.add(child.elements[0].text);
        }
        child.forEachChild(collect);
      });
      return;
    }
    node.forEachChild(visit);
  };
  visit(workerEntry);
  return { forwarded, setByWorker };
}
