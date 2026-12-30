/* The portal's browser logic (public/developers/assets/lib.js), which has no DOM. */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const L = require('../../public/developers/assets/lib.js');

const spec: any = {
  'x-tagGroups': [{ name: 'Carts and orders', tags: ['Vendor - Orders'] }],
  components: {
    schemas: {
      Item: {
        type: 'object',
        properties: {
          quantity: { type: 'integer', minimum: 1 },
          note: { type: 'string' },
        },
      },
      Loop: {
        type: 'object',
        properties: {
          self: { $ref: '#/components/schemas/Loop' },
          name: { type: 'string' },
        },
      },
    },
    parameters: {
      Page: {
        name: 'page',
        in: 'query',
        schema: { type: 'integer', example: 1 },
      },
    },
  },
  paths: {
    '/api/v1/vendors/{vendorId}/orders': {
      get: {
        operationId: 'VendorOrderController_findAll',
        tags: ['Vendor - Orders'],
        summary: 'List orders',
        parameters: [
          {
            name: 'vendorId',
            in: 'path',
            required: true,
            schema: { type: 'number' },
          },
          { $ref: '#/components/parameters/Page' },
        ],
        responses: {
          '200': {
            content: {
              'application/json': {
                examples: {
                  recorded: {
                    summary: 'real',
                    value: { success: true, data: [] },
                  },
                },
              },
            },
          },
        },
        'x-ojalanta-access': {
          audience: 'vendor',
          bearer: true,
          permissions: ['order:view'],
          ownerOnly: false,
        },
      },
      post: {
        operationId: 'make',
        tags: ['Vendor - Orders'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  items: {
                    type: 'array',
                    items: { $ref: '#/components/schemas/Item' },
                  },
                  when: { type: 'string', format: 'date-time' },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { id: { type: 'integer' } },
                },
              },
            },
          },
        },
      },
    },
  },
};

describe('keys', () => {
  it('tells publishable from secret keys', () => {
    expect(L.classifyKey('pk_abcdefghijklmnopqrstuvwx')).toBe('publishable');
    expect(L.classifyKey(' sk_abcdefghijklmnopqrstuvwxyz0123 ')).toBe('secret');
    expect(L.classifyKey('pk_short')).toBe('invalid');
    expect(L.classifyKey('Bearer x')).toBe('invalid');
  });

  it('masks keys to their prefix and last four characters', () => {
    expect(L.maskKey('pk_abcdefghijklmnopqrstuvwx')).toBe('pk_…uvwx');
    expect(L.maskKey('short')).toBe('••••');
  });

  it('reserves the headers the playground sets itself', () => {
    for (const h of [
      'X-Client-Key',
      'authorization',
      'Cookie',
      'Origin',
      'sec-fetch-mode',
    ])
      expect(L.isReservedHeader(h)).toBe(true);
    expect(L.isReservedHeader('X-Request-Id')).toBe(false);
  });
});

describe('OpenAPI', () => {
  it('flattens operations with resolved parameters, section and access', () => {
    const ops = L.operationsFromSpec(spec);
    const list = ops.find((o: any) => o.id === 'VendorOrderController_findAll');
    expect(list.method).toBe('GET');
    expect(list.section).toBe('Carts and orders');
    expect(list.pathParams.map((p: any) => p.name)).toEqual(['vendorId']);
    expect(list.queryParams).toEqual([
      expect.objectContaining({ name: 'page', example: 1 }),
    ]);
    expect(list.access.bearer).toBe(true);
    const make = ops.find((o: any) => o.id === 'make');
    expect(make.body.mediaType).toBe('application/json');
    expect(make.access).toEqual({
      audience: 'public',
      bearer: false,
      permissions: [],
      ownerOnly: false,
    });
  });

  it('builds a sample body from the schema, following refs and stopping at loops', () => {
    const make = L.operationsFromSpec(spec).find((o: any) => o.id === 'make');
    expect(JSON.parse(L.sampleBody(spec, make))).toEqual({
      items: [{ quantity: 1, note: 'string' }],
      when: '2027-01-15T09:00:00.000Z',
    });
    expect(
      L.exampleFromSchema(spec, { $ref: '#/components/schemas/Loop' }),
    ).toEqual({ self: null, name: 'string' });
    expect(
      L.exampleFromSchema(spec, { type: 'string', enum: ['a', 'b'] }),
    ).toBe('a');
    expect(
      L.exampleFromSchema(spec, {
        allOf: [
          { type: 'object', properties: { a: { type: 'boolean' } } },
          { type: 'object', properties: { b: { type: 'number' } } },
        ],
      }),
    ).toEqual({ a: true, b: 1 });
  });

  it('labels documented responses by where they come from', () => {
    const ops = L.operationsFromSpec(spec);
    expect(L.documentedResponse(spec, ops[0])).toEqual({
      status: 200,
      kind: 'recorded',
      summary: 'real',
      value: { success: true, data: [] },
    });
    expect(L.documentedResponse(spec, ops[1])).toEqual({
      status: 201,
      kind: 'schema',
      value: { id: 1 },
    });
  });

  it('fills paths (encoded) and queries, and names missing path values', () => {
    expect(
      L.buildPath(
        '/api/v1/vendors/{vendorId}/orders',
        { vendorId: '26' },
        { page: 2, search: 'a b&c', empty: '' },
      ),
    ).toBe('/api/v1/vendors/26/orders?page=2&search=a%20b%26c');
    expect(L.buildPath('/x/{id}', { id: '../admin' }, {})).toBe(
      '/x/..%2Fadmin',
    );
    expect(() => L.buildPath('/x/{a}/{b}', { a: '1' }, {})).toThrow(
      'Fill in b',
    );
  });
});

