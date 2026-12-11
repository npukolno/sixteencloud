import { t, getScriptTranslations } from '../../shared/i18n';

export function getGeoBypassOverlayHTML(): string {
  return `
    <div class="sc-overlay-header">
      <h2>${t('geo.title')}</h2>
    </div>
    <div class="sc-overlay-body">
      <div class="sc-overlay-toggle">
        <span class="sc-overlay-toggle-label">${t('geo.enable')}</span>
        <label class="sc-overlay-switch">
          <input type="checkbox" id="sc-geo-toggle" checked>
          <span class="sc-overlay-switch-slider"></span>
        </label>
      </div>

      <div class="sc-overlay-status" id="sc-geo-status">
        <span class="sc-overlay-status-dot gray" id="sc-geo-status-dot"></span>
        <span class="sc-overlay-status-text" id="sc-geo-status-text">${t('geo.no_proxy')}</span>
      </div>

      <div class="sc-overlay-group">
        <div class="sc-overlay-toggle">
          <span class="sc-overlay-toggle-label">${t('net.antidpi_enable')}</span>
          <label class="sc-overlay-switch">
            <input type="checkbox" id="sc-net-antidpi">
            <span class="sc-overlay-switch-slider"></span>
          </label>
        </div>
        <div class="sc-overlay-hint">${t('net.antidpi_hint')}</div>
        <span class="sc-overlay-label">${t('net.method')}</span>
        <select class="sc-overlay-select" id="sc-net-method">
          <option value="auto">${t('net.method_auto')}</option>
          <option value="alias">${t('net.method_alias')}</option>
          <option value="both">${t('net.method_both')}</option>
          <option value="tlsrec">${t('net.method_tlsrec')}</option>
          <option value="split">${t('net.method_split')}</option>
        </select>
        <span class="sc-overlay-label">${t('net.scope')}</span>
        <select class="sc-overlay-select" id="sc-net-scope">
          <option value="soundcloud">${t('net.scope_soundcloud')}</option>
          <option value="all">${t('net.scope_all')}</option>
        </select>
      </div>

      <div class="sc-overlay-group">
        <span class="sc-overlay-label">${t('net.doh_title')}</span>
        <select class="sc-overlay-select" id="sc-net-doh-mode">
          <option value="automatic">${t('net.doh_automatic')}</option>
          <option value="secure">${t('net.doh_secure')}</option>
          <option value="off">${t('net.doh_off')}</option>
        </select>
        <div id="sc-net-doh-server" class="sc-overlay-subgroup">
        <span class="sc-overlay-label">${t('net.doh_server')}</span>
        <select class="sc-overlay-select" id="sc-net-doh-provider">
          <option value="cloudflare">Cloudflare</option>
          <option value="google">Google</option>
          <option value="quad9">Quad9</option>
          <option value="adguard">AdGuard</option>
          <option value="custom">${t('net.doh_custom')}</option>
        </select>
        <input type="text" class="sc-overlay-input" id="sc-net-doh-custom" placeholder="https://dns.example/dns-query" hidden>
        </div>
        <div class="sc-overlay-hint">${t('net.doh_hint')}</div>
      </div>

      <div class="sc-overlay-group">
        <button class="sc-overlay-btn sc-overlay-btn-secondary sc-overlay-btn-full" id="sc-net-test">${t('net.test')}</button>
        <div id="sc-net-result" class="sc-overlay-hint" role="status" aria-live="polite" style="white-space: pre-line;"></div>
      </div>

      <div class="sc-overlay-group">
        <span class="sc-overlay-label">${t('geo.vpn_title')}</span>
        <div class="sc-overlay-hint">${t('geo.vpn_hint')}</div>
      </div>

      <div class="sc-overlay-group">
        <span class="sc-overlay-label">${t('geo.target_country')}</span>
        <select class="sc-overlay-select" id="sc-geo-country">
          <option value="US" selected>${t('geo.us')}</option>
          <option value="GB">${t('geo.gb')}</option>
          <option value="DE">${t('geo.de')}</option>
          <option value="FR">${t('geo.fr')}</option>
          <option value="JP">${t('geo.jp')}</option>
          <option value="CA">${t('geo.ca')}</option>
          <option value="AU">${t('geo.au')}</option>
          <option value="NL">${t('geo.nl')}</option>
          <option value="SE">${t('geo.se')}</option>
          <option value="BR">${t('geo.br')}</option>
        </select>
        <div class="sc-overlay-hint">${t('geo.lang_hint')}</div>
      </div>

      <div class="sc-overlay-group">
        <span class="sc-overlay-label">${t('geo.proxy_label')}</span>
        <input type="text" class="sc-overlay-input" id="sc-geo-proxy" placeholder="${t('geo.proxy_placeholder')}">
        <div class="sc-overlay-hint">${t('geo.proxy_hint')}</div>
        <div style="display: flex; gap: 8px; margin-top: 10px;">
          <button class="sc-overlay-btn sc-overlay-btn-primary" id="sc-geo-apply" style="flex:1">${t('geo.apply_reload')}</button>
          <button class="sc-overlay-btn sc-overlay-btn-secondary" id="sc-geo-test">${t('geo.test')}</button>
        </div>
      </div>

      <div id="sc-geo-test-result" class="sc-overlay-status" style="display: none;">
        <span class="sc-overlay-status-dot gray" id="sc-geo-test-dot"></span>
        <span class="sc-overlay-status-text" id="sc-geo-test-text"></span>
      </div>

      <div class="sc-overlay-group" style="margin-top: 12px;">
        <button class="sc-overlay-btn sc-overlay-btn-danger sc-overlay-btn-full" id="sc-geo-clear" style="display:none;">${t('geo.remove_proxy')}</button>
      </div>
    </div>
  `;
}

