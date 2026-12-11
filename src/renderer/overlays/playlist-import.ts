import { t, getScriptTranslations } from '../../shared/i18n';
import fs from 'fs';
import path from 'path';
import { IMPORT_SERVICES, type ImportService } from '../../shared/import-services';

/**
 * Every service gets the same 36 px rounded tile. A full app icon (Apple
 * Music, Zvuk) fills it; any other icon or glyph sits on the brand colour.
 * The card itself stays neutral, so six brand colours do not compete.
 */
function serviceLogo(service: ImportService): string {
  if (service.icon) {
    try {
      const svg = fs.readFileSync(path.join(__dirname, '../../../assets/brands', service.icon));
      const app = !service.logoBg;
      return `<span class="sc-imp-service-logo${app ? ' app' : ''}"${app ? '' : ` style="background:${service.logoBg}"`}>` +
        `<img src="data:image/svg+xml;base64,${svg.toString('base64')}" alt=""></span>`;
    } catch { /* fall back to the glyph */ }
  }
  return `<span class="sc-imp-service-logo" style="background:${service.color};color:${service.ink}">` +
    `<svg viewBox="0 0 24 24" aria-hidden="true">${service.logo}</svg></span>`;
}

const LOGOUT_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 17l-5-5 5-5"/><path d="M5 12h11"/></svg>';