describe('code samples', () => {
  const req = {
    method: 'POST',
    url: 'https://api.example.com/api/v1/cart',
    body: '{"note":"it\'s"}',
    bearer: true,
    headers: { 'X-Request-Id': 'abc', Authorization: 'Bearer real-token' },
  };

  it.each(['curl', 'javascript', 'typescript', 'node'])(
    '%s: placeholders only, the body, the custom headers',
    (lang) => {
      const code = L.generateCode(lang, req);
      expect(code).toContain('https://api.example.com/api/v1/cart');
      expect(code).not.toContain('real-token');
      expect(code).toMatch(/OJALANTA_(SECRET|PUBLISHABLE)_KEY/);
      expect(code).toMatch(/OJALANTA_ACCESS_TOKEN|accessToken/);
      expect(code).toContain('X-Request-Id');
      expect(code).toContain('note');
    },
  );

  it('browser JavaScript uses the publishable key; server code the secret key', () => {
    expect(L.generateCode('javascript', req)).toContain(
      'OJALANTA_PUBLISHABLE_KEY',
    );
    expect(L.generateCode('javascript', req)).not.toContain('SECRET');
    expect(L.generateCode('node', req)).toContain(
      'process.env.OJALANTA_SECRET_KEY',
    );
    expect(L.generateCode('curl', req)).toContain('$OJALANTA_SECRET_KEY');
  });

  it('quotes safely for the shell', () => {
    expect(L.generateCode('curl', req)).toContain(`-d '{"note":"it'\\''s"}'`);
  });

  it('sends no body with GET, and no Authorization without a session', () => {
    const code = L.generateCode('curl', {
      method: 'GET',
      url: 'https://x/api/v1/products',
      body: '{}',
      bearer: false,
    });
    expect(code).not.toContain('-d ');
    expect(code).not.toContain('Authorization');
  });
});

describe('statuses', () => {
  it('explains what went wrong', () => {
    expect(L.statusInfo(200).tone).toBe('success');
    expect(L.statusInfo(400).title).toBe('Validation error');
    expect(L.statusInfo(401, { errorCode: 'INVALID_CLIENT_KEY' }).title).toBe(
      'Unknown key',
    );
    expect(L.statusInfo(401, { errorCode: 'HTTP_401' }).title).toBe(
      'Not signed in',
    );
    expect(
      L.statusInfo(403, { errorCode: 'SECRET_KEY_IN_BROWSER' }).title,
    ).toBe('Secret key in a browser');
    expect(L.statusInfo(404).hint).toMatch(/another vendor/);
    expect(L.statusInfo(429).title).toBe('Rate limited');
    expect(L.statusInfo(503).tone).toBe('error');
    expect(L.statusInfo(0).title).toBe('No response');
  });
});

describe('highlighting', () => {
  it('escapes HTML everywhere, including inside tokens', () => {
    const out = L.highlight(
      '{"<img src=x onerror=alert(1)>": "</script>"}',
      'json',
    );
    expect(out).not.toMatch(/<img|<\/script>/);
    expect(out).toContain('&lt;img');
    expect(out).toContain('class="tok-key"');
    expect(L.highlight('<b>', 'unknown')).toBe('&lt;b&gt;');
  });

  it('marks shell variables and JS keywords', () => {
    expect(L.highlight('curl -H "$X"', 'curl')).toContain('tok-keyword');
    expect(L.highlight('const a = 1;', 'javascript')).toContain(
      '<span class="tok-keyword">const</span>',
    );
  });
});

describe('search', () => {
  const entries = [
    {
      kind: 'guide',
      title: 'Rate limits',
      meta: 'Per key',
      text: 'requests a minute',
    },
    {
      kind: 'op',
      title: 'List orders',
      meta: 'GET /api/v1/vendors/{vendorId}/orders Vendor - Orders',
      text: '',
    },
    { kind: 'op', title: 'Get cart', meta: 'GET /api/v1/cart', text: '' },
  ];

  it('needs every word to match, best first', () => {
    expect(L.search(entries, 'orders').map((e: any) => e.title)).toEqual([
      'List orders',
    ]);
    expect(L.search(entries, 'rate minute').map((e: any) => e.title)).toEqual([
      'Rate limits',
    ]);
    expect(L.search(entries, 'cart orders')).toEqual([]);
    expect(L.search(entries, '  ')).toEqual([]);
  });
});