export function getGeoBypassOverlayScript(): string {
  const _tr = JSON.stringify(getScriptTranslations([
    'geo.disabled', 'geo.proxy_active', 'geo.header_only', 'geo.applying',
    'geo.applied', 'geo.apply_reload', 'geo.testing', 'geo.reachable',
    'geo.unreachable', 'geo.test_failed', 'net.testing', 'net.dns', 'net.direct', 'net.via_antidpi',
    'net.verdict_ok', 'net.verdict_antidpi', 'net.verdict_blocked', 'net.verdict_dns', 'net.verdict_audio', 'net.audio', 'net.routes', 'net.strategy_none', 'net.strategy_alias', 'net.strategy_tlsrec', 'net.strategy_split', 'net.strategy_both', 'net.strategy_blocked', 'net.saved', 'net.invalid_doh',
  ]));
  return `
    (function() {
      const panel = document.querySelector('[data-overlay="geo-bypass"]');
      if (!panel || panel.dataset.initialized) return;
      panel.dataset.initialized = 'true';

      var _tr = ${_tr};
      function _t(k, p) { var s = _tr[k] || k; if (p) { for (var pk in p) s = s.replace('{' + pk + '}', p[pk]); } return s; }

      const api = window.sixteenCloud;
      if (!api) return;

      const toggle = panel.querySelector('#sc-geo-toggle');
      const countrySelect = panel.querySelector('#sc-geo-country');
      const proxyInput = panel.querySelector('#sc-geo-proxy');
      const applyBtn = panel.querySelector('#sc-geo-apply');
      const testBtn = panel.querySelector('#sc-geo-test');
      const clearBtn = panel.querySelector('#sc-geo-clear');
      const statusDot = panel.querySelector('#sc-geo-status-dot');
      const statusText = panel.querySelector('#sc-geo-status-text');
      const testResult = panel.querySelector('#sc-geo-test-result');
      const testDot = panel.querySelector('#sc-geo-test-dot');
      const testText = panel.querySelector('#sc-geo-test-text');

      const antiDpi = panel.querySelector('#sc-net-antidpi');
      const method = panel.querySelector('#sc-net-method');
      const scope = panel.querySelector('#sc-net-scope');
      const dohMode = panel.querySelector('#sc-net-doh-mode');
      const dohProvider = panel.querySelector('#sc-net-doh-provider');
      const dohCustom = panel.querySelector('#sc-net-doh-custom');
      const netTest = panel.querySelector('#sc-net-test');
      const netResult = panel.querySelector('#sc-net-result');

      api.storeGet('network').then(function(net) {
        if (!net) return;
        antiDpi.checked = !!net.antiDpi;
        method.value = net.antiDpiMethod || 'auto';
        scope.value = net.antiDpiScope || 'soundcloud';
        dohMode.value = net.dohMode || 'automatic';
        dohProvider.value = net.dohProvider || 'cloudflare';
        dohCustom.value = net.dohCustom || '';
        dohCustom.hidden = dohProvider.value !== 'custom';
        paintDohServer();
      });
      // The server only matters while DNS over HTTPS is on.
      function paintDohServer() { panel.querySelector('#sc-net-doh-server').hidden = dohMode.value === 'off'; }

      function saveNetwork(key, value, reload) {
        return api.storeSet('network.' + key, value).then(function() { return api.networkApply(); }).then(function() {
          netResult.textContent = _t('net.saved');
          if (reload) setTimeout(function() { window.location.reload(); }, 300);
        }).catch(function() { netResult.textContent = _t('net.invalid_doh'); });
      }

      antiDpi.addEventListener('change', function() { saveNetwork('antiDpi', antiDpi.checked, true); });
      method.addEventListener('change', function() { saveNetwork('antiDpiMethod', method.value, false); });
      scope.addEventListener('change', function() { saveNetwork('antiDpiScope', scope.value, antiDpi.checked); });
      dohMode.addEventListener('change', function() { paintDohServer(); saveNetwork('dohMode', dohMode.value, false); });
      dohProvider.addEventListener('change', function() {
        dohCustom.hidden = dohProvider.value !== 'custom';
        if (dohProvider.value !== 'custom' || dohCustom.value.trim()) saveNetwork('dohProvider', dohProvider.value, false);
      });
      dohCustom.addEventListener('change', function() {
        api.storeSet('network.dohCustom', dohCustom.value.trim())
          .then(function() { return saveNetwork('dohProvider', 'custom', false); })
          .catch(function() { netResult.textContent = _t('net.invalid_doh'); });
      });

      function hostOf(url) { try { return new URL(url).hostname; } catch (e) { return url; } }
      function describe(list) {
        return list.map(function(p) {
          return '  ' + hostOf(p.url) + ': ' + (p.ok ? 'OK, ' + p.ms + ' ms (HTTP ' + p.status + ')' : (p.error || 'error'));
        }).join('\\n');
      }
      netTest.addEventListener('click', function() {
        netTest.disabled = true;
        netResult.textContent = _t('net.testing');
        api.networkTest().then(function(r) {
          var allOk = function(list) { return list.every(function(p) { return p.ok; }); };
          var pagesOk = allOk(r.direct) || allOk(r.antiDpi);
          var verdict = !r.dns.ok ? 'net.verdict_dns'
            : allOk(r.direct) && r.audio.ok ? 'net.verdict_ok'
            : !allOk(r.direct) && allOk(r.antiDpi) && !antiDpi.checked ? 'net.verdict_antidpi'
            : pagesOk && !r.audio.ok ? 'net.verdict_audio'
            : pagesOk ? 'net.verdict_ok' : 'net.verdict_blocked';
          netResult.textContent = _t(verdict) + '\\n\\n' +
            _t('net.dns') + ': ' + (r.dns.ok ? (r.dns.address || 'OK') + ', ' + r.dns.ms + ' ms' : (r.dns.error || 'error')) + '\\n' +
            _t('net.direct') + ':\\n' + describe(r.direct) + '\\n' + _t('net.via_antidpi') + ':\\n' + describe(r.antiDpi) + '\\n' +
            _t('net.audio') + ': ' + (r.audio.ok ? 'OK, ' + r.audio.ms + ' ms' : (r.audio.error || 'error')) +
            (Object.keys(r.routes || {}).length ? '\\n' + _t('net.routes') + ':\\n' + Object.keys(r.routes).map(function(host) {
              return '  ' + host + ': ' + _t('net.strategy_' + (r.routes[host] || 'blocked'));
            }).join('\\n') : '');
        }).catch(function(e) {
          netResult.textContent = String(e && e.message || e);
        }).finally(function() { netTest.disabled = false; });
      });

      // Load state
      api.storeGet('geoBypass').then(function(state) {
        if (!state) return;
        toggle.checked = state.enabled;
        countrySelect.value = state.spoofCountry || 'US';
        proxyInput.value = state.proxyUrl || '';
        updateStatus(state.enabled, state.proxyUrl, state.spoofCountry);
      });

      function updateStatus(enabled, proxyUrl, country) {
        if (window.__scStatusSet) window.__scStatusSet('geo', { enabled: !!enabled, proxy: !!proxyUrl, country: String(country || '') });
        if (!enabled) {
          statusDot.className = 'sc-overlay-status-dot gray';
          statusText.textContent = _t('geo.disabled');
          clearBtn.style.display = 'none';
        } else if (proxyUrl) {
          statusDot.className = 'sc-overlay-status-dot green';
          statusText.textContent = _t('geo.proxy_active', {country: country});
          clearBtn.style.display = 'block';
        } else {
          statusDot.className = 'sc-overlay-status-dot yellow';
          statusText.textContent = _t('geo.header_only');
          clearBtn.style.display = 'none';
        }
      }

      toggle.addEventListener('change', function() {
        api.storeSet('geoBypass.enabled', toggle.checked);
        updateStatus(toggle.checked, proxyInput.value.trim(), countrySelect.value);
      });

      applyBtn.addEventListener('click', function() {
        var proxy = proxyInput.value.trim();
        var country = countrySelect.value;
        applyBtn.disabled = true;
        applyBtn.textContent = _t('geo.applying');
        api.geoSetProxy(proxy, country).then(function() {
          updateStatus(toggle.checked, proxy, country);
          applyBtn.textContent = _t('geo.applied');
          setTimeout(function() {
            window.location.reload();
          }, 500);
          setTimeout(function() {
            applyBtn.disabled = false;
            applyBtn.textContent = _t('geo.apply_reload');
          }, 2000);
        }).catch(function(e) {
          applyBtn.disabled = false;
          applyBtn.textContent = _t('geo.apply_reload');
          testResult.style.display = 'flex';
          testDot.className = 'sc-overlay-status-dot red';
          testText.textContent = String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        });
      });

      clearBtn.addEventListener('click', function() {
        proxyInput.value = '';
        api.geoSetProxy('', countrySelect.value).then(function() {
          updateStatus(toggle.checked, '', countrySelect.value);
          window.location.reload();
        });
      });

      testBtn.addEventListener('click', function() {
        testResult.style.display = 'flex';
        testDot.className = 'sc-overlay-status-dot yellow';
        testText.textContent = _t('geo.testing');
        var proxy = proxyInput.value.trim();
        api.geoTestProxy(proxy).then(function(ok) {
          testDot.className = 'sc-overlay-status-dot ' + (ok ? 'green' : 'red');
          testText.textContent = ok ? _t('geo.reachable') : _t('geo.unreachable');
        }).catch(function() {
          testDot.className = 'sc-overlay-status-dot red';
          testText.textContent = _t('geo.test_failed');
        });
      });
    })();
  `;
}
