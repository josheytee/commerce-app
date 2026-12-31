/*
 * Ojalanta Developer Portal: logic with no DOM, shared by the page
 * (window.OjalantaLib) and the unit tests (require). Reads the OpenAPI
 * document, builds sample bodies and code, explains statuses, highlights
 * code and searches.
 */
(function (root, factory) {
  var lib = factory();
  if (typeof module === 'object' && module.exports) module.exports = lib;
  else root.OjalantaLib = lib;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var METHODS = ['get', 'post', 'put', 'patch', 'delete'];

  // ------------------------------------------------------------------
  // Text
  // ------------------------------------------------------------------

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  // ------------------------------------------------------------------
  // Keys
  // ------------------------------------------------------------------

  /** publishable (pk_…), secret (sk_…) or invalid. */
  function classifyKey(key) {
    var k = String(key || '').trim();
    if (/^pk_[A-Za-z0-9_-]{16,}$/.test(k)) return 'publishable';
    if (/^sk_[A-Za-z0-9_-]{16,}$/.test(k)) return 'secret';
    return 'invalid';
  }

  /** pk_…abcd: enough to recognise a key, never enough to use it. */
  function maskKey(key) {
    var k = String(key || '');
    if (k.length < 8) return '••••';
    return k.slice(0, 3) + '…' + k.slice(-4);
  }

  /** Headers the playground sets itself, or a browser won't let a page set. */
  var RESERVED_HEADERS = [
    'x-client-key',
    'authorization',
    'cookie',
    'host',
    'origin',
    'referer',
    'content-length',
    'connection',
  ];

  function isReservedHeader(name) {
    var n = String(name || '').trim().toLowerCase();
    return RESERVED_HEADERS.indexOf(n) !== -1 || n.indexOf('sec-') === 0 || n.indexOf('proxy-') === 0;
  }

  // ------------------------------------------------------------------
  // OpenAPI
  // ------------------------------------------------------------------

  function deref(spec, obj, seen) {
    var guard = seen || [];
    var o = obj;
    while (o && typeof o === 'object' && typeof o.$ref === 'string') {
      if (guard.indexOf(o.$ref) !== -1) return {};
      guard = guard.concat([o.$ref]);
      var parts = o.$ref.replace(/^#\//, '').split('/');
      var t = spec;
      for (var i = 0; i < parts.length && t; i++) t = t[parts[i].replace(/~1/g, '/').replace(/~0/g, '~')];
      o = t || {};
    }
    return o || {};
  }

  /** A plausible value for a schema: its example, default or first enum value, else one made from its type. */
  function exampleFromSchema(spec, schema, depth, seen) {
    var d = depth || 0;
    var refs = seen || [];
    if (!schema || d > 6) return null;
    if (schema.$ref) {
      if (refs.indexOf(schema.$ref) !== -1) return null;
      return exampleFromSchema(spec, deref(spec, schema), d, refs.concat([schema.$ref]));
    }
    if (schema.example !== undefined) return schema.example;
    if (schema.default !== undefined) return schema.default;
    if (schema.enum && schema.enum.length) return schema.enum[0];
    if (schema.allOf) {
      var merged = {};
      schema.allOf.forEach(function (s) {
        var v = exampleFromSchema(spec, s, d + 1, refs);
        if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(merged, v);
      });
      return merged;
    }
    var alt = schema.oneOf || schema.anyOf;
    if (alt && alt.length) return exampleFromSchema(spec, alt[0], d + 1, refs);

    var type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
    if (!type && schema.properties) type = 'object';
    if (!type && schema.items) type = 'array';
    switch (type) {
      case 'object': {
        var out = {};
        var props = schema.properties || {};
        Object.keys(props).forEach(function (k) {
          var p = deref(spec, props[k]);
          if (p.readOnly) return;
          out[k] = exampleFromSchema(spec, props[k], d + 1, refs);
        });
        return out;
      }
      case 'array': {
        var item = exampleFromSchema(spec, schema.items || {}, d + 1, refs);
        return item === null || item === undefined ? [] : [item];
      }
      case 'integer':
        return typeof schema.minimum === 'number' ? schema.minimum : 1;
      case 'number':
        return typeof schema.minimum === 'number' ? schema.minimum : 1;
      case 'boolean':
        return true;
      case 'string':
        switch (schema.format) {
          case 'date-time':
            return '2027-01-15T09:00:00.000Z';
          case 'date':
            return '2027-01-15';
          case 'email':
            return 'customer@example.com';
          case 'uri':
          case 'url':
            return 'https://example.com';
          case 'uuid':
            return '00000000-0000-4000-8000-000000000000';
          case 'binary':
            return '(file)';
          default:
            return 'string';
        }
      default:
        return null;
    }
  }

  /** Every operation in the document, flattened for the portal. */
  function operationsFromSpec(spec) {
    var groups = spec['x-tagGroups'] || [];
    var sectionOfTag = {};
    groups.forEach(function (g) {
      g.tags.forEach(function (t) {
        sectionOfTag[t] = g.name;
      });
    });
    var ops = [];
    Object.keys(spec.paths || {}).forEach(function (path) {
      var item = spec.paths[path];
      var shared = item.parameters || [];
      METHODS.forEach(function (method) {
        var op = item[method];
        if (!op) return;
        var params = shared.concat(op.parameters || []).map(function (p) {
          var r = deref(spec, p);
          return {
            name: r.name,
            in: r.in,
            required: !!r.required || r.in === 'path',
            description: r.description || '',
            schema: deref(spec, r.schema || {}),
            example: r.example !== undefined ? r.example : r.schema && r.schema.example,
          };
        });
        var body = op.requestBody ? deref(spec, op.requestBody) : null;
        var content = (body && body.content) || {};
        var mediaType = content['application/json'] ? 'application/json' : Object.keys(content)[0] || null;
        var tag = (op.tags && op.tags[0]) || 'More';
        ops.push({
          id: op.operationId || method.toUpperCase() + ' ' + path,
          method: method.toUpperCase(),
          path: path,
          summary: op.summary || '',
          description: op.description || '',
          tag: tag,
          section: sectionOfTag[tag] || 'More',
          deprecated: !!op.deprecated,
          access: op['x-ojalanta-access'] || { audience: 'public', bearer: false, permissions: [], ownerOnly: false },
          parameters: params,
          pathParams: params.filter(function (p) {
            return p.in === 'path';
          }),
          queryParams: params.filter(function (p) {
            return p.in === 'query';
          }),
          body: body
            ? {
                required: !!body.required,
                mediaType: mediaType,
                schema: mediaType && content[mediaType].schema ? content[mediaType].schema : null,
                example: mediaType ? content[mediaType].example : undefined,
              }
            : null,
          responses: op.responses || {},
        });
      });
    });
    return ops;
  }

  /** A JSON body to start from, or '' when the operation takes none (or not JSON). */
  function sampleBody(spec, op) {
    if (!op.body || op.body.mediaType !== 'application/json') return '';
    var v = op.body.example !== undefined ? op.body.example : exampleFromSchema(spec, op.body.schema);
    if (v === null || v === undefined) v = {};
    return JSON.stringify(v, null, 2);
  }

  /**
   * The response the documentation shows for an operation: a recorded one
   * if there is one, else a documented example, else one built from the
   * schema. kind says which, so the page never passes it off as live.
   */
  function documentedResponse(spec, op) {
    var codes = Object.keys(op.responses).filter(function (c) {
      return /^2\d\d$/.test(c);
    });
    for (var i = 0; i < codes.length; i++) {
      var res = deref(spec, op.responses[codes[i]]);
      var json = res.content && res.content['application/json'];
      if (!json) continue;
      if (json.examples && json.examples.recorded) {
        return { status: Number(codes[i]), kind: 'recorded', summary: json.examples.recorded.summary, value: json.examples.recorded.value };
      }
      if (json.example !== undefined) return { status: Number(codes[i]), kind: 'documented', value: json.example };
      if (json.examples) {
        var first = json.examples[Object.keys(json.examples)[0]];
        if (first && first.value !== undefined) return { status: Number(codes[i]), kind: 'documented', value: first.value };
      }
      if (json.schema) {
        var schema = deref(spec, json.schema);
        if (schema.example !== undefined) return { status: Number(codes[i]), kind: 'documented', value: schema.example };
        return { status: Number(codes[i]), kind: 'schema', value: exampleFromSchema(spec, json.schema) };
      }
    }
    if (codes.length) return { status: Number(codes[0]), kind: 'none', value: null };
    return null;
  }

  /** /api/v1/vendors/{vendorId} + {vendorId: 26} + {page: 1} → /api/v1/vendors/26?page=1. Missing path values throw. */
  function buildPath(path, pathValues, query) {
    var missing = [];
    var out = path.replace(/\{([^}]+)\}/g, function (_, name) {
      var v = pathValues && pathValues[name];
      if (v === undefined || v === null || String(v).trim() === '') {
        missing.push(name);
        return '{' + name + '}';
      }
      return encodeURIComponent(String(v).trim());
    });
    if (missing.length) {
      var err = new Error('Fill in ' + missing.join(', '));
      err.missing = missing;
      throw err;
    }
    var pairs = [];
    Object.keys(query || {}).forEach(function (k) {
      var v = query[k];
      if (v === undefined || v === null || String(v) === '') return;
      (Array.isArray(v) ? v : [v]).forEach(function (one) {
        pairs.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(one)));
      });
    });
    return pairs.length ? out + '?' + pairs.join('&') : out;
  }

  // ------------------------------------------------------------------
  // Code samples (credentials are always placeholders)
  // ------------------------------------------------------------------

  var LANGS = [
    { id: 'curl', label: 'cURL' },
    { id: 'javascript', label: 'JavaScript' },
    { id: 'typescript', label: 'TypeScript' },
    { id: 'node', label: 'Node.js' },
  ];

  function shellQuote(s) {
    return "'" + String(s).replace(/'/g, "'\\''") + "'";
  }

  function jsString(s) {
    return "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n') + "'";
  }

  function indent(text, pad) {
    return text
      .split('\n')
      .map(function (l, i) {
        return i === 0 ? l : pad + l;
      })
      .join('\n');
  }

  /** The body as a JS expression: an object literal when it parses, else the raw string. */
  function jsBody(body, pad) {
    try {
      return 'JSON.stringify(' + indent(JSON.stringify(JSON.parse(body), null, 2), pad) + ')';
    } catch (e) {
      return jsString(body);
    }
  }

  /**
   * Code for a request. req: { method, url (absolute), body (string), bearer
   * (sends a token), headers ({name: value}, the developer's own) }.
   * Browser JavaScript uses the publishable key; cURL, TypeScript and
   * Node.js are server code and use the secret key. Never real values.
   */
  function generateCode(lang, req) {
    var method = req.method.toUpperCase();
    var hasBody = req.body !== undefined && req.body !== null && String(req.body).trim() !== '' && method !== 'GET';
    var extra = req.headers || {};
    var names = Object.keys(extra).filter(function (n) {
      return n && !isReservedHeader(n);
    });

    if (lang === 'curl') {
      var lines = ['curl -X ' + method + ' ' + shellQuote(req.url)];
      lines.push('  -H "X-Client-Key: $OJALANTA_SECRET_KEY"');
      if (req.bearer) lines.push('  -H "Authorization: Bearer $OJALANTA_ACCESS_TOKEN"');
      names.forEach(function (n) {
        lines.push('  -H ' + shellQuote(n + ': ' + extra[n]));
      });
      if (hasBody) {
        lines.push("  -H 'Content-Type: application/json'");
        var compact = req.body;
        try {
          compact = JSON.stringify(JSON.parse(req.body));
        } catch (e) {
          /* send as typed */
        }
        lines.push('  -d ' + shellQuote(compact));
      }
      return lines.join(' \\\n');
    }

    var browser = lang === 'javascript';
    var keyExpr = browser ? 'OJALANTA_PUBLISHABLE_KEY' : 'process.env.OJALANTA_SECRET_KEY';
    var tokenExpr = browser ? 'accessToken' : 'process.env.OJALANTA_ACCESS_TOKEN';
    if (lang === 'typescript') keyExpr += '!';
    var headerLines = ["    'X-Client-Key': " + keyExpr + ','];
    if (req.bearer) headerLines.push('    Authorization: `Bearer ${' + tokenExpr + '}`,');
    if (hasBody) headerLines.push("    'Content-Type': 'application/json',");
    names.forEach(function (n) {
      headerLines.push('    ' + jsString(n) + ': ' + jsString(extra[n]) + ',');
    });
    var fetchLines = [
      'const response = await fetch(' + jsString(req.url) + ', {',
      "  method: '" + method + "',",
      '  headers: {',
    ]
      .concat(headerLines)
      .concat(['  },']);
    if (hasBody) fetchLines.push('  body: ' + jsBody(req.body, '  ') + ',');
    fetchLines.push('});');

    if (lang === 'javascript') {
      return [
        '// In a browser or app: the publishable key only, never the secret key.',
        browser && req.bearer ? '// accessToken: from POST /api/v1/auth/login, kept in memory.' : null,
      ]
        .filter(Boolean)
        .concat(fetchLines)
        .concat([
          'const result = await response.json();',
          'if (!result.success) {',
          '  throw new Error(`${result.errorCode}: ${result.message} (request ${result.meta?.requestId})`);',
          '}',
          'console.log(result.data);',
        ])
        .join('\n');
    }

    if (lang === 'typescript') {
      return [
        '// On your server: keys and tokens from the environment, never in code.',
        'interface OjalantaSuccess<T> {',
        '  success: true;',
        '  message: string;',
        '  data: T;',
        '  meta: { statusCode: number; timestamp: string; pagination?: Record<string, unknown> };',
        '}',
        'interface OjalantaError {',
        '  success: false;',
        '  message: string;',
        '  errorCode: string;',
        '  errors?: Array<{ message: string; field?: string }>;',
        '  meta: { statusCode: number; requestId: string | null };',
        '}',
        '',
      ]
        .concat(fetchLines)
        .concat([
          'const result = (await response.json()) as OjalantaSuccess<unknown> | OjalantaError;',
          'if (!result.success) {',
          '  throw new Error(`${result.errorCode}: ${result.message} (request ${result.meta.requestId})`);',
          '}',
          'console.log(result.data);',
        ])
        .join('\n');
    }

    // node
    return ['// Node.js 18+ (built-in fetch). Keep the secret key on the server.']
      .concat(fetchLines)
      .concat([
        'const result = await response.json();',
        'if (!result.success) {',
        '  throw new Error(`${result.errorCode}: ${result.message} (request ${result.meta?.requestId})`);',
        '}',
        'console.log(result.data);',
      ])
      .join('\n');
  }

  // ------------------------------------------------------------------
  // Statuses
  // ------------------------------------------------------------------

  /** What a status means for the developer, and what to try. */
  function statusInfo(status, body) {
    var code = body && body.errorCode;
    if (status === 0) return { tone: 'error', title: 'No response', hint: 'The request did not reach the server: check your connection.' };
    if (status >= 200 && status < 300) return { tone: 'success', title: 'Success', hint: '' };
    if (status === 400 || status === 422)
      return { tone: 'warn', title: 'Validation error', hint: 'The request was rejected as invalid: see "errors" in the body for each problem.' };
    if (status === 401) {
      if (code === 'INVALID_CLIENT_KEY') return { tone: 'error', title: 'Unknown key', hint: 'The API client key is unknown or revoked. Reconnect with a current publishable key.' };
      if (code === 'CLIENT_KEY_REQUIRED') return { tone: 'error', title: 'Key required', hint: 'Connect your publishable key: this server needs one on every request.' };
      return { tone: 'error', title: 'Not signed in', hint: 'This endpoint needs a signed-in user. Sign in, or sign in again if your session expired.' };
    }
    if (status === 403) {
      if (code === 'ORIGIN_NOT_ALLOWED') return { tone: 'error', title: 'Origin not allowed', hint: 'This key is limited to other websites.' };
      if (code === 'SECRET_KEY_IN_BROWSER') return { tone: 'error', title: 'Secret key in a browser', hint: 'Secret keys only work from servers. Use your publishable key here.' };
      return { tone: 'error', title: 'Not allowed', hint: 'You are signed in, but your role on this vendor does not allow it.' };
    }
    if (status === 404) return { tone: 'warn', title: 'Not found', hint: 'It does not exist, or it is not visible to you (another vendor\u2019s records show as not found).' };
    if (status === 409) return { tone: 'warn', title: 'Conflict', hint: 'The record is not in a state that allows this yet.' };
    if (status === 429) return { tone: 'warn', title: 'Rate limited', hint: 'Too many requests. Wait for the Retry-After delay, then try again.' };
    if (status >= 500) return { tone: 'error', title: 'Server error', hint: 'Something failed on Ojalanta\u2019s side. Quote the request ID when you report it.' };
    if (status >= 300 && status < 400) return { tone: 'info', title: 'Redirect', hint: '' };
    return { tone: 'warn', title: 'Request failed', hint: '' };
  }

  // ------------------------------------------------------------------
  // Syntax highlighting (escaped HTML with token spans)
  // ------------------------------------------------------------------

  var RULES = {
    json: [
      ['key', /"(?:[^"\\]|\\.)*"(?=\s*:)/y],
      ['string', /"(?:[^"\\]|\\.)*"/y],
      ['number', /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y],
      ['literal', /\b(?:true|false|null)\b/y],
      ['punct', /[{}[\],:]/y],
    ],
    bash: [
      ['comment', /#[^\n]*/y],
      ['string', /'(?:[^']|'\\'')*'|"(?:[^"\\]|\\.)*"/y],
      ['variable', /\$[A-Za-z_][A-Za-z0-9_]*/y],
      ['keyword', /\bcurl\b/y],
      ['flag', /(?:^|(?<=\s))-{1,2}[A-Za-z][\w-]*/y],
    ],
    js: [
      ['comment', /\/\/[^\n]*|\/\*[\s\S]*?\*\//y],
      ['string', /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/y],
      ['keyword', /\b(?:const|let|var|await|async|function|return|if|else|throw|new|interface|type|as|import|from|export|true|false|null|undefined)\b/y],
      ['number', /\b\d+(?:\.\d+)?\b/y],
      ['type', /\b(?:string|number|boolean|unknown|Record|Array|Promise)\b/y],
      ['property', /\b[A-Za-z_$][\w$]*(?=\s*:)/y],
    ],
  };

  function highlight(code, lang) {
    var rules = RULES[lang === 'typescript' || lang === 'javascript' || lang === 'node' ? 'js' : lang === 'curl' ? 'bash' : lang] || null;
    var src = String(code);
    if (!rules) return escapeHtml(src);
    var out = '';
    var plain = '';
    var i = 0;
    while (i < src.length) {
      var hit = null;
      for (var r = 0; r < rules.length; r++) {
        var re = rules[r][1];
        re.lastIndex = i;
        var m = re.exec(src);
        if (m && m.index === i && m[0].length) {
          hit = [rules[r][0], m[0]];
          break;
        }
      }
      if (hit) {
        if (plain) {
          out += escapeHtml(plain);
          plain = '';
        }
        out += '<span class="tok-' + hit[0] + '">' + escapeHtml(hit[1]) + '</span>';
        i += hit[1].length;
      } else {
        plain += src[i];
        i++;
      }
    }
    if (plain) out += escapeHtml(plain);
    return out;
  }

  // ------------------------------------------------------------------
  // Search
  // ------------------------------------------------------------------

  function words(s) {
    return String(s || '')
      .toLowerCase()
      .split(/[^a-z0-9{}]+/)
      .filter(Boolean);
  }

  /** entries: [{ kind, title, text, href, meta }] → the best matches for q. */
  function search(entries, q, limit) {
    var terms = words(q);
    if (!terms.length) return [];
    var scored = [];
    entries.forEach(function (e) {
      var title = String(e.title || '').toLowerCase();
      var meta = String(e.meta || '').toLowerCase();
      var text = String(e.text || '').toLowerCase();
      var score = 0;
      for (var t = 0; t < terms.length; t++) {
        var term = terms[t];
        var s = 0;
        if (title.indexOf(term) !== -1) s += title.indexOf(term) === 0 ? 12 : 8;
        if (meta.indexOf(term) !== -1) s += 5;
        if (text.indexOf(term) !== -1) s += 2;
        if (!s) return; // every term must match somewhere
        score += s;
      }
      if (e.kind === 'guide') score += 1;
      scored.push({ entry: e, score: score });
    });
    scored.sort(function (a, b) {
      return b.score - a.score;
    });
    return scored.slice(0, limit || 12).map(function (s) {
      return s.entry;
    });
  }

  return {
    METHODS: METHODS,
    LANGS: LANGS,
    escapeHtml: escapeHtml,
    formatBytes: formatBytes,
    classifyKey: classifyKey,
    maskKey: maskKey,
    isReservedHeader: isReservedHeader,
    deref: deref,
    exampleFromSchema: exampleFromSchema,
    operationsFromSpec: operationsFromSpec,
    sampleBody: sampleBody,
    documentedResponse: documentedResponse,
    buildPath: buildPath,
    generateCode: generateCode,
    statusInfo: statusInfo,
    highlight: highlight,
    search: search,
  };
});
