/*
 * Ojalanta Developer Portal: the page. Guides, the API reference (Scalar),
 * search, the theme switcher, "Connect" and the playground.
 *
 * Credentials (a publishable key, and the access and refresh tokens of a
 * sign-in) live only in this closure: never in storage, cookies, URLs or
 * logs, and never in generated code. Reloading or disconnecting drops them.
 */
(function () {
  'use strict';

  var L = window.OjalantaLib;
  var G = window.OjalantaGuides;
  var BASE_PATH = '/developers';
  var API = '/api/v1';
  var ORIGIN = window.location.origin;
  var esc = L.escapeHtml;

  var state = {
    spec: null,
    ops: [],
    opById: {},
    searchEntries: [],
    pg: null, // playground state for the selected operation
    scalar: null,
  };

  // ------------------------------------------------------------------
  // Credentials: memory only
  // ------------------------------------------------------------------

  var cred = {
    key: null,
    keyInfo: null,
    token: null,
    refresh: null,
    expiresAt: 0,
    user: null,
    vendors: [],
  };

  function signedIn() {
    return !!cred.token;
  }

  function authHeaders(withBearer) {
    var h = {};
    if (cred.key) h['X-Client-Key'] = cred.key;
    if (withBearer && cred.token) h.Authorization = 'Bearer ' + cred.token;
    return h;
  }

  /** Calls the API for the portal itself (not the playground's requests). */
  function api(method, path, opts) {
    var o = opts || {};
    var headers = Object.assign({ Accept: 'application/json' }, authHeaders(!!o.bearer));
    if (o.body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(API + path, {
      method: method,
      headers: headers,
      body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    }).then(function (res) {
      return res
        .json()
        .catch(function () {
          return null;
        })
        .then(function (body) {
          return { status: res.status, body: body };
        });
    });
  }

  function clearSession() {
    cred.token = null;
    cred.refresh = null;
    cred.expiresAt = 0;
    cred.user = null;
    cred.vendors = [];
  }

  function signOut() {
    var had = cred.token;
    var p = had ? api('POST', '/auth/logout', { bearer: true }).catch(function () {}) : Promise.resolve();
    // Forget it here at once, whatever the server answers
    clearSession();
    connectionChanged();
    return p;
  }

  function disconnect() {
    return signOut().then(function () {
      cred.key = null;
      cred.keyInfo = null;
      connectionChanged();
      toast('Disconnected: your key and session are cleared from this page');
    });
  }

  /** Renews an expired access token once, with the refresh token, before a request. */
  function freshToken() {
    if (!cred.token || Date.now() < cred.expiresAt - 15000 || !cred.refresh) return Promise.resolve();
    return api('POST', '/auth/refresh', { body: { refresh_token: cred.refresh } }).then(function (r) {
      if (r.status === 200 && r.body && r.body.data && r.body.data.access_token) {
        setTokens(r.body.data);
      } else {
        clearSession();
        toast('Your session ended: sign in again');
      }
      connectionChanged();
    });
  }

  function setTokens(data) {
    cred.token = data.access_token;
    cred.refresh = data.refresh_token || null;
    cred.expiresAt = Date.now() + (Number(data.expires_in) || 3600) * 1000;
  }

  function connectionChanged() {
    var btn = document.getElementById('connect-btn');
    var label = btn.querySelector('.connect-label');
    if (signedIn()) {
      btn.dataset.state = 'signed-in';
      label.textContent = (cred.user && (cred.user.first_name || cred.user.email)) || 'Signed in';
    } else if (cred.key) {
      btn.dataset.state = 'key';
      label.textContent = cred.keyInfo && cred.keyInfo.vendor ? cred.keyInfo.vendor.name : 'Key connected';
    } else {
      btn.dataset.state = 'none';
      label.textContent = 'Connect';
    }
    btn.title = describeConnection();
    if (document.getElementById('connect-dialog').open) renderConnect();
    if (state.pg) renderPlaygroundRequest();
  }

  function describeConnection() {
    if (!cred.key && !signedIn()) return 'Not connected';
    var parts = [];
    if (cred.key) parts.push('Key ' + L.maskKey(cred.key));
    if (signedIn()) parts.push('signed in');
    return parts.join(', ');
  }

  // ------------------------------------------------------------------
  // Small UI helpers
  // ------------------------------------------------------------------

  var toastTimer;
  function toast(msg) {
    var el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.remove('show');
    }, 2600);
  }

  var COPY_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';
  var LOCK_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
  var GLOBE_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>';

  function copyText(text, what) {
    var done = function () {
      toast((what || 'Text') + ' copied');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () {
        fallbackCopy(text);
        done();
      });
    } else {
      fallbackCopy(text);
      done();
    }
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } catch (e) {
      /* nothing else to try */
    }
    document.body.removeChild(ta);
  }

  function codeBlock(code, lang) {
    return (
      '<div class="code"><button type="button" class="copy" data-copy>' +
      COPY_ICON +
      'Copy</button><pre data-lang="' +
      esc(lang) +
      '"><code>' +
      L.highlight(code, lang) +
      '</code></pre></div>'
    );
  }

  /** Guide HTML: {{BASE}} filled in, and code blocks highlighted with copy buttons. */
  function enhance(container) {
    container.querySelectorAll('pre[data-lang]').forEach(function (pre) {
      if (pre.parentElement.classList.contains('code')) return;
      var text = pre.textContent;
      var wrap = document.createElement('div');
      wrap.innerHTML = codeBlock(text, pre.getAttribute('data-lang'));
      pre.replaceWith(wrap.firstChild);
    });
  }

  function fillBase(html) {
    return html.replace(/\{\{BASE\}\}/g, esc(ORIGIN));
  }

  function accessBadge(op) {
    if (!op.access.bearer) return '<span class="badge public">' + GLOBE_ICON + 'Public</span>';
    var label = { user: 'Signed in', customer: 'Customer', vendor: 'Vendor' }[op.access.audience] || 'Signed in';
    return '<span class="badge signed">' + LOCK_ICON + esc(label) + '</span>';
  }

  function accessSentence(op) {
    var a = op.access;
    switch (a.audience) {
      case 'public':
        return 'No sign-in needed. Sent with your publishable key.';
      case 'user':
        return 'Needs a signed-in user (Authorization: Bearer). It acts on that user\u2019s own data.';
      case 'customer':
        return 'Needs the signed-in customer who owns the record.';
      case 'vendor':
        if (a.ownerOnly) return 'Needs the owner of vendor {' + a.vendorParam + '}: members cannot call it.';
        if (a.permissions && a.permissions.length)
          return 'Needs the owner of vendor {' + a.vendorParam + '}, or a member holding ' + a.permissions.join(' and ') + '.';
        return 'Needs the owner or a member of vendor {' + a.vendorParam + '}.';
      default:
        return '';
    }
  }

  // ------------------------------------------------------------------
  // Router
  // ------------------------------------------------------------------

  function navigate(href, replace) {
    if (replace) history.replaceState(null, '', href);
    else history.pushState(null, '', href);
    route();
  }

  document.addEventListener('click', function (e) {
    var copy = e.target.closest('[data-copy]');
    if (copy) {
      var pre = copy.parentElement.querySelector('pre');
      if (pre) copyText(pre.textContent, 'Code');
      return;
    }
    var a = e.target.closest('a[href]');
    if (!a || a.target || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    var url = new URL(a.href, ORIGIN);
    if (url.origin !== ORIGIN || url.pathname.indexOf(BASE_PATH) !== 0) return;
    if (a.closest('#scalar')) return; // Scalar routes its own links
    if (url.pathname === BASE_PATH + '/openapi.json') return;
    e.preventDefault();
    closeSidebar();
    if (url.pathname === location.pathname && url.search === location.search && url.hash) {
      var target = document.getElementById(url.hash.slice(1));
      if (target) target.scrollIntoView();
      history.replaceState(null, '', url.pathname + url.search + url.hash);
      return;
    }
    navigate(url.pathname + url.search + url.hash);
  });
  window.addEventListener('popstate', route);

  function setActiveNav(section) {
    document.querySelectorAll('.topnav a').forEach(function (a) {
      if (a.dataset.nav === section) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }

  function route() {
    var path = location.pathname.replace(/\/+$/, '') || BASE_PATH;
    var rest = path.slice(BASE_PATH.length);
    var layout = document.querySelector('.layout');
    if (rest.indexOf('/reference') === 0) {
      layout.classList.add('wide');
      setActiveNav('reference');
      renderSidebar(null);
      return renderReference();
    }
    destroyScalar();
    if (rest.indexOf('/playground') === 0) {
      layout.classList.add('wide');
      setActiveNav('playground');
      renderSidebar(null);
      var op = new URLSearchParams(location.search).get('op');
      return renderPlayground(op);
    }
    layout.classList.remove('wide');
    setActiveNav('guides');
    var m = rest.match(/^\/guides\/([a-z0-9-]+)$/);
    var id = m ? m[1] : rest === '' ? 'overview' : null;
    renderSidebar(id);
    renderGuide(id);
  }

  // ------------------------------------------------------------------
  // Sidebar and guides
  // ------------------------------------------------------------------

  function allGuides() {
    return G.START.concat(G.AREAS);
  }

  function renderSidebar(current) {
    var sb = document.getElementById('sidebar');
    var link = function (g) {
      return (
        '<a href="' +
        BASE_PATH +
        '/guides/' +
        g.id +
        '"' +
        (g.id === current ? ' aria-current="page"' : '') +
        '>' +
        esc(g.title) +
        '</a>'
      );
    };
    sb.innerHTML =
      '<div class="mobile-nav"><h2>Portal</h2><a href="' +
      BASE_PATH +
      '/reference">API reference</a><a href="' +
      BASE_PATH +
      '/playground">Playground</a></div>' +
      '<h2>Get started</h2>' +
      G.START.map(link).join('') +
      '<h2>API areas</h2>' +
      G.AREAS.map(link).join('');
  }

  function renderGuide(id) {
    var main = document.getElementById('main');
    var g = allGuides().filter(function (x) {
      return x.id === id;
    })[0];
    if (!g) {
      main.innerHTML =
        '<div class="page"><h1>Not found</h1><p class="lead">There is no page at this address.</p><p><a href="' +
        BASE_PATH +
        '">Back to the overview</a></p></div>';
      document.title = 'Not found \u00b7 Ojalanta Developers';
      return;
    }
    var area = G.AREAS.indexOf(g) !== -1;
    var crumbs =
      '<ol class="crumbs"><li><a href="' +
      BASE_PATH +
      '">Developers</a></li><li>' +
      (area ? 'API areas' : 'Guides') +
      '</li><li aria-current="page">' +
      esc(g.title) +
      '</li></ol>';
    var endpoints = area ? endpointsFor(g.section) : '';
    main.innerHTML =
      '<article class="page">' +
      crumbs +
      '<h1>' +
      esc(g.title) +
      '</h1><p class="lead">' +
      esc(g.lead) +
      '</p>' +
      fillBase(g.html) +
      endpoints +
      '</article>';
    enhance(main);
    document.title = g.title + ' \u00b7 Ojalanta Developers';
    if (location.hash) {
      var t = document.getElementById(location.hash.slice(1));
      if (t) t.scrollIntoView();
    } else window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
  }

  function endpointsFor(section) {
    if (!state.spec) return '<p class="loading">Loading endpoints\u2026</p>';
    var ops = state.ops.filter(function (o) {
      return o.section === section;
    });
    if (!ops.length) return '';
    var byTag = {};
    ops.forEach(function (o) {
      (byTag[o.tag] = byTag[o.tag] || []).push(o);
    });
    return (
      '<h2 id="endpoints">Endpoints</h2><p class="muted small">From the API\u2019s OpenAPI document. Open one in the reference for its full schema, or try it in the playground.</p>' +
      Object.keys(byTag)
        .map(function (tag) {
          return (
            '<ul class="endpoints"><h3>' +
            esc(tag) +
            '</h3>' +
            byTag[tag]
              .map(function (o) {
                return (
                  '<li><span class="method ' +
                  o.method +
                  '">' +
                  o.method +
                  '</span><span class="ep-path">' +
                  esc(o.path.replace(API, '')) +
                  '</span><span class="ep-actions">' +
                  accessBadge(o) +
                  '<a class="btn small" href="' +
                  BASE_PATH +
                  '/playground?op=' +
                  encodeURIComponent(o.id) +
                  '">Try</a></span><span class="ep-sum">' +
                  esc(o.summary || '') +
                  '</span></li>'
                );
              })
              .join('') +
            '</ul>'
          );
        })
        .join('')
    );
  }

  // ------------------------------------------------------------------
  // API reference (Scalar)
  // ------------------------------------------------------------------

  var scalarLoading = null;
  function loadScalar() {
    if (window.Scalar) return Promise.resolve();
    if (scalarLoading) return scalarLoading;
    scalarLoading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = BASE_PATH + '/vendor/scalar/standalone.js';
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
    return scalarLoading;
  }

  function scalarCss() {
    // Scalar's variables, from the portal's tokens (which follow the theme)
    var vars = [
      '--scalar-background-1: var(--surface)',
      '--scalar-background-2: var(--surface-2)',
      '--scalar-background-3: var(--surface-3)',
      '--scalar-background-accent: var(--accent-soft)',
      '--scalar-color-1: var(--text)',
      '--scalar-color-2: var(--muted)',
      '--scalar-color-3: var(--faint)',
      '--scalar-color-accent: var(--accent)',
      '--scalar-border-color: var(--border)',
      '--scalar-color-green: var(--get)',
      '--scalar-color-blue: var(--post)',
      '--scalar-color-orange: var(--put)',
      '--scalar-color-yellow: var(--put)',
      '--scalar-color-red: var(--delete)',
      '--scalar-font: var(--font)',
      '--scalar-font-code: var(--mono)',
      '--scalar-radius: var(--radius-sm)',
      '--scalar-radius-lg: var(--radius)',
    ].join(';');
    return '.light-mode, .dark-mode, .scalar-app { ' + vars + '; } .scalar-app .sidebar { --scalar-sidebar-background-1: var(--surface); }';
  }

  function scalarConfig() {
    var dark = window.OjalantaTheme.current() === 'dark';
    return {
      url: BASE_PATH + '/openapi.json',
      pathRouting: { basePath: BASE_PATH + '/reference' },
      darkMode: dark,
      forceDarkModeState: dark ? 'dark' : 'light',
      hideDarkModeToggle: true,
      // The portal's playground sends requests (credentials held by the portal only)
      hideTestRequestButton: true,
      hideClientButton: true,
      hideOpenInAiLinks: true,
      withDefaultFonts: false,
      showDeveloperTools: 'never',
      telemetry: false,
      mcp: { disabled: true },
      agent: { disabled: true },
      persistAuth: false,
      documentDownloadType: 'json',
      defaultOpenAllTags: false,
      customCss: scalarCss(),
      metaData: { title: 'API reference \u00b7 Ojalanta Developers' },
    };
  }

  function renderReference() {
    var main = document.getElementById('main');
    document.title = 'API reference \u00b7 Ojalanta Developers';
    if (state.scalar && document.getElementById('scalar')) return;
    main.innerHTML =
      '<div class="page full"><div class="reference-bar"><span class="muted">Every public endpoint, from the API\u2019s OpenAPI document (<a href="' +
      BASE_PATH +
      '/openapi.json">openapi.json</a>). The examples marked <em>recorded</em> are real responses.</span><a class="btn small primary" href="' +
      BASE_PATH +
      '/playground" id="ref-try">Open the playground</a></div><div id="scalar"><p class="loading">Loading the reference\u2026</p></div></div>';
    loadScalar().then(
      function () {
        var el = document.getElementById('scalar');
        if (!el) return;
        el.innerHTML = '';
        state.scalar = window.Scalar.createApiReference('#scalar', scalarConfig());
        updateTryLink();
      },
      function () {
        document.getElementById('scalar').innerHTML =
          '<p class="loading">The reference could not load. The OpenAPI document is at <a href="' + BASE_PATH + '/openapi.json">openapi.json</a>.</p>';
      },
    );
  }

  /** On an operation in the reference, "Open the playground" opens that operation. */
  function updateTryLink() {
    var link = document.getElementById('ref-try');
    if (!link) return;
    var op = opFromReferencePath(location.pathname);
    link.href = BASE_PATH + '/playground' + (op ? '?op=' + encodeURIComponent(op.id) : '');
    link.textContent = op ? 'Try ' + op.method + ' ' + op.path.replace(API, '') : 'Open the playground';
  }

  function opFromReferencePath(pathname) {
    // Scalar: /developers/reference/tag/<tag>/<METHOD>/<path>
    var m = pathname.match(/\/(GET|POST|PUT|PATCH|DELETE)(\/.*)$/i);
    if (!m) return null;
    var method = m[1].toUpperCase();
    var path = decodeURIComponent(m[2]);
    return (
      state.ops.filter(function (o) {
        return o.method === method && o.path === path;
      })[0] || null
    );
  }

  function destroyScalar() {
    if (state.scalar && state.scalar.destroy) {
      try {
        state.scalar.destroy();
      } catch (e) {
        /* already gone */
      }
    }
    state.scalar = null;
  }

  // Scalar changes the address as you read; keep the playground link in step
  ['pushState', 'replaceState'].forEach(function (fn) {
    var orig = history[fn];
    history[fn] = function () {
      var r = orig.apply(this, arguments);
      if (location.pathname.indexOf(BASE_PATH + '/reference') === 0) setTimeout(updateTryLink, 0);
      return r;
    };
  });

  // ------------------------------------------------------------------
  // Search
  // ------------------------------------------------------------------

  function buildSearch() {
    var entries = [];
    allGuides().forEach(function (g) {
      var tmp = document.createElement('div');
      tmp.innerHTML = g.html;
      entries.push({
        kind: 'guide',
        title: g.title,
        meta: g.lead,
        text: tmp.textContent,
        href: BASE_PATH + '/guides/' + g.id,
      });
      tmp.querySelectorAll('h2[id]').forEach(function (h) {
        entries.push({ kind: 'heading', title: h.textContent, meta: g.title, text: '', href: BASE_PATH + '/guides/' + g.id + '#' + h.id });
      });
    });
    state.ops.forEach(function (o) {
      entries.push({
        kind: 'op',
        op: o,
        title: o.summary || o.method + ' ' + o.path,
        meta: o.method + ' ' + o.path + ' ' + o.tag,
        text: o.description,
        href: BASE_PATH + '/playground?op=' + encodeURIComponent(o.id),
      });
    });
    state.searchEntries = entries;
  }

  var searchSel = 0;
  function openSearch() {
    var dlg = document.getElementById('search-dialog');
    var input = document.getElementById('search-input');
    if (!dlg.open) dlg.showModal();
    input.value = '';
    renderSearch('');
    input.focus();
  }

  function renderSearch(q) {
    var list = document.getElementById('search-results');
    var results = L.search(state.searchEntries, q, 14);
    searchSel = 0;
    if (!q.trim()) {
      list.innerHTML = '<li class="empty">Search guides, endpoints and paths. Try \u201corders\u201d or \u201c/cart\u201d.</li>';
      return;
    }
    if (!results.length) {
      list.innerHTML = '<li class="empty">Nothing matches \u201c' + esc(q) + '\u201d.</li>';
      return;
    }
    list.innerHTML = results
      .map(function (r, i) {
        var left =
          r.kind === 'op'
            ? '<span class="method ' + r.op.method + '">' + r.op.method + '</span><span><span>' + esc(r.title) + '</span><br><span class="sr-path">' + esc(r.op.path.replace(API, '')) + '</span></span>'
            : '<span>' + esc(r.title) + '</span>';
        var meta = r.kind === 'op' ? 'Endpoint' : r.kind === 'heading' ? esc(r.meta) : 'Guide';
        return '<li role="option" aria-selected="' + (i === 0) + '"><a href="' + esc(r.href) + '">' + left + '<span class="sr-meta">' + meta + '</span></a></li>';
      })
      .join('');
  }

  function moveSearch(delta) {
    var items = document.querySelectorAll('#search-results li[role="option"]');
    if (!items.length) return;
    searchSel = (searchSel + delta + items.length) % items.length;
    items.forEach(function (li, i) {
      li.setAttribute('aria-selected', String(i === searchSel));
    });
    items[searchSel].scrollIntoView({ block: 'nearest' });
  }

  function initSearch() {
    var dlg = document.getElementById('search-dialog');
    var input = document.getElementById('search-input');
    document.getElementById('search-btn').addEventListener('click', openSearch);
    input.addEventListener('input', function () {
      renderSearch(input.value);
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        moveSearch(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        moveSearch(-1);
      } else if (e.key === 'Enter') {
        var sel = document.querySelector('#search-results li[aria-selected="true"] a');
        if (sel) {
          e.preventDefault();
          dlg.close();
          navigate(sel.getAttribute('href'));
        }
      }
    });
    document.getElementById('search-results').addEventListener('click', function (e) {
      if (e.target.closest('a')) dlg.close();
    });
    dlg.addEventListener('click', function (e) {
      if (e.target === dlg) dlg.close();
    });
    document.addEventListener('keydown', function (e) {
      var typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) || document.activeElement.isContentEditable;
      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) {
        e.preventDefault();
        openSearch();
      }
    });
  }

  // ------------------------------------------------------------------
  // Theme
  // ------------------------------------------------------------------

  function initTheme() {
    var buttons = document.querySelectorAll('.theme-switch button');
    var sync = function () {
      var choice = window.OjalantaTheme.choice();
      buttons.forEach(function (b) {
        b.setAttribute('aria-checked', String(b.dataset.themeChoice === choice));
      });
    };
    buttons.forEach(function (b) {
      b.addEventListener('click', function () {
        window.OjalantaTheme.set(b.dataset.themeChoice);
      });
    });
    window.OjalantaTheme.onChange(function () {
      sync();
      // Scalar takes its mode when created: rebuild it in place (it keeps the page it is on)
      if (state.scalar) {
        destroyScalar();
        renderReference();
      }
    });
    sync();
  }

  // ------------------------------------------------------------------
  // Connect
  // ------------------------------------------------------------------

  function openConnect() {
    var dlg = document.getElementById('connect-dialog');
    renderConnect();
    if (!dlg.open) dlg.showModal();
    var first = dlg.querySelector('input');
    if (first) first.focus();
  }

  function renderConnect(message) {
    var dlg = document.getElementById('connect-dialog');
    var keyPart;
    if (cred.key) {
      var info = cred.keyInfo || {};
      keyPart =
        '<div class="status-line ok">' +
        '<span><strong>' +
        esc(info.name || 'API client') +
        '</strong> \u00b7 <span class="mono">' +
        esc(L.maskKey(cred.key)) +
        '</span><br><span class="small muted">' +
        (info.vendor ? 'Vendor: ' + esc(info.vendor.name) + ' (id ' + esc(info.vendor.id) + ')' : 'Platform key') +
        ' \u00b7 ' +
        esc(info.rate_limit_per_minute || '?') +
        ' requests a minute</span></span></div>' +
        '<div class="row" style="margin-top:10px"><button type="button" class="btn small danger" id="cx-disconnect">Disconnect</button></div>';
    } else {
      keyPart =
        '<form id="cx-key-form" autocomplete="off">' +
        '<div class="field"><label for="cx-key">Publishable key</label>' +
        '<input id="cx-key" type="password" placeholder="pk_\u2026" spellcheck="false" autocomplete="off" required />' +
        '<span class="hint">Starts with <code>pk_</code>. Secret keys (<code>sk_</code>) only work from servers: never paste one into a web page.</span></div>' +
        '<div class="row"><button class="btn primary" type="submit">Check and connect</button></div></form>';
    }

    var sessionPart;
    if (signedIn()) {
      var u = cred.user || {};
      var vendors = cred.vendors.length
        ? '<br><span class="small muted">Vendors: ' +
          cred.vendors
            .map(function (v) {
              return esc(v.name) + ' (' + esc(v.id) + ')';
            })
            .join(', ') +
          '</span>'
        : '';
      sessionPart =
        '<div class="status-line ok"><span>Signed in as <strong>' +
        esc([u.first_name, u.last_name].filter(Boolean).join(' ') || u.email || 'you') +
        '</strong>' +
        (u.email ? ' <span class="muted">(' + esc(u.email) + ')</span>' : '') +
        vendors +
        '<br><span class="small muted">Session ends ' +
        esc(new Date(cred.expiresAt).toLocaleTimeString()) +
        ' unless renewed; it renews itself while you use the playground.</span></span></div>' +
        '<div class="row" style="margin-top:10px"><button type="button" class="btn small" id="cx-signout">Sign out</button></div>';
    } else {
      sessionPart =
        '<form id="cx-login-form">' +
        '<div class="field"><label for="cx-email">Email</label><input id="cx-email" type="email" autocomplete="username" required /></div>' +
        '<div class="field"><label for="cx-password">Password</label><input id="cx-password" type="password" autocomplete="current-password" required /></div>' +
        '<div class="row"><button class="btn" type="submit">Sign in</button>' +
        (cred.key ? '' : '<span class="small muted">Without a key, this works only while this server doesn\u2019t require one.</span>') +
        '</div></form>';
    }

    dlg.innerHTML =
      '<div class="dialog-body">' +
      '<div class="dialog-head"><h2 id="connect-title">Connect to this API</h2><button type="button" class="btn small" id="cx-close" aria-label="Close">Close</button></div>' +
      '<p class="small muted">Server: <span class="mono">' +
      esc(ORIGIN) +
      '</span>. Your key and session stay in this page\u2019s memory only: not saved, not in the address bar, gone when you reload or disconnect. There is no separate test environment; requests act on real data.</p>' +
      (message ? '<div class="status-line ' + esc(message.tone) + '">' + esc(message.text) + '</div>' : '') +
      '<div class="step"><h3>1. Your publishable key</h3>' +
      keyPart +
      '</div>' +
      '<div class="step"><h3>2. Sign in <span class="muted small">(optional: for endpoints that need a user)</span></h3>' +
      '<p class="small muted">The session belongs to the key you sign in with. Use an Ojalanta account that is a member of the vendor you want to work with.</p>' +
      sessionPart +
      '</div></div>';

    bind('#cx-close', 'click', function () {
      dlg.close();
    });
    bind('#cx-disconnect', 'click', disconnect);
    bind('#cx-signout', 'click', function () {
      signOut().then(function () {
        toast('Signed out');
      });
    });
    bind('#cx-key-form', 'submit', function (e) {
      e.preventDefault();
      var input = document.getElementById('cx-key');
      var key = input.value.trim();
      input.value = '';
      connectKey(key);
    });
    bind('#cx-login-form', 'submit', function (e) {
      e.preventDefault();
      var email = document.getElementById('cx-email').value.trim();
      var pw = document.getElementById('cx-password');
      var password = pw.value;
      pw.value = '';
      login(email, password);
    });
  }

  function bind(sel, ev, fn) {
    var el = document.querySelector(sel);
    if (el) el.addEventListener(ev, fn);
  }

  function connectKey(key) {
    var kind = L.classifyKey(key);
    if (kind === 'secret') {
      renderConnect({
        tone: 'err',
        text: 'That is a secret key. It was not sent anywhere. Secret keys only work from servers; if you pasted it somewhere public, rotate it.',
      });
      return;
    }
    if (kind !== 'publishable') {
      renderConnect({ tone: 'err', text: 'That does not look like a publishable key (pk_\u2026).' });
      return;
    }
    // A session belongs to the key it signed in with
    var before = signedIn() ? signOut() : Promise.resolve();
    before
      .then(function () {
        var previous = cred.key;
        cred.key = key;
        return api('GET', '/api-clients/current').then(function (r) {
          if (r.status === 200 && r.body && r.body.success) {
            cred.keyInfo = r.body.data;
            connectionChanged();
            renderConnect({ tone: 'ok', text: 'Key checked: connected.' });
          } else {
            cred.key = previous;
            connectionChanged();
            var msg = (r.body && r.body.message) || 'The key could not be checked (status ' + r.status + ').';
            renderConnect({ tone: 'err', text: msg });
          }
        });
      })
      .catch(function () {
        renderConnect({ tone: 'err', text: 'Could not reach the API.' });
      });
  }

  function login(email, password) {
    api('POST', '/auth/login', { body: { email: email, password: password } })
      .then(function (r) {
        if (r.status !== 200 || !r.body || !r.body.data || !r.body.data.access_token) {
          var msg = (r.body && r.body.message) || 'Sign-in failed (status ' + r.status + ').';
          if (r.status === 401 && r.body && r.body.errorCode === 'CLIENT_KEY_REQUIRED') msg = 'This server needs a key: connect your publishable key first.';
          renderConnect({ tone: 'err', text: msg });
          return;
        }
        setTokens(r.body.data);
        cred.user = r.body.data.user || null;
        return api('GET', '/auth/profile/vendors', { bearer: true }).then(function (v) {
          var list = (v.body && v.body.data) || [];
          cred.vendors = (Array.isArray(list) ? list : list.vendors || []).map(function (x) {
            var vendor = x.vendor || x;
            return { id: vendor.id, name: vendor.business_name || vendor.name || 'Vendor ' + vendor.id };
          });
          connectionChanged();
          renderConnect({ tone: 'ok', text: 'Signed in.' });
        });
      })
      .catch(function () {
        renderConnect({ tone: 'err', text: 'Could not reach the API.' });
      });
  }

  // ------------------------------------------------------------------
  // Playground
  // ------------------------------------------------------------------

  function renderPlayground(opId) {
    var main = document.getElementById('main');
    document.title = 'Playground \u00b7 Ojalanta Developers';
    if (!state.spec) {
      main.innerHTML = '<p class="loading">Loading endpoints\u2026</p>';
      return;
    }
    var op = opId && state.opById[opId];
    if (!document.getElementById('pg-list')) {
      main.innerHTML =
        '<div class="pg"><nav class="pg-list" aria-label="Endpoints"><div class="pg-list-head"><input type="search" id="pg-filter" placeholder="Filter endpoints" aria-label="Filter endpoints" autocomplete="off" /></div><div class="pg-list-items" id="pg-list"></div></nav><section class="pg-main" id="pg-main"></section></div>';
      renderOpList('');
      document.getElementById('pg-filter').addEventListener('input', function (e) {
        renderOpList(e.target.value);
      });
    }
    markCurrentOp(op ? op.id : null);
    if (!op) {
      state.pg = null;
      document.getElementById('pg-main').innerHTML =
        '<div class="page" style="padding:0"><ol class="crumbs"><li><a href="' +
        BASE_PATH +
        '">Developers</a></li><li aria-current="page">Playground</li></ol><h1>Playground</h1><p class="lead">Send real requests to this API with your own key, and see exactly what comes back.</p>' +
        '<ol><li><strong>Connect</strong> your publishable key (top right). Sign in too for endpoints that need a user.</li><li><strong>Pick an endpoint</strong> from the list.</li><li>Fill in its parameters and body, then <strong>Send</strong>.</li></ol>' +
        '<p class="note">Requests are real: they read and change real data with your permissions. Nothing lets you do more than your key and account already can.</p></div>';
      return;
    }
    if (!state.pg || state.pg.op.id !== op.id) {
      state.pg = {
        op: op,
        pathValues: defaultPathValues(op),
        queryValues: {},
        headers: [],
        body: L.sampleBody(state.spec, op),
        sendSession: op.access.bearer,
        lang: (state.pg && state.pg.lang) || 'curl',
        response: null,
        view: 'documented',
        respTab: 'body',
        sending: false,
      };
    }
    renderPlaygroundRequest();
    document.title = op.method + ' ' + op.path.replace(API, '') + ' \u00b7 Playground';
  }

  function defaultPathValues(op) {
    var v = {};
    op.pathParams.forEach(function (p) {
      if (/^vendor_?id$/i.test(p.name)) {
        if (cred.vendors.length === 1) v[p.name] = String(cred.vendors[0].id);
        else if (cred.keyInfo && cred.keyInfo.vendor) v[p.name] = String(cred.keyInfo.vendor.id);
      }
    });
    return v;
  }

  function renderOpList(filter) {
    var list = document.getElementById('pg-list');
    var q = filter.trim().toLowerCase();
    var ops = state.ops.filter(function (o) {
      return !q || (o.method + ' ' + o.path + ' ' + o.summary + ' ' + o.tag).toLowerCase().indexOf(q) !== -1;
    });
    var bySection = {};
    ops.forEach(function (o) {
      (bySection[o.section] = bySection[o.section] || []).push(o);
    });
    // The reference's order: its tag groups, then anything else
    var order = (state.spec['x-tagGroups'] || [])
      .map(function (g) {
        return g.name;
      })
      .concat(['More'])
      .filter(function (name) {
        return bySection[name];
      });
    list.innerHTML = order.length
      ? order
          .map(function (s) {
            return (
              '<h3>' +
              esc(s) +
              '</h3>' +
              bySection[s]
                .map(function (o) {
                  return (
                    '<button type="button" class="pg-op" data-op="' +
                    esc(o.id) +
                    '" title="' +
                    esc(o.method + ' ' + o.path + (o.summary ? ': ' + o.summary : '')) +
                    '"><span class="method ' +
                    o.method +
                    '">' +
                    o.method +
                    '</span><span>' +
                    esc(o.path.replace(API, '')) +
                    '</span></button>'
                  );
                })
                .join('')
            );
          })
          .join('')
      : '<p class="empty-state small">No endpoint matches.</p>';
    list.querySelectorAll('.pg-op').forEach(function (b) {
      b.addEventListener('click', function () {
        navigate(BASE_PATH + '/playground?op=' + encodeURIComponent(b.dataset.op));
      });
    });
    if (state.pg) markCurrentOp(state.pg.op.id);
  }

  function markCurrentOp(id) {
    document.querySelectorAll('.pg-op').forEach(function (b) {
      if (b.dataset.op === id) {
        b.setAttribute('aria-current', 'true');
      } else b.removeAttribute('aria-current');
    });
  }

  function paramInput(p, value, group) {
    var id = 'pg-' + group + '-' + p.name;
    var s = p.schema || {};
    var input;
    if (s.enum && s.enum.length) {
      input =
        '<select id="' +
        esc(id) +
        '" data-group="' +
        group +
        '" data-name="' +
        esc(p.name) +
        '"><option value="">' +
        (p.required ? 'Choose\u2026' : '(not sent)') +
        '</option>' +
        s.enum
          .map(function (v) {
            return '<option' + (String(v) === String(value) ? ' selected' : '') + '>' + esc(v) + '</option>';
          })
          .join('') +
        '</select>';
    } else if (s.type === 'boolean') {
      input =
        '<select id="' +
        esc(id) +
        '" data-group="' +
        group +
        '" data-name="' +
        esc(p.name) +
        '"><option value="">(not sent)</option><option' +
        (value === 'true' ? ' selected' : '') +
        '>true</option><option' +
        (value === 'false' ? ' selected' : '') +
        '>false</option></select>';
    } else {
      var ex = p.example !== undefined ? p.example : s.default;
      var ph = ex !== undefined ? 'e.g. ' + String(ex) : '';
      input =
        '<input type="text" id="' +
        esc(id) +
        '" data-group="' +
        group +
        '" data-name="' +
        esc(p.name) +
        '" value="' +
        esc(value || '') +
        '" placeholder="' +
        esc(ph) +
        '" autocomplete="off" spellcheck="false" />';
    }
    var vendorPick = '';
    if (group === 'path' && /^vendor_?id$/i.test(p.name) && cred.vendors.length > 1) {
      vendorPick =
        '<select data-vendor-pick="' +
        esc(p.name) +
        '" aria-label="Your vendors" style="margin-top:6px"><option value="">Your vendors\u2026</option>' +
        cred.vendors
          .map(function (v) {
            return '<option value="' + esc(v.id) + '">' + esc(v.name) + ' (' + esc(v.id) + ')</option>';
          })
          .join('') +
        '</select>';
    }
    var typeLabel = [s.type, s.format].filter(Boolean).join(', ');
    return (
      '<label class="param-name" for="' +
      esc(id) +
      '">' +
      esc(p.name) +
      (p.required ? ' <span class="req" title="required">*</span>' : '') +
      '<small>' +
      esc(typeLabel) +
      '</small></label><div>' +
      input +
      vendorPick +
      (p.description ? '<div class="param-desc">' + esc(p.description) + '</div>' : '') +
      '</div>'
    );
  }

  function currentUrl() {
    var pg = state.pg;
    var path;
    try {
      path = L.buildPath(pg.op.path, pg.pathValues, pg.queryValues);
    } catch (e) {
      path = pg.op.path.replace(/\{([^}]+)\}/g, function (m, n) {
        return pg.pathValues[n] ? encodeURIComponent(pg.pathValues[n]) : m;
      });
    }
    return path;
  }

  function customHeaders() {
    var out = {};
    state.pg.headers.forEach(function (h) {
      if (h.name.trim() && !L.isReservedHeader(h.name)) out[h.name.trim()] = h.value;
    });
    return out;
  }

  function renderPlaygroundRequest() {
    var pg = state.pg;
    var host = document.getElementById('pg-main');
    if (!pg || !host) return;
    var op = pg.op;
    var multipart = op.body && op.body.mediaType && op.body.mediaType !== 'application/json';
    var needsSession = op.access.bearer;

    var warn = '';
    if (!cred.key) warn = '<div class="hint-box warn">Not connected: requests go without a key. <a href="#" data-open-connect>Connect your key</a>.</div>';
    else if (needsSession && !signedIn()) warn = '<div class="hint-box warn">This endpoint needs a signed-in user. <a href="#" data-open-connect>Sign in</a> to call it, or send it anyway to see the 401.</div>';

    var autoHeaders =
      '<div class="hdr-row"><span class="auto">X-Client-Key</span><span class="auto">' +
      (cred.key ? esc(L.maskKey(cred.key)) + ' (connected key)' : 'not connected') +
      '</span><span></span></div>' +
      '<div class="hdr-row"><span class="auto">Authorization</span><span class="auto">' +
      (signedIn() ? (pg.sendSession ? 'Bearer \u2022\u2022\u2022\u2022 (your session)' : 'not sent') : 'not signed in') +
      '</span><span></span></div>' +
      (op.body && !multipart ? '<div class="hdr-row"><span class="auto">Content-Type</span><span class="auto">application/json</span><span></span></div>' : '');
    var userHeaders = pg.headers
      .map(function (h, i) {
        return (
          '<div class="hdr-row"><input type="text" data-hdr-name="' +
          i +
          '" value="' +
          esc(h.name) +
          '" placeholder="Header" autocomplete="off" spellcheck="false" aria-label="Header name" /><input type="text" data-hdr-value="' +
          i +
          '" value="' +
          esc(h.value) +
          '" placeholder="Value" autocomplete="off" spellcheck="false" aria-label="Header value" /><button type="button" class="btn small" data-hdr-remove="' +
          i +
          '" aria-label="Remove header">\u2715</button></div>'
        );
      })
      .join('');

    host.innerHTML =
      '<ol class="crumbs"><li><a href="' +
      BASE_PATH +
      '">Developers</a></li><li><a href="' +
      BASE_PATH +
      '/playground">Playground</a></li><li>' +
      esc(op.section) +
      '</li><li aria-current="page">' +
      esc(op.summary || op.path) +
      '</li></ol>' +
      '<div class="row" style="justify-content:space-between;margin-bottom:10px"><h1 style="margin:0;font-size:1.35rem">' +
      esc(op.summary || op.method + ' ' + op.path) +
      '</h1>' +
      accessBadge(op) +
      '</div>' +
      '<div class="urlbar" id="pg-url"></div>' +
      '<div class="access">' +
      (op.access.bearer ? LOCK_ICON : GLOBE_ICON) +
      '<span>' +
      esc(accessSentence(op)) +
      '</span></div>' +
      '<div class="pg-grid">' +
      // request
      '<div class="panel"><div class="panel-head"><h2>Request</h2></div><div class="panel-body">' +
      (op.pathParams.length
        ? '<div class="section-label">Path</div><div class="param-grid">' +
          op.pathParams
            .map(function (p) {
              return paramInput(p, pg.pathValues[p.name], 'path');
            })
            .join('') +
          '</div>'
        : '') +
      (op.queryParams.length
        ? '<div class="section-label">Query</div><div class="param-grid">' +
          op.queryParams
            .map(function (p) {
              return paramInput(p, pg.queryValues[p.name], 'query');
            })
            .join('') +
          '</div>'
        : '') +
      '<div class="section-label">Headers</div>' +
      autoHeaders +
      userHeaders +
      '<div class="row" style="margin-top:4px">' +
      '<button type="button" class="btn small" id="pg-add-header">Add header</button>' +
      (signedIn()
        ? '<label class="small"><input type="checkbox" id="pg-session"' + (pg.sendSession ? ' checked' : '') + ' /> Send my session</label>'
        : '') +
      '</div>' +
      (op.body
        ? '<div class="section-label">Body <span class="muted" style="text-transform:none;letter-spacing:0">(' +
          esc(op.body.mediaType || 'none') +
          ')</span></div>' +
          (multipart
            ? '<p class="small muted">File uploads (' +
              esc(op.body.mediaType) +
              ') can\u2019t be sent from the playground. Use the code sample.</p>'
            : '<textarea id="pg-body" rows="12" spellcheck="false" aria-label="Request body (JSON)">' +
              esc(pg.body) +
              '</textarea><div class="row" style="margin-top:6px"><button type="button" class="btn small" id="pg-format">Format JSON</button><span class="small muted" id="pg-body-msg"></span></div>')
        : '') +
      '<div class="actions"><button type="button" class="btn primary" id="pg-send"' +
      (multipart || pg.sending ? ' disabled' : '') +
      '>' +
      (pg.sending ? 'Sending\u2026' : 'Send request') +
      '</button><button type="button" class="btn" id="pg-clear">Clear</button></div>' +
      warn +
      '</div></div>' +
      // response + code
      '<div style="display:flex;flex-direction:column;gap:20px;min-width:0">' +
      '<div class="panel" id="pg-response"></div>' +
      '<div class="panel"><div class="panel-head"><h3>Code</h3><div class="tabs" role="tablist" id="pg-langs">' +
      L.LANGS.map(function (l) {
        return '<button type="button" role="tab" data-lang="' + l.id + '" aria-selected="' + (pg.lang === l.id) + '">' + l.label + '</button>';
      }).join('') +
      '</div></div><div id="pg-code"></div><p class="small muted" style="margin:0;padding:0 14px 12px">Credentials are placeholders. cURL, TypeScript and Node.js are server code (secret key); JavaScript is browser code (publishable key).</p></div>' +
      '</div></div>';

    // inputs
    host.querySelectorAll('[data-group]').forEach(function (el) {
      el.addEventListener('input', function () {
        (el.dataset.group === 'path' ? pg.pathValues : pg.queryValues)[el.dataset.name] = el.value;
        updateUrlAndCode();
      });
    });
    host.querySelectorAll('[data-vendor-pick]').forEach(function (el) {
      el.addEventListener('change', function () {
        if (!el.value) return;
        pg.pathValues[el.dataset.vendorPick] = el.value;
        var input = document.getElementById('pg-path-' + el.dataset.vendorPick);
        if (input) input.value = el.value;
        updateUrlAndCode();
      });
    });
    host.querySelectorAll('[data-hdr-name]').forEach(function (el) {
      el.addEventListener('input', function () {
        pg.headers[+el.dataset.hdrName].name = el.value;
        updateUrlAndCode();
      });
    });
    host.querySelectorAll('[data-hdr-value]').forEach(function (el) {
      el.addEventListener('input', function () {
        pg.headers[+el.dataset.hdrValue].value = el.value;
        updateUrlAndCode();
      });
    });
    host.querySelectorAll('[data-hdr-remove]').forEach(function (el) {
      el.addEventListener('click', function () {
        pg.headers.splice(+el.dataset.hdrRemove, 1);
        renderPlaygroundRequest();
      });
    });
    host.querySelectorAll('[data-open-connect]').forEach(function (el) {
      el.addEventListener('click', function (e) {
        e.preventDefault();
        openConnect();
      });
    });
    bind('#pg-add-header', 'click', function () {
      pg.headers.push({ name: '', value: '' });
      renderPlaygroundRequest();
    });
    bind('#pg-session', 'change', function (e) {
      pg.sendSession = e.target.checked;
      renderPlaygroundRequest();
    });
    bind('#pg-body', 'input', function (e) {
      pg.body = e.target.value;
      checkBody();
      updateUrlAndCode();
    });
    bind('#pg-format', 'click', function () {
      try {
        pg.body = JSON.stringify(JSON.parse(pg.body), null, 2);
        document.getElementById('pg-body').value = pg.body;
        checkBody();
        updateUrlAndCode();
      } catch (e) {
        checkBody();
      }
    });
    bind('#pg-send', 'click', send);
    bind('#pg-clear', 'click', function () {
      pg.pathValues = defaultPathValues(op);
      pg.queryValues = {};
      pg.headers = [];
      pg.body = L.sampleBody(state.spec, op);
      pg.response = null;
      pg.view = 'documented';
      renderPlaygroundRequest();
    });
    document.querySelectorAll('#pg-langs button').forEach(function (b) {
      b.addEventListener('click', function () {
        pg.lang = b.dataset.lang;
        document.querySelectorAll('#pg-langs button').forEach(function (x) {
          x.setAttribute('aria-selected', String(x === b));
        });
        updateUrlAndCode();
      });
    });
    checkBody();
    updateUrlAndCode();
    renderResponse();
  }

  function checkBody() {
    var msg = document.getElementById('pg-body-msg');
    if (!msg) return true;
    var body = state.pg.body.trim();
    if (!body) {
      msg.textContent = '';
      return true;
    }
    try {
      JSON.parse(body);
      msg.textContent = 'Valid JSON';
      msg.style.color = 'var(--ok)';
      return true;
    } catch (e) {
      msg.textContent = 'Not valid JSON: ' + e.message;
      msg.style.color = 'var(--err)';
      return false;
    }
  }

  function updateUrlAndCode() {
    var pg = state.pg;
    var url = currentUrl();
    document.getElementById('pg-url').innerHTML =
      '<span class="method ' + pg.op.method + '">' + pg.op.method + '</span><span><span class="host">' + esc(ORIGIN) + '</span>' + esc(url) + '</span>';
    var code = L.generateCode(pg.lang, {
      method: pg.op.method,
      url: ORIGIN + url,
      body: pg.op.body && pg.op.body.mediaType === 'application/json' ? pg.body : undefined,
      bearer: pg.op.access.bearer || (signedIn() && pg.sendSession),
      headers: customHeaders(),
    });
    document.getElementById('pg-code').innerHTML =
      '<div class="code" style="margin:0;border:0;border-radius:0"><button type="button" class="copy" data-copy>' +
      COPY_ICON +
      'Copy</button><pre><code>' +
      L.highlight(code, pg.lang) +
      '</code></pre></div>';
  }

  function send() {
    var pg = state.pg;
    var op = pg.op;
    var url;
    try {
      url = L.buildPath(op.path, pg.pathValues, pg.queryValues);
    } catch (e) {
      toast(e.message);
      if (e.missing && e.missing[0]) {
        var el = document.getElementById('pg-path-' + e.missing[0]);
        if (el) el.focus();
      }
      return;
    }
    var missingQuery = op.queryParams.filter(function (p) {
      return p.required && !String(pg.queryValues[p.name] || '').trim();
    });
    if (missingQuery.length) {
      toast('Fill in ' + missingQuery.map(function (p) { return p.name; }).join(', '));
      return;
    }
    var hasBody = op.body && op.body.mediaType === 'application/json' && pg.body.trim() !== '';
    if (hasBody && !checkBody()) {
      toast('The body is not valid JSON');
      return;
    }
    pg.sending = true;
    renderPlaygroundRequest();
    var useSession = signedIn() && pg.sendSession;
    (useSession ? freshToken() : Promise.resolve())
      .then(function () {
        var headers = Object.assign({ Accept: 'application/json' }, customHeaders(), authHeaders(signedIn() && pg.sendSession));
        if (hasBody) headers['Content-Type'] = 'application/json';
        var controller = new AbortController();
        var timer = setTimeout(function () {
          controller.abort();
        }, 30000);
        var started = performance.now();
        return fetch(url, {
          method: op.method,
          headers: headers,
          body: hasBody ? pg.body : undefined,
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'manual',
          referrerPolicy: 'no-referrer',
          signal: controller.signal,
        })
          .then(function (res) {
            return res.text().then(function (text) {
              clearTimeout(timer);
              var hdrs = [];
              res.headers.forEach(function (v, k) {
                hdrs.push([k, v]);
              });
              hdrs.sort(function (a, b) {
                return a[0] < b[0] ? -1 : 1;
              });
              var json;
              try {
                json = text ? JSON.parse(text) : null;
              } catch (e) {
                json = undefined;
              }
              return {
                status: res.status,
                statusText: res.statusText,
                ms: Math.round(performance.now() - started),
                headers: hdrs,
                text: text,
                json: json,
                size: new Blob([text]).size,
                method: op.method,
                url: url,
              };
            });
          })
          .catch(function (err) {
            clearTimeout(timer);
            return {
              status: 0,
              statusText: err.name === 'AbortError' ? 'Timed out after 30 s' : 'Network error',
              ms: Math.round(performance.now() - started),
              headers: [],
              text: '',
              json: null,
              size: 0,
              method: op.method,
              url: url,
            };
          });
      })
      .then(function (result) {
        pg.sending = false;
        pg.response = result;
        pg.view = 'live';
        pg.respTab = 'body';
        // A rejected token: the session is over
        if (result.status === 401 && useSession && result.json && result.json.errorCode === 'HTTP_401') {
          clearSession();
          connectionChanged();
          toast('Your session is no longer valid: sign in again');
          return;
        }
        renderPlaygroundRequest();
      });
  }

  function renderResponse() {
    var pg = state.pg;
    var host = document.getElementById('pg-response');
    if (!host) return;
    var sample = L.documentedResponse(state.spec, pg.op);
    var tabs =
      '<div class="tabs" role="tablist">' +
      '<button type="button" role="tab" data-view="live" aria-selected="' +
      (pg.view === 'live') +
      '">Live response</button>' +
      '<button type="button" role="tab" data-view="documented" aria-selected="' +
      (pg.view === 'documented') +
      '">Documented example</button></div>';
    var body;
    if (pg.view === 'live') {
      var r = pg.response;
      if (!r) {
        body = '<div class="empty-state">Send the request to see the live response: status, headers, body and timing.</div>';
      } else {
        var info = L.statusInfo(r.status, r.json);
        var reqId = (r.headers.filter(function (h) {
          return h[0] === 'x-request-id';
        })[0] || [])[1];
        var retry = (r.headers.filter(function (h) {
          return h[0] === 'retry-after';
        })[0] || [])[1];
        body =
          '<div class="resp-summary"><span class="kind-tag live">Live</span><span class="status-pill ' +
          info.tone +
          '">' +
          (r.status || '\u2014') +
          ' ' +
          esc(r.statusText || '') +
          '</span><strong>' +
          esc(info.title) +
          '</strong><span class="muted small">' +
          r.ms +
          ' ms \u00b7 ' +
          L.formatBytes(r.size) +
          '</span>' +
          (reqId ? '<span class="muted small mono">request ' + esc(reqId) + '</span>' : '') +
          '</div>' +
          (info.hint || retry
            ? '<div class="hint-box ' + (info.tone === 'error' ? 'error' : 'warn') + '">' + esc(info.hint) + (retry ? ' Retry after ' + esc(retry) + ' s.' : '') + '</div>'
            : '') +
          '<div class="panel-head" style="border-top:0"><div class="tabs" role="tablist">' +
          '<button type="button" role="tab" data-resp-tab="body" aria-selected="' +
          (pg.respTab === 'body') +
          '">Body</button><button type="button" role="tab" data-resp-tab="headers" aria-selected="' +
          (pg.respTab === 'headers') +
          '">Headers (' +
          r.headers.length +
          ')</button></div>' +
          (pg.respTab === 'body' && r.text ? '<button type="button" class="copy" id="pg-copy-resp">' + COPY_ICON + 'Copy</button>' : '') +
          '</div>' +
          (pg.respTab === 'headers'
            ? '<table class="kv-table" style="margin:0;border:0;border-radius:0">' +
              r.headers
                .map(function (h) {
                  return '<tr><td>' + esc(h[0]) + '</td><td>' + esc(h[1]) + '</td></tr>';
                })
                .join('') +
              '</table>'
            : r.json !== undefined && r.json !== null
              ? '<div class="json-view">' + jsonTree(r.json) + '</div>'
              : '<pre class="json-view">' + esc(r.text || '(empty body)') + '</pre>');
      }
    } else if (sample && sample.kind !== 'none') {
      var label = {
        recorded: 'Recorded from a real call' + (sample.summary ? ': ' + sample.summary : ''),
        documented: 'Example from the documentation',
        schema: 'Built from the response schema (values are placeholders)',
      }[sample.kind];
      body =
        '<div class="resp-summary"><span class="kind-tag sample">Sample</span><span class="status-pill info">' +
        sample.status +
        '</span><span class="muted small">' +
        esc(label) +
        '</span></div><div class="json-view">' +
        jsonTree(sample.value) +
        '</div>';
    } else {
      body =
        '<div class="empty-state">The documentation has no example response for this endpoint yet' +
        (sample ? ' (it answers ' + sample.status + ')' : '') +
        '. Send the request to see the real one.</div>';
    }
    host.innerHTML = '<div class="panel-head"><h3>Response</h3>' + tabs + '</div>' + body;
    host.querySelectorAll('[data-view]').forEach(function (b) {
      b.addEventListener('click', function () {
        pg.view = b.dataset.view;
        renderResponse();
      });
    });
    host.querySelectorAll('[data-resp-tab]').forEach(function (b) {
      b.addEventListener('click', function () {
        pg.respTab = b.dataset.respTab;
        renderResponse();
      });
    });
    bind('#pg-copy-resp', 'click', function () {
      var r = pg.response;
      copyText(r.json !== undefined && r.json !== null ? JSON.stringify(r.json, null, 2) : r.text, 'Response');
    });
  }

  /** Collapsible, highlighted JSON. Big or deep branches start closed. */
  function jsonTree(value) {
    var count = 0;
    function prim(v) {
      if (v === null) return '<span class="tok-literal">null</span>';
      if (typeof v === 'string') return '<span class="tok-string">' + esc(JSON.stringify(v)) + '</span>';
      if (typeof v === 'number') return '<span class="tok-number">' + esc(String(v)) + '</span>';
      if (typeof v === 'boolean') return '<span class="tok-literal">' + v + '</span>';
      return esc(String(v));
    }
    function node(key, v, depth, last) {
      count++;
      var k = key === null ? '' : '<span class="tok-key">' + esc(JSON.stringify(key)) + '</span><span class="tok-punct">: </span>';
      var comma = last ? '' : '<span class="tok-punct">,</span>';
      if (v === null || typeof v !== 'object') return '<div class="line">' + k + prim(v) + comma + '</div>';
      var isArr = Array.isArray(v);
      var keys = isArr ? v : Object.keys(v);
      var open = isArr ? '[' : '{';
      var close = isArr ? ']' : '}';
      if (!keys.length) return '<div class="line">' + k + '<span class="tok-punct">' + open + close + '</span>' + comma + '</div>';
      var startOpen = depth < 2 && count < 400 && !(isArr && v.length > 50);
      var children = (isArr ? v : Object.keys(v))
        .map(function (item, i) {
          return isArr ? node(null, item, depth + 1, i === v.length - 1) : node(item, v[item], depth + 1, i === keys.length - 1);
        })
        .join('');
      return (
        '<details' +
        (startOpen ? ' open' : '') +
        '><summary>' +
        k +
        '<span class="tok-punct">' +
        open +
        '</span> <span class="count">' +
        keys.length +
        (isArr ? ' items' : ' keys') +
        ' ' +
        close +
        '</span></summary>' +
        children +
        '<div><span class="tok-punct">' +
        close +
        '</span>' +
        comma +
        '</div></details>'
      );
    }
    return node(null, value, 0, true);
  }

  // ------------------------------------------------------------------
  // Mobile menu
  // ------------------------------------------------------------------

  function closeSidebar() {
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('menu-btn').setAttribute('aria-expanded', 'false');
  }

  function initMenu() {
    var btn = document.getElementById('menu-btn');
    btn.addEventListener('click', function () {
      var sb = document.getElementById('sidebar');
      var open = !sb.classList.contains('open');
      sb.classList.toggle('open', open);
      btn.setAttribute('aria-expanded', String(open));
    });
  }

  // ------------------------------------------------------------------
  // Start
  // ------------------------------------------------------------------

  function start() {
    initTheme();
    initSearch();
    initMenu();
    document.getElementById('connect-btn').addEventListener('click', openConnect);
    var cdlg = document.getElementById('connect-dialog');
    cdlg.addEventListener('click', function (e) {
      if (e.target === cdlg) cdlg.close();
    });
    connectionChanged();
    route();
    fetch(BASE_PATH + '/openapi.json', { credentials: 'omit', cache: 'no-cache' })
      .then(function (r) {
        return r.json();
      })
      .then(function (spec) {
        state.spec = spec;
        state.ops = L.operationsFromSpec(spec);
        state.ops.forEach(function (o) {
          state.opById[o.id] = o;
        });
        buildSearch();
        if (location.pathname.indexOf(BASE_PATH + '/reference') !== 0) route();
        else updateTryLink();
      })
      .catch(function () {
        toast('The API description could not load');
      });
  }

  start();
})();
