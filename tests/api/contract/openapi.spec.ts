import { test, expect } from '@playwright/test';
import { Tags } from '../../../src/constants/tags.ts';
import { knownGap } from '../../../src/helpers/report.ts';
import { isObject, isSchemaPointer, loadSpec, operationsOf, resolveRef, walk, type Json, type JsonObject } from '../../../src/helpers/openapi.ts';

const spec = loadSpec();
const operations = operationsOf(spec);
const VALID_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object']);

const responsesOf = (operation: JsonObject) => operation.responses as Record<string, JsonObject>;

test.describe('Sheepy OpenAPI 1.24.1 — structure', { tag: [Tags.CONTRACT] }, () => {
  test('snapshot is the reviewed version', async () => {
    expect((spec.info as JsonObject).version).toBe('1.24.1');
    expect(operations).toHaveLength(29);
  });

  test('every $ref resolves', async () => {
    const broken: string[] = [];
    walk(spec, (node, pointer) => {
      if (typeof node.$ref === 'string' && resolveRef(spec, node.$ref) === undefined) broken.push(`${pointer} → ${node.$ref}`);
    });
    expect(broken).toEqual([]);
  });

  test('every operation has a summary, a tag and a 2xx response', async () => {
    const offenders = operations
      .filter(({ operation }) => !operation.summary || !Array.isArray(operation.tags) || !Object.keys(responsesOf(operation)).some((code) => code.startsWith('2')))
      .map(({ method, path }) => `${method} ${path}`);
    expect(offenders).toEqual([]);
  });
});

