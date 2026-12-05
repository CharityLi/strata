// 登录后"选择企业/账套"的自动点选（启发式）。记录点了哪个账套，供下次直接命中。
(function () {
  var WANT = __FXK_WANT__ || '';
  function vis(el) {
    if (!el) return false;
    try {
      var r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      var s = getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
    } catch (e) { return false; }
  }
  var nodes = [].slice.call(document.querySelectorAll('li,div,span,a,p'));
  var cands = [];
  for (var i = 0; i < nodes.length; i++) {
    var e = nodes[i];
    if (!vis(e) || e.children.length) continue;
    var t = (e.innerText || '').trim();
    if (t.length < 2 || t.length > 40) continue;
    var cls = String(e.className || '').toLowerCase();
    var pcls = String((e.parentElement && e.parentElement.className) || '').toLowerCase();
    var pctx = String((e.parentElement && e.parentElement.innerText) || '').slice(0, 300);
    var score = 0;
    if (/enterprise|company|corp|org|tenant|account/.test(cls)) score += 2;
    if (/enterprise|company|corp|org|tenant/.test(pcls)) score += 1;
    if (/选择企业|选择团队|切换企业|企业列表|帐套|账套|选择组织|团队/.test(pctx)) score += 3;
    if (score < 3) continue;
    cands.push({ el: e, text: t, score: score });
  }
  var out = { ok: false, picked: '', candidates: cands.map(function (c) { return c.text; }) };
  if (!cands.length) { out.reason = 'no-account-list'; return JSON.stringify(out); }
  var chosen = null;
  if (WANT) {
    for (var j = 0; j < cands.length; j++) if (cands[j].text === WANT) { chosen = cands[j]; break; }
    if (!chosen) for (var k = 0; k < cands.length; k++) {
      if (cands[k].text.indexOf(WANT) >= 0 || WANT.indexOf(cands[k].text) >= 0) { chosen = cands[k]; break; }
    }
  }
  if (!chosen) chosen = cands[0];
  try { chosen.el.click(); out.ok = true; out.picked = chosen.text; } catch (e) { out.reason = 'click-failed'; }
  return JSON.stringify(out);
})();
