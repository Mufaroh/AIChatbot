// Nel chat UI: streams answers from /api/chat (Server-Sent Events over a POST).
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const els = {
    app: document.querySelector('.app'),
    sidebar: $('sidebar'), scrim: $('scrim'), menuBtn: $('menuBtn'),
    scroller: $('scroller'), thread: $('thread'), welcome: $('welcome'), welcomeCards: $('welcomeCards'),
    sideSuggestions: $('sideSuggestions'), sources: $('sources'),
    modelBadge: $('modelBadge'), modelName: $('modelName'),
    form: $('composer'), input: $('input'), send: $('send'),
    newChat: $('newChat'), resetTop: $('resetTop'), themeToggle: $('themeToggle'),
  };

  const SUGGESTIONS = [
    { icon: '🚲', title: 'Compare bikes', text: 'What’s the difference between the City and the Trail?' },
    { icon: '📏', title: 'Find my size', text: 'I’m 182 cm tall. Which size City bike should I get?' },
    { icon: '🔋', title: 'Battery warranty', text: 'How long is the battery covered under warranty?' },
    { icon: '📦', title: 'Delivery', text: 'How much does delivery to Durban cost and how long does it take?' },
    { icon: '↩️', title: 'Returns', text: 'Can I return a bike I’ve ridden 50 km?' },
    { icon: '🔧', title: 'Servicing', text: 'How often should I get my e-bike serviced?' },
  ];

  const ICONS = {
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    calendar: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
    tool: '<svg viewBox="0 0 24 24"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/></svg>',
    doc: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>',
    copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg>',
    alert: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>',
  };

  let sessionId = newSessionId();
  let controller = null;
  let lastUserMessage = '';

  // ---------- Setup ----------
  renderSuggestions();
  loadInfo();
  autoGrow();
  els.input.focus();

  els.input.addEventListener('input', () => { autoGrow(); updateSendState(); });
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      els.form.requestSubmit();
    }
  });
  els.form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (controller) { controller.abort(); return; }
    const text = els.input.value.trim();
    if (text) send(text);
  });
  els.newChat.addEventListener('click', resetConversation);
  els.resetTop.addEventListener('click', resetConversation);
  els.themeToggle.addEventListener('click', toggleTheme);
  els.menuBtn.addEventListener('click', () => toggleSidebar(true));
  els.scrim.addEventListener('click', () => toggleSidebar(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleSidebar(false); });

  // ---------- Chat ----------
  async function send(text) {
    lastUserMessage = text;
    els.welcome.hidden = true;
    toggleSidebar(false);
    els.input.value = '';
    autoGrow();

    addUserMessage(text);
    const bot = addBotMessage();
    setBusy(true);

    controller = new AbortController();
    let raw = '';
    let finished = false;

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' },
        body: JSON.stringify({ sessionId, message: text }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new Error(`Server responded with ${res.status}`);

      for await (const { event, data } of readEvents(res.body)) {
        if (event === 'tool') {
          bot.addTool(data);
        } else if (event === 'token') {
          raw += data.text;
          bot.update(raw, true);
        } else if (event === 'error') {
          bot.fail(data.message);
          finished = true;
        } else if (event === 'done') {
          finished = true;
        }
      }
      if (!finished) throw new Error('The connection closed before the answer finished.');
      bot.update(raw, false);
      bot.finish(raw);
    } catch (err) {
      if (err.name === 'AbortError') {
        bot.update(raw, false);
        bot.stopped();
      } else {
        bot.fail(navigator.onLine ? 'Couldn’t reach Nel. Is the server still running?' : 'You appear to be offline.');
        console.error(err);
      }
    } finally {
      controller = null;
      setBusy(false);
      els.input.focus();
    }
  }

  async function* readEvents(body) {
    const reader = body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        let event = 'message', data = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        if (data) yield { event, data: JSON.parse(data) };
      }
    }
  }

  async function resetConversation() {
    if (controller) controller.abort();
    const old = sessionId;
    sessionId = newSessionId();
    fetch('/api/reset', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: old }),
    }).catch(() => {});
    els.thread.querySelectorAll('.msg').forEach((m) => m.remove());
    els.welcome.hidden = false;
    toggleSidebar(false);
    els.input.value = '';
    autoGrow();
    updateSendState();
    els.input.focus();
  }

  // ---------- Rendering ----------
  function addUserMessage(text) {
    const row = el('div', 'msg msg-user');
    const bubble = el('div', 'bubble');
    bubble.textContent = text;
    row.append(bubble);
    els.thread.append(row);
    scrollToBottom(true);
  }

  function addBotMessage() {
    const row = el('div', 'msg msg-bot');
    row.innerHTML = `
      <div class="avatar" aria-hidden="true">N</div>
      <div class="body">
        <div class="name">Nel</div>
        <div class="tools"></div>
        <div class="typing" aria-label="Nel is typing"><span></span><span></span><span></span></div>
        <div class="answer"></div>
        <div class="meta"></div>
      </div>`;
    els.thread.append(row);
    scrollToBottom(true);

    const tools = row.querySelector('.tools');
    const typing = row.querySelector('.typing');
    const answer = row.querySelector('.answer');
    const meta = row.querySelector('.meta');
    let frame = 0;

    return {
      addTool({ plugin, function: fn, arguments: args }) {
        const chip = el('span', 'tool');
        chip.innerHTML = describeTool(plugin, fn, args || {});
        tools.append(chip);
        scrollToBottom();
      },
      update(text, streaming) {
        cancelAnimationFrame(frame);
        const paint = () => {
          if (text) typing.remove();
          answer.innerHTML = renderMarkdown(stripSources(text).text);
          answer.classList.toggle('cursor', streaming);
          appendCursorTarget(answer, streaming);
          scrollToBottom();
        };
        if (streaming) frame = requestAnimationFrame(paint); else paint();
      },
      finish(text) {
        typing.remove();
        const { sources } = stripSources(text);
        for (const s of sources) {
          const chip = el('span', 'source-chip');
          chip.innerHTML = `${ICONS.doc}<span></span>`;
          chip.lastChild.textContent = s;
          chip.title = 'Answer drawn from this knowledge-base document';
          meta.append(chip);
        }
        if (text.trim()) {
          const copy = el('button', 'copy-btn');
          copy.type = 'button';
          copy.innerHTML = `${ICONS.copy}<span>Copy</span>`;
          copy.addEventListener('click', async () => {
            try {
              await navigator.clipboard.writeText(stripSources(text).text.trim());
              copy.innerHTML = `${ICONS.check}<span>Copied</span>`;
              setTimeout(() => { copy.innerHTML = `${ICONS.copy}<span>Copy</span>`; }, 1500);
            } catch { /* clipboard unavailable */ }
          });
          meta.append(copy);
        }
      },
      stopped() {
        typing.remove();
        const note = el('span', 'stopped-note');
        note.textContent = 'Stopped.';
        meta.append(note);
      },
      fail(message) {
        typing.remove();
        answer.classList.remove('cursor');
        const box = el('div', 'error-box');
        box.innerHTML = `${ICONS.alert}<span></span><button type="button">Retry</button>`;
        box.querySelector('span').textContent = message;
        box.querySelector('button').addEventListener('click', () => {
          row.previousElementSibling?.classList.contains('msg-user') && row.previousElementSibling.remove();
          row.remove();
          send(lastUserMessage);
        });
        meta.replaceChildren(box);
        scrollToBottom();
      },
    };
  }

  function appendCursorTarget(answer, streaming) {
    // Put the blinking cursor on the last block element instead of below the answer.
    answer.classList.remove('cursor');
    answer.querySelectorAll('.cursor').forEach((n) => n.classList.remove('cursor'));
    if (!streaming) return;
    let target = answer.lastElementChild;
    while (target && target.lastElementChild && /^(UL|OL|LI)$/.test(target.tagName)) target = target.lastElementChild;
    (target || answer).classList.add('cursor');
  }

  function describeTool(plugin, fn, args) {
    const name = `${plugin || ''}.${fn}`.toLowerCase();
    if (name.endsWith('.search')) {
      const q = el('q'); q.textContent = args.query || '';
      return `${ICONS.search}<span>Searched knowledge base</span>${q.outerHTML}`;
    }
    if (name.endsWith('.today')) return `${ICONS.calendar}<span>Checked today’s date</span>`;
    if (name.endsWith('.days_between')) {
      const q = el('q'); q.textContent = `${args.start ?? '?'} → ${args.end ?? '?'}`;
      return `${ICONS.calendar}<span>Counted days</span>${q.outerHTML}`;
    }
    const q = el('q'); q.textContent = `${plugin}.${fn}`;
    return `${ICONS.tool}<span>Used tool</span>${q.outerHTML}`;
  }

  // Pull "(Source: a.md, b.md)" citations out of the answer so they can be shown as chips.
  function stripSources(text) {
    const sources = new Set();
    const cleaned = text.replace(/\s*\((?:sources?)\s*:\s*([^)]*)\)/gi, (_, list) => {
      list.split(/\s*[,;]\s*|\s+and\s+/).map((s) => s.trim()).filter(Boolean).forEach((s) => sources.add(s));
      return '';
    });
    return { text: cleaned, sources: [...sources] };
  }

  // Small, safe Markdown renderer: everything is HTML-escaped first.
  function renderMarkdown(src) {
    const lines = escapeHtml(src.replace(/\r/g, '')).split('\n');
    let html = '', list = null, para = [];
    const flushPara = () => { if (para.length) { html += `<p>${inline(para.join('<br>'))}</p>`; para = []; } };
    const closeList = () => { if (list) { html += `</${list}>`; list = null; } };

    for (const line of lines) {
      const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
      const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
      const heading = line.match(/^\s*#{1,4}\s+(.*)$/);
      if (bullet || ordered) {
        flushPara();
        const type = bullet ? 'ul' : 'ol';
        if (list !== type) { closeList(); html += `<${type}>`; list = type; }
        html += `<li>${inline((bullet || ordered)[1])}</li>`;
      } else if (heading) {
        flushPara(); closeList();
        html += `<h4>${inline(heading[1])}</h4>`;
      } else if (!line.trim()) {
        flushPara(); closeList();
      } else {
        closeList();
        para.push(line);
      }
    }
    flushPara(); closeList();
    return html;
  }

  function inline(s) {
    return s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/(^|[\s(])([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/g, '$1<a href="mailto:$2">$2</a>');
  }

  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function renderSuggestions() {
    SUGGESTIONS.forEach((s, i) => {
      const card = el('button', 'card');
      card.type = 'button';
      card.style.animationDelay = `${80 + i * 50}ms`;
      card.innerHTML = `<span class="card-icon" aria-hidden="true">${s.icon}</span><span><span class="card-title"></span><span class="card-text"></span></span>`;
      card.querySelector('.card-title').textContent = s.title;
      card.querySelector('.card-text').textContent = s.text;
      card.addEventListener('click', () => { if (!controller) send(s.text); });
      els.welcomeCards.append(card);

      const li = el('li');
      const b = el('button');
      b.type = 'button';
      b.textContent = s.text;
      b.addEventListener('click', () => { if (!controller) send(s.text); });
      li.append(b);
      els.sideSuggestions.append(li);
    });
  }

  async function loadInfo() {
    try {
      const res = await fetch('/api/info');
      const info = await res.json();
      els.modelName.textContent = info.model;
      els.modelBadge.classList.add('online');
      els.sources.replaceChildren(...(info.sources || []).map((s) => {
        const li = el('li');
        li.innerHTML = `${ICONS.doc}<span></span>`;
        li.lastChild.textContent = s;
        return li;
      }));
      if (!info.sources?.length) els.sources.innerHTML = '<li class="muted">No documents indexed</li>';
    } catch {
      els.modelName.textContent = 'offline';
      els.modelBadge.classList.add('offline');
      els.sources.innerHTML = '<li class="muted">Unavailable</li>';
    }
  }

  // ---------- Helpers ----------
  function setBusy(busy) {
    els.app.classList.toggle('busy', busy);
    els.form.classList.toggle('busy', busy);
    els.send.setAttribute('aria-label', busy ? 'Stop' : 'Send');
    updateSendState();
  }

  function updateSendState() {
    els.send.disabled = !controller && !els.input.value.trim();
  }

  function autoGrow() {
    els.input.style.height = 'auto';
    els.input.style.height = `${Math.min(els.input.scrollHeight, 200)}px`;
  }

  function scrollToBottom(force) {
    const s = els.scroller;
    const nearBottom = s.scrollHeight - s.scrollTop - s.clientHeight < 160;
    if (force || nearBottom) s.scrollTop = s.scrollHeight;
  }

  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('nel-theme', next);
  }

  function toggleSidebar(open) {
    els.sidebar.classList.toggle('open', open);
    els.scrim.hidden = !open;
  }

  function newSessionId() {
    return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function el(tag, className) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    return n;
  }
})();