export function getImportOverlayHTML(): string {
  return `
    <div class="sc-overlay-header">
      <h2>${t('import.title')}</h2>
    </div>
    <div class="sc-overlay-body">
      <ol class="sc-imp-steps" id="sc-imp-steps">
        <li data-step="1" aria-current="step"><span>1</span>${t('import.step_source')}</li>
        <li data-step="2"><span>2</span>${t('import.step_match')}</li>
        <li data-step="3"><span>3</span>${t('import.step_create')}</li>
      </ol>

      <div class="sc-overlay-group">
        <span class="sc-overlay-label">${t('import.accounts_title')}</span>
        <div class="sc-imp-accounts">
          ${IMPORT_SERVICES.map(service => `
          <div class="sc-imp-service" data-service="${service.id}">
            <div class="sc-imp-service-head">
              ${serviceLogo(service)}
              <span class="sc-imp-service-text"><span class="sc-imp-service-name">${service.name}</span><span class="sc-imp-service-state">${t('import.not_connected')}</span></span>
              <button type="button" class="sc-imp-logout" data-action="logout" aria-label="${t('import.logout')}" title="${t('import.logout')}" hidden>${LOGOUT_ICON}</button>
            </div>
            <div class="sc-imp-service-actions">
              <button type="button" class="sc-overlay-btn sc-overlay-btn-secondary" data-action="main">${t('import.connect')}</button>
              <button type="button" class="sc-overlay-btn sc-overlay-btn-secondary" data-action="likes" hidden>${t('import.likes')}</button>
              <button type="button" class="sc-overlay-btn sc-overlay-btn-secondary" data-action="playlists" hidden>${t('import.playlists')}</button>
            </div>
          </div>`).join('')}
        </div>
        <div class="sc-overlay-hint">${t('import.accounts_hint')}</div>
      </div>

      <div class="sc-imp-or" role="separator"><span>${t('import.or')}</span></div>

      <div class="sc-overlay-group">
        <span class="sc-overlay-label">${t('import.by_link')}</span>
        <textarea id="sc-imp-input" class="sc-overlay-input" rows="3" style="resize: vertical; min-height: 72px;" placeholder="${t('import.placeholder')}"></textarea>
        <div class="sc-overlay-hint">${t('import.sources')}</div>
        <div style="display: flex; gap: 8px; margin-top: 10px;">
          <button class="sc-overlay-btn sc-overlay-btn-primary" id="sc-imp-load" style="flex: 1">${t('import.load')}</button>
          <button class="sc-overlay-btn sc-overlay-btn-secondary" id="sc-imp-file">${t('import.open_file')}</button>
        </div>
      </div>

      <div class="sc-overlay-group" id="sc-imp-window" hidden>
        <div class="sc-overlay-hint">${t('import.window_hint')}</div>
        <div style="display: flex; gap: 8px; margin-top: 8px;">
          <button class="sc-overlay-btn sc-overlay-btn-secondary" id="sc-imp-open-window" style="flex: 1">${t('import.open_window')}</button>
          <button class="sc-overlay-btn sc-overlay-btn-primary" id="sc-imp-from-window" style="flex: 1">${t('import.from_window')}</button>
        </div>
      </div>

      <div class="sc-overlay-hint" id="sc-imp-status" role="status" aria-live="polite"></div>

      <div class="sc-overlay-group sc-imp-stage" id="sc-imp-loaded" hidden>
        <h3 class="sc-imp-stage-title">${t('import.step_match')}</h3>
        <select class="sc-overlay-select" id="sc-imp-playlist" hidden></select>
        <span class="sc-overlay-label">${t('import.name')}</span>
        <input type="text" class="sc-overlay-input" id="sc-imp-name" maxlength="100">
        <div class="sc-overlay-hint" id="sc-imp-summary"></div>
        <ol class="sc-imp-preview" id="sc-imp-preview"></ol>
        <div style="display: flex; gap: 8px; margin-top: 8px;">
          <button class="sc-overlay-btn sc-overlay-btn-primary" id="sc-imp-match" style="flex: 1">${t('import.match')}</button>
          <button class="sc-overlay-btn sc-overlay-btn-secondary" id="sc-imp-cancel" hidden>${t('import.cancel')}</button>
        </div>
        <progress id="sc-imp-progress" max="1" value="0" style="width: 100%; margin-top: 8px;" hidden></progress>
      </div>

      <div class="sc-overlay-group sc-imp-stage" id="sc-imp-results" hidden>
        <h3 class="sc-imp-stage-title">${t('import.step_create')}</h3>
        <div class="sc-overlay-hint" id="sc-imp-counts"></div>
        <div class="sc-overlay-toggle">
          <span class="sc-overlay-toggle-label">${t('import.only_issues')}</span>
          <label class="sc-overlay-switch">
            <input type="checkbox" id="sc-imp-issues">
            <span class="sc-overlay-switch-slider"></span>
          </label>
        </div>
        <ul id="sc-imp-list" class="sc-imp-matches"></ul>
        <span class="sc-overlay-label">${t('import.sharing')}</span>
        <select class="sc-overlay-select" id="sc-imp-sharing">
          <option value="private">${t('import.private')}</option>
          <option value="public">${t('import.public')}</option>
        </select>
        <button class="sc-overlay-btn sc-overlay-btn-primary sc-overlay-btn-full" id="sc-imp-create" style="margin-top: 10px;">${t('import.create')}</button>
        <div style="display: flex; gap: 8px; margin-top: 8px;">
          <button class="sc-overlay-btn sc-overlay-btn-secondary" id="sc-imp-bookmarks" style="flex: 1">${t('import.bookmarks')}</button>
          <button class="sc-overlay-btn sc-overlay-btn-secondary" id="sc-imp-copy" style="flex: 1">${t('import.copy_missing')}</button>
        </div>
      </div>
    </div>
  `;
}

