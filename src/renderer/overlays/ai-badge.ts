import { getScriptTranslations } from '../../shared/i18n';
import { scJs } from '../../shared/sc-selectors';

// In-page AI track badge (bottom player bar + track page + feed cards) and
// interactive action popover (skip, allow, auto-skip toggle).

export function getAiBadgeScript(): string {
  const tr = JSON.stringify(getScriptTranslations([
    'ai.badge', 'ai.title', 'ai.skip', 'ai.allow',
    'ai.auto_skip', 'ai.tooltip', 'ai.card_tooltip', 'ai.skipped_toast', 'ai.allowed_toast',
  ]));
  return `
    (function() {
      if (window.__scAiBadge) return;
      window.__scAiBadge = true;
      var api = window.sixteenCloud;
      if (!api || typeof api.onAiState !== 'function') return;

      var _tr = ${tr};
      function _t(k, p) {
        var s = _tr[k] || k;
        if (p) for (var x in p) s = s.replace('{' + x + '}', p[x]);
        return s;
      }

      var SLOT = ${scJs('SOUND_BADGE_SLOT')};
      var ELEMENTS = ${scJs('PLAYER_ELEMENTS')};
      var state = { enabled: false, skipAi: false, current: null, aiPaths: {} };
      var popOpen = false;
      var lastSkippedKey = '';

      function normalizePath(href) {
        if (!href) return '';
        try {
          var p = href.charAt(0) === '/' ? href : new URL(href, location.origin).pathname;
          return p.split('?')[0].split('#')[0].replace(/\\/+$/, '');
        } catch (e) {
          return '';
        }
      }

      function pctOf(prob) {
        if (typeof prob !== 'number' || !isFinite(prob)) return 0;
        return Math.max(1, Math.min(99, Math.round(prob * 100)));
      }

      function toast(msg, kind) {
        if (window.__scToast) window.__scToast(msg, { kind: kind });
      }

      // ---- Player bar badge ----
      var pill = document.createElement('button');
      pill.type = 'button';
      pill.id = 'sc-ai-pill';
      pill.className = 'sc-ai-pill';
      pill.hidden = true;
      pill.innerHTML = '<span class="sc-ai-dot" aria-hidden="true"></span><span class="sc-ai-pill-label">' + _t('ai.badge') + '</span>';

      // ---- Action popover anchored above the badge ----
      var pop = document.createElement('div');
      pop.id = 'sc-ai-popover';
      pop.className = 'sc-ai-popover';
      pop.hidden = true;
      pop.innerHTML =
        '<div class="sc-ai-pop-head">' +
          '<span class="sc-ai-pop-label"><span class="sc-ai-dot" aria-hidden="true"></span>' + _t('ai.title') + '</span>' +
          '<span class="sc-ai-pop-pct" id="sc-ai-pop-pct"></span>' +
        '</div>' +
        '<div class="sc-ai-pop-actions">' +
          '<button type="button" class="sc-overlay-btn sc-overlay-btn-secondary" id="sc-ai-pop-skip">' + _t('ai.skip') + '</button>' +
          '<button type="button" class="sc-overlay-btn sc-overlay-btn-ghost" id="sc-ai-pop-allow">' + _t('ai.allow') + '</button>' +
        '</div>' +
        '<label class="sc-ai-pop-toggle">' +
          '<span>' + _t('ai.auto_skip') + '</span>' +
          '<span class="sc-overlay-switch">' +
            '<input type="checkbox" id="sc-ai-pop-autoskip">' +
            '<span class="sc-overlay-switch-slider"></span>' +
          '</span>' +
        '</label>';

      function ensurePopoverMounted() {
        if (!pop.isConnected && document.body) document.body.appendChild(pop);
      }

      function closePopover() {
        popOpen = false;
        pop.hidden = true;
      }

      function positionPopover() {
        if (!popOpen || pop.hidden || !pill.isConnected) return;
        var rect = pill.getBoundingClientRect();
        var w = pop.offsetWidth || 236;
        var left = Math.max(12, Math.min(window.innerWidth - w - 12, rect.left + rect.width / 2 - w / 2));
        var bottom = Math.max(56, window.innerHeight - rect.top + 10);
        pop.style.left = left + 'px';
        pop.style.bottom = bottom + 'px';
      }

      function renderPopover() {
        var cur = state.current;
        if (!cur || cur.status !== 'ai' || cur.allowed || !state.enabled) {
          closePopover();
          return;
        }
        var pctEl = pop.querySelector('#sc-ai-pop-pct');
        var auto = pop.querySelector('#sc-ai-pop-autoskip');
        if (pctEl) pctEl.textContent = pctOf(cur.prob) + '%';
        if (auto) auto.checked = !!state.skipAi;
        positionPopover();
      }

      pill.addEventListener('click', function(e) {
        e.stopPropagation();
        ensurePopoverMounted();
        popOpen = !popOpen;
        pop.hidden = !popOpen;
        if (popOpen) renderPopover();
      });

      pop.addEventListener('click', function(e) {
        e.stopPropagation();
        var skipBtn = e.target.closest ? e.target.closest('#sc-ai-pop-skip') : null;
        if (skipBtn) {
          closePopover();
          if (window.__scPlayer && typeof window.__scPlayer.next === 'function') window.__scPlayer.next();
          return;
        }
        var allowBtn = e.target.closest ? e.target.closest('#sc-ai-pop-allow') : null;
        if (allowBtn) {
          var cur = state.current;
          closePopover();
          if (cur && cur.path) {
            api.aiAllowTrack(cur.path, true).catch(function() {});
            toast(_t('ai.allowed_toast'), 'success');
          }
        }
      });

      pop.addEventListener('change', function(e) {
        var target = e.target;
        if (target && target.id === 'sc-ai-pop-autoskip') {
          var on = !!target.checked;
          if (typeof window.__scCfgSet === 'function') window.__scCfgSet('skipAi', on);
          else api.storeSet('player.skipAi', on).catch(function() {});
        }
      });

      document.addEventListener('click', function(e) {
        if (!popOpen) return;
        if (e.target !== pill && !pill.contains(e.target) && !pop.contains(e.target)) closePopover();
      });
      window.addEventListener('resize', positionPopover);

      function attachPill() {
        var badge = document.querySelector('.playbackSoundBadge');
        var actions = badge ? badge.querySelector('.playbackSoundBadge__actions') : null;
        if (badge && actions && actions.parentNode === badge) {
          if (pill.parentNode !== badge || pill.nextSibling !== actions) {
            badge.insertBefore(pill, actions);
          }
          return;
        }
        if (pill.isConnected) return;
        var slot = document.querySelector(SLOT);
        if (slot && slot.parentNode) { slot.parentNode.insertBefore(pill, slot.nextSibling); return; }
        var elements = document.querySelector(ELEMENTS);
        if (elements) elements.appendChild(pill);
      }

      function renderPill() {
        attachPill();
        var cur = state.current;
        var show = !!(state.enabled && cur && cur.status === 'ai' && !cur.allowed);
        pill.hidden = !show;
        if (show) {
          var pct = pctOf(cur.prob);
          var tip = _t('ai.tooltip', { pct: pct });
          pill.title = tip;
          pill.setAttribute('aria-label', tip);
        } else if (popOpen) {
          closePopover();
        }
      }

      // ---- Inline tags on the track page hero & feed/playlist cards ----
      function makeTag(pct, withDot) {
        var el = document.createElement('span');
        el.className = 'sc-ai-tag';
        el.setAttribute('data-sc-ai-tag', '1');
        el.innerHTML = (withDot ? '<span class="sc-ai-dot" aria-hidden="true"></span>' : '') + '<span>' + _t('ai.badge') + '</span>';
        el.title = _t('ai.card_tooltip', { pct: pct });
        return el;
      }

      function syncTrackTags() {
        var map = state.enabled && state.aiPaths ? state.aiPaths : {};
        // 1. Track page hero title
        var pagePath = normalizePath(location.pathname);
        var pageProb = map[pagePath];
        var heroTitle = document.querySelector('.fullHero__title .soundTitle__title, .listenHero .soundTitle__title, .fullHero__title h1');
        var existingHero = document.querySelector('[data-sc-ai-hero="1"]');
        if (heroTitle && typeof pageProb === 'number') {
          var heroPct = pctOf(pageProb);
          if (!existingHero || existingHero.parentNode !== heroTitle.parentNode) {
            if (existingHero) existingHero.remove();
            var tag = makeTag(heroPct, true);
            tag.classList.add('sc-ai-tag-hero');
            tag.setAttribute('data-sc-ai-hero', '1');
            tag.addEventListener('click', function(e) {
              e.stopPropagation();
              if (!pill.hidden) pill.click();
            });
            heroTitle.parentNode.insertBefore(tag, heroTitle.nextSibling);
          } else {
            existingHero.title = _t('ai.card_tooltip', { pct: heroPct });
          }
        } else if (existingHero) {
          existingHero.remove();
        }

        // 2. Track cards in feeds, playlists and search results
        var links = document.querySelectorAll('a.soundTitle__title[href], a.trackItem__trackTitle[href]');
        for (var i = 0; i < links.length; i++) {
          var link = links[i];
          var p = normalizePath(link.getAttribute('href') || '');
          var prob = p ? map[p] : undefined;
          var next = link.nextElementSibling;
          var hasTag = next && next.getAttribute && next.getAttribute('data-sc-ai-tag') === '1';
          if (typeof prob === 'number') {
            var cardPct = pctOf(prob);
            if (!hasTag && link.parentNode) {
              link.parentNode.insertBefore(makeTag(cardPct, false), link.nextSibling);
            } else if (hasTag) {
              next.title = _t('ai.card_tooltip', { pct: cardPct });
            }
          } else if (hasTag) {
            next.remove();
          }
        }
      }

      function applyState(nextState) {
        if (!nextState || typeof nextState !== 'object') return;
        state = nextState;
        renderPill();
        if (popOpen) renderPopover();
        syncTrackTags();
        if (state.current && state.current.skipped && state.current.path) {
          var skipKey = state.current.path + ':' + Math.floor(Date.now() / 3000);
          if (skipKey !== lastSkippedKey) {
            lastSkippedKey = skipKey;
            toast(_t('ai.skipped_toast', {
              title: state.current.title || state.current.path,
              pct: pctOf(state.current.prob),
            }));
          }
        }
      }

      api.onAiState(applyState);
      if (typeof api.aiGetState === 'function') {
        api.aiGetState().then(applyState).catch(function() {});
      }

      window.__scEvery(function() {
        attachPill();
        syncTrackTags();
      }, 1500);
    })();
  `;
}
