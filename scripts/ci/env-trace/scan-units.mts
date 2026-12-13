import path from 'node:path';

import {
  isAwaitExpression, isBindingElement, isCallExpression, isClassDeclaration, isClassExpression, isElementAccessExpression, isEmptyBindingElement,
  isExpressionWithTypeArguments, isFunctionLike, isHeritageClause, isIdentifier, isImportDeclaration, isInterfaceDeclaration,
  isNamedImports, isNamespaceImport, isNoSubstitutionTemplateLiteral, isObjectBindingPattern, isParenthesizedExpression,
  isPropertyAccessExpression, isPropertyAssignment, isShorthandPropertyAssignment, isSourceFile, isStringLiteral, isTypeAliasDeclaration,
  isTypeNode, isVariableDeclaration, SyntaxKind,
  type BindingName, type CallExpression, type Expression, type Identifier, type NoSubstitutionTemplateLiteral, type Node,
  type Statement, type StringLiteral,
} from 'typescript-api/ast';
import { SymbolFlags, type Symbol as TsSymbol } from 'typescript-api/sync';

import type { OpenProgram } from '@/scripts/ci/env-trace/start-compiler.mts';
import { isProcessEnv, LOAD, splitUnits, unitKey, unitNameOf, type ModuleUnits, type UnitKey } from '@/scripts/ci/env-trace/split-units.mts';

export interface EnvRead {
  name: string;
  line: number;
}

export interface UnitScan {
  reads: EnvRead[];
  dynamic: string[];
  targets: UnitKey[];
}

export interface UnitScanner {
  analyze: (file: string) => ModuleUnits | null;
  scansOf: (info: ModuleUnits) => Map<string, UnitScan>;
  sideEffectLoads: (info: ModuleUnits) => string[];
  exportsOf: (file: string) => UnitKey[];
}

const UPPER_SNAKE = /^[A-Z][A-Z0-9_]*$/;

const isStringLiteralLike = (node: Node): node is StringLiteral | NoSubstitutionTemplateLiteral => isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node);
const isImportCall = (node: Node): node is CallExpression => isCallExpression(node) && node.expression.kind === SyntaxKind.ImportKeyword;
const lineOf = (node: Node): number => {
  const source = node.getSourceFile();
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
};

function isClassExtends(node: Node): boolean {
  return isExpressionWithTypeArguments(node) && isHeritageClause(node.parent) && node.parent.token === SyntaxKind.ExtendsKeyword
    && (isClassDeclaration(node.parent.parent) || isClassExpression(node.parent.parent));
}