export function getImportOverlayScript(): string {
  const _tr = JSON.stringify(getScriptTranslations([
    'import.loading', 'import.loaded', 'import.limited', 'import.matching', 'import.counts', 'import.skip',
    'import.preview', 'import.creating', 'import.created', 'import.need_auth', 'import.saved_bookmarks', 'import.copied',
    'import.nothing_selected', 'import.needs_window', 'import.window_opened', 'import.collecting', 'import.error',
    'import.status_matched', 'import.status_uncertain', 'import.status_missing', 'import.open_track',
    'import.connect', 'import.connected', 'import.signin_window', 'import.account_opened', 'import.reading', 'import.no_tracks',
    'import.not_connected', 'import.state_unknown', 'import.and_more', 'import.src_web', 'import.src_text', 'import.src_file',
  ]));
  return `
    (function() {
      var panel = document.querySelector('[data-overlay="import"]');
      if (!panel || panel.dataset.initialized) return;
      panel.dataset.initialized = 'true';
      var _tr = ${_tr};
      function _t(k, p) { var s = _tr[k] || k; if (p) { for (var pk in p) s = s.split('{' + pk + '}').join(p[pk]); } return s; }
      var api = window.sixteenCloud;
      if (!api) return;
      var esc = window.__scEscapeHtml;
      var $ = function(id) { return panel.querySelector('#' + id); };
      var input = $('sc-imp-input'), status = $('sc-imp-status'), loaded = $('sc-imp-loaded'), results = $('sc-imp-results');
      var picker = $('sc-imp-playlist'), nameInput = $('sc-imp-name'), summary = $('sc-imp-summary');
      var matchBtn = $('sc-imp-match'), cancelBtn = $('sc-imp-cancel'), progress = $('sc-imp-progress');
      var list = $('sc-imp-list'), counts = $('sc-imp-counts'), issues = $('sc-imp-issues');
      var windowBox = $('sc-imp-window');
      var current = { service: '', playlists: [], index: 0, matches: [] };
      var SERVICES = { spotify: 'Spotify', apple: 'Apple Music', youtube: 'YouTube', deezer: 'Deezer', yandex: 'Yandex Music', vk: 'VK',
        bandcamp: 'Bandcamp', zvuk: 'Zvuk', web: _t('import.src_web'), text: _t('import.src_text'), file: _t('import.src_file') };

      function clock(ms) { if (!ms) return ''; var s = Math.round(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
      function line(t) { return (t.artist ? t.artist + ' - ' : '') + t.title; }
      function setStatus(text) { status.textContent = text || ''; }
      // Where the user is in the three steps: pick a source, check matches, create.
      function setStep(n) {
        panel.querySelectorAll('#sc-imp-steps li').forEach(function(li) {
          var step = Number(li.dataset.step);
          li.classList.toggle('done', step < n);
          if (step === n) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
        });
      }
      function busy(on) { ['sc-imp-load', 'sc-imp-file', 'sc-imp-from-window'].forEach(function(id) { $(id).disabled = on; }); }

      function showLoaded(result) {
        if (!result || result.error) {
          var needsWindow = result && result.code === 'needs-window';
          windowBox.hidden = !needsWindow && !(result && result.code === 'no-tracks');
          setStatus(needsWindow ? _t('import.needs_window') : result && result.code === 'no-tracks' ? _t('import.no_tracks') : _t('import.error', { error: result ? result.error : '?' }));
          return;
        }
        if (result.canceled) return;
        current = { service: result.service, playlists: result.playlists, index: 0, matches: [] };
        picker.hidden = result.playlists.length < 2;
        picker.innerHTML = result.playlists.map(function(p, i) { return '<option value="' + i + '">' + esc(p.name || ('#' + (i + 1))) + ' (' + p.tracks.length + ')</option>'; }).join('');
        selectPlaylist(0);
        setStatus(result.limited ? _t('import.limited') : '');
        loaded.hidden = false;
        results.hidden = true;
        setStep(2);
      }

      function selectPlaylist(i) {
        current.index = i;
        var p = current.playlists[i];
        nameInput.value = p.name || '';
        summary.textContent = _t('import.loaded', { count: String(p.tracks.length), source: SERVICES[current.service] || current.service });
        // Show what was read before searching, so a wrong read is visible right away.
        var preview = $('sc-imp-preview');
        var shown = p.tracks.slice(0, 5).map(function(t) {
          return '<li><span class="sc-imp-preview-title">' + esc(t.title) + '</span>' + (t.artist ? '<span class="sc-imp-preview-artist">' + esc(t.artist) + '</span>' : '') + '</li>';
        }).join('');
        preview.innerHTML = shown + (p.tracks.length > 5 ? '<li class="sc-imp-preview-more">' + esc(_t('import.and_more', { count: String(p.tracks.length - 5) })) + '</li>' : '');
        results.hidden = true;
      }
      picker.addEventListener('change', function() { selectPlaylist(Number(picker.value)); });

      $('sc-imp-load').addEventListener('click', function() {
        var value = input.value.trim();
        if (!value) return;
        busy(true); windowBox.hidden = true; setStatus(_t('import.loading'));
        api.importLoad(value).then(showLoaded).catch(function(e) { setStatus(_t('import.error', { error: String(e && e.message || e) })); })
          .finally(function() { busy(false); });
      });
      $('sc-imp-file').addEventListener('click', function() {
        busy(true); setStatus(_t('import.loading'));
        api.importFile().then(function(r) { if (r && r.canceled) setStatus(''); else showLoaded(r); })
          .catch(function(e) { setStatus(_t('import.error', { error: String(e && e.message || e) })); }).finally(function() { busy(false); });
      });
      $('sc-imp-open-window').addEventListener('click', function() {
        api.importOpenWindow(input.value.trim()).then(function(ok) { if (ok) setStatus(_t('import.window_opened')); });
      });
      $('sc-imp-from-window').addEventListener('click', function() {
        busy(true); setStatus(_t('import.collecting'));
        api.importFromWindow().then(showLoaded).catch(function(e) { setStatus(_t('import.error', { error: String(e && e.message || e) })); })
          .finally(function() { busy(false); });
      });

      // Accounts
      var accountCards = panel.querySelectorAll('.sc-imp-service');
      function refreshAccounts() {
        api.importAccounts().then(function(list) {
          (list || []).forEach(function(account) {
            var card = panel.querySelector('.sc-imp-service[data-service="' + account.id + '"]');
            if (!card) return;
            // true: signed in · false: signed out · otherwise the service gives no way to tell.
            var state = account.connected;
            card.classList.toggle('connected', state === true);
            card.querySelector('.sc-imp-service-state').textContent = state === true ? _t('import.connected')
              : state === false ? _t('import.not_connected') : _t('import.state_unknown');
            // Without a way to tell, Likes and Playlists open the service window, where sign-in happens anyway.
            card.querySelector('[data-action="main"]').hidden = state !== false;
            card.querySelector('[data-action="likes"]').hidden = state === false;
            card.querySelector('[data-action="playlists"]').hidden = state === false;
            card.querySelector('[data-action="logout"]').hidden = state !== true;
          });
        }).catch(function() {});
      }
      accountCards.forEach(function(card) {
        card.addEventListener('click', function(event) {
          var button = event.target.closest('button[data-action]');
          if (!button) return;
          var id = card.dataset.service, action = button.dataset.action;
          if (action === 'logout') { api.importAccountLogout(id).then(refreshAccounts); return; }
          var target = action === 'main' ? (card.classList.contains('connected') ? 'likes' : 'login') : action;
          if (target !== 'login') setStatus(_t('import.loading'));
          api.importAccountOpen(id, target).then(function(result) {
            if (result && (result.playlists || result.error)) { showLoaded(result); return; }
            if (result && result.signedIn) { setStatus(_t('import.connected')); refreshAccounts(); return; }
            windowBox.hidden = false;
            setStatus(target === 'login' ? _t('import.window_opened') : _t('import.account_opened'));
          });
        });
      });
      api.onImportAccountsChanged(refreshAccounts);
      api.onImportReading(function(found) { setStatus(_t('import.reading', { count: String(found) })); });
      refreshAccounts();

      var offProgress = api.onImportProgress(function(p) { progress.max = p.total || 1; progress.value = p.done; setStatus(_t('import.matching', { done: String(p.done), total: String(p.total) })); });
      void offProgress;

      matchBtn.addEventListener('click', function() {
        var p = current.playlists[current.index];
        if (!p) return;
        matchBtn.disabled = true; cancelBtn.hidden = false; progress.hidden = false; progress.value = 0;
        setStatus(_t('import.matching', { done: '0', total: String(p.tracks.length) }));
        api.importMatch(p.tracks).then(function(r) {
          if (!r || r.cancelled) { setStatus(''); return; }
          current.matches = r.matches;
          renderMatches();
          results.hidden = false;
          setStep(3);
          setStatus('');
        }).catch(function(e) { setStatus(_t('import.error', { error: String(e && e.message || e) })); })
          .finally(function() { matchBtn.disabled = false; cancelBtn.hidden = true; progress.hidden = true; });
      });
      cancelBtn.addEventListener('click', function() { api.importCancel(); });

      function choice(i) { var sel = list.querySelector('select[data-i="' + i + '"]'); return sel ? sel.value : (current.matches[i].status === 'missing' ? '' : '0'); }
      function chosen() {
        return current.matches.map(function(m, i) { var v = choice(i); return v === '' ? null : m.candidates[Number(v)]; }).filter(Boolean);
      }
      function updateCounts() {
        var c = { matched: 0, uncertain: 0, missing: 0 };
        current.matches.forEach(function(m) { c[m.status]++; });
        counts.textContent = _t('import.counts', { matched: String(c.matched), uncertain: String(c.uncertain), missing: String(c.missing), selected: String(chosen().length) });
      }
      function renderMatches() {
        var only = issues.checked;
        list.innerHTML = current.matches.map(function(m, i) {
          if (only && m.status === 'matched') return '';
          var options = m.candidates.map(function(c, j) {
            return '<option value="' + j + '"' + (j === 0 && m.status !== 'missing' ? ' selected' : '') + '>' +
              esc(c.title + ' · ' + c.artist + (c.durationMs ? ' (' + clock(c.durationMs) + ')' : '') + (c.preview ? ' · ' + _t('import.preview') : '') + ' · ' + Math.round(c.score * 100) + '%') + '</option>';
          }).join('') + '<option value=""' + (m.status === 'missing' ? ' selected' : '') + '>' + esc(_t('import.skip')) + '</option>';
          var meta = [m.source.artist, clock(m.source.durationMs)].filter(Boolean).join(' · ');
          return '<li class="sc-imp-match" data-status="' + m.status + '">' +
            '<div class="sc-imp-match-head">' +
              '<div class="sc-imp-match-src" title="' + esc(line(m.source)) + '"><span class="sc-imp-match-title">' + esc(m.source.title) + '</span>' +
                (meta ? '<span class="sc-imp-match-meta">' + esc(meta) + '</span>' : '') + '</div>' +
              '<span class="sc-imp-badge">' + esc(_t('import.status_' + m.status)) + '</span>' +
              '<button type="button" class="sc-overlay-btn-icon" data-open="' + i + '" title="' + esc(_t('import.open_track')) + '" aria-label="' + esc(_t('import.open_track')) + '" data-sc-icon="open"></button>' +
            '</div>' +
            '<select class="sc-overlay-select" data-i="' + i + '">' + options + '</select></li>';
        }).join('');
        if (window.__scIconify) window.__scIconify(list);
        updateCounts();
      }
      issues.addEventListener('change', renderMatches);
      list.addEventListener('change', updateCounts);
      list.addEventListener('click', function(e) {
        var btn = e.target.closest('[data-open]');
        if (!btn) return;
        var i = Number(btn.dataset.open), v = choice(i), c = v === '' ? null : current.matches[i].candidates[Number(v)];
        if (c && window.__scNavigate) window.__scNavigate(c.url);
      });

      $('sc-imp-create').addEventListener('click', function() {
        var picked = chosen();
        if (!picked.length) { setStatus(_t('import.nothing_selected')); return; }
        var btn = $('sc-imp-create');
        btn.disabled = true; setStatus(_t('import.creating'));
        api.importCreate(nameInput.value.trim() || 'Imported playlist', picked.map(function(c) { return c.id; }), $('sc-imp-sharing').value).then(function(r) {
          if (r && r.urls) setStatus(_t('import.created', { count: String(r.urls.length) }));
          else setStatus(r && r.code === 'auth' ? _t('import.need_auth') : _t('import.error', { error: r ? r.error : '?' }));
        }).catch(function(e) { setStatus(_t('import.error', { error: String(e && e.message || e) })); }).finally(function() { btn.disabled = false; });
      });
      $('sc-imp-bookmarks').addEventListener('click', function() {
        var picked = chosen();
        if (!picked.length) { setStatus(_t('import.nothing_selected')); return; }
        var folder = (nameInput.value.trim() || 'Import').slice(0, 60);
        var added = window.__scBookmarksAdd ? window.__scBookmarksAdd(picked.map(function(c) {
          return { name: c.artist ? c.artist + ' - ' + c.title : c.title, url: c.url, type: 'track', folder: folder, artwork: c.artwork || '' };
        })) : 0;
        setStatus(_t('import.saved_bookmarks', { count: String(added), folder: folder }));
      });
      $('sc-imp-copy').addEventListener('click', function() {
        var missing = current.matches.filter(function(m, i) { return choice(i) === ''; }).map(function(m) { return line(m.source); });
        navigator.clipboard.writeText(missing.join('\\n')).then(function() { setStatus(_t('import.copied', { count: String(missing.length) })); });
      });
    })();
  `;
}
