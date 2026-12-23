// Scorer frame. Runs sandboxed (opaque origin: no cookies, no storage). It accepts the
// authorization only from a certified course-mode origin, and keeps it in memory only.
(function () {
  'use strict';
  var parents = JSON.parse(document.body.getAttribute('data-parents') || '[]');
  var app = document.getElementById('app');
  var parentOrigin = null, authorization = null;

  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { if (attrs[k] != null) e.setAttribute(k, attrs[k]); });
    [].concat(kids || []).forEach(function (c) { if (c != null) e.append(c); });
    return e;
  }
  function show() { app.replaceChildren.apply(app, arguments); }
  function tell(msg) { if (parentOrigin) parent.postMessage(msg, parentOrigin); }
  function post(path, body) {
    return fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'error'); return j; }); });
  }

  // Say hello to whichever certified course-mode origin framed us; only that one receives it.
  parents.forEach(function (o) { parent.postMessage({ type: 'pac-frame-ready' }, o); });

  addEventListener('message', function (ev) {
    if (parents.indexOf(ev.origin) < 0 || ev.source !== parent) return;
    if (!ev.data || ev.data.type !== 'pac-authorization' || authorization) return;
    parentOrigin = ev.origin;
    authorization = String(ev.data.authorization);
    post('/pac/v1/items', { authorization: authorization }).then(render, function () {
      show(el('p', { class: 'error' }, 'This assessment could not be started. Please go back and try again.'));
      tell({ type: 'pac-assessment-error' });
    });
  });

  function render(a) {
    var fields = a.items.map(function (it, i) {
      var name = 'item-' + i, legend = el('legend', {}, (i + 1) + '. ' + it.prompt);
      if (it.kind === 'choice' || it.kind === 'multi_choice') {
        return el('fieldset', {}, [legend].concat(it.choices.map(function (c, j) {
          return el('label', { class: 'opt' }, [el('input', { type: it.kind === 'choice' ? 'radio' : 'checkbox', name: name, value: String(j), required: it.kind === 'choice' ? '' : null }), ' ', c]);
        })));
      }
      if (it.kind === 'numeric') return el('fieldset', {}, [legend, el('input', { type: 'number', step: 'any', name: name, required: '', 'aria-label': it.prompt })]);
      return el('fieldset', {}, [legend, el('input', { type: 'text', name: name, maxlength: String(it.max_length || 40), required: '', autocomplete: 'off', 'aria-label': it.prompt })]);
    });
    var status = el('p', { role: 'status' });
    var button = el('button', { type: 'submit' }, 'Submit answers');
    var form = el('form', {}, fields.concat([button, status]));
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      button.disabled = true;
      status.textContent = 'Sending…';
      var answers = a.items.map(function (it, i) {
        var n = 'item-' + i;
        if (it.kind === 'multi_choice') return { id: it.id, value: [].map.call(form.querySelectorAll('input[name="' + n + '"]:checked'), function (x) { return Number(x.value); }) };
        var v = form.elements[n].value;
        return { id: it.id, value: it.kind === 'short' ? String(v) : Number(v) };
      });
      post('/pac/v1/answers', { authorization: authorization, answers: answers }).then(function (r) {
        authorization = null;
        var right = {};
        (r.item_results || []).forEach(function (x) { right[x.id] = x.correct; });
        show(el('h1', {}, a.title),
          el('p', { class: 'score' }, 'Score: ' + r.score + ' of ' + r.max_score),
          el('ul', {}, a.items.map(function (it, i) { return el('li', {}, (i + 1) + '. ' + (right[it.id] ? 'Correct' : 'Not correct')); })),
          el('p', { class: 'muted' }, 'Your score also goes to your school and will appear in your course.'));
        tell({ type: 'pac-assessment-submitted', score: r.score, max_score: r.max_score });
      }, function () {
        button.disabled = false;
        status.textContent = 'Your answers could not be sent. Please try again.';
      });
    });
    show(el('h1', {}, a.title), form);
  }
}());
