import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { API, type Checker, type CompilerOptions, type Program, type Project } from 'typescript-api/sync';

import type { ConfigParsers } from '@/scripts/ci/env-trace/discover-runtimes.mts';

export interface OpenProgram {
  program: Program;
  project: Project;
  checker: Checker;
}

function tsconfigsAbove({ root, file }: { root: string; file: string }): string[] {
  const found: string[] = [];
  for (let dir = path.dirname(file); dir.startsWith(root); dir = path.dirname(dir)) {
    const tsconfig = path.join(dir, 'tsconfig.json');
    if (existsSync(tsconfig)) found.push(tsconfig);
    if (dir === root) break;
  }
  return found;
}

// One program for every runtime, so libs/ is parsed and resolved once: the `paths` of every tsconfig between an entry
// and the root merge (nearest first), plus the libs workspace (`@acme/core`), which only an install links.
function compilerOptionsFor({ api, root, entries }: { api: API; root: string; entries: string[] }): CompilerOptions {
  const paths: Record<string, string[]> = {};
  const tsconfigs = [...new Set(entries.flatMap((file) => tsconfigsAbove({ root, file })))];
  for (const tsconfig of tsconfigs) {
    const dir = path.dirname(tsconfig);
    for (const [pattern, targets] of Object.entries(api.parseConfigFile(tsconfig).options.paths ?? {})) {
      paths[pattern] ??= targets.map((target) => path.resolve(dir, target));
    }
  }
  const libsManifest = path.join(root, 'libs', 'package.json');
  if (existsSync(libsManifest)) {
    const { name } = JSON.parse(readFileSync(libsManifest, 'utf8')) as { name: string };
    paths[`${name}/*`] ??= [path.join(root, 'libs', '*')];
  }
  const rootConfig = path.join(root, 'tsconfig.json');
  const base = existsSync(rootConfig) ? api.parseConfigFile(rootConfig).options : {};
  return { ...base, paths, noEmit: true };
}

export interface Compiler {
  parsers: ConfigParsers;
  openProgram: (entries: string[]) => OpenProgram;
  close: () => void;
}

export function startCompiler(root: string): Compiler {
  const api = new API({ cwd: root });
  const parsers: ConfigParsers = {
    parseSource: (file) => api.createSourceFile(file, readFileSync(file, 'utf8')).sourceFile,
    parseJsonc: (file) => api.parseConfigFileTextToJson(file, readFileSync(file, 'utf8')).config,
  };
  const openProgram = (entries: string[]): OpenProgram => {
    const snapshot = api.createSnapshot({ createPrograms: [{ rootFiles: entries, compilerOptions: compilerOptionsFor({ api, root, entries }) }] });
    const [program] = snapshot.operation.createdPrograms;
    const project = program.getProject();
    return { program, project, checker: project.checker };
  };
  return { parsers, openProgram, close: () => api.close() };
}
