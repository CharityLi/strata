// 「点击已保存账号」只填不提交（主世界执行，ES5 写法）。
// 2026-11-07 鱼仔：非纷享站点不再自动填充，改为用户主动点选建议后填一次。
// 与 autologin.js 的区别：这里**绝不点登录按钮、绝不勾协议**，只把值写进输入框。
(function () {
  var C = __FXK_CRED__;
  var out = { ok: false, steps: [] };

  function vis(el) {
    if (!el) return false;
    try {
      var r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      var s = getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
    } catch (e) { return false; }
  }
  function setVal(el, v) {
    if (!el) return false;
    try {
      el.focus();
      var d = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
      if (d && d.set) d.set.call(el, v); else el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('blur', { bubbles: false }));
      return true;
    } catch (e) { return false; }
  }
  function byPlaceholder(re) {
    var list = [].slice.call(document.querySelectorAll('input')).filter(vis);
    for (var i = 0; i < list.length; i++) if (re.test(list[i].placeholder || '')) return list[i];
    return null;
  }

  var pw = null;
  var all = document.querySelectorAll('input[type=password]');
  for (var i = 0; i < all.length; i++) if (vis(all[i])) { pw = all[i]; break; }
  if (!pw) { out.reason = 'no-password-field'; return JSON.stringify(out); }

  var ent = byPlaceholder(/企业账号/);
  var personal = byPlaceholder(/个人账号/);
  if (C.mode === 'enterprise' && ent && personal) {
    if (C.account) { if (setVal(ent, C.account)) out.steps.push('account'); }
    if (setVal(personal, C.username)) out.steps.push('username');
  } else {
    var scope = pw.form || (pw.closest ? pw.closest('form') : null) || document;
    var cands = [].slice.call(scope.querySelectorAll('input')).filter(function (x) {
      return vis(x) && x !== pw && ['text', 'email', 'tel', ''].indexOf(x.type) >= 0;
    });
    var userEl = null;
    for (var k = 0; k < cands.length; k++) {
      var hint = (cands[k].name || '') + (cands[k].id || '') + (cands[k].placeholder || '') + (cands[k].autocomplete || '');
      if (/user|account|email|phone|mobile|login|账号|帳號|邮箱|手機|手机|用户名/i.test(hint)) { userEl = cands[k]; break; }
    }
    if (!userEl) userEl = cands[0] || null;
    if (userEl) { if (setVal(userEl, C.username)) out.steps.push('username'); }
    else out.steps.push('no-username-field');
  }
  if (setVal(pw, C.password)) out.steps.push('password');

  out.ok = out.steps.indexOf('password') >= 0;
  out.reason = out.ok ? 'filled-not-submitted' : 'password-field-not-writable';
  // 焦点交回密码框：用户直接回车就能登录（Edge 的行为也是填完等你自己按）
  try { pw.focus(); } catch (e) {}
  return JSON.stringify(out);
})();
