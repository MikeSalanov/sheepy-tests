import { readFileSync } from 'node:fs';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export const loadSpec = (path = 'specs/sheepy.openapi.json') => JSON.parse(readFileSync(path, 'utf8')) as JsonObject;

export const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

export type OperationRef = { method: string; path: string; operation: JsonObject };

export const operationsOf = (spec: JsonObject): OperationRef[] => {
  const paths = spec.paths as Record<string, JsonObject>;
  return Object.entries(paths).flatMap(([path, item]) =>
    HTTP_METHODS.filter((method) => item[method]).map((method) => ({ method: method.toUpperCase(), path, operation: item[method] as JsonObject })),
  );
};

export const isObject = (value: Json | undefined): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const walk = (node: Json, visit: (node: JsonObject, pointer: string) => void, pointer = '#') => {
  if (Array.isArray(node)) node.forEach((child, index) => walk(child, visit, `${pointer}/${index}`));
  else if (isObject(node)) {
    visit(node, pointer);
    for (const [key, child] of Object.entries(node)) walk(child, visit, `${pointer}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`);
  }
};

export const isSchemaPointer = (pointer: string) =>
  /\/schema(\/|$)|^#\/components\/schemas\//.test(pointer) && !/\/(example|examples)(\/|$)/.test(pointer);

export const resolveRef = (spec: JsonObject, ref: string): Json | undefined =>
  ref
    .replace(/^#\//, '')
    .split('/')
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'))
    .reduce<Json | undefined>((node, key) => (isObject(node) ? node[key] : undefined), spec);