test.describe('Sheepy OpenAPI 1.24.1 — known gaps', { tag: [Tags.CONTRACT, Tags.KNOWN_SPEC_GAP] }, () => {
  test('response media type objects are objects', async () => {
    test.fail(true, 'six 404 responses declare "application/json": [] — invalid OpenAPI, breaks code generators');
    const offenders = operations.flatMap(({ method, path, operation }) =>
      Object.entries(responsesOf(operation)).flatMap(([code, response]) =>
        Object.entries((response.content ?? {}) as JsonObject)
          .filter(([, media]) => !isObject(media))
          .map(([type]) => `${method} ${path} ${code} ${type}`),
      ),
    );
    knownGap(offenders.join('\n'));
    expect(offenders).toEqual([]);
  });

  test('schema types are valid OpenAPI types', async () => {
    test.fail(true, 'amounts are declared as "type": "double", which is not an OpenAPI type (should be number + format: double)');
    const offenders: string[] = [];
    walk(spec, (node, pointer) => {
      if (isSchemaPointer(pointer) && typeof node.type === 'string' && !VALID_TYPES.has(node.type)) offenders.push(`${pointer}: ${node.type}`);
    });
    knownGap(offenders.join('\n'));
    expect(offenders).toEqual([]);
  });

  test('enum values are scalars', async () => {
    test.fail(true, 'taxes_type and Transaction.type wrap the enum in an extra array, so no string value is valid');
    const offenders: string[] = [];
    walk(spec, (node, pointer) => {
      if (Array.isArray(node.enum) && node.enum.some((value) => typeof value === 'object' && value !== null)) offenders.push(pointer);
    });
    knownGap(offenders.join('\n'));
    expect(offenders).toEqual([]);
  });

  test('examples conform to their declared types', async () => {
    test.fail(true, 'Payout.gate is integer but the example is "bitcoin"; nullable flags are missing where examples are null');
    const offenders: string[] = [];
    walk(spec, (node, pointer) => {
      if (!isSchemaPointer(pointer) || !('example' in node) || typeof node.type !== 'string') return;
      const example = node.example as Json;
      if (example === null) {
        if (node.nullable !== true) offenders.push(`${pointer}: example null, not nullable`);
        return;
      }
      const actual = Array.isArray(example) ? 'array' : typeof example;
      const expected = { integer: 'number', double: 'number' }[node.type] ?? node.type;
      if (expected !== actual && !(expected === 'number' && actual === 'number')) offenders.push(`${pointer}: ${node.type} vs ${JSON.stringify(example)}`);
    });
    knownGap(offenders.join('\n'));
    expect(offenders).toEqual([]);
  });

  test('gate is the same type everywhere', async () => {
    test.fail(true, 'Payout.gate is integer, every other gate field is a string name');
    const types = new Set<string>();
    walk(spec, (node, pointer) => {
      const gate = isObject(node.properties) ? node.properties.gate : undefined;
      if (isSchemaPointer(pointer) && isObject(gate) && typeof gate.type === 'string') types.add(gate.type);
    });
    expect([...types]).toEqual(['string']);
  });

  test('error envelope is consistent across operations', async () => {
    test.fail(true, '403 is {data:{message}} everywhere except withdrawals ({message}); 422 is {message, errors}; live 401/404/406 are {message}');
    const shapes = new Map<string, string[]>();
    for (const { method, path, operation } of operations) {
      for (const [code, response] of Object.entries(responsesOf(operation))) {
        if (!/^4/.test(code)) continue;
        const media = (response.content as JsonObject | undefined)?.['application/json'];
        const schema = isObject(media) ? (media.schema as JsonObject | undefined) : undefined;
        const shape = schema && isObject(schema.properties) ? Object.keys(schema.properties).sort().join(',') : 'none';
        shapes.set(shape, [...(shapes.get(shape) ?? []), `${method} ${path} ${code}`]);
      }
    }
    knownGap([...shapes].map(([shape, where]) => `${shape}: ${where.length} responses`).join('\n'));
    expect([...shapes.keys()].filter((shape) => shape !== 'none')).toHaveLength(1);
  });

  test('authentication and rate-limit responses are documented', async () => {
    test.fail(true, 'the intro describes 401 (bad token/signature/timestamp) and 429 with Retry-After, but no operation declares them');
    const missing = operations
      .filter(({ operation }) => !('401' in responsesOf(operation)) || !('429' in responsesOf(operation)))
      .map(({ method, path }) => `${method} ${path}`);
    knownGap(`${missing.length} of ${operations.length} operations miss 401 and/or 429`);
    expect(missing).toEqual([]);
  });

  test('operations have operationId for client generation', async () => {
    test.fail(true, 'no operation declares operationId');
    expect(operations.filter(({ operation }) => !operation.operationId)).toHaveLength(0);
  });

  test('every list with limit can be paged', async () => {
    test.fail(true, 'invoices, payouts, mass-payouts and withdrawals accept limit (max 500) but no offset or cursor');
    const unpaged = operations
      .filter(({ method, operation }) => method === 'GET' && Array.isArray(operation.parameters))
      .filter(({ operation }) => {
        const names = (operation.parameters as JsonObject[]).map((parameter) => parameter.name);
        return names.includes('limit') && !names.includes('offset') && !names.includes('cursor');
      })
      .map(({ path }) => path);
    knownGap(unpaged.join('\n'));
    expect(unpaged).toEqual([]);
  });

  test('date filters use one format', async () => {
    test.fail(true, 'payouts and withdrawals filter by date, every other list by date-time');
    const formats = new Map<string, string[]>();
    for (const { path, operation } of operations) {
      for (const parameter of (operation.parameters ?? []) as JsonObject[]) {
        const schema = parameter.schema as JsonObject | undefined;
        if (schema && (schema.format === 'date' || schema.format === 'date-time')) {
          formats.set(String(schema.format), [...new Set([...(formats.get(String(schema.format)) ?? []), path])]);
        }
      }
    }
    knownGap([...formats].map(([format, paths]) => `${format}: ${paths.join(', ')}`).join('\n'));
    expect(formats.size).toBe(1);
  });

  test('GET operations are safe', async () => {
    test.fail(true, '"Set invoice address" is a GET that assigns a deposit address — prefetchers, retries and caches can trigger it');
    const unsafe = operations
      .filter(({ method, operation }) => method === 'GET' && /^(set|create|change|update)\b/i.test(String(operation.summary)))
      .map(({ path, operation }) => `${path}: ${operation.summary}`);
    knownGap(unsafe.join('\n'));
    expect(unsafe).toEqual([]);
  });

  test('money-moving POSTs accept an idempotency key', async () => {
    test.fail(true, 'create payout, mass payout, convert and customer credit/debit have no idempotency key or unique client id: a retried request pays twice');
    const moneyOps = ['/api/v1/payouts', '/api/v1/mass-payouts', '/api/v1/balance/convert', '/api/v1/customers/{customerId}/credit', '/api/v1/customers/{customerId}/debit'];
    const headerOrField = /idempot|client_.*id|request_id|external_id/i;
    const unprotected = moneyOps.filter((path) => {
      const operation = (spec.paths as Record<string, JsonObject>)[path]!.post as JsonObject;
      return !headerOrField.test(JSON.stringify(operation.parameters ?? [])) && !headerOrField.test(JSON.stringify(operation.requestBody ?? {}));
    });
    knownGap(unprotected.join('\n'));
    expect(unprotected).toEqual([]);
  });

  test('changelog links point to existing operations', async () => {
    test.fail(true, 'changelog still links GET /balance/convert/amounts/{gateFrom}/{gateTo} and POST /balance/convert/{gateFrom}/{gateTo}; "Retrieve order" has no endpoint');
    const description = String((spec.info as JsonObject).description);
    const linked = [...description.matchAll(/paths\/(~1api~1v1[^/)\s]*)\/(get|post)/g)].map(([, encoded, method]) => ({
      path: decodeURIComponent(encoded!).replace(/~1/g, '/').replace(/%7B/gi, '{').replace(/%7D/gi, '}'),
      method: method!,
    }));
    const paths = spec.paths as Record<string, JsonObject>;
    const dangling = linked
      .filter(({ path, method }) => !Object.entries(paths).some(([known, item]) => known.replace(/\{[^}]+\}/g, '{}') === path.replace(/\{[^}]+\}/g, '{}') && method in item))
      .map(({ path, method }) => `${method.toUpperCase()} ${path}`);
    knownGap([...new Set(dangling)].join('\n'));
    expect(dangling).toEqual([]);
  });
});
