import {
  isArrowFunction, isAwaitExpression, isBindingElement, isCallExpression, isClassDeclaration, isEmptyBindingElement, isExportAssignment, isExportDeclaration, isFunctionDeclaration,
  isFunctionExpression, isIdentifier, isImportDeclaration, isInterfaceDeclaration, isModuleDeclaration, isNamedImports, isNewExpression, isPropertyAccessExpression,
  isStringLiteral, isTaggedTemplateExpression, isTypeAliasDeclaration, isVariableStatement,
  type BindingName, type Node, type SourceFile, type Statement, type StringLiteral,
} from 'typescript-api/ast';

export const LOAD = '<load>';
export const MODULE = '<module>';

export type UnitKey = `${string}#${string}`;

export interface Unit {
  nodes: Node[];
  eager: boolean;
}

export interface ModuleUnits {
  file: string;
  source: SourceFile;
  units: Map<string, Unit>;
  envObjects: Set<string>;
  sideEffectImports: StringLiteral[];
}

export const unitKey = (file: string, unit: string): UnitKey => `${file}#${unit}`;

export function splitKey(key: UnitKey): { file: string; unit: string } {
  const separator = key.lastIndexOf('#');
  return { file: key.slice(0, separator), unit: key.slice(separator + 1) };
}

const isFunctionValue = (node: Node | undefined): boolean => !!node && (isArrowFunction(node) || isFunctionExpression(node));

export const isProcessEnv = (node: Node): boolean => isPropertyAccessExpression(node) && node.name.text === 'env' && isIdentifier(node.expression) && node.expression.text === 'process';

function runsAtLoad(node: Node): boolean {
  let found = false;
  const visit = (child: Node): void => {
    if (found || isFunctionValue(child) || isFunctionDeclaration(child)) return;
    if (isCallExpression(child) || isNewExpression(child) || isAwaitExpression(child) || isTaggedTemplateExpression(child) || isProcessEnv(child)) {
      found = true;
      return;
    }
    child.forEachChild(visit);
  };
  visit(node);
  return found;
}

function bindingNames(name: BindingName): string[] {
  if (isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) => (isEmptyBindingElement(element) || !isBindingElement(element) || !element.name ? [] : bindingNames(element.name)));
}

export function unitNameOf(statement: Statement, declarationName?: string): string | null {
  if (isFunctionDeclaration(statement) || isClassDeclaration(statement)) return statement.name?.text ?? 'default';
  if (isVariableStatement(statement)) {
    const names = statement.declarationList.declarations.flatMap((declaration) => bindingNames(declaration.name));
    return declarationName && names.includes(declarationName) ? declarationName : (names[0] ?? null);
  }
  if (isExportAssignment(statement)) return 'default';
  if (isImportDeclaration(statement) || isExportDeclaration(statement) || isInterfaceDeclaration(statement) || isTypeAliasDeclaration(statement) || isModuleDeclaration(statement)) return null;
  return MODULE;
}

function addUnit({ units, name, node, eager }: { units: Map<string, Unit>; name: string; node: Node; eager: boolean }): void {
  const unit = units.get(name) ?? { nodes: [], eager: false };
  unit.nodes.push(node);
  unit.eager ||= eager;
  units.set(name, unit);
}

// `import { ENV } from 'varlock/env'` and `import { env } from '<domain>/env'`: objects whose properties are env reads.
function readEnvImport(statement: Statement, envObjects: Set<string>): void {
  if (!isImportDeclaration(statement) || !isStringLiteral(statement.moduleSpecifier)) return;
  const specifier = statement.moduleSpecifier.text;
  const named = statement.importClause?.namedBindings;
  if (!named || !isNamedImports(named)) return;
  for (const element of named.elements) {
    const imported = (element.propertyName ?? element.name).text;
    if (specifier === 'varlock/env' || (/(^|\/)env$/.test(specifier) && imported === 'env')) envObjects.add(element.name.text);
  }
}

// Each top-level function, class or const is a unit; a unit is eager when importing the file runs it.
export function splitUnits({ file, source }: { file: string; source: SourceFile }): ModuleUnits {
  const info: ModuleUnits = { file, source, units: new Map(), envObjects: new Set(), sideEffectImports: [] };
  for (const statement of source.statements) {
    if (isImportDeclaration(statement)) {
      if (!statement.importClause && isStringLiteral(statement.moduleSpecifier)) info.sideEffectImports.push(statement.moduleSpecifier);
      readEnvImport(statement, info.envObjects);
      continue;
    }
    if (isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const eager = !!declaration.initializer && !isFunctionValue(declaration.initializer) && runsAtLoad(declaration.initializer);
        for (const name of bindingNames(declaration.name)) addUnit({ units: info.units, name, node: declaration, eager });
      }
      continue;
    }
    const name = unitNameOf(statement);
    if (!name) continue;
    const eager = name === MODULE || (isExportAssignment(statement) && runsAtLoad(statement.expression));
    addUnit({ units: info.units, name, node: isExportAssignment(statement) ? statement.expression : statement, eager });
  }
  return info;
}
