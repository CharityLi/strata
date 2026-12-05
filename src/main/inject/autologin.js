// 纷享销客等站点的自动填充脚本（在主世界执行，ES5 写法）。
// 每次执行都是幂等的：找不到密码框就什么都不做，需要切 tab 就切完让主进程再调一次。
(function () {
  var C = __FXK_CRED__;
  var out = { ok: false, steps: [], mode: C.mode || 'phone' };
  function vis(el) {
    if (!el) return false;
    try {
      var r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      var s = getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
    } catch (e) { return false; }
  }
  function q(sel) { try { return document.querySelector(sel); } catch (e) { return null; } }
  function visInputs() {
    return [].slice.call(document.querySelectorAll('input')).filter(vis);
  }
  function byPlaceholder(re) {
    var list = visInputs();
    for (var i = 0; i < list.length; i++) if (re.test(list[i].placeholder || '')) return list[i];
    return null;
  }
  function clickExact(re) {
    var els = [].slice.call(document.querySelectorAll('button,div,span,a,li'));
    for (var i = 0; i < els.length; i++) {
      var e = els[i];
      if (!vis(e) || e.children.length) continue;
      if (re.test((e.innerText || '').trim())) { e.click(); return true; }
    }
    return false;
  }
  // 给 Vue/React 受控组件写值：必须走原型 setter + 派发 input 事件
  function setVal(el, v) {
    if (!el) return false;
    try {
      el.focus();
      var d = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
      if (d && d.set) d.set.call(el, v); else el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return String(el.value) === String(v);
    } catch (e) { return false; }
  }

  var pw = null;
  var all = document.querySelectorAll('input[type=password]');
  for (var i = 0; i < all.length; i++) if (vis(all[i])) { pw = all[i]; break; }
  if (!pw) { out.reason = 'no-password-field'; return JSON.stringify(out); }

  var phone = q('input[name=phoneNumber]');
  if (phone && !vis(phone)) phone = null;
  var ent = byPlaceholder(/企业账号/);
  var personal = byPlaceholder(/个人账号/);

  if (out.mode === 'enterprise') {
    if (!ent || !personal) {
      if (clickExact(/^企业账号$/)) { out.reason = 'switched-to-enterprise'; out.retry = true; return JSON.stringify(out); }
      out.reason = 'enterprise-fields-missing';
      return JSON.stringify(out);
    }
    if (C.account) { if (setVal(ent, C.account)) out.steps.push('account'); }
    if (setVal(personal, C.username)) out.steps.push('username');
  } else {
    if (!phone && ent && personal) {
      if (clickExact(/^手机号\/邮箱$/)) { out.reason = 'switched-to-phone'; out.retry = true; return JSON.stringify(out); }
    }
    var userEl = phone;
    if (!userEl) {
      var form = pw.form || pw.closest('form') || document;
      var texts = [].slice.call(form.querySelectorAll('input')).filter(function (x) {
        return vis(x) && x !== pw && ['text', 'email', 'tel', ''].indexOf(x.type) >= 0;
      });
      userEl = texts[0] || null;
    }
    if (!userEl) { out.reason = 'username-field-missing'; return JSON.stringify(out); }
    if (setVal(userEl, C.username)) out.steps.push('username');
  }
  if (setVal(pw, C.password)) out.steps.push('password');

  // 同意服务协议（纷享把 checkbox 做成 0x0，只有点它或父级才生效）
  var agree = q('#IHaveReadAndAgreedToTheServiceAgreementAndPrivacyPolicy');
  if (agree && !agree.checked) {
    try {
      agree.click();
      if (!agree.checked) {
        var box = agree.closest ? agree.closest('label') : null;
        if (!box) box = agree.parentElement && agree.parentElement.parentElement;
        if (box) box.click();
      }
      out.steps.push('agree');
    } catch (e) {}
  }

  // 图形验证码：这类只能人工输入；填好账号密码后停手，避免空验证码提交触发风控
  var capEl = null;
  var ins2 = visInputs();
  for (var ci = 0; ci < ins2.length; ci++) {
    if (/验证码/.test(ins2[ci].placeholder || '')) { capEl = ins2[ci]; break; }
  }
  if (capEl && !String(capEl.value || '').trim()) {
    out.ok = false;
    out.reason = 'captcha';
    return JSON.stringify(out);
  }

  // 非纷享站点（鱼仔 m17766：飞牛 NAS 记住了密码但每次还要手点）：只填不提交
  if (C.submit === false) {
    out.ok = true;
    out.reason = 'filled-not-submitted';
    out.steps.push('filled');
    return JSON.stringify(out);
  }

  // 点登录
  var clicked = false;
  var btn = q('button.loginsdk-button');
  if (btn && vis(btn)) { btn.click(); clicked = true; }
  if (!clicked) clicked = clickExact(/^(登\s*录|登录|登入|sign ?in|log ?in)$/i);
  out.ok = clicked;
  if (clicked) out.steps.push('submit');
  out.reason = clicked ? 'filled-and-submitted' : 'submit-button-missing';
  return JSON.stringify(out);
})();
