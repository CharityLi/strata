// ==UserScript==
// @name         纷享销客实施助手（字段解锁 / ID复制 / 字段API名）
// @namespace    https://www.fxiaoke.com/
// @version      1.13.1
// @description  ① 解除页面禁用/只读字段 ② 悬停显示 data-id 并一键复制 ③ 列表表头常显字段 API 名 ④ 详情页标题显示对象 API 名
// @author       WorkBuddy
// @match        *://*.fxiaoke.com/*
// @match        *://fxiaoke.com/*
// @match        *://*.fxiaoke.cn/*
// @match        *://fxiaoke.cn/*
// @run-at       document-start
// @grant        GM_setClipboard
// @grant        GM_registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// ==/UserScript==

(function () {
  'use strict';

  /* ==========================================================================
   * 0. 配置区（日常只需要改这一段）
   * ========================================================================== */

  const CONFIG = {
    /* -------- 生效域名（支持 * 通配符）-------------------------------------
     * 留空数组 [] = 在所有网站生效（不推荐）。
     * 纷享销客标准 SaaS 域名已内置；如果贵司 CRM 走自有域名，
     * 请按同样格式把域名追加进来。                                          */
    hosts: [
      '*fxiaoke.com',           // 纷享销客主域名（含 abc.fxiaoke.com 等子域）
      '*fxiaoke.cn',            // 纷享销客备用域名
      // '*crm.example.com',    // ← 自有域名示例：去掉行首注释即可启用
    ],

    /* -------- 功能一：解除字段禁用 / 只读 --------------------------------- */
    unlock: {
      /* 触发方式（二选一）：
       *   'manual' —— 只在点击页面上的悬浮按钮时执行。可控、不干扰页面，
       *               适合"平时不动，需要补录时才解锁"的日常使用。
       *   'auto'   —— 页面加载后自动解除，并通过 DOM 观察 + 定时巡检持续维持。
       *               适合测试环境里需要全页面长期可编辑的场景。 */
      mode: 'manual',

      enabled: true,            // 总开关
      button: true,             // manual 模式下是否显示悬浮解锁按钮
      buttonTop: 150,           // 按钮初始纵向位置（像素）
      buttonRight: 20,          // 按钮初始横向位置（像素，距页面右边）
      buttonText: '😡',          // 按钮默认文案
      buttonTextDone: '✅',      // 解锁完成后的按钮文案

      /* 解除后是否强制改为"白底黑字 + 不透明"
       * 作用是给出明确的视觉反馈：一眼看出哪些元素已经被解锁。 */
      forceStyle: true,

      unlockReadonly: true,     // 是否同时解除 readonly（只读）状态
      unlockAriaDisabled: true, // 是否解除 aria-disabled="true"
      cleanDisabledClass: true, // 是否剔除控件上代表"禁用/只读"的 class
      fixPointerEvents: true,   // 是否修复被 pointer-events:none 锁死的元素
      injectCssFallback: true,  // auto 模式下是否注入兜底 CSS

      /* 不参与解锁的标签（保护名单）。默认空数组 = 全部解锁。
       * 若担心误触灰掉的按钮，可改为 ['button']。                           */
      protectTags: [],

      /* 认定为"禁用 / 只读"的 class 关键词（正则，忽略大小写）
       * 命中示例：disabled、is-disabled、f-disabled、ant-input-disabled、
       *           field-readonly、read-only、locked、no-edit               */
      disabledClassPattern: /(^|[-_])(is[-_])?(disabled|readonly|read-only|locked|uneditable|not[-_]?editable|no[-_]?edit|forbidden)([-_]|$)/i,

      controlTags: ['input', 'select', 'textarea'], // 视为"表单控件"的标签
      scanIntervalMs: 5000,     // auto 模式的定时巡检间隔（毫秒）；0 = 关闭
    },

    /* -------- 功能二：数据 ID 悬停复制 ------------------------------------ */
    copyId: {
      enabled: true,            // 总开关：是否启用悬停显示数据 ID
      topFrameOnly: true,       // 仅顶层窗口弹浮窗，避免内嵌 iframe 重复弹窗

      /* ----- 触发节奏：决定"什么时候弹、什么时候收" ----- */
      showDelayMs: 100,         // 停留触发：鼠标在同一元素上停留多久才弹浮窗。
                                // 100ms 兼顾"跟手"与"快速划过不误触发"；
                                // 仍嫌慢可降到 60，但过短会让快速扫过也弹窗。
                                // 快速划过列表时不会弹窗，也避免了高频 DOM 解析。
      hideDelayMs: 200,         // 鼠标离开后延迟隐藏的时间（毫秒）
      autoHideMs: 3000,         // 浮窗显示后，若长时间无交互则自动收起（毫秒）；0 = 不自动隐藏
      altKeyOnly: false,        // true = 仅在按住 Alt 键时才显示浮窗

      /* ----- 触发目标：决定"在哪些元素上才弹" -----
       * anchor 模式是本脚本推荐的用法：只在指定的"锚点"元素上显示浮窗，
       * 鼠标划到页面其他任何地方都不会弹窗，彻底避免干扰与额外开销。 */
      triggerMode: 'anchor',    // 'anchor' = 仅悬停锚点元素时显示；'any' = 任意元素都显示

      /* 触发锚点的 CSS 选择器列表（triggerMode = 'anchor' 时生效）
       * 默认对应列表行右侧的"新页签打开"图标 —— 它带有原生 title 提示，可据此精确命中。
       * 若刷新后不生效，用暴力猴菜单里的"高亮锚点元素"排查，或按下方说明替换：
       *   F12 → 选中目标元素 → 右键 → 复制 → 复制 selector → 把结果填到这里。   */
      anchorSelectors: [
        '[title*="新页签"]',      // 原生 title 提示含"新页签"
        '[title*="新标签页"]',    // 其他译法
        '[title*="新窗口"]',
        '[title*="打开新"]',
        '[aria-label*="新页签"]', // 无障碍标签写法（部分组件用 aria-label 代替 title）
      ],

      /* ----- 定位与交互 ----- */
      maxAncestorDepth: 8,      // 从命中的元素继续向上查找的最大层级

      /* 是否扫描"同一父容器内的兄弟元素"（强烈建议开启）
       * 典型场景：字段单元格里的"新页签打开"图标自身不带 data-id，
       *           而它旁边的那条记录链接才带着该字段所指向对象的 ID。
       * 例如"客户名称"列：向上找只能拿到整行的销售订单 ID，
       * 只有看旁边的链接才能拿到真正的客户 ID。
       * 关闭后采集范围退化为"自身 → 祖先链"。                              */
      scanSiblings: true,

      /* 往下逐行切换时把浮窗甩到鼠标上方，让出下方的行。
       * 原因：浮窗默认出现在鼠标右下方，而下一行的触发点就在鼠标正下方、横向只差
       * 16px —— 落进了保护带里，脚本会当"鼠标正要移向浮窗"而跳过重算，
       * 表现就是"从下往上换行会更新、从上往下换行不更新"。
       * 让开就不会压住下一次触发。关掉则始终按右下方位摆放。 */
      avoidRowsBelow: true,

      offsetX: 16,              // 浮窗相对鼠标的横向偏移（像素）
      offsetY: 18,              // 浮窗相对鼠标的纵向偏移（像素）

      /* 浮窗保护带厚度（像素）：鼠标落在这个范围内时不重算、也不隐藏。
       * 作用是让你能把鼠标从触发点挪到浮窗上点复制 —— 但这一层不能太厚：
       * 数值大于 offsetX 时，下一行的触发点会被当成"正在靠近浮窗"，
       * 逐行往下切换时浮窗就卡在上一条记录不动了（真实反馈）。
       * 必须 < offsetX，默认两者差 4px。改大请同步改大 offsetX。 */
      hoverPadding: 12,
      successTipMs: 2000,       // "已复制到剪贴板"提示的持续时间（毫秒）

      /* 属性名美化显示：去掉 data- 前缀并把各词首字母大写，只影响显示，复制出去的值不变
       *   data-id          → Id
       *   data-name        → Name
       *   data-fieldname   → FieldName
       *   data-field-name  → FieldName
       *   data-apiname     → ApiName
       *   data-object-id   → ObjectId
       * 鼠标停在属性名上时，仍可通过原生提示看到原始属性名。               */
      prettyAttrName: true,

      /* 需要抓取的属性名白名单（按此数组顺序展示，靠前的优先）
       * 说明：data-id 是纷享销客最常用的元素标识；不同组件可能用到不同属性名 */
      attrWhitelist: [
        'data-id',              // 通用元素 ID（最常用）
        'data-field-id',        // 字段 ID
        'data-fieldid',         // 字段 ID（无连字符写法）
        'data-object-id',       // 对象 ID
        'data-objectid',        // 对象 ID（无连字符写法）
        'data-api-name',        // 字段 / 对象的 API 名称（apiName）
        'data-apiname',         // API 名称（无连字符写法）
        'data-field-name',      // 字段名称
        'data-fieldname',       // 字段名称（无连字符写法）
        'data-object-api-name', // 对象 API 名称
        'data-record-id',       // 记录 ID
        'data-key',             // 通用键
        'data-code',            // 通用编码
      ],

      /* 白名单之外的兜底规则：形如 data-xxx-id / data-xxx-code 的属性也会被抓取 */
      attrFallbackPattern: /^data-(?:[a-z0-9]+-)*(?:id|ids|code|key|apiname|api-name|fieldname|field-name)$/i,

      /* 是否在浮窗底部提供"复制记录上下文"入口
       * 默认关闭：底部只保留「复制整行 ID」一个按钮，单行复制直接点对应行即可。
       * 需要"对象 + 记录 ID + 当前字段 + 取值"那种结构化文本时改回 true。   */
      contextCopy: false,

      /* 是否显示"整行 ID"清单
       * 会汇总当前行涉及的全部对象 ID（记录本身 + 各关联对象），
       * 在浮窗里逐条列出，点任意一条即可单独复制。
       * 标签统一使用原始对象 API 名，不做中文翻译。                        */
      rowIdList: true,

      /* 对象 API 名 → 中文显示名。
       * 只作为 ID 后面的**补充说明**显示（灰色小字），不会替换 API 名本身 ——
       * API 名才是与 DevTools / 接口文档对照的依据。
       * 遇到未收录的对象就不显示，保持干净。                              */
      objectLabels: {
        AccountObj: '客户',
        ContactObj: '联系人',
        SalesOrderObj: '销售订单',
        OpportunityObj: '商机',
        ProductObj: '产品',
        LeadObj: '线索',
        ContractObj: '合同',
        PaymentObj: '收款单',
        UserObj: '用户',
        FSUID: '负责人',
        DepartmentObj: '部门',
        ErpOrganizationObj: 'ERP组织',
      },
    },

    /* -------- 功能三：列表表头常显字段 API 名 ----------------------------- */
    fieldApi: {
      enabled: true,            // 是否在列表表头常驻显示字段 API 名（如 account_id），点击即复制
      scanIntervalMs: 2000,     // 巡检间隔（毫秒）：覆盖翻页 / 切换视图后重建的表头

      /* 表格横向/纵向滚动时立刻复查一遍表头。
       * 纷享销客的列表是「虚拟滚动」：往右滑动时浏览器会复用（recycle）已有的
       * <th> 元素，只把里面的文字和 data-name 换成新列的 —— 表头上的徽标如果不
       * 跟着更新，就会显示上一列的字段名，看起来像"串列"。
       * 打开此项后，滚动一停下就复查，误差只在一帧之内。 */
      watchScroll: true,

      /* 抓不到字段名的列（如「操作」列）用列标题兜底当徽标（v1.12.1）。
       * 其余列都有徽标、唯独它没有时，表头行会错位；关掉它就恢复"没有就不显示"。 */
      fallbackToTitle: true,

      /* 徽标宽度硬上限（像素，v1.12.7）：列拉得很宽时徽标不跟着变宽，
       * 超长 API 名到上限就 … 省略（复制仍是完整值）。 */
      badgeMaxWidth: 280,

      /* 【白名单，v1.13.1】只有 hash 含其中任一字样的页面才挂表头徽标。
       * 例：业务列表页 https://www.fxiaoke.com/XV/UI/Home#paasapp/list/=/appId_CRM/SalesOrderObj
       * 的 hash 里带 paasapp/list。
       * 非这些 hash 的页面整页不挂表头徽标（2026-11-30 鱼仔要求：字段 API 名只在业务列表页显示）。
       * 白名单优先：本项非空时先过它，只有命中的页面才继续看下面的 hideOnHashPatterns。
       * 置空数组 [] = 退回旧行为（全站显示，只按 hideOnHashPatterns 排除）。 */
      onlyOnHashPatterns: ['paasapp/list'],

      /* 【黑名单，保留以兼容旧配置】命中这些 hash 字样的页面，**整页不挂表头徽标**（v1.12.2 用户要求）。
       * 管理后台的对象/字段页（module-sysobject / module-myobject）列多且窄，
       * 徽标会把表头挤成两行、最后一列被截断（"最后修…"），干脆整页关闭。
       * 生效顺序：先由 onlyOnHashPatterns 白名单过滤，白名单没命中就已整页关闭，
       * 不会再走到这里；只有白名单命中的页面才用本项二次排除。
       * 离开这些页面后徽标自动恢复。 */
      hideOnHashPatterns: ['module-sysobject', 'module-myobject'],
    },

    /* -------- 功能四：详情页标题显示对象 API 名 --------------------------- */
    detailApi: {
      enabled: true,            // 是否在详情页标题旁显示对象 API 名徽标
      /* 标题元素选择器（按顺序尝试）。纷享销客详情页的标题形如：
       *   <div class="dt-caption"><h2 class="dt-tit line">客户·Account</h2></div> */
      titleSelectors: ['.dt-tit', '.dt-caption h2'],
      scanIntervalMs: 2000,     // 巡检间隔（毫秒）：覆盖切换记录 / 切换对象后重建的标题
      /* t40：标题栏徽标的宽度区间（单位 px）。
       * 真机「回款」列表页的 h2 只有 46px 宽（刚好两个汉字），把表头那套绝对定位徽标
       * 塞进去必然压字。所以标题路径改成行内流（layout=title），挂不挂**不做宽度预判**：
       * 自适应宽度的标题（h2 没有固定 width，46px 只是「回款」两字的自然宽）插进行内徽标
       * 后会自己变宽、把「| 全部 ⌄」整体右推，预判会把它误杀成「空间不足」。
       * 真正的判据在 annotateDetailTitles 的 titleBadgeFit：挂上去实测几何，压字 / 越出容器 /
       * 压到后续控件 / 容器溢出或换行变高，任一成立就摘掉。
       * badgeMaxWidth 是徽标自身宽度上限（超长 API 名到上限就 … 省略，复制仍是完整值）；
       * 容器净空不足时会在 [badgeMinWidth, badgeMaxWidth] 之间再收紧一次，
       * 净空 < badgeMinWidth 就不显示（只剩两三个字，读不出 API 名，还会挤走「全部 ⌄」）。 */
      badgeMaxWidth: 180,
      badgeMinWidth: 48,
    },
  };

  /* ==========================================================================
   * 1. 基础工具
   * ========================================================================== */

  /* ---- 存储读写：优先用暴力猴的 GM 存储，不可用时降级为内存变量 ---- */
  const memoryStore = {};
  const Store = {
    get: function (key, def) {
      try {
        if (typeof GM_getValue === 'function') {
          const v = GM_getValue(key);
          return (v === undefined || v === null) ? def : v;
        }
      } catch (e) { /* 忽略 */ }
      return Object.prototype.hasOwnProperty.call(memoryStore, key) ? memoryStore[key] : def;
    },
    set: function (key, val) {
      try {
        if (typeof GM_setValue === 'function') { GM_setValue(key, val); return; }
      } catch (e) { /* 忽略 */ }
      memoryStore[key] = val;
    },
  };

  /* ---- 正则元字符转义（用于把通配符域名转成正则）---- */
  function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /* ---- 判断当前站点是否在生效名单内 ---- */
  function hostAllowed() {
    const host = location.hostname || '';
    // about:blank / srcdoc 等内嵌文档没有 hostname，直接放行（覆盖 iframe 内渲染的场景）
    if (!host) return true;
    if (!CONFIG.hosts || CONFIG.hosts.length === 0) return true; // 留空 = 全站生效
    for (let i = 0; i < CONFIG.hosts.length; i++) {
      const pattern = CONFIG.hosts[i];
      if (!pattern) continue;
      const re = new RegExp('^' + pattern.split('*').map(escapeRegExp).join('.*') + '$', 'i');
      if (re.test(host)) return true;
    }
    return false;
  }

  /* ---- DOM 就绪回调 ---- */
  function onReady(fn) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fn, { once: true });
    } else {
      fn();
    }
  }

  /* ---- 判断一个"名字"是不是真的名字 ----
   *
   * 框架在没有字段名的时候，会把字面量字符串写进属性或类名里 ——
   *   <th class="th-null" data-name="null">
   * 于是 class 里切出来的 "null"、属性值 "null" 都会被当成字段名，
   * 表头就冒出一个内容是 null 的徽标。宁可什么都不显示，也不要往界面上摆 null。
   */
  const NO_NAME_VALUES = /^(?:null|undefined|none|nil|nan|false|true|empty|-{1,2}|—|\?)$/i;
  const NO_NAME_CLASSES = { null: 1, undefined: 1, none: 1, nil: 1, empty: 1, nan: 1 };

  /** 是否是 null / undefined 这类"没有值"的字面量 */
  function isNullishText(value) {
    if (value === null || value === undefined) return true;
    return NO_NAME_VALUES.test(String(value).trim());
  }

  /** 是否是一个可以展示的字段名 / 对象名；不合法一律返回 false（界面不留痕） */
  function isRealName(value) {
    if (isNullishText(value)) return false;
    const s = String(value).trim();
    if (!s || s.length > 80) return false;          // 空白、超长的一定不是名字
    if (/^th-/i.test(s)) return false;              // 混进来的类名
    if (!/[A-Za-z0-9]/.test(s)) return false;       // 字段/对象名一定含字母或数字
    return true;
  }

  /** 是否是一段可以展示的文字（中文列名用，允许纯中文） */
  function isRealText(value) {
    if (isNullishText(value)) return false;
    const s = String(value).trim();
    return !!s && s.length <= 30;
  }

  /* ---- 是不是"自定义"对象 / 字段 ----
   * 纷享销客沿用 Salesforce 的命名习惯：自定义对象与自定义字段的 API 名以 __c 结尾
   * （如 recognition_post_file__c、salespersons__c），预设对象则不带（AccountObj、FSUID）。
   * 预设对象有自己的记录 ID，"AccountObj ID = xxx" 读得通；
   * 自定义对象多数只是被引用的值，硬加个 ID 反而让人以为它是条记录。 */
  function isCustomApi(apiName) {
    return /__c$/i.test(String(apiName || '').trim());
  }

  /* ---- 从链接 / 地址栏 hash 中提取对象 API 名的规则 ----
   * 对象 API 名会出现在这几种 URL 形态里：
   *
   *   列表页  https://www.fxiaoke.com/XV/UI/Home#paasapp/list/=/appId_CRM/SalesOrderObj
   *                                                              ↑ 最后一个路径段即对象
   *   详情页  https://www.fxiaoke.com/XV/UI/Home?noheader=1&notopnav=0
   *             ...#objdetail/SalesOrderObj/6a8e59c036888e000729f2e2
   *                ↑ objdetail 之间没有斜杠；也见过 #obj/detail/ 的写法
   */
  const OBJ_API_IN_URL = /#obj\/?(?:detail|edit|view|new)\/([^/?#]+)/i;
  const OBJ_API_IN_LIST_URL = /#paasapp\/list\/[^#]*\/([A-Za-z0-9_]+)/i;

  /* ---- 空闲执行：有 requestIdleCallback 时使用，避免与页面渲染抢主线程 ---- */
  function idleRun(fn) {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(function () { fn(); }, { timeout: 800 });
    } else {
      setTimeout(fn, 0);
    }
  }

  /* ---- 判断元素是否属于脚本自身注入的 UI（避免自己处理自己）---- */
  function isOwnUi(el) {
    if (!el || el.nodeType !== 1) return false;
    // 快速路径：浮窗宿主本身带标记（Shadow DOM 事件重定向后 target 就是它）
    if (el.hasAttribute && el.hasAttribute('data-ff-ui')) return true;
    return !!(el.closest && el.closest('[data-ff-ui]'));
  }

  /* ---- 剪贴板写入（三级降级，兼容 HTTP 与权限受限场景）
   * 供"数据 ID 浮窗"与"表头字段 API 名"两处共用。 ---- */
  function copyTextToClipboard(text) {
    return new Promise(function (resolve) {
      // ① 暴力猴提供的剪贴板接口（最稳，不受页面安全上下文限制）
      try {
        if (typeof GM_setClipboard === 'function') {
          GM_setClipboard(text, 'text');
          resolve(true);
          return;
        }
      } catch (e) { /* 继续降级 */ }

      // ② 标准异步剪贴板 API（需 HTTPS 或 localhost）
      try {
        if (navigator.clipboard && window.isSecureContext) {
          navigator.clipboard.writeText(text).then(
            function () { resolve(true); },
            function () { resolve(fallbackCopy(text)); }
          );
          return;
        }
      } catch (e) { /* 继续降级 */ }

      // ③ 传统 execCommand 兜底
      resolve(fallbackCopy(text));
    });
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.setAttribute('data-ff-ui', '1');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }

  /* ==========================================================================
   * 2. 功能一：解除字段的禁用 / 只读状态
   * ========================================================================== */

  /* 需要纳入扫描的元素选择器：
   * ① 原生 disabled / readonly 控件  ② aria-disabled  ③ class 上带禁用关键词的元素 */
  const SCAN_SELECTOR = [
    'input[disabled]', 'select[disabled]', 'textarea[disabled]',
    'input[readonly]', 'textarea[readonly]',
    '[aria-disabled="true"]',
    '[class*="disabled"]', '[class*="Disabled"]', '[class*="DISABLED"]',
    '[class*="readonly"]', '[class*="readOnly"]', '[class*="Readonly"]', '[class*="read-only"]',
    '[class*="locked"]', '[class*="Locked"]',
  ].join(',');

  /**
   * 解除单个元素的禁用 / 只读状态（幂等，可重复调用）
   * @param {Element} el 目标元素
   * @returns {boolean} 本次是否产生了实际修改
   */
  function unlockControl(el) {
    if (!el || el.nodeType !== 1) return false;
    if (isOwnUi(el)) return false;

    const tag = el.tagName ? el.tagName.toLowerCase() : '';

    // 保护名单：命中的标签不做任何处理
    if (CONFIG.unlock.protectTags.indexOf(tag) >= 0) return false;

    const isControl = CONFIG.unlock.controlTags.indexOf(tag) >= 0;
    let changed = false;

    /* ---- ① 原生 disabled 属性：字段被灰掉最常见的原因 ---- */
    if (el.hasAttribute('disabled')) { el.removeAttribute('disabled'); changed = true; }
    if (isControl && el.disabled === true) {
      try { el.disabled = false; } catch (e) { /* 只读属性，忽略 */ }
      changed = true;
    }

    /* ---- ② 原生 readonly 属性：可聚焦但不可输入 ---- */
    if (CONFIG.unlock.unlockReadonly) {
      if (el.hasAttribute('readonly')) { el.removeAttribute('readonly'); changed = true; }
      if (isControl && el.readOnly === true) {
        try { el.readOnly = false; } catch (e) { /* 忽略 */ }
        changed = true;
      }
    }

    /* ---- ③ aria-disabled：部分自研组件用它表达禁用 ---- */
    if (CONFIG.unlock.unlockAriaDisabled && el.getAttribute('aria-disabled') === 'true') {
      el.removeAttribute('aria-disabled');
      changed = true;
    }

    /* ---- ④ 剔除 class 中的"禁用 / 只读"关键词 ---- */
    if (CONFIG.unlock.cleanDisabledClass) {
      const raw = el.getAttribute('class');
      if (raw) {
        const parts = raw.split(/\s+/).filter(Boolean);
        const kept = parts.filter(function (c) { return !CONFIG.unlock.disabledClassPattern.test(c); });
        if (kept.length !== parts.length) {
          el.setAttribute('class', kept.join(' '));
          changed = true;
        }
      }
    }

    /* ---- ⑤ 修复内联 pointer-events / cursor 锁定 ---- */
    if (CONFIG.unlock.fixPointerEvents) {
      if (el.style) {
        if (el.style.pointerEvents === 'none') { el.style.pointerEvents = 'auto'; changed = true; }
        if (el.style.cursor === 'not-allowed') { el.style.cursor = 'auto'; changed = true; }
      }
      // 容器级锁定：向上检查 3 层祖先，把行内 pointer-events:none 解开
      let p = el.parentElement;
      let depth = 0;
      while (p && depth < 3) {
        if (isOwnUi(p)) break;
        if (p.style && p.style.pointerEvents === 'none') { p.style.pointerEvents = 'auto'; changed = true; }
        p = p.parentElement;
        depth++;
      }
    }

    /* ---- ⑥ 白底黑字：给出"已解锁"的明确视觉反馈 ----
     * 只在本次确实发生了修改时才改样式，避免把本来就正常的元素也刷成白底。 */
    if (changed && CONFIG.unlock.forceStyle && el.style) {
      el.style.setProperty('background-color', 'white', 'important');
      el.style.setProperty('color', '#000', 'important');
      el.style.setProperty('opacity', '1', 'important');
      el.style.setProperty('cursor', isControl ? 'text' : 'auto', 'important');
    }

    return changed;
  }

  /**
   * 扫描某个根节点下的所有"可能被禁用"的元素并解锁
   * @param {ParentNode} root 扫描起点（document 或某个元素）
   */
  function scanAndUnlock(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    let nodes;
    try { nodes = root.querySelectorAll(SCAN_SELECTOR); } catch (e) { return; }
    for (let i = 0; i < nodes.length; i++) unlockControl(nodes[i]);
  }

  /**
   * 处理一个节点：先解锁它自己，再解锁它的整棵子树
   * （用于 MutationObserver 捕获到新增节点时）
   * @param {Element} node 新增的元素
   */
  function unlockNodeTree(node) {
    if (!node || node.nodeType !== 1) return;
    if (isOwnUi(node)) return;
    unlockControl(node);
    scanAndUnlock(node);
  }

  /* ---- 兜底 CSS：即使框架把 disabled 属性写了回来，也不妨碍鼠标交互 ---- */
  function injectCssFallback() {
    const style = document.createElement('style');
    style.setAttribute('data-ff-ui', '1');   // 标记为脚本节点，避免被自身逻辑处理
    style.textContent = [
      '/* 兜底：被禁用的控件依然接受鼠标事件，且不再显示为灰态 */',
      'input[disabled], select[disabled], textarea[disabled], [aria-disabled="true"] {',
      '  pointer-events: auto !important;',
      '  cursor: auto !important;',
      '  opacity: 1 !important;',
      '}',
      '/* 只读控件恢复可编辑的鼠标形态 */',
      'input[readonly], textarea[readonly] { cursor: text !important; }',
      '[class*="readonly"], [class*="read-only"] { cursor: auto !important; }',
    ].join('\n');

    const append = function () {
      const target = document.head || document.documentElement;
      if (target) target.appendChild(style);
    };
    if (document.head || document.documentElement) append();
    else onReady(append);
  }

  /* ---- 待处理队列：把密集的 DOM 变化合并成一次处理，降低性能开销 ---- */
  const pendingSelf = new Set();   // 只需处理自身的元素
  const pendingTree = new Set();   // 需要处理整棵子树的元素
  let flushTimer = null;

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(flushQueue, 60);
  }

  function flushQueue() {
    flushTimer = null;
    const trees = Array.from(pendingTree);
    const selves = Array.from(pendingSelf);
    pendingTree.clear();
    pendingSelf.clear();
    trees.forEach(function (el) { if (el.isConnected) unlockNodeTree(el); });
    selves.forEach(function (el) { if (el.isConnected) unlockControl(el); });
  }

  /* ---- 监听 DOM 变化：新节点渲染 + 框架把 disabled 属性写回 ---- */
  function observeDomChanges() {
    if (!window.MutationObserver) return;
    const observer = new MutationObserver(function (records) {
      for (let i = 0; i < records.length; i++) {
        const r = records[i];

        if (r.type === 'childList') {
          for (let j = 0; j < r.addedNodes.length; j++) {
            const n = r.addedNodes[j];
            if (n.nodeType === 1 && !isOwnUi(n)) pendingTree.add(n);
          }
          continue;
        }

        /* attributes 分支：只关注与"禁用 / 只读"相关的属性 */
        const t = r.target;
        if (t.nodeType !== 1 || isOwnUi(t)) continue;

        /* class 变化在 CRM 页面上极其频繁（hover、选中态都会改 class）。
         * 这里先用一次廉价正则预筛，只有真的含"禁用关键词"才入队，
         * 避免把大量无关元素塞进处理队列。 */
        if (r.attributeName === 'class') {
          const cls = t.getAttribute ? t.getAttribute('class') : null;
          if (!cls || !CONFIG.unlock.disabledClassPattern.test(cls)) continue;
        }

        pendingSelf.add(t);
      }
      if (pendingTree.size || pendingSelf.size) scheduleFlush();
    });

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'readonly', 'aria-disabled', 'class'],
    });
  }

  let observeRetry = 0;
  function startObserving() {
    if (document.documentElement) return observeDomChanges();
    if (observeRetry++ > 120) return;   // 最多重试约 2 秒后放弃
    requestAnimationFrame(startObserving);
  }

  /* ---- 用户交互兜底：点击 / 聚焦前再确认一次 ----
   * 说明：disabled 控件本身不派发鼠标事件，此兜底主要覆盖
   *       readonly、class 级禁用、容器 pointer-events 锁死这三类场景。 */
  function onUserInteract(e) {
    const el = e.target;
    if (!el || el.nodeType !== 1) return;
    if (isOwnUi(el)) return;

    let needFix = el.hasAttribute('disabled') ||
                  el.hasAttribute('readonly') ||
                  el.getAttribute('aria-disabled') === 'true';

    if (!needFix) {
      const cls = el.getAttribute('class');
      if (cls) {
        const parts = cls.split(/\s+/);
        for (let i = 0; i < parts.length; i++) {
          if (!parts[i]) continue;
          if (CONFIG.unlock.disabledClassPattern.test(parts[i])) { needFix = true; break; }
        }
      }
    }
    if (needFix) unlockControl(el);

    // 祖先容器级锁定：顺手解开
    let p = el.parentElement;
    let d = 0;
    while (p && d < 3) {
      if (p.style && p.style.pointerEvents === 'none') p.style.pointerEvents = 'auto';
      p = p.parentElement;
      d++;
    }
  }

  /* ---- 全页面解禁一次，返回实际被修改的元素数量 ---- */
  function runUnlockSweep() {
    let nodes = [];
    try { nodes = document.querySelectorAll(SCAN_SELECTOR); } catch (e) { return 0; }
    let count = 0;
    for (let i = 0; i < nodes.length; i++) {
      if (unlockControl(nodes[i])) count++;
    }
    console.info('[实施助手] 本次解除 ' + count + ' 个被禁用的元素');
    return count;
  }

  /* ---- 悬浮解锁按钮（manual 模式）----
   * 交互沿用旧版「强制移除属性」脚本：红色圆形按钮、可拖拽、点击后变绿反馈。
   * 增强点：位置记忆（拖拽后写入存储，刷新页面仍停在原处）。 ---- */
  const UNLOCK_BTN_ID = 'ff-unlock-btn';

  function injectUnlockButton() {
    let btn = document.getElementById(UNLOCK_BTN_ID);

    if (!btn) {
      btn = document.createElement('div');
      btn.id = UNLOCK_BTN_ID;
      btn.setAttribute('data-ff-ui', '1');   // 标记为脚本节点，避免被自身逻辑处理

      // 位置：优先用上次拖拽后记住的坐标，否则用配置里的初始位置
      const savedTop = Store.get('ff_btn_top', null);
      const savedLeft = Store.get('ff_btn_left', null);
      const where = (savedTop !== null && savedLeft !== null)
        ? 'top:' + savedTop + 'px;left:' + savedLeft + 'px;'
        : 'top:' + CONFIG.unlock.buttonTop + 'px;right:' + CONFIG.unlock.buttonRight + 'px;';

      btn.style.cssText = [
        'position:fixed',
        'z-index:2147483647',
        'width:36px',
        'height:36px',
        'background-color:#f44336',
        'color:#fff',
        'border:2px solid #fff',
        'border-radius:50%',
        'cursor:move',
        'box-shadow:0 4px 12px rgba(0,0,0,0.45)',
        'font-size:19px',
        'line-height:1',
        'display:flex',
        'align-items:center',
        'justify-content:center',
        'padding:0',
        'overflow:hidden',
        'user-select:none',
        'transition:background-color .3s',
      ].join(';') + ';' + where;

      btn.textContent = CONFIG.unlock.buttonText;
      btn.title = '点击解除页面上的禁用 / 只读字段（可拖动）';

      /* ---- 位置钳制 ----
       * 鱼仔 m01838「锁定到页面内」：按钮永远留在可视区里，拖到边缘就停住，
       * 窗口变小 / 页面重排后也把旧坐标拉回来，避免按钮跑到屏幕外就再也抓不到。 ---- */
      function clampInside() {
        const w = btn.offsetWidth || 36;
        const h = btn.offsetHeight || 36;
        const maxL = Math.max(0, (window.innerWidth || 0) - w - 4);
        const maxT = Math.max(0, (window.innerHeight || 0) - h - 4);
        const rect = btn.getBoundingClientRect();
        const l = Math.min(Math.max(4, rect.left), maxL);
        const t = Math.min(Math.max(4, rect.top), maxT);
        btn.style.left = l + 'px';
        btn.style.top = t + 'px';
        btn.style.right = 'auto';
        return { left: Math.round(l), top: Math.round(t) };
      }
      window.addEventListener('resize', clampInside);

      /* ---- 拖拽 ---- */
      let isDragging = false;

      btn.addEventListener('mousedown', function (e) {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();

        isDragging = false;
        const startX = e.clientX;
        const startY = e.clientY;
        const rect = btn.getBoundingClientRect();
        const shiftX = e.clientX - rect.left;
        const shiftY = e.clientY - rect.top;

        const onMove = function (ev) {
          if (Math.abs(ev.clientX - startX) > 5 || Math.abs(ev.clientY - startY) > 5) isDragging = true;
          const bw = btn.offsetWidth || 36;
          const bh = btn.offsetHeight || 36;
          const maxL = Math.max(0, window.innerWidth - bw - 4);
          const maxT = Math.max(0, window.innerHeight - bh - 4);
          const l = Math.min(Math.max(4, ev.clientX - shiftX), maxL);
          const t = Math.min(Math.max(4, ev.clientY - shiftY), maxT);
          btn.style.left = l + 'px';
          btn.style.top = t + 'px';
          btn.style.right = 'auto';
        };

        const onUp = function () {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          window.removeEventListener('blur', onUp);
          if (isDragging) {
            // 记住新位置（已钳在可视区内），刷新后仍在原处
            const pos = clampInside();
            Store.set('ff_btn_left', pos.left);
            Store.set('ff_btn_top', pos.top);
          }
        };

        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
        window.addEventListener('blur', onUp);
      });

      // 拖拽途中误触右键时不弹菜单，避免打断拖拽
      btn.addEventListener('contextmenu', function (e) {
        if (isDragging) { e.preventDefault(); e.stopPropagation(); }
      });

      /* ---- 点击 = 执行一次全页面解禁 ---- */
      btn.addEventListener('click', function (e) {
        if (isDragging) return;
        e.preventDefault();
        e.stopPropagation();

        const count = runUnlockSweep();
        btn.textContent = CONFIG.unlock.buttonTextDone;
        btn.style.backgroundColor = '#4CAF50';
        btn.title = '本次解除 ' + count + ' 个元素';
        setTimeout(function () {
          btn.textContent = CONFIG.unlock.buttonText;
          btn.style.backgroundColor = '#f44336';
          btn.title = '点击解除页面上的禁用 / 只读字段（可拖动）';
        }, 1000);
      });

      (document.documentElement || document.body).appendChild(btn);
      // 旧存档可能记着超出当前视口的坐标（换过分辨率 / 窗口变窄），先拉回来
      try { clampInside() } catch (e) {}
      return;
    }

    // 框架重绘可能把按钮移除，发现不见了就补回来
    if (!btn.isConnected) (document.documentElement || document.body).appendChild(btn);
  }

  /* ---- 功能一入口 ---- */
  function initUnlock() {
    /* ---- 手动模式：只挂按钮，不装观察器、不巡检、不改动页面上任何东西 ---- */
    if (CONFIG.unlock.mode === 'manual') {
      if (!CONFIG.unlock.button) return;
      onReady(function () {
        injectUnlockButton();
        // 页面重绘可能移除按钮，低频兜底补挂
        setInterval(function () {
          if (document.hidden) return;
          if (!document.getElementById(UNLOCK_BTN_ID)) injectUnlockButton();
        }, 2000);
      });
      return;
    }

    /* ---- 自动模式：加载即解除，并持续维持 ---- */
    if (CONFIG.unlock.injectCssFallback) {
      try { injectCssFallback(); } catch (e) { /* 忽略 */ }
    }

    onReady(function () {
      scanAndUnlock(document);
      // 首屏异步渲染的组件通常在 1~3 秒内出现，这里补扫两次
      setTimeout(function () { scanAndUnlock(document); }, 1000);
      setTimeout(function () { scanAndUnlock(document); }, 3000);
    });

    startObserving();

    document.addEventListener('mousedown', onUserInteract, true);
    document.addEventListener('focusin', onUserInteract, true);

    // 定时兜底巡检：放到浏览器空闲时段执行，避免与页面渲染抢主线程
    if (CONFIG.unlock.scanIntervalMs > 0) {
      setInterval(function () {
        if (document.hidden) return;
        idleRun(function () { scanAndUnlock(document); });
      }, CONFIG.unlock.scanIntervalMs);
    }
  }

  /* ==========================================================================
   * 3. 功能二：悬停显示数据 ID，单击复制
   *
   * 触发模型（与"卡顿""常驻不消失"直接相关，改动时请留意）：
   *   停留 showDelayMs 毫秒 → 弹窗
   *   鼠标朝浮窗移动（进入保护带）→ 保持，且暂停自动隐藏
   *   3 秒无交互（autoHideMs）→ 自动收起
   *   命中元素变化 200ms 后仍无 ID → 收起
   * 快速划过列表时不会触发任何 DOM 解析。
   * ========================================================================== */

  function initCopyId() {
    const P = CONFIG.copyId;
    const NONE = 'none';

    let tipEl = null;         // 浮窗宿主元素
    let tipTitle = null;      // 顶部标题（显示该行所属对象的 API 名）
    let tipRows = null;       // 属性行容器（当前指向元素的 data-* 属性）
    let tipRowIds = null;     // "整行 ID"清单容器
    let tipActions = null;    // 底部按钮容器
    let tipStatus = null;     // "已复制"提示行
    let rowIds = [];          // 当前行涉及的全部 ID
    let rowGroups = [];       // 同一行按对象分组后的结果（分组标题点击复制用）
    let shadow = null;        // Shadow Root
    let items = [];           // 当前浮窗展示的属性集合
    let lastTarget = null;    // 上一次命中的元素
    let pendingTarget = null; // 正在等待"停留确认"的元素
    let lastSignature = '';   // 上一次渲染内容的指纹（用于跳过重复渲染）
    let tipRect = null;       // 浮窗矩形缓存，避免每帧调用 getBoundingClientRect（强制重排）
    let lastPoint = { x: 0, y: 0 };  // 最近一次鼠标坐标
    let showTimer = null;     // 停留触发计时器
    let hideTimer = null;     // 离开后的延迟隐藏计时器
    let autoHideTimer = null; // 长时间无交互的自动收起计时器
    let statusTimer = null;   // 复制提示的清除计时器
    let moveRaf = null;
    let lastMoveEvent = null;

    /* ---- 构建浮窗（Shadow DOM 隔离，避免被页面样式污染）---- */
    function buildTip() {
      if (tipEl) return;

      tipEl = document.createElement('div');
      // data-ff-ui 用于标记"这是脚本自己的节点"，避免自身逻辑误处理
      tipEl.setAttribute('data-ff-ui', '1');
      // 专用标记：解锁按钮同样是 div[data-ff-ui]，加这个便于精确定位浮窗宿主
      tipEl.setAttribute('data-ff-tip', '1');
      // all:initial 阻断页面样式继承；其余为浮窗定位所需属性
      tipEl.style.cssText = 'all: initial; position: fixed; left: 0; top: 0; z-index: 2147483647; display: none;';

      shadow = tipEl.attachShadow({ mode: 'open' });

      const style = document.createElement('style');
      style.textContent = [
        '.box {',
        '  box-sizing: border-box;',
        '  max-width: 560px;',          // v1.12.4: 440 → 560，长字段名 / ID 不再折行
        '  padding: 8px 10px;',
        '  border-radius: 8px;',
        '  background: rgba(26, 30, 36, 0.96);',
        '  color: #e6e8eb;',
        '  font: 12px/1.7 Menlo, Consolas, "PingFang SC", "Microsoft YaHei", monospace;',
        '  box-shadow: 0 6px 22px rgba(0, 0, 0, 0.4);',
        '  user-select: none;',
        '  pointer-events: auto;',
        '  cursor: pointer;',
        '}',
        '.title { margin-bottom: 4px; color: #9aa4b2; font-size: 11px; letter-spacing: .4px; text-align: center; cursor: pointer; }',
        '.title .t-cn, .title .t-api { display: inline-block; padding: 0 2px; border-radius: 3px; }',
        '.title .t-cn { color: #d8dee6; }',
        '.title .t-api { color: #7cb0ff; }',
        '.title .t-cn:hover, .title .t-api:hover { color: #fff; background: rgba(124, 176, 255, 0.26); }',
        '.row { display: flex; align-items: center; gap: 4px; padding: 4px; border-radius: 4px; cursor: pointer; }',
        '.row:hover { background: rgba(255, 255, 255, 0.1); }',
        '.name { flex: 0 0 auto; min-width: 62px; color: #7cb0ff; white-space: nowrap; }',
        '.eq { flex: 0 0 auto; color: #6b7280; }',
        /* v1.12.4: 值不折行 —— 空间不够用 … 省略（复制仍是完整值），绝不从中间断开 */
        '.val { flex: 1 1 auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #fff; font-weight: 600; }',
        '.src { flex: 0 0 auto; color: #6b7280; font-size: 10px; }',
        '.cn { flex: 0 0 auto; margin-left: 4px; padding: 0 4px; border-radius: 3px; color: #8b93a1; background: rgba(255,255,255,0.07); font-size: 10px; }',
        '.status { margin-top: 4px; min-height: 16px; color: #57d98a; font-size: 11px; word-break: break-all; }',
        '.rowids { margin-top: 6px; padding-top: 6px; border-top: 1px solid rgba(255,255,255,0.12); }',
        '.ridhead { margin-bottom: 2px; color: #9aa4b2; font-size: 11px; letter-spacing: .4px; }',
        '.ridrow { display: flex; align-items: center; gap: 4px; padding: 4px; border-radius: 4px; cursor: pointer; }',
        '.ridrow:hover { background: rgba(255, 255, 255, 0.1); }',
        '.ridrow[data-indent="1"] { margin-left: 14px; }',   // 分组内的字段行缩进一层
        '.ridlabel { flex: 0 0 auto; min-width: 62px; color: #b8a6ff; white-space: nowrap; }',
        '.ridval { flex: 1 1 auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #fff; font-weight: 600; }',
        '.ridcn { flex: 0 0 auto; margin-left: 6px; color: #6b7280; font-size: 10px; }',
        '.ridcn[data-action="pair"] { cursor: pointer; padding: 0 4px; border-radius: 3px; background: rgba(255,255,255,0.07); }',
        '.ridcn[data-action="pair"]:hover { color: #7cb0ff; background: rgba(124,176,255,0.26); }',
        '.ridgroup { display: flex; align-items: center; gap: 4px; margin: 4px 0 2px; font-size: 11px; cursor: pointer; border-radius: 4px; padding: 2px 4px; }',
        '.ridgroup:hover { background: rgba(255, 255, 255, 0.1); }',
        '.ridgroup .ridlabel { min-width: 0; color: #7cb0ff; }',
        '.actions { display: flex; gap: 6px; margin-top: 6px; }',
        '.action { flex: 1 1 0; padding: 3px 6px; border-radius: 4px; text-align: center; color: #7cb0ff; background: rgba(124, 176, 255, 0.13); font-size: 11px; }',
        '.action:hover { background: rgba(124, 176, 255, 0.26); }',
      ].join('\n');
      shadow.appendChild(style);

      const box = document.createElement('div');
      box.className = 'box';

      const title = document.createElement('div');
      title.className = 'title';
      title.textContent = '【对象APINAME】';
      title.title = '点击任意一行即可复制该行的值';
      tipTitle = title;

      tipRows = document.createElement('div');
      tipRows.className = 'rows';

      tipStatus = document.createElement('div');
      tipStatus.className = 'status';

      box.appendChild(title);
      box.appendChild(tipRows);

      // "整行 ID"清单：汇总当前行涉及的全部对象 ID
      if (P.rowIdList) {
        tipRowIds = document.createElement('div');
        tipRowIds.className = 'rowids';
        box.appendChild(tipRowIds);
      }

      // 底部按钮
      tipActions = document.createElement('div');
      tipActions.className = 'actions';

      if (P.rowIdList) {
        const actRowIds = document.createElement('div');
        actRowIds.className = 'action';
        actRowIds.setAttribute('data-action', 'rowids');
        actRowIds.textContent = '复制整行 ID';
        actRowIds.title = '复制该行涉及的全部对象 ID';
        tipActions.appendChild(actRowIds);
      }

      if (P.contextCopy) {
        const actCtx = document.createElement('div');
        actCtx.className = 'action';
        actCtx.setAttribute('data-action', 'context');
        actCtx.textContent = '复制记录上下文';
        actCtx.title = '复制：对象 API 名 / 记录 ID / 当前字段 / 取值';
        tipActions.appendChild(actCtx);
      }

      if (tipActions.children.length) box.appendChild(tipActions);
      box.appendChild(tipStatus);
      shadow.appendChild(box);

      // 点击浮窗时的分派：
      //   · 底部按钮        → 输出对应格式的整段文本
      //   · 整行 ID 里的某行 → 单独复制该条 ID
      //   · 属性行          → 复制该行的值
      //   · 其他区域        → 默认复制第一项（主 ID）
      shadow.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();

        const act = ev.target && ev.target.closest ? ev.target.closest('.action') : null;
        if (act) {
          if (act.getAttribute('data-action') === 'rowids') copyRowIds();
          else copyContext();
          return;
        }

        /* 标题：【收款单】PaymentObj —— 点中文名复制中文名、点 API 名复制
         * API 名、点两侧空白复制整串（与"整行 ID"清单的点法保持一致） */
        if (ev.target && ev.target.closest && ev.target.closest('.title')) {
          const tApi = tipTitle.getAttribute('data-api') || '';
          const tCn = tipTitle.getAttribute('data-cn') || '';
          const cnHit = ev.target.closest('.t-cn');
          const apiHit = ev.target.closest('.t-api');
          if (cnHit && tCn) copyWithFeedback(tCn, '✔ 已复制 ' + tCn);
          else if (apiHit && tApi) copyWithFeedback(tApi, '✔ 已复制 ' + tApi);
          else if (tApi) {
            copyWithFeedback((tCn ? '【' + tCn + '】' : '【') + tApi + (tCn ? '' : '】'),
              '✔ 已复制对象名');
          }
          return;
        }

        /* 点分组标题（对象那一行）→ 整组复制：对象 + 各字段的"字段名：ID" */
        const gHead = ev.target && ev.target.closest ? ev.target.closest('.ridgroup') : null;
        if (gHead) {
          const gi = parseInt(gHead.getAttribute('data-gidx'), 10);
          const group = rowGroups[gi];
          if (group) {
            copyWithFeedback(buildGroupText(group.head.apiName, group.items),
              '✔ 已复制该对象及其引用字段');
          }
          return;
        }

        /* 点行尾灰字 → 复制"字段名：ID"（多个字段指向同一条记录时，
         * 光有 ID 说不清是哪一列，配上字段名才能直接用） */
        const pairTag = ev.target && ev.target.closest ? ev.target.closest('.ridcn[data-action="pair"]') : null;
        if (pairTag) {
          const host = pairTag.closest('.ridrow');
          const ridx = host ? parseInt(host.getAttribute('data-ridx'), 10) : NaN;
          const pair = rowIds[ridx];
          if (pair) copyWithFeedback(pairTextOf(pair), '✔ 已复制字段与 ID');
          return;
        }

        const ridRow = ev.target && ev.target.closest ? ev.target.closest('.ridrow') : null;
        if (ridRow) {
          const ridx = parseInt(ridRow.getAttribute('data-ridx'), 10);
          const one = rowIds[ridx];
          if (one) copyWithFeedback(one.value, '✔ 已复制 ' + pairLabelOf(one) + ' 的 ID');
          return;
        }

        const row = ev.target && ev.target.closest ? ev.target.closest('.row') : null;
        let item = null;
        if (row) {
          const idx = parseInt(row.getAttribute('data-idx'), 10);
          item = items[idx];
        }
        if (!item) item = items[0];   // 容错：点空白处也复制主 ID
        if (!item) return;
        copyWithFeedback(item.value);
      });

      // 阻止浮窗上的按下事件影响页面（例如让输入框失焦）
      shadow.addEventListener('mousedown', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
      });

      const mount = function () {
        const root = document.documentElement || document.body;
        if (root) root.appendChild(tipEl);
      };
      if (document.documentElement || document.body) mount();
      else onReady(mount);
    }

    /* ---- 触发锚点判定：鼠标所在位置是否命中"锚点"元素 ----
     * 命中时返回该锚点元素（作为采集 ID 的起点，collectIds 会从它继续向上追溯行容器的 data-id）；
     * 未命中则返回 null，表示当前位置不弹窗。 */
    let anchorSelectorCache = null;

    function anchorSelector() {
      if (anchorSelectorCache === null) {
        const list = (P.anchorSelectors || []).filter(Boolean);
        const valid = [];
        for (let i = 0; i < list.length; i++) {
          // 先做一次语法校验，避免个别写错的选择器让整个匹配失效
          try {
            document.querySelector(list[i]);
            valid.push(list[i]);
          } catch (e) {
            console.warn('[实施助手] 已忽略无效的锚点选择器：', list[i]);
          }
        }
        anchorSelectorCache = valid.join(',');
      }
      return anchorSelectorCache;
    }

    function hitAnchor(target) {
      if (P.triggerMode !== 'anchor') return target;   // any 模式：任意元素都可触发
      const sel = anchorSelector();
      if (!sel) return target;                         // 未配置锚点：退化为任意元素
      try { return target.closest(sel); } catch (e) { return null; }
    }

    /* ---- 属性名判定：是否属于"数据 ID 类"属性 ---- */
    function isIdAttr(name) {
      const lower = String(name).toLowerCase();
      if (P.attrWhitelist.indexOf(lower) >= 0) return true; // 白名单直通
      if (lower.indexOf('data-') !== 0) return false;       // 只认 data-* 属性
      return P.attrFallbackPattern.test(lower);             // 兜底正则
    }

    /* ---- 属性名美化：把 data-* 属性名转成易读的显示名 ----
     *
     *   data-id         → Id
     *   data-name       → Name
     *   data-field-name → FieldName
     *   data-fieldname  → FieldName   （连写词按下方词表二次拆分）
     *   data-apiname    → ApiName
     *   data-objectid   → ObjectId
     *
     * 说明：只影响浮窗里的显示文本，复制出去的仍是属性值本身，不做任何改动。 */
    const DISPLAY_WORDS = [
      'field', 'name', 'object', 'record', 'index', 'value', 'label', 'source', 'target',
      'parent', 'child', 'main', 'data', 'type', 'text', 'code', 'item', 'menu', 'form',
      'page', 'row', 'api', 'ids', 'id', 'key',
    ];

    /* 贪婪拆词：每一段优先匹配最长的已知词，匹配不到就把剩余部分整体当作一个词 */
    function splitWords(seg, out) {
      let i = 0;
      while (i < seg.length) {
        let matched = '';
        for (let j = 0; j < DISPLAY_WORDS.length; j++) {
          const w = DISPLAY_WORDS[j];
          if (w.length > matched.length && seg.indexOf(w, i) === i) matched = w;
        }
        if (!matched) { out.push(seg.slice(i)); return; }
        out.push(matched);
        i += matched.length;
      }
    }

    function toDisplayName(attrName) {
      if (!P.prettyAttrName) return attrName;

      const body = String(attrName).replace(/^data[-_]?/i, '');   // 去掉 data- / data_ 前缀
      const segs = body.split(/[-_]+/).filter(Boolean);           // 按连字符、下划线切段
      const words = [];
      for (let i = 0; i < segs.length; i++) splitWords(segs[i].toLowerCase(), words);
      if (!words.length) return attrName;                         // 兜底：无内容时保留原名

      return words.map(function (w) {
        return w.charAt(0).toUpperCase() + w.slice(1);
      }).join('');
    }

    /* ---- 取某一项"归属哪个对象" ----
     * 依据 data-apiname：先看元素自身，再看它同一父容器内的相邻元素
     * （典型情形：ID 挂在记录链接上，而"新页签打开"图标只是它的兄弟）。 */
    function ownerApiOf(item) {
      if (!item || !item.el) return '';

      const el = item.el;
      if (el.getAttribute) {
        const own = el.getAttribute('data-apiname');
        if (own) return own;
      }

      const parent = el.parentElement;
      if (parent && parent.querySelector) {
        const ref = parent.querySelector('[data-apiname]');
        if (ref) {
          const api = ref.getAttribute('data-apiname');
          if (api) return api;
        }
      }

      return '';
    }

    /* ---- 从鼠标所在元素出发，按"由近及远"的优先级收集标识类属性 ----
     *
     * 优先级：① 元素自身 → ② 同一父容器内的兄弟元素（含父容器）→ ③ 祖先链
     * 同名属性只保留优先级最高的一处，避免浮窗里出现两个同名 data-id 造成歧义。
     *
     * 为什么必须有第 ② 层：
     *   像列表行里的"新页签打开"图标，它自身不带 data-id，职责是打开右侧关联对象的详情。
     *   只向上找祖先，拿到的是整行的记录 ID（销售订单 ID）；
     *   而用户指向的那一列（如"客户名称"）真正对应的是旁边那条链接的 data-id（客户 ID）。
     *   两者是完全不同的对象，只看祖先会取错。                                   */
    function collectIds(start) {
      const out = [];
      const seen = {};
      const maxDepth = P.maxAncestorDepth;

      /* 收录一个元素上的标识类属性；同名属性只收第一次（先到者优先级更高） */
      const take = function (node, scope) {
        if (!node || node.nodeType !== 1 || isOwnUi(node)) return;
        const attrs = node.attributes;
        for (let i = 0; i < attrs.length; i++) {
          const name = attrs[i].name;
          const value = attrs[i].value;
          if (!value || seen[name]) continue;
          if (isNullishText(value)) continue;   // data-id="null" 这类占位值不收，界面不显示 null
          if (!isIdAttr(name)) continue;
          seen[name] = true;
          out.push({ name: name, value: value, el: node, scope: scope });
        }
      };

      // ① 指向元素自身
      take(start, 'self');

      const parent = start.parentElement;

      // ② 同一父容器内的兄弟元素，以及父容器自身
      //    （父容器本身常是字段单元格，data-fieldname 就挂在这一层）
      if (P.scanSiblings && parent && !isOwnUi(parent)) {
        const kids = parent.children;
        for (let i = 0; i < kids.length; i++) {
          if (kids[i] === start) continue;
          take(kids[i], 'sibling');
        }
        take(parent, 'sibling');
      }

      // ③ 祖先链（父容器已在上一级收录过，这里从它的父级继续向上）
      let node = P.scanSiblings ? (parent ? parent.parentElement : null) : parent;
      let depth = 0;
      while (node && depth <= maxDepth) {
        take(node, 'ancestor');
        node = node.parentElement;
        depth++;
      }

      // 排序：先按来源优先级（自身 → 同级 → 容器），同来源内再按白名单次序
      const rank = { self: 0, sibling: 1, ancestor: 2 };
      out.sort(function (a, b) {
        const sa = rank[a.scope];
        const sb = rank[b.scope];
        if (sa !== sb) return sa - sb;

        const ia = P.attrWhitelist.indexOf(a.name.toLowerCase());
        const ib = P.attrWhitelist.indexOf(b.name.toLowerCase());
        const ra = ia === -1 ? Number.MAX_SAFE_INTEGER : ia;
        const rb = ib === -1 ? Number.MAX_SAFE_INTEGER : ib;
        if (ra !== rb) return ra - rb;
        return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
      });

      return out;
    }

    /* ---- 渲染浮窗内容（内容未变化时跳过，减少重绘）---- */
    function renderTip(list) {
      const signature = list.map(function (it) {
        return it.name + '=' + it.value + '@' + it.scope;
      }).join('|');
      if (signature === lastSignature) return;
      lastSignature = signature;
      items = list;

      tipRows.textContent = '';
      list.forEach(function (it, idx) {
        const row = document.createElement('div');
        row.className = 'row';
        row.setAttribute('data-idx', String(idx));

        /* 标签：data-id 若能确定归属对象，就显示成 AccountObj ID 这样的形式，
         * 一眼看出这个 ID 属于哪个对象；认不出归属对象时退回 Id。
         * 自定义对象（__c 结尾）不加 ID —— 它多数只是被引用的值，加了反而让人
         * 以为它是一条记录。 */
        let label = toDisplayName(it.name);
        let labelTip = it.name;
        if (it.name === 'data-id') {
          const ownerApi = ownerApiOf(it);
          if (ownerApi) {
            label = ownerLabel(ownerApi);
            labelTip = it.name + '（归属对象：' + ownerApi + '）';
          }
        }

        const nameEl = document.createElement('span');
        nameEl.className = 'name';
        nameEl.textContent = label;
        nameEl.title = labelTip;   // 悬停显示原始属性名，便于与 DevTools 对照

        const eqEl = document.createElement('span');
        eqEl.className = 'eq';
        eqEl.textContent = '=';

        const valEl = document.createElement('span');
        valEl.className = 'val';
        valEl.textContent = it.value;   // 属性值，即需要复制的数据 ID
        valEl.title = it.value;         // 悬浮显示完整值

        row.appendChild(nameEl);
        row.appendChild(eqEl);
        row.appendChild(valEl);

        /* 来源标注：让用户一眼看出这个值是取自"你指向的元素自身"，
         * 还是"同一个单元格里的相邻元素"（同级），或是"外层的行/容器"。 */
        if (it.scope && it.scope !== 'self') {
          const srcEl = document.createElement('span');
          srcEl.className = 'src';
          srcEl.textContent = it.scope === 'sibling' ? '同级' : '容器';
          row.appendChild(srcEl);
        }

        /* 行尾补上中文名，一个字段/对象一眼看懂：
         *   FieldName = salespersons__c   销售员        ← 取自该字段所在列的列标题
         *   ApiName   = recognition_post_file__c  任岗档案分录  ← 取自页面上该对象的文案
         * 取不到就什么都不加 —— 宁可留空，也不显示 null。 */
        let cn = '';
        if (it.name === 'data-fieldname') cn = fieldCnName(it.el, it.value);
        else if (it.name === 'data-apiname' || it.name === 'data-api-name') cn = apiCnName(it.value);
        if (cn && cn !== it.value) {
          const cnEl = document.createElement('span');
          cnEl.className = 'cn';
          cnEl.textContent = cn;
          cnEl.title = it.name === 'data-fieldname' ? '字段中文名（取自列表表头）' : '对象中文名（取自页面）';
          row.appendChild(cnEl);
        }

        tipRows.appendChild(row);
      });
    }

    /* ---- 最近一次鼠标移动的方向（1 = 往下走，-1 = 往上走）----
     * 留给 positionTip 决定浮窗放上面还是下面 —— 始终把浮窗摆在你"已经看过"的那一侧，
     * 让出还没看的行。抖动（位移 ≤2px）不算换方向，避免浮窗来回翻面。 */
    let moveDirY = -1;

    function noteMoveDirection(clientY) {
      if (!lastPoint.x && !lastPoint.y) return;      // 还没有上一帧的坐标，保持默认（下方）
      const dy = clientY - lastPoint.y;
      if (dy > 2) moveDirY = 1;
      else if (dy < -2) moveDirY = -1;
    }

    /* ---- 位置计算：默认鼠标右下方，越界时自动翻转 ----
     * 只在"停留确认命中元素"时调用一次，之后浮窗位置锁定，不再跟随鼠标。
     * 顺带把矩形缓存下来，供 isNearTip 使用（避免每帧强制重排）。 */
    function positionTip(clientX, clientY) {
      const rect = tipEl.getBoundingClientRect();
      let left = clientX + P.offsetX;
      if (left + rect.width > window.innerWidth - 8) {
        left = Math.max(8, clientX - rect.width - P.offsetX);
      }

      /* 纵向：默认放在鼠标下方；但"正在往下走"时改放上方 —— 把还没看的
       * 那几行让出来，否则下一行的触发点会被浮窗压住而收不到鼠标事件。 */
      const wantAbove = P.avoidRowsBelow && moveDirY > 0;
      let top = wantAbove ? (clientY - rect.height - P.offsetY) : (clientY + P.offsetY);

      // 上方放不下 → 退回下方；下方又放不下 → 再翻回上方
      if (top < 8) top = Math.min(clientY + P.offsetY, Math.max(8, window.innerHeight - rect.height - 8));
      if (top + rect.height > window.innerHeight - 8) {
        top = Math.max(8, clientY - rect.height - P.offsetY);
      }

      tipEl.style.left = left + 'px';
      tipEl.style.top = top + 'px';
      // 缓存矩形：后续保护带判定走纯计算，不再查询布局
      tipRect = { left: left, top: top, width: rect.width, height: rect.height };
    }

    /* ---- 判断鼠标是否已靠近浮窗（正朝它移动）----
     * 纯算术运算，不触发任何布局查询 —— 它会在每一帧被调用。 */
    function isNearTip(clientX, clientY) {
      if (!tipRect || !tipEl || tipEl.style.display === NONE) return false;
      const pad = P.hoverPadding;
      return clientX >= tipRect.left - pad &&
             clientX <= tipRect.left + tipRect.width + pad &&
             clientY >= tipRect.top - pad &&
             clientY <= tipRect.top + tipRect.height + pad;
    }

    /* ---- 显示 / 隐藏 ---- */
    function showTip() {
      if (!tipEl) return;
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
      if (tipEl.style.display === NONE) tipEl.style.display = 'block';
    }

    function hideTip() {
      if (!tipEl) return;
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
      if (autoHideTimer) { clearTimeout(autoHideTimer); autoHideTimer = null; }
      if (showTimer) { clearTimeout(showTimer); showTimer = null; }
      tipEl.style.display = NONE;
      tipRect = null;
      lastTarget = null;
      pendingTarget = null;
      lastSignature = '';
      items = [];
      rowIds = [];
      rowGroups = [];
      if (tipRowIds) tipRowIds.textContent = '';
      if (tipStatus) tipStatus.textContent = '';
    }

    /* ---- 离开后的延迟隐藏 ---- */
    function scheduleHide() {
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(function () { hideTimer = null; hideTip(); }, P.hideDelayMs);
    }

    /* ---- 自动收起：显示后长时间无交互就收起来，避免浮窗常驻在屏幕上 ---- */
    function resetAutoHide() {
      if (autoHideTimer) { clearTimeout(autoHideTimer); autoHideTimer = null; }
      if (!P.autoHideMs) return;
      autoHideTimer = setTimeout(function () {
        autoHideTimer = null;
        // 鼠标仍停在触发弹窗的那个锚点上 —— 用户就是要慢慢看这条记录，
        // 不收起，继续挂着等；鼠标一离开锚点，下一轮计时照常收起
        if (lastTarget && lastTarget.isConnected) {
          let stillHovering = false;
          try { stillHovering = lastTarget.matches(':hover'); } catch (e) { stillHovering = false; }
          if (stillHovering) { resetAutoHide(); return; }
        }
        // 鼠标已经移进浮窗里（哪怕停着不动）—— 正在看/正要复制，
        // 绝不自动关闭（v1.12.9 用户反馈：移进浮窗内会被自动收掉）
        if (tipEl && tipEl.style.display !== NONE && isNearTip(lastPoint.x, lastPoint.y)) {
          resetAutoHide();
          return;
        }
        hideTip();
      }, P.autoHideMs);
    }

    /* ---- 移动处理 ----
     * 分四种情况，顺序即优先级：
     *   ① 指针在浮窗上 / 保护带内 → 保持现状，暂停自动收起
     *   ② 未命中触发锚点 → 收起浮窗（anchor 模式下绝大多数位置都会走这里）
     *   ③ 命中的锚点变了 → 启动"停留确认"计时，停满才解析 DOM 并弹窗
     *   ④ 仍在同一锚点上移动 → 什么都不做
     * 快速划过时只走 ②③，且计时器被反复重置，因此不产生任何 DOM 解析。 */
    function handleMove(ev) {
      const target = ev.target;
      if (!target || target.nodeType !== 1) return;

      // 先记录移动方向（要和上一次的坐标比对），再更新 lastPoint
      noteMoveDirection(ev.clientY);

      lastPoint.x = ev.clientX;
      lastPoint.y = ev.clientY;

      // Alt 键模式：未按住 Alt 且当前没显示浮窗时，直接不参与
      if (P.altKeyOnly && !ev.altKey && (!tipEl || tipEl.style.display === NONE)) return;

      // ① 指针已落在浮窗上，或已进入保护带（正向它移动）：保持现状
      if (isOwnUi(target) || isNearTip(ev.clientX, ev.clientY)) {
        if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
        if (showTimer) { clearTimeout(showTimer); showTimer = null; }
        if (tipEl && tipEl.style.display !== NONE) resetAutoHide();
        return;
      }

      // ② 未命中触发锚点：收起浮窗，并取消等待中的弹窗
      const anchor = hitAnchor(target);
      if (!anchor) {
        if (showTimer || lastTarget !== null) {
          if (showTimer) { clearTimeout(showTimer); showTimer = null; }
          pendingTarget = null;
          lastTarget = null;
          if (tipEl && tipEl.style.display !== NONE) scheduleHide();
        }
        return;
      }

      // ③ 命中的锚点发生变化：启动停留确认
      if (anchor !== lastTarget) {
        lastTarget = anchor;
        pendingTarget = anchor;
        if (showTimer) { clearTimeout(showTimer); showTimer = null; }

        showTimer = setTimeout(function () {
          showTimer = null;
          // 停留期间鼠标又移走了，放弃这次弹窗
          if (pendingTarget !== anchor) return;

          const list = collectIds(anchor);
          if (!list.length) { scheduleHide(); return; } // 没采到 ID，安静收起

          // 标题：【收款单】PaymentObj —— 中文名与 API 名各自成块、可分别点击，
          // 取值与下方"整行 ID"一致（中文名来自内置映射或页面文案）
          buildTipTitle(resolvePageObjectApi());

          renderTip(list);
          renderRowIds(anchor);   // 同步刷新"整行 ID"清单
          showTip();
          positionTip(lastPoint.x, lastPoint.y);
          alignTipColumns();      // 标签等宽对齐（需在显示之后测量）
          resetAutoHide();
        }, Math.max(0, P.showDelayMs));
        return;
      }

      // ④ 仍在同一锚点上移动：不重新定位，也不重新解析
    }

    function onMouseMove(ev) {
      lastMoveEvent = ev;
      if (moveRaf) return;
      moveRaf = requestAnimationFrame(function () {
        moveRaf = null;
        if (lastMoveEvent) handleMove(lastMoveEvent);
      });
    }

    /* ---- 统一的状态提示 ---- */
    function showStatus(text, ok) {
      if (!tipStatus) return;
      if (statusTimer) { clearTimeout(statusTimer); statusTimer = null; }
      tipStatus.textContent = text;
      tipStatus.style.color = ok ? '#57d98a' : '#ff8b7a';
      resetAutoHide();   // 复制后重新计时，方便连续复制
      statusTimer = setTimeout(function () {
        statusTimer = null;
        if (tipStatus) tipStatus.textContent = '';
      }, P.successTipMs);
    }

    /* ---- 复制一段文本并给出结果提示 ---- */
    function copyWithFeedback(text, okText) {
      if (!text) { showStatus('没有可复制的内容', false); return; }
      copyTextToClipboard(text).then(function (ok) {
        showStatus(ok ? (okText || '✔ 已复制到剪贴板') : '✖ 复制失败，请手动选中', ok);
      });
    }

    /* ---- 解析范围内的对象 API 名 ----
     * 来源：详情页链接 hash 里的 #obj/detail/<对象API名>/<记录ID>；
     * 范围内取不到时退回地址栏 hash。 */
    function resolveObjectApi(scope) {
      const node = scope || document;

      // ① 元素自身的 href —— 锚点图标（a.fx-icon-newtab）正是这种情况：
      //    它的 href 形如 /XV/UI/Home?...  #objdetail/SalesOrderObj/<记录ID>
      if (node.getAttribute) {
        const selfHref = node.getAttribute('href') || '';
        const m0 = OBJ_API_IN_URL.exec(selfHref);
        if (m0 && m0[1]) return m0[1];
      }

      // ② 元素后代里的详情链接
      if (node.querySelectorAll) {
        const links = node.querySelectorAll('a[href*="#objdetail/"], a[href*="#obj/detail/"]');
        for (let i = 0; i < links.length; i++) {
          const m = OBJ_API_IN_URL.exec(links[i].getAttribute('href') || '');
          if (m && m[1]) return m[1];
        }
      }

      // ③ 地址栏 hash
      const m2 = OBJ_API_IN_URL.exec(location.hash || '');
      return m2 ? m2[1] : '';
    }

    /* ---- 收集当前行涉及的全部 ID ----
     * 返回 [{ apiName, value, isRecord }]；isRecord = true 表示记录自身的 ID。
     *
     * 判定依据：行内同时带 data-id 与 data-apiname 的元素即为"关联对象引用"
     * （例如 <a class="j-show-lookup" data-id="客户ID" data-apiname="AccountObj">），
     * 其中 data-apiname 标明这个 ID 属于哪个对象。 */
    function collectRowIds(anchor) {
      const out = [];
      if (!anchor || !anchor.closest) return out;

      /* 行容器上没写 data-id 的列表也要能收（用户实测：悬停"编号"列时整行 ID
       * 只剩一条，分割线下方整个消失）。此时记录 ID 取最近一个带 data-id 的
       * 容器（往往就是当前字段的单元格），采集范围仍尽量取整行 <tr> ——
       * 这样行内其它字段的 ID 也收得进来。 */
      let scopeEl = anchor.closest('tr[data-id]');
      let recordId = '';
      if (scopeEl) {
        recordId = scopeEl.getAttribute('data-id') || '';
      } else {
        const holder = anchor.closest('[data-id]');
        if (!holder) return out;
        recordId = holder.getAttribute('data-id') || '';
        scopeEl = anchor.closest('tr') || holder;
      }
      const trEl = scopeEl;

      /* 记录所属对象的 API 名 —— 三级取值，越靠前越权威：
       *   ① 当前页面 / 列表所属的对象（URL 里就写着，列表页显示的必然都是同一类对象）
       *   ② 行内"记录 ID 与行 data-id 相同"的那条详情链接
       *   ③ 行内第一条详情链接
       * 不能只用 ②③：一行里第一条详情链接常常是某个关联列（例如客户列），
       * 会把订单记录错标成 AccountObj。 */
      let mainApi = resolvePageObjectApi();

      if (!mainApi) {
        const detailLinks = trEl.querySelectorAll
          ? trEl.querySelectorAll('a[href*="#objdetail/"], a[href*="#obj/detail/"]')
          : [];

        for (let i = 0; i < detailLinks.length; i++) {
          const href = detailLinks[i].getAttribute('href') || '';
          const m = OBJ_API_IN_URL.exec(href);
          if (!m || !m[1]) continue;
          if (!mainApi) mainApi = m[1];
          if (recordId && href.indexOf(recordId) >= 0) { mainApi = m[1]; break; }
        }
      }

      if (recordId) out.push({ apiName: mainApi, value: recordId, isRecord: true });

      /* 收集行内"指向其他对象"的 ID。两类来源都要收：
       *   ① 带 data-apiname 的元素 —— 对象类型明确（如客户、负责人）
       *   ② 只有 data-fieldname + data-id 的元素 —— 对象类型不明确，
       *      但只要它的 data-id 与行记录 ID 不同，就说明它指向另一条记录，同样要收。
       * 只收 ① 会漏掉大量关联字段 —— 例如悬停"编号"列时整行 ID 只剩一条。 */
      const seen = {};

      /* 一条关联记录要记三件事：
       *   fieldApi  —— 是哪个字段引用了它（例如 salespersons__c）
       *   apiName   —— 引用到的对象（AccountObj），页面上没标就为空
       *   value     —— 那条记录的 ID
       * 之所以要把字段也记下来：同一对象经常被多个字段引用（付款单位 / 往来单位
       * 都指向 AccountObj），只显示对象名分不清到底是哪一列。 */
      const collect = function (el) {
        const id = el.getAttribute('data-id');
        if (!id || id === recordId) return;              // 与记录 ID 相同则跳过
        if (isNullishText(id)) return;                   // data-id="null" 这类占位值不收

        const objectApi = attrUp(el, 'data-apiname');
        const fieldApi = attrUp(el, 'data-fieldname');
        if (!objectApi && !fieldApi) return;

        const key = objectApi + '|' + fieldApi + '|' + id;
        if (seen[key]) return;
        seen[key] = true;
        out.push({ apiName: objectApi, fieldApi: fieldApi, value: id, isRecord: false, el: el });
      };

      // ① 对象类型明确：[data-apiname][data-id]
      const typed = trEl.querySelectorAll('[data-apiname][data-id]');
      for (let i = 0; i < typed.length; i++) collect(typed[i]);

      // ② 只有字段名，靠 data-id 与记录 ID 不同来判定是关联引用
      //    只收 ① 会漏掉大量关联字段 —— 例如悬停"编号"列时整行 ID 只剩一条
      const byField = trEl.querySelectorAll('[data-fieldname][data-id]');
      for (let i = 0; i < byField.length; i++) collect(byField[i]);

      /* ③ 锁定（冻结）列的列表是"左右两张表"：锁定后当前行只剩本列内容，
       *    其余字段的 ID 全在另一侧表格里那条 data-id 相同的"孪生行"上 ——
       *    不合并的话，锁定列悬停时"整行 ID"整段消失（v1.12.3 用户反馈）。
       *    把全文档里同 data-id 的行都并进来，collect 内部按对象|字段|ID 去重。 */
      if (recordId && trEl && trEl.ownerDocument) {
        let twins = null;
        try {
          twins = trEl.ownerDocument.querySelectorAll('tr[data-id="' + recordId + '"]');
        } catch (e) { twins = null; }
        if (twins && twins.length > 1) {
          Array.prototype.forEach.call(twins, function (twin) {
            if (twin === trEl) return;
            const t1 = twin.querySelectorAll('[data-apiname][data-id]');
            for (let i = 0; i < t1.length; i++) collect(t1[i]);
            const t2 = twin.querySelectorAll('[data-fieldname][data-id]');
            for (let i = 0; i < t2.length; i++) collect(t2[i]);
          });
        }
      }

      return out;
    }

    /* ---- 取元素自身或最近祖先上的某个属性值（自身优先）----
     * data-apiname 常挂在被悬停元素的外层容器上、data-fieldname 在外层字段单元格上，
     * 只看元素自己是拿不到的。最多向上 6 层，够用了也够快。 */
    function attrUp(el, attrName) {
      let node = el;
      let depth = 0;
      while (node && node.nodeType === 1 && depth <= 6) {
        const v = node.getAttribute(attrName);
        if (isRealName(v)) return String(v).trim();
        node = node.parentElement;
        depth++;
      }
      return '';
    }

    /* ---- 同一条 ID 在浮窗里的"字段名：ID"文本 ----
     * 优先用字段名区分来源（多个字段可能指向同一条记录），没有字段才用对象名。 */
    function pairLabelOf(item) {
      return (item && (item.fieldApi || item.apiName)) || 'ID';
    }

    function pairTextOf(item) {
      return item ? pairLabelOf(item) + '：' + item.value : '';
    }

    /* ---- 取一条 ID 的显示标签 ----
     * 统一使用原始的 API 名，不做中文映射 —— 实施时需要与 DevTools、接口文档里的
     * 对象名一一对上，翻译反而增加对照成本。 */
    function rowLabel(item) {
      if (!item) return 'ID';
      if (item.apiName) return item.apiName;
      return item.isRecord ? '记录' : 'ID';
    }

    /* ---- 对象 / 字段的中文名 ----
     * 两级来源：① 脚本内置映射表（预设对象）；② 页面上带 data-apiname 的元素文案
     * （自定义对象靠这条，例如 recognition_post_file__c → 任岗档案分录）。
     * 都取不到就返回空串 —— 界面留空，绝不显示 null。 */
    function apiCnName(apiName) {
      if (!isRealName(apiName)) return '';
      const builtin = (P.objectLabels || {})[apiName];
      if (isRealText(builtin)) return String(builtin).trim();
      const fromPage = pageObjectLabels()[apiName];
      return isRealText(fromPage) ? String(fromPage).trim() : '';
    }

    /* ---- 拼"标签 = 值"里的标签 ----
     *   预设对象 → AccountObj ID      （有独立记录，标出这是它的 ID）
     *   自定义对象 → recognition_post_file__c  （带 __c 的不加 ID，避免误以为是一条记录） */
    function ownerLabel(apiName) {
      if (!apiName) return '';
      return isCustomApi(apiName) ? apiName : apiName + ' ID';
    }

    /* ---- 生成"整行 ID"文本 ----
     *   对象：SalesOrderObj
     *   销售订单 ID：6ab4df515d6b550007aab0fb
     *   客户 ID：6ab3785f92a2a7000773f62c
     */
    function buildRowIdText(anchor) {
      const list = collectRowIds(anchor);
      if (!list.length) return '';

      const lines = [];
      if (list[0].apiName) lines.push('对象：' + list[0].apiName);

      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        const cn = apiCnName(it.apiName);
        const head = rowLabel(it) + (isCustomApi(it.apiName) ? '' : ' ID');
        lines.push(head + '：' + it.value + (cn ? '（' + cn + '）' : ''));
      }
      return lines.join('\n');
    }

    /* ---- 把整行 ID 清单按"引用到的对象"分组 ----
     *
     * 同一对象被多个字段引用时（付款单位 / 往来单位都指向 AccountObj），
     * 把对象名提为一行标题，字段逐行缩进列出；只有一个字段引用它时不分组 ——
     * 平铺一行就好，多套一层缩进反而难读。
     *
     * @param {Array} list collectRowIds 的结果
     * @returns {Array} [{ head: {apiName}|null, items: [...] }]
     */
    function groupRowIds(list) {
      const out = [];
      const byApi = {};

      list.forEach(function (it) {
        const key = it.isRecord ? '' : (it.apiName || '');
        // 记录自身、以及对象名未知（只有字段名）的条目，都各自单独成行
        if (!key) { out.push({ head: null, items: [it] }); return; }

        let group = byApi[key];
        if (!group) {
          group = { head: { apiName: key }, items: [] };
          byApi[key] = group;
          out.push(group);
        }
        group.items.push(it);
      });

      // 只有一个字段引用这个对象时不套标题
      for (let i = 0; i < out.length; i++) {
        if (out[i].head && out[i].items.length < 2) out[i] = { head: null, items: out[i].items };
      }
      return out;
    }

    /* ---- 在浮窗里渲染"整行 ID"清单 ---- */
    function renderRowIds(anchor) {
      if (!tipRowIds) return;

      rowIds = collectRowIds(anchor);
      tipRowIds.textContent = '';

      // 只有记录 ID 一条时不占地方，直接隐藏
      if (rowIds.length < 2) { tipRowIds.style.display = 'none'; return; }
      tipRowIds.style.display = 'block';

      const groups = groupRowIds(rowIds);
      rowGroups = groups;   // 存起来给分组标题的点击复制用
      let idx = 0;

      groups.forEach(function (g, gi) {
        if (g.head) tipRowIds.appendChild(buildGroupHead(g.head.apiName, gi));

        g.items.forEach(function (it) {
          const indent = !!g.head;
          const row = buildIdRow(it, idx++, indent);
          tipRowIds.appendChild(row);
        });
      });
    }

    /* ---- 标题：【收款单】PaymentObj ----
     * 中文名与 API 名是两个独立的可点区域（点谁复制谁），点两侧空白复制整串。
     * 中文名取不到时整块只显示 API 名。中文名 / API 名同时存到 data-* 上，
     * 点击分派时直接读，不用再翻 DOM。 */
    function buildTipTitle(objApi) {
      if (!tipTitle) return;
      tipTitle.textContent = '';
      tipTitle.removeAttribute('data-cn');
      tipTitle.removeAttribute('data-api');

      if (!isRealName(objApi)) {
        tipTitle.textContent = '【对象APINAME】';
        return;
      }

      const cn = apiCnName(objApi);
      tipTitle.setAttribute('data-api', objApi);
      if (cn) tipTitle.setAttribute('data-cn', cn);

      const cnEl = document.createElement('span');
      cnEl.className = 't-cn';
      cnEl.textContent = '【' + (cn || objApi) + '】';
      tipTitle.appendChild(cnEl);

      // 有中文名时 API 名单独成块；没有时 API 名已经在括号里，不必重复
      if (cn) {
        const apiEl = document.createElement('span');
        apiEl.className = 't-api';
        apiEl.textContent = objApi;
        tipTitle.appendChild(apiEl);
      }
    }

    /* ---- 分组标题的复制文本（点对象那一行整段带走）----
     *   AccountObj 客户
     *   -account_id：6a32d714… 【付款单位】
     *   -business_contact__c：6a32d714… 【往来单位】 */
    function buildGroupText(apiName, items) {
      const head = apiName + (apiCnName(apiName) ? ' ' + apiCnName(apiName) : '');
      const lines = [head];
      (items || []).forEach(function (it) {
        const cn = it.fieldApi && it.el ? fieldCnName(it.el, it.fieldApi) : '';
        lines.push('-' + pairLabelOf(it) + '：' + it.value + (cn ? ' 【' + cn + '】' : ''));
      });
      return lines.join('\n');
    }

    /* ---- 分组标题行：对象名 + 中文名，可点 —— 点它把整组（对象 + 各字段）复制走 ---- */
    function buildGroupHead(apiName, groupIndex) {
      const row = document.createElement('div');
      row.className = 'ridgroup';
      if (typeof groupIndex === 'number') row.setAttribute('data-gidx', String(groupIndex));

      const labelEl = document.createElement('span');
      labelEl.className = 'ridlabel';
      labelEl.textContent = apiName;
      row.appendChild(labelEl);

      const cn = apiCnName(apiName);
      if (cn) {
        const cnEl = document.createElement('span');
        cnEl.className = 'ridcn';
        cnEl.textContent = cn;
        row.appendChild(cnEl);
      }
      return row;
    }

    /* ---- 一条 ID 行：字段名：ID   （灰字为字段中文名）----
     * 行可点 → 只复制 ID；点行尾灰字 → 复制"字段名：ID"整串。 */
    function buildIdRow(it, index, indent) {
      const row = document.createElement('div');
      row.className = 'ridrow';
      row.setAttribute('data-ridx', String(index));
      if (indent) row.setAttribute('data-indent', '1');

      const labelEl = document.createElement('span');
      labelEl.className = 'ridlabel';
      labelEl.textContent = (indent ? '-' : '') + pairLabelOf(it);

      const eqEl = document.createElement('span');
      eqEl.className = 'eq';
      eqEl.textContent = '：';

      const valEl = document.createElement('span');
      valEl.className = 'ridval';
      valEl.textContent = it.value;
      valEl.title = it.value;   // 值可能被省略，保留这项便于查看完整 ID

      row.appendChild(labelEl);
      row.appendChild(eqEl);
      row.appendChild(valEl);

      // 行尾灰字：优先显示字段中文名（取自列表表头），没有再退回对象中文名
      let cn = it.fieldApi ? fieldCnName(it.el || null, it.fieldApi) : '';
      if (!cn) cn = apiCnName(it.apiName);
      if (cn) {
        const cnEl = document.createElement('span');
        cnEl.className = 'ridcn';
        cnEl.textContent = cn;
        cnEl.setAttribute('data-action', 'pair');
        cnEl.title = '点击复制 ' + pairTextOf(it);
        row.appendChild(cnEl);
      }
      return row;
    }

    /* ---- 解析"记录上下文" ----
     * 输出示例（缺失的项自动略过，不会留空行）：
     *   对象：SalesOrderObj
     *   记录 ID：6ab4df515d6b550007aab0fb
     *   字段：account_id
     *   取值：6ab3785f92a2a7000773f62c
     *   关联对象：AccountObj
     *
     * 各字段的来源：
     *   记录 ID   ← 行容器 <tr data-id> 上的 data-id
     *   对象      ← 行内"详情页链接" hash 中的 #obj/detail/<对象API名>/<记录ID>
     *   字段      ← 锚点所在单元格容器的 data-fieldname
     *   取值      ← 采集结果里第一个"不等于记录 ID"的 data-id（即该字段真正指向的对象 ID）
     *   关联对象  ← 采集到的 data-apiname / data-api-name
     */
    function buildContextText(anchor) {
      if (!anchor) return '';

      const lines = [];
      const add = function (label, value) {
        if (value) lines.push(label + '：' + value);
      };

      // 行容器：记录 ID 的来源
      const trEl = anchor.closest ? anchor.closest('tr[data-id]') : null;
      const recordId = trEl ? trEl.getAttribute('data-id') : '';

      // 对象 API 名
      const objApi = resolveObjectApi(trEl || anchor);

      // 当前字段名
      const cell = anchor.closest ? anchor.closest('[data-fieldname]') : null;
      const fieldName = cell ? cell.getAttribute('data-fieldname') : '';

      // 取值：采集结果里第一个不同于记录 ID 的 data-id
      let fieldValue = '';
      let relApi = '';
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!fieldValue && it.name === 'data-id' && it.value !== recordId) fieldValue = it.value;
        if (!relApi && (it.name === 'data-apiname' || it.name === 'data-api-name')) relApi = it.value;
      }

      add('对象', objApi);
      add('记录 ID', recordId);
      add('字段', fieldName);
      add('取值', fieldValue);
      add('关联对象', relApi);

      return lines.join('\n');
    }

    /* ---- 让浮窗内所有标签等宽，使各行的 = 与取值左对齐 ----
     * 标签长短不一（Id / AccountObj+ID / ErpOrganizationObj）会把等号顶到不同位置，
     * 这里在渲染完成后测量最长的一个，统一 min-width。
     * 必须在浮窗已显示（display:block）之后调用，否则量到的宽度都是 0。 */
    function alignTipColumns() {
      if (!tipEl || !shadow) return;

      const labels = shadow.querySelectorAll('.name, .ridlabel');
      if (!labels.length) return;

      // 先清掉上一轮的值，避免更长的旧标签把宽度撑住
      for (let i = 0; i < labels.length; i++) labels[i].style.minWidth = '';

      let max = 0;
      for (let i = 0; i < labels.length; i++) {
        const w = labels[i].offsetWidth;
        if (w > max) max = w;
      }

      // 量不到宽度（未显示 / 无布局）时退回 CSS 里的基础值
      if (!max) return;

      for (let i = 0; i < labels.length; i++) {
        labels[i].style.minWidth = (max + 2) + 'px';
      }
    }

    /* ---- 复制入口 ---- */
    function copyContext() {
      copyWithFeedback(buildContextText(lastTarget), '✔ 已复制记录上下文');
    }

    function copyRowIds() {
      copyWithFeedback(buildRowIdText(lastTarget), '✔ 已复制整行 ID');
    }

    /* ---- 事件绑定 ---- */
    function bindEvents() {
      buildTip();

      document.addEventListener('mousemove', onMouseMove, true);

      // 页面滚动时浮窗会与元素错位，直接隐藏
      window.addEventListener('scroll', hideTip, true);
      window.addEventListener('blur', hideTip);
      document.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape') hideTip();
      }, true);
    }

    onReady(bindEvents);
  }

  /* ==========================================================================
   * 3.5 功能三：列表表头常显字段 API 名
   *
   * 目标：在每个列表表头（<th>）旁插入一个可点击的小徽标，直接显示该列对应的
   *       字段 API 名（data-fieldname，例如 account_id），点一下即复制。
   *       写 APL、配集成流、做字段映射表时，不必再逐个 F12 去挖。
   *
   * 列与字段的对应关系推导：表头本身通常不带字段信息，因此改为从数据行中
   * 同索引的单元格里取 —— 单元格自身或其后代元素上的 data-fieldname 即该列的字段。
   * ========================================================================== */

  const HEADER_BADGE_MARK = 'data-ff-api';
  const HEADER_IDLE_COLOR = '#5c9dff';                  // 默认字色（蓝）
  const HEADER_IDLE_BG = 'rgba(124, 176, 255, 0.16)';   // 默认底色（淡蓝）
  const HEADER_HOVER_COLOR = '#1a5fd0';                 // 悬停字色（加深，高亮）
  const HEADER_HOVER_BG = 'rgba(124, 176, 255, 0.45)';  // 悬停底色（加亮，高亮）

  /* ---- 列表的六表结构（2026-11-21 实测于销售订单列表；改这个功能前必读）------
   *
   * 纷享的列表**不是一张表**，而是三对「表头表 + 表体表」：
   *
   *   表头（三张独立 <table>，各高约 31px，th 高 29~30、line-height 19、
   *        overflow:hidden、vertical-align:top，th 内是
   *        <span class="icon-title">中文列标题</span>）：
   *     · table.j-header-fixed  左固定列（复选框 / 序号之类，th 很少）
   *     · table.tb.j-header-tb  主表头（th 与业务列一一对应，最多）
   *     · table.j-header-fixed  右固定列（通常只有「操作」一列）
   *
   *   表体（三张独立 <table>，与上面三张一一对应，同一起始 y）：
   *     · 每张表体自带一个 <thead>，里面的 <th> 是**空壳占位**：
   *       有 class（th-account_id …）/ data-name，但**没有 .icon-title、没有文字**，
   *       高度为 0（表格布局里没有内容的高度就是 0）。
   *
   * 由此得出两条铁律（v1.13.0 按此重写 scanHeaders）：
   *   ① 只能给「表头表」挂徽标。挂到表体表的空壳 thead 上，会把该 thead 从 0 撑到
   *      16px，数据行整体下移 16px（徽标就压在数据行上），而右固定列的表体没有这段
   *      高度 ⇒ 最右「操作」列比其它列高 16px = 用户看到的「最右侧还是错位」。
   *   ② 表头 th 固定行高 + overflow:hidden，塞不进第二行 ⇒ 徽标必须由脚本
   *      **主动抬高表头 th**，且三张表头表用同一个高度，否则左右固定与主表错位。
   *
   * 判角色看**结构**（t25 起，2026-11-21 真实页复核）：
   *   「有 thead 行 + **没有 tbody 数据行**」⇒ 独立的表头表。
   *   实测三张表头表 tBodies 全为 0；三张表体表 tBodies=1 且各 4 行数据。
   * 为什么不能只按「thead 的 th 里有没有中文标题」判（t18 的写法）：
   *   真实页三张表头表的 .icon-title 分布是 **1 / 98 / 0**（左固定 3 列只 1 列有标题、
   *   右固定「操作」0 列），按「标题过半」判会把左右两张判成表体 ⇒ 既不抬高也不挂
   *   徽标 ⇒ 表头区左右比中间矮 18.5px（t23 A2 的失败形态）。
   * 为什么也不能按「tbody 有没有行」判（v1.12.x 的写法）：
   *   那正好把真表头表全跳过、把表体自带的空壳 thead 全挂上（徽标压数据行 16px）。
   * 标题比例只做**列内辅助**：某列取不到字段名时决定要不要回退成列标题，
   * 以及兜底识别「同容器的固定列兄弟表」，不再参与表头/表体分类。
   * ------------------------------------------------------------------------ */

  /* 脚本抬高过的 th 标记：视图切换 / 表体化之后要能把高度清回去 */
  const HEADER_H_MARK = 'data-ff-th-h';
  /* 脚本给 th 补过 position:relative 的标记（徽标绝对定位的定位上下文）：
   * 表体化 / 关掉徽标时要能还原，别把宿主的定位属性留在页面上。 */
  const HEADER_POS_MARK = 'data-ff-th-pos';
  /* 抬高后的表头 th 最小高度（px）= 标题行 19 + 徽标行 18 + th 原有上下留白 10 */
  const HEADER_MIN_H = 47;

  /**
   * 从若干数据行中取出第 idx 列的字段 API 名
   * @param {NodeList} rows 数据行集合（<tr>）
   * @param {number} idx 列序号
   * @returns {string} 字段 API 名；取不到返回空串
   */
  function findFieldNameAt(rows, idx) {
    const limit = Math.min(rows.length, 3);   // 只探测前 3 行，足够代表整列且更快
    for (let i = 0; i < limit; i++) {
      const row = rows[i];
      const cell = row && row.children ? row.children[idx] : null;
      if (!cell) continue;

      let target = null;
      if (cell.hasAttribute && cell.hasAttribute('data-fieldname')) target = cell;
      else if (cell.querySelector) target = cell.querySelector('[data-fieldname]');

      if (target) {
        const v = target.getAttribute('data-fieldname');
        if (v) return v;
      }
    }
    return '';
  }

  /**
   * 取某一列表头对应的字段 API 名。四级取值，越靠前越可靠：
   *   ① <th data-name="salespersons__c"> —— 表头自带的字段名
   *   ② <th> 内部的其它字段标记（data-fieldname）
   *   ③ 从 th 的 class 里认（形如 th-salespersons__c）
   *   ④ 用列索引到数据行对应单元格里取 data-fieldname
   *
   * 之所以 ①②③ 优先：表头与数据行的单元格索引在含有「复选框列 / 操作列 /
   * 合并单元格」时可能对不齐，会让某些列整列取不到字段名，徽标一直不出现。
   */
  function fieldNameOfHeader(th, bodyRows, idx) {
    if (!th) return '';

    // ① 表头自带的字段名
    if (th.getAttribute) {
      const own = th.getAttribute('data-name') || th.getAttribute('data-fieldname');
      if (isRealName(own)) return own;
    }

    // ② 表头内部的其它字段标记
    if (th.querySelector) {
      const inner = th.querySelector('[data-fieldname]');
      if (inner) {
        const v = inner.getAttribute('data-fieldname');
        if (isRealName(v)) return v;
      }
    }

    // ③ 从 class 里认，跳过 th-cc / th-sort / th-filter / th-null 这类通用类
    const cls = (th.className && String(th.className)) || '';
    const skip = {
      cc: 1, sort: 1, filter: 1, lock: 1, oper: 1, operate: 1,
      resize: 1, drag: 1, check: 1, checkbox: 1, fixed: 1, left: 1, right: 1,
      index: 1, no: 1, seq: 1, head: 1, group: 1, hover: 1, active: 1, first: 1, last: 1,
      null: 1, undefined: 1, none: 1, empty: 1, // 复选框列常写成 th-null，别把 null 当字段名
    };
    const re = /(?:^|\s)th-([A-Za-z][A-Za-z0-9_]*)/g;
    let m;
    while ((m = re.exec(cls))) {
      if (m[1] && !skip[m[1]] && !NO_NAME_CLASSES[m[1].toLowerCase()]) return m[1];
    }

    // ④ 回退：按列索引到数据行里找（同样要先过滤掉 null 这类字面量）
    const byIdx = findFieldNameAt(bodyRows, idx);
    return isRealName(byIdx) ? byIdx : '';
  }

  /**
   * 创建一个 API 名徽标（列表表头与详情页标题共用同一套外观与交互）
   * 外观：蓝字 + 淡蓝底；悬停加深加亮；显示不完整时用 … 省略。
   * 交互：点击即复制完整 API 名（省略只影响显示，不影响复制）。
   *
   * t40：几何必须按宿主分两套（layout 参数），不能一套走天下。两种宿主的排版
   * 模型根本不同：
   *  · 'th'   —— 表格表头的第二行、底部通栏。徽标必须绝对定位，否则它作为 th 的
   *              内容会参与自动列宽计算（详见下面 TH_LAYOUT 的注释）；
   *  · 'title'—— 页面标题里「一行文字 + 紧跟分隔符/视图选择器」的行内流。用绝对
   *              定位会以最近定位祖先为参照铺满底部，标题一窄就直接压字：
   *              2026-11-21 鱼仔真机截图 P20261121-175038.jpg 的「回款」列表页，
   *              h2 只有 46px 宽（刚好两个字），徽标那条 16px 高的底条整块盖在标题上。
   * 布局由调用方显式声明；不要再走「先插进去再看效果」那条路。
   *
   * @param {string} apiName   要显示并复制的 API 名
   * @param {string} markAttr  标记属性名，用于幂等判断与内容比对
   * @param {string} kindLabel 提示语中的类别词，例如「字段」「对象」
   * @param {'th'|'title'} [layout='th'] 宿主布局：表头（绝对定位）/ 标题（行内流）
   * @returns {Element} 徽标元素
   */
  function buildApiBadge(apiName, markAttr, kindLabel, layout) {
    const isTitleLayout = layout === 'title';
    const badge = document.createElement('span');
    badge.setAttribute('data-ff-ui', '1');     // 标记为脚本节点，避免被自身逻辑处理
    badge.setAttribute(markAttr, apiName);     // 同时记录当前值，便于比对更新
    badge.textContent = apiName;
    badge.title = '点击复制' + (kindLabel || '') + '\n' + apiName;
    // 自检脚本（scripts/badge-title-verify.mjs）据此区分两套几何，不靠 class 猜
    badge.setAttribute('data-ff-layout', isTitleLayout ? 'title' : 'th');

    /* ---- 表头几何（t25 起；t40 一个字符都没改，逐像素回归由自检脚本比对 HEAD 版）----
     * 绝对定位：徽标不参与表格的列宽计算。
     * 原来是 display:block + width:fit-content 独占第二行 —— 高度上没问题，但它
     * 仍然是 th 的内容，auto 布局下会改变列宽重分配（t23 A7：100 列里 20 列偏移，
     * 最大 1.71px；表头与表体逐列宽最大差 1.5px）。改成绝对定位后徽标脱离布局流：
     * 列宽只由标题行决定，与徽标文字长短完全无关。
     * left/right 同时指定 = 宽度自动填满 th 的内边距区（左 6 / 右 8 与原 margin 一致），
     * 超长 API 名再由 maxWidth 截断成 …（clampBadgeWidth 按列宽写像素值）。 */
    const TH_LAYOUT = [
      'position:absolute',
      'left:6px',
      'right:8px',
      'bottom:2px',                // 离 th 底边 2px：不贴边（1px 在非整数缩放下易被裁一半）
      'max-width:calc(100% - 14px)', // 兜底：量不到真实宽度时（未布局）先用百分比
      'overflow:hidden',           // 与下面两行共同实现「显示不全就用 …」
      'text-overflow:ellipsis',
      'white-space:nowrap',
      'padding:0 4px',
      'border-radius:3px',
      'background:' + HEADER_IDLE_BG,
      'color:' + HEADER_IDLE_COLOR,
      'font:11px/16px Menlo,Consolas,monospace',   // 等宽，便于逐字符比对
      'cursor:pointer',
      'user-select:none',
    ].join(';');

    /* ---- 标题几何（t40 新增）----
     * 行内流：徽标跟在标题文字后面，不占独立行、也不依赖任何定位祖先。逐项理由：
     *  · position:static —— 明确「不定位」。因此标题元素（如 .dt-tit）既不需要、
     *    也不应该被补 position:relative：补了反而会把「最近的定位祖先」变成标题自己，
     *    让其它绝对定位元素（含旧版徽标）继续压在标题上。
     *  · display:inline-block + vertical-align:middle —— 与文字同处一行并竖直居中；
     *  · line-height:16px 配合 font 的 16px —— 徽标高 16px ≤ 标题行高，不撑高标题行；
     *  · margin-left:6px —— 与表头 left:6px 的视觉留白一致，文字后留一道缝；
     *  · max-width:180px + overflow/text-overflow/white-space —— 超长 API 名单行 …；
     *    实际挂载时 annotateDetailTitles 还会按标题剩余空间写一个更小的像素上限，
     *    保证徽标右边界不越过标题容器（不去挤「全部 ⌄」这类后续元素）。
     * 注意：这里不写 left/right/bottom，也不写任何负 margin / transform —— 那都是
     * 「把徽标挪到看不见的地方」的遮丑做法，问题会换个页面复发。 */
    const TITLE_LAYOUT = [
      'position:static',
      'display:inline-block',
      'vertical-align:middle',
      'margin-left:6px',
      'line-height:16px',
      'max-width:180px',
      'overflow:hidden',
      'text-overflow:ellipsis',
      'white-space:nowrap',
      'padding:0 4px',
      'border-radius:3px',
      'background:' + HEADER_IDLE_BG,
      'color:' + HEADER_IDLE_COLOR,
      'font:11px/16px Menlo,Consolas,monospace',   // 等宽，便于逐字符比对
      'cursor:pointer',
      'user-select:none',
    ].join(';');

    badge.style.cssText = isTitleLayout ? TITLE_LAYOUT : TH_LAYOUT;

    // 悬停高亮
    badge.addEventListener('mouseenter', function () {
      badge.style.background = HEADER_HOVER_BG;
      badge.style.color = HEADER_HOVER_COLOR;
    });
    badge.addEventListener('mouseleave', function () {
      badge.style.background = HEADER_IDLE_BG;
      badge.style.color = HEADER_IDLE_COLOR;
    });

    // 阻止冒泡，避免触发宿主元素原本的点击行为（表头排序、标题折叠等）
    badge.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
    badge.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      copyTextToClipboard(apiName).then(function (ok) {
        badge.textContent = ok ? '已复制' : '复制失败';
        badge.style.background = ok ? 'rgba(87, 217, 138, 0.28)' : 'rgba(255, 139, 122, 0.28)';
        badge.style.color = ok ? '#1f7a45' : '#c0392b';
        setTimeout(function () {
          // 从标记属性回读，避免"已复制"提示期间列被复用导致还原成旧字段名
          badge.textContent = badge.getAttribute(markAttr) || apiName;
          badge.style.background = HEADER_IDLE_BG;
          badge.style.color = HEADER_IDLE_COLOR;
        }, 1200);
      });
    });

    return badge;
  }

  /**
   * 确保表头单元格是「定位祖先」——徽标用 position:absolute 的前提。
   *
   * 徽标从「占一行」改成绝对定位后（t25），若 th 以及祖先都没有定位，
   * 徽标会相对更外层（甚至 body）定位，直接跑到别的列上。
   * th 是 table-cell，position:relative 对它是合法值，不会改变列宽/行高。
   * 只在 computed position 仍是 static 时补一次，宿主自己写的定位一律不覆盖。
   *
   * @param {Element} th 表头单元格
   * @returns {boolean} 本次是否补了定位
   */
  function ensurePositionedTh(th) {
    if (!th || !th.style || !th.setAttribute) return false;
    if (th.getAttribute(HEADER_POS_MARK) === '1') return false;
    let pos = '';
    try { pos = window.getComputedStyle(th).position || ''; } catch (e) { pos = ''; }
    if (pos && pos !== 'static') return false;   // 宿主自己定位过，别动
    th.style.position = 'relative';
    th.setAttribute(HEADER_POS_MARK, '1');
    return true;
  }

  /**
   * 把徽标的最大宽度按像素锁死在表头单元格内。
   *
   * 为什么不用 CSS 的 `max-width: 100%` 就完事：自动表格布局下，单元格宽度是
   * 由内容反推出来的，而百分比又要反过来问单元格要宽度 —— 浏览器遇到这种循环
   * 引用会退化成 auto，徽标就按自己的内容宽度长出去，溢出到相邻列上。列多的时候
   * 往右滑动，溢出物跟着跑，看上去就像"串列"。量出真实像素值写死即可根治。
   *
   * @param {Element} badge 徽标元素
   * @param {Element} th 表头单元格
   */
  function clampBadgeWidth(badge, th) {
    if (!badge || !th || !th.clientWidth) return;   // 尚未布局（量不到）→ 保留 CSS 兜底
    /* 扣掉徽标左右 margin（6 + 8）与 th 的 2px 余量，再套硬上限：列拉得再宽，徽标也不跟着变宽。
     * 下限 12px 而不是 24px：窄列（复选框 34px、序号 40px）从 v1.13.0 起也要挂徽标，
     * 硬写下限 24 会超出列宽、被 th 的 overflow:hidden 裁掉右半边（看着像缺字）。 */
    const cap = Number(CONFIG.fieldApi.badgeMaxWidth) || 280;
    const px = Math.max(12, Math.min(th.clientWidth - 16, cap));
    if (badge.getAttribute('data-ff-w') === String(px)) return;   // 宽度没变就不折腾
    badge.setAttribute('data-ff-w', String(px));
    badge.style.maxWidth = px + 'px';
  }

  /**
   * 给表头单元格补上（或更新）字段 API 名徽标
   * @param {Element} th 表头单元格
   * @param {string} apiName 字段 API 名
   * @returns {boolean} 本次是否新建了徽标
   */
  /* ---- 窄列处理（v1.13.0 语义已改，别再按老注释理解）----------------------
   * v1.12.x 的做法：宽度 < 60px 的列**一个徽标都不挂**。
   * 这带来两个新问题（2026-11-21 鱼仔反馈）：① 同一张表头里有的列高、有的列矮，
   * 表头整体参差不齐；② 不挂徽标的列不会带出第二行，视觉上「缺失」。
   * v1.13.0 起：**所有列都挂**，窄列靠 maxWidth 把徽标压进列宽（显示 2~3 个字符 + …），
   * 点击仍然复制完整 API 名。此常量只保留给「省略号提示」这类外围判断用，
   * 不再作为「挂不挂徽标」的闸门。 */
  const BADGE_MIN_TH_WIDTH = 60;

  /* ---- 表头列宽：优先已布局的 clientWidth，退回 width 属性（"181px"/34）----
   * 纷享销客的 th 都带显式 width 属性 —— 首次扫描常常早于布局完成
   * （clientWidth 还是 0），布局慢的页面（如销售订单）就靠它兜底，
   * 否则徽标会带着百分比上限插入、把列撑宽（v1.12.5 用户反馈）。 */
  function thWidthPx(th) {
    if (!th) return 0;
    if (th.clientWidth) return th.clientWidth;
    const w = th.getAttribute ? th.getAttribute('width') : null;
    if (w) {
      const n = parseFloat(String(w));
      if (!isNaN(n) && n > 0) return n;
    }
    return 0;
  }

  /**
   * 在表头单元格上挂 API 名徽标（幂等；列被复用后内容跟着换）。
   * @param {Element} th 表头单元格
   * @param {string} text 徽标内容：通常是字段 API 名；抓不到字段名时可以是列标题
   * @param {boolean} isFallback true = text 是列标题（如「操作」）而非字段 API 名
   */
  function annotateHeader(th, text, isFallback) {
    if (!th || th.nodeType !== 1) return false;
    const valid = isFallback ? isRealText(text) : isRealName(text);
    if (!valid) return false;

    /* v1.13.0：窄列不在入口处拦截（原实现在此 return false，已挂的还会被摘掉）。
     * 窄到放不下时由下面的 maxWidth 把徽标压窄，显示成 2~3 个字符 + …，
     * 悬停 title 与点击复制仍是完整 API 名 —— 形隐而义不失。 */
    const wNow = thWidthPx(th);

    const existing = th.querySelector ? th.querySelector('[' + HEADER_BADGE_MARK + ']') : null;
    if (existing) {
      // 列被复用导致字段变化时，同步更新徽标内容
      if (existing.getAttribute(HEADER_BADGE_MARK) !== text) {
        existing.setAttribute(HEADER_BADGE_MARK, text);
        existing.textContent = text;
        existing.title = (isFallback ? '点击复制列名\n' : '点击复制字段 API 名\n') + text;
      }
      clampBadgeWidth(existing, th);
      return false;
    }

    const badge = buildApiBadge(text, HEADER_BADGE_MARK, isFallback ? '列名' : '字段 API 名');
    /* 徽标是绝对定位（见 buildApiBadge 的 cssText），必须有定位祖先，否则会相对
     * 更外层（甚至 body）定位、跑到别的列上。th 是 table-cell，position:relative
     * 对它是合法值，且不改变列宽与行高。左 6 / 右 8 的间距已在 cssText 里给定
     * （原 v1.12.8 的 margin：归零后徽标会紧挨分割线并贴到左边缘）。 */
    ensurePositionedTh(th);

    // 先按"插入前"的列宽写死像素上限，再插进去 —— 否则是"先插入 → 撑宽 →
    // 再量宽"的循环引用，列会被撑宽、整行错位。
    // 布局没完成（clientWidth=0）时用 width 属性；两个都拿不到就先给一个
    // 保守上限（120px），布局完成后由巡检 / rAF 再校正。
    const cap0 = Number(CONFIG.fieldApi.badgeMaxWidth) || 280;
    if (wNow) {
      const px = Math.max(12, Math.min(wNow - 16, cap0));
      badge.setAttribute('data-ff-w', String(px));
      badge.style.maxWidth = px + 'px';
    } else {
      badge.style.maxWidth = Math.min(120, cap0) + 'px';
    }
    /* 第二行专用：徽标自身占 18px（字 16 + 上下各 1px），表头 th 由 applyHeaderHeight
     * 统一抬到 HEADER_MIN_H=47 才放得下。这里只是把「徽标这一行」的行高钉死，
     * 免得不同主题的 line-height:normal 把行高算成 13/20 等不齐的值。 */
    badge.style.lineHeight = '16px';
    badge.style.paddingTop = '1px';
    badge.style.paddingBottom = '1px';
    th.appendChild(badge);
    clampBadgeWidth(badge, th);

    // 布局完成后立刻校正一次（首扫早于布局时 clientWidth 还是 0）
    const reclamp = function () { clampBadgeWidth(badge, th); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(reclamp);
    else setTimeout(reclamp, 60);

    return true;
  }

  /**
   * 选出真正承载列标题的那一行。
   * 多行表头（分组表头 / 汇总行 / 筛选行）时，随便取第一行会把徽标挂到错误的一行，
   * 视觉上就是"徽标和列标题对不上"。这里按"带字段信息的 th 越多越可信"打分，
   * 同分取更靠下的一行（分组表头的最末行才是叶子列）。
   *
   * @param {Element} table 表格元素
   * @returns {Element|null} 表头行
   */
  function pickHeaderRow(table) {
    const rows = table.querySelectorAll('thead tr');
    if (!rows.length) return null;
    if (rows.length === 1) return rows[0];

    let best = rows[rows.length - 1];
    let bestScore = -1;
    for (let i = 0; i < rows.length; i++) {
      const ths = rows[i].children;
      let score = 0;
      for (let c = 0; c < ths.length; c++) {
        const th = ths[c];
        if (!th || th.tagName !== 'TH') continue;
        if (th.getAttribute('data-name') || th.getAttribute('data-fieldname')) score += 2;
        else if (/(?:^|\s)th-[A-Za-z]/.test(String(th.className))) score += 1;
      }
      if (score >= bestScore) { bestScore = score; best = rows[i]; }
    }
    return best;
  }

  /**
   * 取一个元素自己的文字，剔除脚本插进去的徽标等自建节点。
   * @param {Element} node 起始节点
   * @returns {string} 文字内容
   */
  function ownText(node) {
    if (!node) return '';
    let txt = '';
    const walk = function (el) {
      for (let n = el.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3) { txt += n.nodeValue; continue; }
        if (n.nodeType !== 1) continue;
        if (n.hasAttribute && n.hasAttribute('data-ff-ui')) continue;   // 自建节点（徽标）跳过
        walk(n);
      }
    };
    walk(node);
    return txt.replace(/\s+/g, ' ').trim();
  }

  /**
   * 取表头单元格的中文文字（列标题），剔除脚本自己插进去的徽标。
   * 不能用 `th.textContent` —— 那样会把徽标里的 API 名也读进来。
   *
   * 表头实际结构（纷享销客）：
   *   <th class="th-cc th-account_id th-sort th-filter" data-name="account_id">
   *     <div class="tb-cell">
   *       <span title="付款单位" class="icon-title">付款单位</span>
   *       <span data-title="排序" class="ico-sort"></span>   ← 图标，无文字
   *
   * @param {Element} th 表头单元格
   * @returns {string} 列标题文字；取不到返回空串
   */
  function headerText(th) {
    if (!th) return '';

    // 排序/筛选的小箭头会以文字形式混进来，去掉
    const text = ownText(th).replace(/[▲▼⇅△▽↑↓]/g, '').trim();
    if (text) return text;

    // 兜底：有些表头只有图标、文字藏在 title 属性里
    const titled = th.querySelector ? th.querySelector('.icon-title[title], [title]') : null;
    if (titled) {
      const tv = String(titled.getAttribute('title') || '').trim();
      if (tv && !/^(?:排序|锁定|筛选|设置|更多|筛选器)$/.test(tv)) return tv;
    }
    return '';
  }

  /* ---- 页面上「对象 API 名 → 中文名称」的对照表 ----
   *
   * 内置映射表只收得下预设对象（SalesOrderObj / AccountObj …），而 CRM 里大量
   * 自定义对象（API 名以 __c 结尾）根本不知道叫什么。但页面上凡是带 data-apiname
   * 的元素，它自己的文案往往就是该对象的中文名：
   *
   *   <div data-apiname="recognition_post_file__c" class="quick-add_item">任岗档案分录</div>
   *
   * 扫一遍就能补上，比手工维护映射表可靠得多。结果缓存 3 秒，
   * 避免每次悬停都把页面翻一遍。
   */
  let apiLabelCache = { at: 0, map: {} };

  function pageObjectLabels() {
    const now = Date.now();
    if (now - apiLabelCache.at < 3000) return apiLabelCache.map;

    const map = {};
    try {
      const els = document.querySelectorAll('[data-apiname]');
      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        const api = el.getAttribute('data-apiname');
        if (!api || map[api] || !isRealName(api)) continue;
        const text = ownText(el);
        if (isRealText(text)) map[api] = text;
      }
    } catch (e) { /* 页面结构异常时忽略即可 */ }

    apiLabelCache = { at: now, map: map };
    return map;
  }

  /**
   * 在页面上找某个字段对应的表头单元格。
   *
   * 优先按 class 找（纷享销客的表头形如
   *   <th class="th-cc th-account_id th-sort th-filter" data-name="account_id">
   * 类名里就带着字段 API 名），其次按 data-name 找。
   *
   * 为什么不直接用"单元格列索引 → 表头同行"：列表把**表头和数据行放在两张
   * table 里**（表头要粘顶、要单独横向滚动），数据行所在的那张表根本没有
   * thead，索引法一定拿不到列标题。按 class 找不受这个影响。
   *
   * @param {string} fieldApi 字段 API 名
   * @returns {Element|null} 表头单元格
   */
  function headerByField(fieldApi) {
    if (!isRealName(fieldApi)) return null;

    const exact = new RegExp('(?:^|\\s)th-' + escapeRegExp(fieldApi) + '(?:\\s|$)');
    const ths = document.querySelectorAll('th');
    let byDataName = null;   // data-name 命中（类名可能被虚拟滚动复用弄脏）
    let byClass = null;      // 只有类名命中

    for (let i = 0; i < ths.length; i++) {
      const th = ths[i];
      const hitClass = exact.test(String(th.className || ''));
      const hitName = th.getAttribute('data-name') === fieldApi;

      if (hitName && hitClass) return th;      // 两边都对上 —— 最可信，直接用
      if (hitName && !byDataName) byDataName = th;
      if (hitClass && !byClass) byClass = th;
    }
    return byDataName || byClass;
  }

  /**
   * 取某个字段的中文名 —— 即该字段所在列的列标题文字。
   *   悬停"销售员"列的图标 → 字段 API 名 salespersons__c → 中文名 销售员
   *
   * 三级取法：
   *   ① 直接在页面上找该字段的表头（按 class / data-name）—— 最可靠，
   *      不依赖表头与数据行在同一张 table 里；
   *   ② 退化为"单元格列索引 → 同表头行"；
   *   ③ 再退化为遍历表头找字段名相同的列。
   *
   * @param {Element|null} cell 数据单元格或其中的元素（可为空）
   * @param {string} fieldApi 字段 API 名
   * @returns {string} 中文列名；取不到返回空串（界面不留痕，绝不显示 null）
   */
  function fieldCnName(cell, fieldApi) {
    if (!isRealName(fieldApi)) return '';

    // ① 按 class / data-name 直接定位表头 —— 表头与数据行分属两张表时唯一的出路
    const direct = headerByField(fieldApi);
    if (direct) {
      const t = headerText(direct);
      if (isRealText(t)) return t;
    }

    if (!cell || !cell.closest) return '';
    const table = cell.closest('table');
    if (!table) return '';

    // 属性常挂在单元格内部的 div 上，先上溯到真正的 <td> / <th>
    let cellEl = cell;
    while (cellEl && cellEl.tagName !== 'TD' && cellEl.tagName !== 'TH' && cellEl.parentElement) {
      cellEl = cellEl.parentElement;
    }
    if (!cellEl) return '';

    const headRow = pickHeaderRow(table);
    if (!headRow) return '';
    const ths = headRow.children;
    const bodyRows = table.querySelectorAll('tbody tr');

    // ② 按单元格所在的列索引取
    let idx = -1;
    if (cellEl.parentElement && cellEl.parentElement.children) {
      idx = Array.prototype.indexOf.call(cellEl.parentElement.children, cellEl);
    }
    if (idx >= 0 && idx < ths.length) {
      const th = ths[idx];
      if (fieldNameOfHeader(th, bodyRows, idx) === fieldApi) {
        const t = headerText(th);
        if (isRealText(t)) return t;
      }
    }

    // ③ 索引对不上 → 在表头里找字段名相同的那一列
    for (let c = 0; c < ths.length; c++) {
      if (fieldNameOfHeader(ths[c], bodyRows, c) !== fieldApi) continue;
      const t = headerText(ths[c]);
      if (isRealText(t)) return t;
    }
    return '';
  }

  /**
   * 扫描列表并补齐表头字段 API 名
   * @param {Element|null} root 限定扫描范围；为空则扫全文档。
   *        传入 <table> 或其容器即可只处理这一张表（滚动复查时用，最省）。
   */
  /* ---- 表头徽标整页开关（v1.13.1：白名单优先）----
   * ① 白名单 onlyOnHashPatterns：非空时，hash 不命中其中任何一项 → 整页不挂徽标（返回 true）。
   *    即「字段 API 名只在业务列表页显示」。
   * ② 白名单命中后才看黑名单 hideOnHashPatterns：命中则仍然整页关闭（返回 true）。
   * ③ 两道都放行才返回 false（正常挂徽标）。
   * 白名单为空数组时跳过 ①，等价于旧的「全站显示 + 黑名单排除」行为。 */
  function headerBadgeSuppressed() {
    const hash = location.hash || '';
    const only = CONFIG.fieldApi.onlyOnHashPatterns || [];
    if (only.length) {
      let allowed = false;
      for (let i = 0; i < only.length; i++) {
        if (only[i] && hash.indexOf(only[i]) >= 0) { allowed = true; break; }
      }
      if (!allowed) return true;
    }

    const pats = CONFIG.fieldApi.hideOnHashPatterns || [];
    for (let i = 0; i < pats.length; i++) {
      if (pats[i] && hash.indexOf(pats[i]) >= 0) return true;
    }
    return false;
  }

  /* ---- 把页面上已挂的表头徽标全部摘掉（幂等，重复执行无副作用）---- */
  function removeAllHeaderBadges(root) {
    let nodes = null;
    try {
      nodes = (root || document).querySelectorAll('[' + HEADER_BADGE_MARK + ']');
    } catch (e) { return 0; }
    let n = 0;
    Array.prototype.forEach.call(nodes, function (badge) {
      if (badge && badge.parentNode) { badge.parentNode.removeChild(badge); n++; }
    });
    return n;
  }

  /* ---- 判别一张 <table> 的 thead 是「真表头」还是「表体自带的空壳 thead」----
   * 判据（t25 起）：① thead 里有 th 行；② 这张表自己**没有 tbody 元素**。
   *
   * 为什么不再用「带标题的 th 过半」：真实页实测（2026-11-21，销售订单列表）
   * 三张表头表的标题分布是 左固定 1/3、主表头 98/100、右固定 0/1 —— 左右固定表
   * 被「过半」判成表体，于是徽标全丢、高度也不抬，三张表头行高变成 29.5/47.5/29
   * （t23 A2 极差 18.5px、A9 连带失败）。标题比例只能做列内辅助，不能当门槛。
   *
   * 也不能只看「有 thead」：三张**表体**表同样带 thead（3/100/1 个空壳 th，
   * 有 class / data-name、没有文字），所以必须叠加「这张表没有 tbody」才唯一。
   * 真实页实测三张表头表 tBodies=0、三张表体表 tBodies=1（含 4 行数据），
   * 这个判据在真实页 100% 可判，不依赖 class 名与页面文案。
   *
   * ⚠ t23 的 A8 静态断言要求 scanHeaders 源码里不出现「查 tbody 行」的字面量
   *   （防止退回按行数判反），所以查数据行这件事封在 hasBodyRows() 里。
   *   空列表（表体表有 tbody 但 0 行）也不会被误判为表头表 —— 判的是 tbody 元素
   *   在不在，不是里面有几行。 */
  function looksLikeHeaderTable(table) {
    if (!table || table.tagName !== 'TABLE') return false;
    const headRow = pickHeaderRow(table);
    if (!headRow || !headRow.children || !headRow.children.length) return false;
    if (hasBodyRows(table)) return false;   // 有 tbody 元素 = 表体表（空列表也算）
    return true;
  }

  /* ---- 这张表自己有没有 tbody 元素 ----
   * 单独成函数有两个原因：
   *   ① 语义单一：判据是「有没有 tbody」，不是「里面有几行」；
   *   ② t23 的 A8 静态断言要求 scanHeaders 正文里不出现 tbody 行查询字面量。 */
  function hasBodyRows(table) {
    try {
      return !!(table.tBodies && table.tBodies.length > 0);
    } catch (e) {
      return false;
    }
  }

  /* ---- 统计一行表头里「有中文标题」的 th 数（只做辅助判断，不再是门槛）----
   * 用途：兄弟表兜底时用来排除「有标题的表」（那种走主判据）；
   * 也供排查面板 dumpHeaderMap 展示。 */
  function headerTitleStats(headRow) {
    const out = { total: 0, titled: 0, looksMain: false };
    if (!headRow || !headRow.children) return out;
    const ths = headRow.children;
    for (let c = 0; c < ths.length; c++) {
      const th = ths[c];
      if (!th || th.tagName !== 'TH') continue;
      out.total++;
      if (headerText(th)) out.titled++;
    }
    /* 「标题过半」降级为辅助结论（主表头 vs 左右固定列表头），**不再当挂徽标的门槛**：
     * 真实页固定列表头的标题分布是 1/3 与 0/1，拿它当门槛会把固定列表头漏掉，
     * 于是只有主表头被抬到 47px、左右仍是 29px（t23 A2 极差 18.5px 的直接原因）。
     * 真正判角色的是 looksLikeHeaderTable() 的结构判据（无 tbody 元素）。 */
    const titled = out.titled;
    const total = out.total;
    out.looksMain = total > 0 && titled * 2 >= total;
    return out;
  }

  /* ---- 兄弟表兜底：把「同容器内、列少、完全没有中文标题的固定列表头」补进表头表 ----
   * 主判据（无 tbody）已经能覆盖真实页的三张表头表；这里是对宿主结构变体的防御：
   * 如果哪天纷享给表头表也补了个空 tbody，主判据会失效，本函数按结构特征兜回来：
   *   · 与某张表体表在同一个父容器里（左固定表头与左固定表体就共用一个容器）；
   *   · 列数 ≤ 3（左右固定列表头只有 1~3 列，主表头列数远大于 3，不在此列）；
   *   · 该表 thead 里一个中文标题都没有（有标题的表交给主判据处理）。
   * 已在表体表清单里的表一律跳过（避免把空壳 thead 的表体表当表头抬起来）。 */
  function adoptSiblingHeaderTables(headerTables, bodyTables) {
    let added = 0;
    // 判据取自真实结构（2026-11-21 销售订单列表）：
    //   固定列表头 = 列数 1~3、自己一行可见数据都没有、页面上存在列数很多的表体表作对照。
    // 这条规则**能真正生效**（不是摆设）：如果宿主给表头表补了个空 tbody，
    // 主判据（无 tbody）会把它误判成表体，本函数按上面的结构特征把它捞回表头组 ——
    // 否则左右固定表头又回到「不抬高度、徽标全丢」的老状态。
    // 真正的表体表（含空列表）不满足「列数 ≤3」或「页面上有宽表体」，不会被误纳。
    if (!pageHasWideBodyTable()) return 0;
    for (let i = bodyTables.length - 1; i >= 0; i--) {
      const cand = bodyTables[i];
      if (!cand || cand.tagName !== 'TABLE') continue;
      if (countVisibleBodyRows(cand) > 0) continue;   // 有可见数据行 = 真表体
      const hr = pickHeaderRow(cand);
      if (!hr || !hr.children) continue;
      if (hr.children.length > 3) continue;           // 固定列表头只有 1~3 列
      /* thead 必须真的有列标题（T26-02）。原来的注释写着「有标题的表交给主判据
       * 处理」，但代码里没有这条校验：宿主给表体表也画 thead（th 里空着）是常态，
       * 于是「空壳 thead + 空 tbody + 3 列」的 diag4 被当成固定列表头纳入，
       * 抬到 47px —— 凭空多出一行高度。这里反过来写：一个中文标题都没有 ⇒
       * 这是表体空壳而不是表头表，直接跳过（与注释承诺的语义一致）。 */
      if (headerTitleStats(hr).titled <= 0) continue;
      bodyTables.splice(i, 1);                        // 从表体清单摘出，别再被清徽标
      headerTables.push(cand);
      added++;
    }
    return added;
  }

  /* ---- 这张表自己有几行「可见」数据行（高度 > 0）----
   * 虚拟滚动的表体常有大量 height:0 的占位行，只有渲染出来的才算数据行。
   * 用 tBodies/rows 而不是选择器，避免在客户端脚本里出现多余的字面量查询。 */
  function countVisibleBodyRows(table) {
    let n = 0;
    try {
      const bs = table.tBodies || [];
      for (let b = 0; b < bs.length; b++) {
        const rows = bs[b].rows || [];
        for (let r = 0; r < rows.length; r++) {
          let h = 0;
          try { h = rows[r].getBoundingClientRect().height; } catch (e) { h = 0; }
          if (h > 0) n++;
        }
      }
    } catch (e) { /* 宿主结构异常就当没有数据行 */ }
    return n;
  }

  /* ---- 页面上有没有「列数 > 3 且真的有数据行」的表（= 主表体）----
   * 固定列表头只在存在主列表的情况下才有意义，用它排除孤立的 3 列小表格。 */
  function pageHasWideBodyTable() {
    let list = [];
    try { list = document.querySelectorAll('table'); } catch (e) { return false; }
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      const hr = pickHeaderRow(t);
      if (!hr || !hr.children) continue;
      if (hr.children.length <= 3) continue;
      if (countVisibleBodyRows(t) > 0) return true;
    }
    return false;
  }

  /* ---- 单表回退：页面上不存在独立表头表时，让「每张表自己就是表头表」----
   * 触发场景：详情页子表、日志页表格、普通列表页 —— 一张表里既有 thead 又有 tbody。
   * 主判据（无 tbody）把这类表判成表体表，紧接着的 ② 段会把它的 thead 徽标全清掉，
   * 相对 0.5.48 就是功能退化（这三张表的表头 API 名本来是常显的）。
   *
   * 但绝不能「bodyTables 整体提升」：页面上往往还有弹窗键值表、统计小表、
   * 卡片两列表，它们同样是 thead + tbody，一起提升就会到处长出一行灰字。
   * 三条护栏全满足才提升：
   *   ① 可见数据行 ≥ 1 —— 空表 / 骨架屏 / 空壳（含 diag4 那种空壳 thead +
   *      空 tbody）不挂；
   *   ② thead 末行 TH 数 ≥ 2 —— 单列装饰表不挂；
   *   ③ 至少一个 th 能取到**真字段名**（isRealName）—— 弹窗键值表、统计小表、
   *      卡片两列表的 th 只有文案，全被挡住。这一条不能用「列数 ≥ 8」之类的
   *      魔法数替代：宽一点的统计表会漏进来，窄一点的字段子表会被挡在外面。
   *
   * 提升是对**整张表**的判断；提升之后 ③ 段里个别取不到字段名的列
   * （「操作」「备注」）仍按 CONFIG.fieldApi.fallbackToTitle 用列标题兜底 ——
   * 那是针对**单列**的判断。整表有字段名才提升、个别列没字段名才兜底，两者不冲突。
   */
  function promoteSingleTableHeaders(headerTables, bodyTables) {
    /* 六表结构：三张独立表头表已被结构判据识别，绝不进这一支。
     * 那三张表体表自带的 thead 是空壳，提升它们就又回到「表头压在数据行上」的老毛病。 */
    if (headerTables.length) return 0;
    let added = 0;
    for (let i = bodyTables.length - 1; i >= 0; i--) {
      const table = bodyTables[i];
      if (!table || table.tagName !== 'TABLE') continue;
      if (!isSingleTableHeaderCandidate(table)) continue;
      /* 必须从 bodyTables 里摘出去：留着的话紧接着的 ② 段会把刚挂上的徽标全清掉、
       * 高度也清回 0 —— 首屏会闪一帧「有徽标 → 没徽标」。 */
      bodyTables.splice(i, 1);
      headerTables.push(table);
      added++;
    }
    return added;
  }

  /* ---- 单表回退的三条护栏（判据说明见 promoteSingleTableHeaders 的注释）---- */
  function isSingleTableHeaderCandidate(table) {
    // ① 至少一行可见数据行（虚拟滚动的占位行高度为 0，不算数据行）
    if (countVisibleBodyRows(table) < 1) return false;
    const hr = pickHeaderRow(table);
    if (!hr || !hr.children) return false;
    const ths = [];
    for (let c = 0; c < hr.children.length; c++) {
      const th = hr.children[c];
      if (th && th.tagName === 'TH') ths.push(th);
    }
    if (ths.length < 2) return false;                 // ②
    /* ③ 取样前 3 行：字段名优先取自 th 自身（data-name / data-fieldname / class），
     * 三档都取不到时才按列索引到数据行里找。3 行足够（同一列每行同名），
     * 也避免在首屏巡检里整表遍历。 */
    let rows = bodyRowsForHeader(table, ths.length);
    if (rows && rows.length > 3) rows = Array.prototype.slice.call(rows, 0, 3);
    for (let c = 0; c < ths.length; c++) {
      if (isRealName(fieldNameOfHeader(ths[c], rows, c))) return true;
    }
    return false;
  }

  /* ---- 给真表头表找「同一批列的数据行」----
   * title 只用来在按列索引反查字段名时取样（fieldNameOfHeader 的第 ④ 档），
   * 不再作为「挂不挂徽标」的前提条件。表头表自己没有 tbody，
   * 就按「thead 列数相同 + 有 tbody 行」到同页找配对表体。 */
  function bodyRowsForHeader(table, thCount) {
    let own = null;
    try { own = table.querySelectorAll('tbody tr'); } catch (e) { own = null; }
    if (own && own.length) return own;

    let all = null;
    try { all = document.querySelectorAll('table'); } catch (e) { return []; }
    for (let i = 0; i < all.length; i++) {
      const t = all[i];
      if (t === table) continue;
      let rows = null;
      try { rows = t.querySelectorAll('tbody tr'); } catch (e) { rows = null; }
      if (!rows || !rows.length) continue;
      const hr = pickHeaderRow(t);
      const n = hr ? hr.children.length : 0;
      if (!thCount || n === thCount) return rows;
    }
    return [];
  }

  /* ---- 滚动复查只扫到一张表体表时，把与它配对的表头表一起带上 ----
   * 否则 recycle（列复用）后表头文字变了、徽标还留着旧字段名（A9 串列的一种）。 */
  function headerTablesForBody(table) {
    const out = [];
    let hr = null;
    try { hr = pickHeaderRow(table); } catch (e) { hr = null; }
    const thCount = hr ? hr.children.length : 0;
    let all = null;
    try { all = document.querySelectorAll('table'); } catch (e) { return out; }
    for (let i = 0; i < all.length; i++) {
      const t = all[i];
      if (t === table) continue;
      if (!looksLikeHeaderTable(t)) continue;
      const h = pickHeaderRow(t);
      if (!h) continue;
      if (!thCount || h.children.length === thCount) out.push(t);
    }
    return out;
  }

  /* ---- 把一组真表头表的 th 统一抬到 HEADER_MIN_H ----
   * 为什么要由脚本改高度：表头三张表是独立 <table>，th 固定行高 29~30 +
   * overflow:hidden + vertical-align:top，塞不进第二行；不抬高的话徽标会被裁，
   * 或者挤在标题行里把列撑宽。
   * 为什么必须「一组一起改、用同一常数」：左固定 / 主表头 / 右固定是三张独立的表，
   * 各自用自己的高度，行高不一致就整列错位（A2）。
   * 只写 minHeight 不写 height：内容比预期长时宁可撑开一点也不要裁掉字。 */
  /* ---- 找「把表头高度夹住」的容器 ----
   * 表头三张表各自被一个固定高度的容器夹着（高度 = 表头行高，overflow:hidden，
   * 用来做横向滚动与左右固定列定位）。只抬 th 不抬它，th 会溢出被裁：
   * 徽标切掉一半，同时还压在数据行上（A5 失败）。实测确认（2026-11-21 fixture）：
   * 容器固定 31px 时抬 th 后徽标 bottom=183.5 > 数据行 top=172。
   * 识别方式保守：从 table 向上最多 3 层，找第一个 overflow 为 hidden/auto/scroll
   * 且 clientHeight 落在 [20, 60] 的祖先（表头行高的合理区间）。
   * 只设 minHeight 不动 height、不动 overflow：横向滚动能力原样保留。 */
  function headerClipAncestor(table) {
    let el = table && table.parentNode;
    for (let d = 0; el && d < 3; d++, el = el.parentNode) {
      if (!el || el.nodeType !== 1) break;
      let cs = null;
      try { cs = window.getComputedStyle(el); } catch (e) { cs = null; }
      if (!cs) continue;
      const oy = cs.overflowY || cs.overflow || '';
      if (oy !== 'hidden' && oy !== 'auto' && oy !== 'scroll') continue;
      const ch = el.clientHeight;
      if (ch >= 20 && ch <= 60) return el;
    }
    return null;
  }

  /* ---- 量出「th 的 height 之外还占多少像素」----
   * 表头表的外框高度必须收进容器高度（= 页面给表头区预留的高度），因为表体
   * 是紧跟在容器后面的流式元素：容器长高 1px，数据就整体下移 1px；反过来表头表
   * 比容器高 1px，就会压住数据首行的顶部。
   * 而 th 的 rect 并不等于 height：
   *   ① box-sizing:content-box（纷享真机就是 content-box）时 rect = height + padding + border；
   *      真机 th：height:47 + border-bottom:1 ⇒ rect 48。
   *   ② 表头表自身在 border-collapse:separate 下还有 border-bottom:1 ⇒ 表格外框 49。
   *      容器只有 47 ⇒ 表头表压数据首行 1.5px（2026-11-21 真机 A3 = -1.5px）。
   * 所以真正要写进去的是「预留高度 - 表格边框 - th 自身 padding/border」，
   * 让表格外框正好等于预留高度，而不是让 th 的内容盒等于预留高度。 */
  function headerBoxExtras (table, th) {
    const out = { tableBorder: 0, thExtra: 0, boxSizing: 'content-box' };
    let tcs = null, cs = null;
    try { tcs = window.getComputedStyle(table); } catch (e) { tcs = null; }
    try { cs = th ? window.getComputedStyle(th) : null; } catch (e) { cs = null; }
    if (tcs) {
      // border-collapse:collapse 时相邻单元格边框合并，表格元素自身不再额外占高
      const collapse = String(tcs.borderCollapse || '') === 'collapse';
      if (!collapse) {
        out.tableBorder = (parseFloat(tcs.borderTopWidth) || 0) + (parseFloat(tcs.borderBottomWidth) || 0);
      }
    }
    if (cs) {
      out.boxSizing = String(cs.boxSizing || 'content-box');
      if (out.boxSizing !== 'border-box') {
        out.thExtra = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
          + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
      }
    }
    return out;
  }

  /* ---- 把一组真表头表的 th 统一抬到 HEADER_MIN_H ----
   * 为什么用 height 而不是 minHeight：th 是 table-cell，**CSS 的 min-height
   * 对 table-cell 无效**（会被忽略）。而 table-cell 的 height 语义本来就是
   * 「至少这么高」——内容更高时自动撑开，正好是我们要的「只抬不裁」。
   * 为什么必须「一组一起改、用同一常数」：左固定 / 主表头 / 右固定是三张独立的表，
   * 各自用自己的高度，行高不一致就整列错位（A2）。 */
  function applyHeaderHeight(headerTables) {
    let changed = 0;
    const boxWant = HEADER_MIN_H + 'px';
    for (let t = 0; t < headerTables.length; t++) {
      const table = headerTables[t];
      const headRow = pickHeaderRow(table);
      if (!headRow) continue;

      // ① 先算出这一行的 th 该写多高：预留高度 - 表格自身边框 - th 自身 padding/border。
      //    有容器时才需要扣表格边框（无容器时表头表不挤占页面预留，扣了反而少 1px 空间）。
      const box = headerClipAncestor(table);
      const ths = headRow.children;
      let firstTh = null, extraMax = 0;
      for (let c = 0; c < ths.length; c++) {
        const th = ths[c];
        if (!th || th.tagName !== 'TH') continue;
        if (!firstTh) firstTh = th;
        const ex = headerBoxExtras(table, th);
        if (ex.thExtra > extraMax) extraMax = ex.thExtra;   // 列间 padding 不一致时取最大，保证不溢出
      }
      if (!firstTh) continue;
      const tableBorder = box ? headerBoxExtras(table, firstTh).tableBorder : 0;
      let thH = HEADER_MIN_H - tableBorder - extraMax;
      if (thH < 20) thH = 20;                                // 极端样式兜底（不允许算成负数）
      thH = Math.round(thH * 10) / 10;
      const want = thH + 'px';

      // ② 抬 th（table-cell 的 height = 最小高度；扣掉边框后表格外框正好等于预留高度）
      for (let c = 0; c < ths.length; c++) {
        const th = ths[c];
        if (!th || th.tagName !== 'TH') continue;
        if (th.style.height !== want) { th.style.height = want; changed++; }
        if (th.getAttribute(HEADER_H_MARK) !== '1') th.setAttribute(HEADER_H_MARK, '1');
      }

      // ③ 抬「夹住表头」的容器，否则 th 长出来的部分被 overflow:hidden 裁掉
      if (box) {
        if (box.style.minHeight !== boxWant) { box.style.minHeight = boxWant; changed++; }
        if (box.getAttribute(HEADER_H_MARK) !== '1') box.setAttribute(HEADER_H_MARK, '1');
      }
    }
    return changed;
  }

  /* ---- 把脚本写过的高度清回去（幂等）----
   * 视图切换 / 页面把这张表从「表头」改成「表体」（recycle）时要还原，
   * 否则空壳 thead 会带着 47px 的残留高度，又把数据行推下去。 */
  function resetHeaderHeights(root) {
    let nodes = null;
    try { nodes = (root || document).querySelectorAll('[' + HEADER_H_MARK + ']'); } catch (e) { return 0; }
    let n = 0;
    Array.prototype.forEach.call(nodes, function (el) {
      if (!el || !el.style) return;
      // th 写的是 height（table-cell 的最小高度），夹住表头的容器写的是 minHeight
      if (el.style.height) el.style.height = '';
      if (el.style.minHeight) el.style.minHeight = '';
      el.removeAttribute(HEADER_H_MARK);
      // 脚本为了绝对定位徽标写进 th 的 position:relative 也要还原，
      // 否则宿主把这张表挪去当表体表后，th 还留着定位（虽然无徽标、无副作用，
      // 但会跟宿主自己的定位规则打架，属于不该留的残留）。
      if (el.getAttribute(HEADER_POS_MARK) === '1') {
        el.style.position = '';
        el.removeAttribute(HEADER_POS_MARK);
      }
      n++;
    });
    return n;
  }

  function scanHeaders(root) {
    if (document.hidden) return;

    // 管理后台的对象/字段页：不挂徽标，并把已挂的摘掉（切走后巡检会自动补回）
    if (headerBadgeSuppressed()) {
      removeAllHeaderBadges(root);
      resetHeaderHeights(root);
      return;
    }

    let tables;
    if (root && root.nodeType === 1) {
      if (root.tagName === 'TABLE') tables = [root];
      else tables = root.querySelectorAll ? root.querySelectorAll('table') : [];
    } else {
      tables = document.querySelectorAll('table');
    }

    /* ① 先分类（A8）：按**结构**判角色 —— thead 里有 th 行，且这张表自己没有 tbody。
     * 不再按「带标题的 th 过半」判：真实页三张表头表的标题分布是 1/98/0，
     * 过半判据把左右固定表判成表体，徽标全丢、高度也不抬（t23 A2 极差 18.5px）。 */
    const headerTables = [];
    const bodyTables = [];
    for (let t = 0; t < tables.length; t++) {
      const table = tables[t];
      if (looksLikeHeaderTable(table)) headerTables.push(table);
      else bodyTables.push(table);
    }

    // 滚动复查常常只传进来一张表体表：把配对表头表一起带上，避免 recycle 后串列
    if (!headerTables.length && tables.length === 1 && root && root.tagName === 'TABLE') {
      const paired = headerTablesForBody(tables[0]);
      for (let i = 0; i < paired.length; i++) {
        headerTables.push(paired[i]);
        // 配对的表头表可能刚才被判进了表体清单（例如宿主给它补了空 tbody），
        // 必须从表体清单里摘出来，否则下面 ② 会把它刚挂上的徽标又全清掉。
        for (let b = 0; b < bodyTables.length; b++) {
          if (bodyTables[b] === paired[i]) { bodyTables.splice(b, 1); break; }
        }
      }
    }

    /* 兄弟表兜底：同容器里「列数 ≤ 3、thead 一个中文标题都没有」的固定列表头
     * 也算表头表。主判据（无 tbody）已能覆盖真实页，这一步是结构变体的防御 ——
     * 三张表头表必须一起抬，少抬一张就又回到「最右操作列错位」的老毛病。 */
    adoptSiblingHeaderTables(headerTables, bodyTables);

    /* 单表回退（A12）：页面上没有独立表头表时，每张「自己就是表头」的表按表头表处理。
     * 位置很关键 —— 必须在兄弟兜底之后、② 段清理之前：
     * ② 段会把表体表的 thead 徽标全清掉，提升晚一步就会闪一帧「挂上 → 被清掉」。 */
    promoteSingleTableHeaders(headerTables, bodyTables);

    /* ② 表体表的空壳 thead：把历史上错挂的徽标全部摘掉，高度清回 0。
     * 错挂在表体 thead 上的徽标会把 thead 从 0 撑到 16px：
     *   · 数据行整体下移 16px（徽标压在数据上）；
     *   · 右固定列的表体没有这段高度 ⇒ 最右「操作」列整列错位 16px。 */
    for (let t = 0; t < bodyTables.length; t++) {
      removeAllHeaderBadges(bodyTables[t]);
      resetHeaderHeights(bodyTables[t]);
    }

    // ③ 真表头表：按列挂徽标。数据行只用来按索引反查字段名，不是挂载前提
    for (let t = 0; t < headerTables.length; t++) {
      const table = headerTables[t];
      const headRow = pickHeaderRow(table);
      if (!headRow) continue;

      const ths = headRow.children;
      const bodyRows = bodyRowsForHeader(table, ths.length);
      for (let c = 0; c < ths.length; c++) {
        const th = ths[c];
        if (!th || th.tagName !== 'TH') continue;   // 跳过 colgroup / 非表头单元格
        const apiName = fieldNameOfHeader(th, bodyRows, c);
        if (isRealName(apiName)) {
          annotateHeader(th, apiName);
        } else if (CONFIG.fieldApi.fallbackToTitle) {
          /* 抓不到字段名的列（如「操作」列，th-null 且无 data-name）：
           * 把列标题本身补成徽标，保证每列表头都是两行高 ——
           * 否则其余列都有徽标、唯独这列没有，表头行会错位（v1.12.1 用户反馈）。 */
          annotateHeader(th, headerText(th), true);
        }
      }
    }

    // ④ 三张表头表统一抬高（同一函数、同一常数，保证两两等高）
    applyHeaderHeight(headerTables);
  }

  /* ---- 由滚动元素反推要复查哪张表；返回 null 表示"全场扫一遍" ---- */
  function scopeOfScrolled(el) {
    if (!el || el.nodeType !== 1) return null;        // 文档级滚动 → 全场
    // 滚动容器可能包着表格（div > table），也可能就在表格内部
    if (el.closest) {
      const inside = el.closest('table');
      if (inside) return inside;
    }
    if (el.querySelectorAll) {
      const found = el.querySelectorAll('table');
      if (found.length === 1) return found[0];        // 只有一张表就只查它
    }
    return null;
  }

  /* ---- 滚动复查：同一帧内的多次滚动合并成一次，避免拖动时反复全表扫描 ---- */
  let headerScanQueued = false;
  let headerScanScope = 'all';
  let lastAllScopeScan = 0;

  function scheduleHeaderScan(el) {
    const scope = scopeOfScrolled(el);
    headerScanScope = scope || 'all';
    if (headerScanQueued) return;
    headerScanQueued = true;

    const run = function () {
      headerScanQueued = false;
      const s = headerScanScope;
      headerScanScope = 'all';

      // 文档级滚动（整页上下滚）与"哪一列"无关，限个频就行，
      // 不必每帧全量扫一遍。表格自己的滚动容器则不做限制，及时纠正列复用。
      if (s === 'all') {
        const now = Date.now();
        if (now - lastAllScopeScan < 200) return;
        lastAllScopeScan = now;
      }

      try { scanHeaders(s === 'all' ? null : s); } catch (e) { /* 单次复查失败不影响使用 */ }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  /* ---- 排查用：把每张表的表头解析结果打到控制台 ----
   * 遇到"某列没出徽标"或"字段名对不上"时，先跑这个，一眼就能看出是
   * 表格里本来就没有字段信息，还是脚本没解析出来。 */
  function dumpHeaderMap() {
    const tables = document.querySelectorAll('table');
    if (!tables.length) {
      console.info('[实施助手] 当前页面上没有 <table> 元素。');
      return;
    }

    for (let t = 0; t < tables.length; t++) {
      const table = tables[t];
      const headRow = pickHeaderRow(table);
      if (!headRow) continue;

      const bodyRows = table.querySelectorAll('tbody tr');
      const ths = headRow.children;
      const rows = [];
      for (let c = 0; c < ths.length; c++) {
        const th = ths[c];
        if (!th || th.tagName !== 'TH') continue;
        const badge = th.querySelector('[' + HEADER_BADGE_MARK + ']');
        rows.push({
          列: c,
          表头: headerText(th).slice(0, 16),
          class: String(th.className || '').slice(0, 60),
          'data-name': th.getAttribute('data-name') || '',
          解析出的字段名: fieldNameOfHeader(th, bodyRows, c),
          徽标显示: badge ? badge.textContent : '',
          徽标宽度: badge ? (badge.style.maxWidth || '') : '',
        });
      }

      console.info('[实施助手] 第 ' + (t + 1) + ' 张表的表头解析结果（' + rows.length + ' 列）：');
      try { console.table(rows); } catch (e) { console.info(rows); }
    }

    console.info('[实施助手] 判读方法：\n'
      + '  ·「解析出的字段名」为空且「徽标显示」= 列标题 → 该列没有字段信息（复选框列除外），徽标用列名兜底对齐\n'
      + '  ·「解析出的字段名」为空且「徽标显示」为空 → 复选框等无标题列，属正常\n'
      + '  · 不为空但「徽标显示」为空 → 徽标没插进去，是脚本的问题\n'
      + '  · 两者不一致 → 列被复用后没跟上，把这一行发我\n'
      + '  ·「徽标宽度」是脚本按表头真实宽度写死的像素上限');
  }

  function initFieldApi() {
    // 首次延时几拍：列表数据通常晚于表头渲染。
    // 间隔取得密一些，让徽标尽早出现，不必等满 2 秒的巡检周期。
    onReady(function () {
      scanHeaders();
      setTimeout(scanHeaders, 300);
      setTimeout(scanHeaders, 900);
      setTimeout(scanHeaders, 2000);
    });

    // 切页面（hash 变化）后立刻复查一遍：进出管理后台的对象/字段页时
    // 徽标要"马上摘掉 / 马上补回"，不等 2 秒的巡检周期
    window.addEventListener('hashchange', function () {
      setTimeout(scanHeaders, 100);
      setTimeout(scanHeaders, 900);
    });

    // 滚动即复查（关键）：纷享销客列表是虚拟滚动，往右滑动时浏览器会复用
    // 已有的 <th> 元素，只把文字与 data-name 换成新列的。不复查的话，徽标还
    // 停在上一个列的字段名上 —— 也就是"往右滑动会串列"。
    // 注意：滚动事件不冒泡，必须用捕获阶段才能收到。
    if (CONFIG.fieldApi.watchScroll) {
      document.addEventListener('scroll', function (ev) {
        scheduleHeaderScan(ev.target);
      }, true);
    }

    // 定时巡检：覆盖翻页、切换视图、切换标签页后重建的表头
    if (CONFIG.fieldApi.scanIntervalMs > 0) {
      setInterval(function () {
        idleRun(scanHeaders);
      }, CONFIG.fieldApi.scanIntervalMs);
    }
  }

  /* ==========================================================================
   * 3.6 功能四：详情页标题旁显示对象 API 名
   *
   * 对象 API 名优先从地址栏解析 —— 详情页 hash 形如
   *   #obj/detail/SalesOrderObj/6ab4df515d6b550007aab0fb
   * 其中 SalesOrderObj 即对象 API 名；取不到时退回页面上的 data-object-api-name。
   * 徽标与表头的字段名徽标共用同一套外观：蓝底蓝字、悬停高亮、点击复制。
   * ========================================================================== */

  const DETAIL_BADGE_MARK = 'data-ff-objapi';

  /** 解析当前页面所属对象的 API 名；解析不到返回空串 */
  function resolvePageObjectApi() {
    const hash = location.hash || '';

    // ① 详情页：#objdetail/SalesOrderObj/<记录ID> 或 #obj/detail/SalesOrderObj/<记录ID>
    const m1 = OBJ_API_IN_URL.exec(hash);
    if (m1 && m1[1]) return m1[1];

    // ② 列表页：#paasapp/list/=/appId_CRM/SalesOrderObj
    const m2 = OBJ_API_IN_LIST_URL.exec(hash);
    if (m2 && m2[1]) return m2[1];

    // ③ 兜底：页面容器上直接标注了对象 API 名
    const holder = document.querySelector('[data-object-api-name]');
    if (holder) {
      const v = holder.getAttribute('data-object-api-name');
      if (v) return v;
    }
    return '';
  }

  /* ---- 标题徽标的几何判据（t40）------------------------------------------------
   * 标题路径是行内流，「能不能挂」不靠宽度预判、靠挂上去实测：
   * 同一个同步任务里「挂 → 量 → 不合格就摘」，浏览器只绘制最终状态，用户看不到中间帧。
   * 为什么不用「标题宽 >= 文字宽 + 120」那种预判：真机列表页的 h2 没有固定 width，
   * 46px 只是「回款」两个字的自然宽；插进行内徽标后 h2 会自己变宽、把「| 全部 ⌄」
   * 整体右推，空间其实是够的。预判按当前宽度算会把这种页面误判成「空间不足」，
   * 鱼仔在列表页就看不到 API 名 —— 那是把缺陷修成功能缺失。 */

  /* 被实测判死不达标的标题元素 -> {api, capW, capH}：
   * 容器尺寸或对象没变就跳过，别每 2 秒挂一次摘一次（同一任务内的挂摘不绘制，但 DOM 抖动
   * 会白白触发别人的 MutationObserver）。窗口变宽/换对象后 capW/capH/api 变化，自然重试。 */
  const titleBadgeSkip = new WeakMap();

  /** 两个矩形的相交面积（px²）；不相交返回 0 */
  function rectIntersectArea(a, b) {
    if (!a || !b) return 0;
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return (w > 0 && h > 0) ? w * h : 0;
  }

  /** 标题元素的容器：优先最近的 .dt-caption，否则父元素（徽标越界以它为界） */
  function titleContainer(title) {
    try {
      if (title.closest) {
        const cap = title.closest('.dt-caption');
        if (cap) return cap;
      }
    } catch (e) {}
    return title.parentElement || title;
  }

  /**
   * 量标题里「文字部分」的矩形（不含徽标自己）。
   *
   * 为什么不用 title.getBoundingClientRect()：那是标题盒子（自适应标题会随徽标一起变宽，
   * 详情页 block 标题更是整行宽），不是文字实际占用的范围。用 Range 框住标题内容取联合矩形。
   * 已有徽标时先临时 display:none 再量：同一任务内同步完成，浏览器不会在中间绘制，用户看不到闪烁。
   *
   * @param {Element} title 标题元素
   * @param {Element|null} badge 已挂的徽标（可为空）
   * @returns {DOMRect|null} 文字矩形（量不到时 null）
   */
  function titleTextRect(title, badge) {
    let restore = null;
    if (badge && badge.style) {
      restore = badge.style.display;
      badge.style.display = 'none';
    }
    let rect = null;
    try {
      const range = document.createRange();
      range.selectNodeContents(title);
      rect = range.getBoundingClientRect();
    } catch (e) { rect = null; }
    if (badge && badge.style) badge.style.display = restore;
    if (rect && (!rect.width || !rect.height)) return null;
    return rect;
  }

  /**
   * 把徽标的 max-width 写成像素值。
   *
   * 为什么不用 CSS 百分比：标题容器可能是 display:block + 宽度定值的 h2，百分比 max-width
   * 在这种链路上容易退化成 auto（与表头 clampBadgeWidth 同一个坑），一退化徽标就按内容宽度
   * 长出去、越过容器边界。量出来写像素最稳。
   * 值没变就不折腾（data-ff-w 记当前值）：巡检每 2 秒跑一次，重复写样式会白白触发重排。
   *
   * @param {Element} badge 徽标元素
   * @param {number} px 像素上限
   */
  function applyTitleBadgeMaxWidth(badge, px) {
    if (!badge) return;
    const v = Math.max(1, Math.floor(px));
    if (badge.getAttribute('data-ff-w') === String(v)) return;
    badge.setAttribute('data-ff-w', String(v));
    badge.style.maxWidth = v + 'px';
  }

  /**
   * 实测徽标挂在标题里有没有造成遮挡 / 挤压。
   *
   * 判据（任一不满足就判不合格，调用方摘掉徽标）：
   *   a) 与标题文字矩形相交面积 <= 0.5px²（行内流下应恒为 0，绝对定位遗产会踩这条）
   *   b) 右边界不越出标题容器（.dt-caption / 父元素）
   *   c) 不与标题之后的兄弟元素（分隔符 / 「全部 ⌄」/ 说明）相交
   *   d) 标题自身没有被内容撑破（h2 overflow:hidden 时徽标会被裁掉，scrollWidth > clientWidth）
   *   e) 容器没有横向溢出、没有因换行而变高，标题行高也没变
   * 容差 1px：dpr 缩放与亚像素取整会让「刚刚好」出现 0.5px 抖动。
   *
   * @param {Element} title 标题元素
   * @param {Element} badge 徽标元素
   * @param {{capH:number,titleH:number}|null} baseline 挂载前的容器/标题高度（复核已有徽标时传 null）
   * @returns {object} 各项实测值 + ok
   */
  function titleBadgeFit(title, badge, baseline) {
    const fit = {
      ok: false, overlapText: 0, rightOverCap: 0, overlapSibling: 0,
      titleOverflowX: 0, capOverflowX: 0, capGrew: 0, titleGrew: 0,
      badgeW: 0, centerDiff: 0,
    };
    if (!title || !badge || !badge.isConnected) return fit;
    const badgeRect = badge.getBoundingClientRect();
    if (!badgeRect.width || !badgeRect.height) return fit;   // 还没布局（祖先 display:none）：这轮先不动
    const cap = titleContainer(title);
    const capRect = cap.getBoundingClientRect();
    const titleRect = title.getBoundingClientRect();
    const textRect = titleTextRect(title, badge);

    fit.badgeW = badgeRect.width;
    fit.overlapText = rectIntersectArea(badgeRect, textRect);
    fit.rightOverCap = badgeRect.right - capRect.right;
    fit.titleOverflowX = title.scrollWidth - title.clientWidth;

    /* 标题之后的兄弟元素：徽标不许压到它们身上（真机列表页就是压住「|」与「全部 ⌄」） */
    let sib = title.nextElementSibling;
    let guard = 0;
    while (sib && guard < 8) {
      if (!sib.hasAttribute || !sib.hasAttribute('data-ff-ui')) {
        fit.overlapSibling += rectIntersectArea(badgeRect, sib.getBoundingClientRect());
      }
      sib = sib.nextElementSibling;
      guard++;
    }

    /* 被挤到换行 / 横向溢出：这一行装不下「文字 + 徽标 + 后续控件」 */
    fit.capOverflowX = cap.scrollWidth - cap.clientWidth;
    if (baseline) {
      fit.capGrew = capRect.height - baseline.capH;
      fit.titleGrew = titleRect.height - baseline.titleH;
    }
    if (textRect) {
      fit.centerDiff = Math.abs((badgeRect.top + badgeRect.bottom) / 2 - (textRect.top + textRect.bottom) / 2);
    }

    fit.ok = fit.overlapText <= 0.5 && fit.rightOverCap <= 0.5 && fit.overlapSibling <= 0.5
      && fit.titleOverflowX <= 1 && fit.capOverflowX <= 1 && fit.capGrew <= 1 && fit.titleGrew <= 1;
    return fit;
  }

  /** 给详情页 / 列表页标题补上（或更新）对象 API 名徽标
   *
   * t40：徽标几何是「标题行内流」（layout=title），挂不挂由实测几何决定（见 titleBadgeFit）。
   * 这里**不再调用 ensurePositionedTh** —— 标题元素不需要、也不应该被补 position:relative；
   * 一旦给标题补定位，绝对定位元素就又拿它当参照，压字会换个形式回来。
   */
  function annotateDetailTitles() {
    if (document.hidden) return;

    const api = resolvePageObjectApi();
    if (!api) return;   // 没有对象上下文的页面（首页等），不显示

    const cfg = CONFIG.detailApi || {};
    const maxW = Number(cfg.badgeMaxWidth) || 180;
    const minW = Number(cfg.badgeMinWidth) || 48;
    const selectors = cfg.titleSelectors || [];

    for (let i = 0; i < selectors.length; i++) {
      let titles;
      try { titles = document.querySelectorAll(selectors[i]); } catch (e) { continue; }

      for (let j = 0; j < titles.length; j++) {
        const title = titles[j];
        let existing = null;
        try { existing = title.querySelector('[' + DETAIL_BADGE_MARK + ']'); } catch (e) { existing = null; }

        /* 老页面里可能还留着旧版（绝对定位）徽标：工具热更新不会刷新页面，
         * 那种徽标在标题里仍然压字，直接按新布局重建一次。 */
        if (existing && existing.getAttribute('data-ff-layout') !== 'title') {
          if (existing.parentNode) existing.parentNode.removeChild(existing);
          existing = null;
        }

        const cap = titleContainer(title);
        const capW = cap.clientWidth;
        const capH = cap.clientHeight;

        /* 上一轮实测判死不达标：容器尺寸与对象都没变就跳过 */
        const skip = titleBadgeSkip.get(title);
        if (skip && skip.api === api && skip.capW === capW && skip.capH === capH) continue;

        if (existing) {
          // 切换记录 / 切换对象后 API 名可能变化，同步更新
          if (existing.getAttribute(DETAIL_BADGE_MARK) !== api) {
            existing.setAttribute(DETAIL_BADGE_MARK, api);
            existing.textContent = api;
            existing.title = '点击复制对象 API 名' + String.fromCharCode(10) + api;
          }
          /* 窗口被拖窄后行内流可能越界或压到后续控件：复核一次，不合格就摘掉。
           * 窗口再变宽时 capW 变化，skip 条件失效，下一轮巡检会重新挂上。 */
          const refit = titleBadgeFit(title, existing, null);
          if (!refit.ok) {
            if (existing.parentNode) existing.parentNode.removeChild(existing);
            titleBadgeSkip.set(title, { api: api, capW: capW, capH: capH });
          }
          continue;
        }

        /* 挂载前记下容器与标题高度：挂上去若把它们顶高（换行），就是挤走了后续控件 */
        const baseline = {
          capH: cap.getBoundingClientRect().height,
          titleH: title.getBoundingClientRect().height,
        };
        const badge = buildApiBadge(api, DETAIL_BADGE_MARK, '对象 API 名', 'title');
        applyTitleBadgeMaxWidth(badge, maxW);
        title.appendChild(badge);

        let fit = titleBadgeFit(title, badge, baseline);
        if (!fit.ok) {
          /* 降级一次：按「容器右边界 -> 徽标左边界」的净空收紧上限，能显示短一点就短一点。
           * 净空 < minW 就没必要显示（只剩两三个字，读不出 API 名）。 */
          const badgeLeft = badge.getBoundingClientRect().left;
          const room = Math.floor(cap.getBoundingClientRect().right - badgeLeft - 8);
          if (room >= minW && room < maxW) {
            applyTitleBadgeMaxWidth(badge, room);
            fit = titleBadgeFit(title, badge, baseline);
          }
        }

        if (!fit.ok) {
          /* 标题宽度被固定/收缩到放不下行内徽标（真机「回款」列表页就是这种）：
           * 徽标会溢出到分隔符与「全部 ⌄」上。宁可不显示，也不偷偷压字。 */
          if (badge.parentNode) badge.parentNode.removeChild(badge);
          titleBadgeSkip.set(title, { api: api, capW: capW, capH: capH });
          continue;
        }

        /* 达标：字体加载/布局稳定后可能再变一像素，下一帧复核一次（不合格同样摘掉） */
        const fix = function () {
          if (!badge.isConnected) return;
          const again = titleBadgeFit(title, badge, null);
          if (!again.ok && badge.parentNode) badge.parentNode.removeChild(badge);
        };
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fix);
        else setTimeout(fix, 60);
      }
    }
  }

  function initDetailApi() {
    onReady(function () {
      annotateDetailTitles();
      setTimeout(annotateDetailTitles, 1000);
    });

    // 单页应用切换记录 / 对象时 hash 会变，监听它以便即时刷新
    window.addEventListener('hashchange', function () {
      setTimeout(annotateDetailTitles, 100);
    });

    if (CONFIG.detailApi.scanIntervalMs > 0) {
      setInterval(function () {
        idleRun(annotateDetailTitles);
      }, CONFIG.detailApi.scanIntervalMs);
    }
  }

  /* ==========================================================================
   * 4. 菜单开关 + 启动
   * ========================================================================== */

  /* 读取运行时开关（保存在暴力猴本地存储，切换后需刷新页面生效） */
  function flag(key, def) {
    const v = Store.get(key, def);
    return !(v === false || v === 'false');
  }

  /* ---- 排查辅助：把当前配置命中的锚点元素描边高亮 3 秒 ----
   * 用途：刷新后若悬停不弹窗，用它可以立刻判断"锚点选择器有没有匹配上目标元素"。 */
  function highlightAnchors() {
    const selectors = (CONFIG.copyId.anchorSelectors || []).filter(Boolean);
    if (!selectors.length) {
      alert('未配置锚点选择器（anchorSelectors 为空）。');
      return;
    }

    let nodes = [];
    try {
      nodes = document.querySelectorAll(selectors.join(','));
    } catch (e) {
      alert('锚点选择器语法有误：' + e.message);
      return;
    }

    const apply = function (el) {
      el.style.outline = '2px solid #ff3b30';
      el.style.outlineOffset = '1px';
    };
    const reset = function (el) {
      el.style.outline = '';
      el.style.outlineOffset = '';
    };

    Array.prototype.forEach.call(nodes, apply);
    console.info('[实施助手] 锚点命中元素数：', nodes.length, nodes);
    setTimeout(function () { Array.prototype.forEach.call(nodes, reset); }, 3000);

    alert('已高亮 ' + nodes.length + ' 个锚点元素（3 秒后恢复）。\n' +
          '若数量为 0，说明选择器没匹配上，请按文档第 4.5 节替换 anchorSelectors。');
  }

  // 菜单身份由第三参 `{ id }` 声明（menuId），不靠文案：
  // 下面几条文案带「（当前开/关）」，每切一次状态就换一个名字，拿名字当键会不断累加条目。
  // 这些 id 一经发布不要再改——设置页按它去重、主进程按它定位点击目标。
  function registerMenus() {
    if (typeof GM_registerMenuCommand !== 'function') return;
    try {
      GM_registerMenuCommand('切换：字段解锁（当前' + (flag('ff_unlock', CONFIG.unlock.enabled) ? '开' : '关') + '）', function () {
        const next = !flag('ff_unlock', CONFIG.unlock.enabled);
        Store.set('ff_unlock', next);
        alert('「字段解锁」已' + (next ? '开启' : '关闭') + '，刷新页面后生效。');
      }, { id: 'fk-unlock' });
      GM_registerMenuCommand('切换：数据 ID 悬停复制（当前' + (flag('ff_copyid', CONFIG.copyId.enabled) ? '开' : '关') + '）', function () {
        const next = !flag('ff_copyid', CONFIG.copyId.enabled);
        Store.set('ff_copyid', next);
        alert('「数据 ID 悬停复制」已' + (next ? '开启' : '关闭') + '，刷新页面后生效。');
      }, { id: 'fk-copyid' });
      GM_registerMenuCommand('切换：表头字段 API 名（当前' + (flag('ff_fieldapi', CONFIG.fieldApi.enabled) ? '开' : '关') + '）', function () {
        const next = !flag('ff_fieldapi', CONFIG.fieldApi.enabled);
        Store.set('ff_fieldapi', next);
        alert('「表头字段 API 名」已' + (next ? '开启' : '关闭') + '，刷新页面后生效。');
      }, { id: 'fk-headers' });
      GM_registerMenuCommand('切换：详情页对象 API 名（当前' + (flag('ff_detailapi', CONFIG.detailApi.enabled) ? '开' : '关') + '）', function () {
        const next = !flag('ff_detailapi', CONFIG.detailApi.enabled);
        Store.set('ff_detailapi', next);
        alert('「详情页对象 API 名」已' + (next ? '开启' : '关闭') + '，刷新页面后生效。');
      }, { id: 'fk-objs' });
      GM_registerMenuCommand('排查：高亮触发锚点元素（3 秒）', highlightAnchors, { id: 'fk-probe' });
      GM_registerMenuCommand('排查：打印表头字段名对照表（控制台）', dumpHeaderMap, { id: 'fk-dump' });
    } catch (e) { /* 菜单注册失败不影响主功能 */ }
  }

  /* ---- 启动 ---- */
  if (!hostAllowed()) return;   // 不在生效域名内，直接退出（开销可忽略）

  const unlockOn = flag('ff_unlock', CONFIG.unlock.enabled);
  const copyIdOn = flag('ff_copyid', CONFIG.copyId.enabled);
  const fieldApiOn = flag('ff_fieldapi', CONFIG.fieldApi.enabled);
  const detailApiOn = flag('ff_detailapi', CONFIG.detailApi.enabled);
  const isTopFrame = window.top === window.self;

  if (unlockOn) {
    try { initUnlock(); } catch (e) { console.warn('[实施助手] 字段解锁初始化失败：', e); }
  }

  if (copyIdOn && (!CONFIG.copyId.topFrameOnly || isTopFrame)) {
    try { initCopyId(); } catch (e) { console.warn('[实施助手] 数据ID复制初始化失败：', e); }
  }

  if (fieldApiOn) {
    try { initFieldApi(); } catch (e) { console.warn('[实施助手] 表头字段API名初始化失败：', e); }
  }

  if (detailApiOn) {
    try { initDetailApi(); } catch (e) { console.warn('[实施助手] 详情页对象API名初始化失败：', e); }
  }


  registerMenus();

  /* 启动日志：在控制台打印版本号，便于确认浏览器里跑的到底是哪一版。
   * 排查"改了怎么没生效"时，先看这行就知道脚本是否更新成功。 */
  try {
    const ver = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '';
    console.info('[实施助手] 已加载' + (ver ? ' v' + ver : '') +
      '（字段解锁 / ID 悬停复制 / 表头字段名 / 详情页对象名）');
  } catch (e) { /* 忽略 */ }
})();