function isValueReference(node: Identifier): boolean {
  const parent = node.parent;
  if (isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (isPropertyAssignment(parent) && parent.name === node) return false;
  return !(isBindingElement(parent) && parent.propertyName === node);
}

function topLevelStatement(node: Node): Statement | null {
  let current: Node = node;
  while (current.parent && !isSourceFile(current.parent)) current = current.parent;
  const source = current.parent;
  return source && isSourceFile(source) ? (source.statements.find((statement) => statement === current) ?? null) : null;
}

function bindsName(name: BindingName, text: string): boolean {
  if (isIdentifier(name)) return name.text === text;
  return name.elements.some((element) => !isEmptyBindingElement(element) && isBindingElement(element) && element.name !== undefined && bindsName(element.name, text));
}

function isParameter(identifier: Identifier): boolean {
  for (let node: Node | undefined = identifier.parent; node && !isSourceFile(node); node = node.parent) {
    if (isFunctionLike(node) && node.parameters.some((parameter) => parameter.kind === SyntaxKind.Parameter && bindsName(parameter.name, identifier.text))) return true;
  }
  return false;
}

// A Worker reads its bindings from the `env` its handlers receive: `fetch(request, env)`, `{ env }: { env: WorkerEnv }`,
// `this.env` in a Durable Object or Container, `c.env` in a Hono route. Its `Env` type is generated into the gitignored
// .cloudflare/types, so the name `env` identifies it, not its resolved type.
function isWorkerEnv(expression: Expression): boolean {
  if (isPropertyAccessExpression(expression)) {
    const owner = expression.expression;
    return expression.name.text === 'env' && (owner.kind === SyntaxKind.ThisKeyword || (isIdentifier(owner) && owner.text !== 'process'));
  }
  return isIdentifier(expression) && expression.text === 'env' && isParameter(expression);
}

function importedNames(info: ModuleUnits): Set<string> {
  const names = new Set(info.units.keys());
  for (const statement of info.source.statements) {
    if (!isImportDeclaration(statement) || statement.importClause?.phaseModifier === SyntaxKind.TypeKeyword) continue;
    const clause = statement.importClause;
    if (clause?.name) names.add(clause.name.text);
    if (clause?.namedBindings && isNamespaceImport(clause.namedBindings)) names.add(clause.namedBindings.name.text);
    if (clause?.namedBindings && isNamedImports(clause.namedBindings)) clause.namedBindings.elements.forEach((element) => names.add(element.name.text));
  }
  return names;
}

export function createUnitScanner({ root, compiled, schemaNames }: { root: string; compiled: OpenProgram; schemaNames: Set<string> }): UnitScanner {
  const { program, project, checker } = compiled;
  const modules = new Map<string, ModuleUnits | null>();
  const scans = new Map<string, Map<string, UnitScan>>();
  const loads = new Map<string, string[]>();
  const resolvedSymbols = new Map<number, UnitKey[]>();
  const moduleSymbols = new Set<number>();
  const isProjectFile = (file: string): boolean => file.startsWith(root) && !file.includes('/node_modules/') && !file.endsWith('.d.ts');

  const analyze = (file: string): ModuleUnits | null => {
    if (modules.has(file)) return modules.get(file) ?? null;
    const source = isProjectFile(file) ? program.getSourceFile(file) : undefined;
    const info = source ? splitUnits({ file, source }) : null;
    modules.set(file, info);
    return info;
  };

  const unitsOfModule = (target: TsSymbol): UnitKey[] => {
    const keys = checker.getExportsOfModule(target).flatMap(unitsOfSymbol);
    for (const handle of target.declarations) {
      const declaration = handle.resolve(project);
      if (declaration && isSourceFile(declaration) && isProjectFile(declaration.fileName)) keys.push(unitKey(declaration.fileName, LOAD));
    }
    return keys;
  };

  const unitsOfValue = (target: TsSymbol): UnitKey[] => target.declarations.flatMap((handle): UnitKey[] => {
    const declaration = handle.resolve(project);
    if (!declaration) return [];
    const file = declaration.getSourceFile().fileName;
    const statement = isProjectFile(file) ? topLevelStatement(declaration) : null;
    const unit = statement && unitNameOf(statement, target.name);
    return unit ? [unitKey(file, unit)] : [];
  });

  // The units a value symbol stands for: the top-level declaration(s) holding it, or every export of a module.
  function unitsOfSymbol(symbol: TsSymbol | undefined): UnitKey[] {
    if (!symbol) return [];
    const cached = resolvedSymbols.get(symbol.id);
    if (cached) return cached;
    resolvedSymbols.set(symbol.id, []);
    const target = symbol.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    if (target.flags & SymbolFlags.ValueModule) moduleSymbols.add(symbol.id);
    const keys = target.flags & SymbolFlags.ValueModule ? unitsOfModule(target) : target.flags & SymbolFlags.Value ? unitsOfValue(target) : [];
    resolvedSymbols.set(symbol.id, keys);
    return keys;
  }

  // `ns.one()` reaches `one` through its own name: the namespace itself only loads the module.
  function referencedUnits({ symbol, qualifier }: { symbol: TsSymbol | undefined; qualifier?: boolean }): UnitKey[] {
    const keys = unitsOfSymbol(symbol);
    return qualifier && symbol && moduleSymbols.has(symbol.id) ? keys.filter((key) => key.endsWith(`#${LOAD}`)) : keys;
  }

  // `await import(x)`: only the destructured or accessed names when the code says which; the whole module otherwise.
  function dynamicImportTargets(call: CallExpression): UnitKey[] {
    const [argument] = call.arguments;
    const moduleSymbol = argument && isStringLiteralLike(argument) ? checker.getSymbolAtLocation(argument) : undefined;
    if (!moduleSymbol) return [];
    let parent = call.parent;
    while (isAwaitExpression(parent) || isParenthesizedExpression(parent)) parent = parent.parent;
    const exports = checker.getExportsOfModule(moduleSymbol);
    const loadKeys = unitsOfSymbol(moduleSymbol).filter((key) => key.endsWith(`#${LOAD}`));
    const pick = (names: string[]): UnitKey[] => [...loadKeys, ...exports.filter((exported) => names.includes(exported.name)).flatMap(unitsOfSymbol)];
    if (isVariableDeclaration(parent) && isObjectBindingPattern(parent.name) && parent.name.elements.every((element) => !element.dotDotDotToken)) {
      return pick(parent.name.elements.flatMap((element) => (element.propertyName ?? element.name)?.getText() ?? []));
    }
    if (isPropertyAccessExpression(parent) && parent.name.text !== 'then') return pick([parent.name.text]);
    return unitsOfSymbol(moduleSymbol);
  }

  const isEnvObject = (info: ModuleUnits, expression: Expression): boolean => {
    return (isIdentifier(expression) && info.envObjects.has(expression.text)) || isProcessEnv(expression);
  };

  function scanFile(info: ModuleUnits): Map<string, UnitScan> {
    const fileScans = new Map<string, UnitScan>();
    const identifiers: { unit: string; node: Identifier; qualifier?: boolean }[] = [];
    const shorthands: { unit: string; node: Identifier }[] = [];
    const candidates = importedNames(info);
    const where = (node: Node): string => `${path.relative(root, info.file)}:${lineOf(node)}`;

    for (const [unitName, unit] of info.units) {
      const scan: UnitScan = { reads: [], dynamic: [], targets: [] };
      fileScans.set(unitName, scan);
      const read = (name: string, node: Node): void => { scan.reads.push({ name, line: lineOf(node) }); };
      const readsFrom = (expression: Expression): 'env' | 'worker' | null => (isEnvObject(info, expression) ? 'env' : isWorkerEnv(expression) ? 'worker' : null);
      const visit = (node: Node): void => {
        if ((isTypeNode(node) && !isClassExtends(node)) || isInterfaceDeclaration(node) || isTypeAliasDeclaration(node)) return;
        if (isPropertyAccessExpression(node) && isIdentifier(node.name)) {
          const source = readsFrom(node.expression);
          if (source === 'env' || (source === 'worker' && UPPER_SNAKE.test(node.name.text))) {
            read(node.name.text, node);
            return;
          }
        }
        if (isElementAccessExpression(node) && readsFrom(node.expression)) {
          if (isStringLiteralLike(node.argumentExpression)) read(node.argumentExpression.text, node);
          else scan.dynamic.push(`${where(node)} ${node.getText()}`);
          return;
        }
        if (isVariableDeclaration(node) && node.initializer && isObjectBindingPattern(node.name) && readsFrom(node.initializer)) {
          node.name.elements.forEach((element) => {
            const key = element.propertyName ?? element.name;
            if (key) read(key.getText(), element);
          });
        }
        // A varlock reference: a string naming a declared var, e.g. isFlagOn({ envVar: 'NEW_CHECKOUT' }).
        if (isStringLiteralLike(node) && schemaNames.has(node.text) && !isImportDeclaration(node.parent)) read(node.text, node);
        if (isImportCall(node)) {
          scan.targets.push(...dynamicImportTargets(node));
          return;
        }
        if (isIdentifier(node) && candidates.has(node.text) && node.text !== unitName) {
          if (isShorthandPropertyAssignment(node.parent)) shorthands.push({ unit: unitName, node });
          else if (isValueReference(node)) identifiers.push({ unit: unitName, node, qualifier: isPropertyAccessExpression(node.parent) && node.parent.expression === node });
        }
        if (isPropertyAccessExpression(node) && isIdentifier(node.expression) && candidates.has(node.expression.text) && isIdentifier(node.name)) {
          identifiers.push({ unit: unitName, node: node.name });
        }
        node.forEachChild(visit);
      };
      unit.nodes.forEach(visit);
    }

    // `{ readKey }` names the property: the variable it reads comes from getShorthandAssignmentValueSymbol.
    const symbols = identifiers.length ? checker.getSymbolAtLocation(identifiers.map(({ node }) => node)) : [];
    const shorthandSymbols = shorthands.map(({ node }) => checker.getShorthandAssignmentValueSymbol(node.parent));
    const resolved = [
      ...identifiers.map(({ unit, qualifier }, index) => ({ unit, symbol: symbols[index], qualifier })),
      ...shorthands.map(({ unit }, index) => ({ unit, symbol: shorthandSymbols[index], qualifier: false })),
    ];
    for (const { unit, symbol, qualifier } of resolved) {
      for (const key of referencedUnits({ symbol, qualifier })) if (key !== unitKey(info.file, unit)) fileScans.get(unit)?.targets.push(key);
    }
    return fileScans;
  }

  const scansOf = (info: ModuleUnits): Map<string, UnitScan> => {
    const cached = scans.get(info.file);
    if (cached) return cached;
    const fileScans = scanFile(info);
    scans.set(info.file, fileScans);
    return fileScans;
  };

  // `import './adapters'` runs that module's top level, whether or not the file has exports.
  const sideEffectLoads = (info: ModuleUnits): string[] => {
    const cached = loads.get(info.file);
    if (cached) return cached;
    const files = info.sideEffectImports
      .map((specifier) => program.getResolvedModuleFromModuleSpecifier(specifier, info.file)?.resolvedFileName)
      .filter((file): file is string => !!file && isProjectFile(file));
    loads.set(info.file, files);
    return files;
  };

  // The runtime calls what the entry exports, re-exports included (`export { Agent } from './agent'` on a Durable Object).
  const exportsOf = (file: string): UnitKey[] => unitsOfSymbol(checker.getSymbolOfSourceFile(file)).filter((key) => !key.endsWith(`#${LOAD}`));

  return { analyze, scansOf, sideEffectLoads, exportsOf };
}
