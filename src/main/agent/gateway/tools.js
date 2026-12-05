// MCP 工具清单（名字、说明、入参 schema）——只是数据，改这里不影响执行逻辑

export const T = (props = {}, required = []) => ({ type: 'object', properties: props, required })
export const S = (description) => ({ type: 'string', description })

export const TOOLS = [
  {
    name: 'list_containers',
    description: '列出所有容器（每个容器是独立浏览器环境，cookie 互不共享）及其内部的网页标签、当前 URL、登录状态。',
    inputSchema: T(),
  },
  {
    name: 'snapshot',
    description: '获取容器当前网页的可交互元素快照（ref 模型）。返回 ref、角色、名称、值、是否禁用。ref 仅本次快照有效。'
      + 'mode=ax 输出无障碍树（@N 引用，通用网页推荐，最省 token）；mode=text 只取正文；mode=dom 为旧版 DOM 快照（默认）。',
    inputSchema: T({
      container: S('容器 id'), tab: S('可选，网页 id；默认当前网页'), max: { type: 'number' },
      mode: { type: 'string', enum: ['ax', 'text', 'dom'], description: '快照模式：通用网页推荐 ax 或 text；默认 dom' },
    }, ['container']),
  },
  {
    name: 'click',
    description: '点击快照中的某个 ref（先滚动到可视区，再用真实鼠标事件点击）。'
      + '点击前会自动诊断坐标点命中谁：如果目标被遮罩/弹层盖住（如纷享销客的 .ui-mask），'
      + '会自动降级为 DOM 层派发指针事件绕过遮挡；返回里 via 说明实际用的方式（cdp / dom-pointer / jquery / react-props / keyboard），'
      + 'changed 是点击后的 DOM 变更数（0 表示可能没生效），blockedBy 是被谁挡住。'
      + 'diagnose 直接给出这次点击的定性 verdict（navigated/biz_type_picker/dialog_opened/form_opened/panel_opened/changed_some/no_change）'
      + '和下一步建议 hint，delta 是点击前后的页面结构差（dialogs/formRows/panels/navigated）；'
      + '拿不准「点了新建为什么没进表单」时先看 diagnose.verdict，别猜 URL。',
    inputSchema: T({
      container: S('容器 id'), ref: S('形如 e12，也可以直接传页面上的文字或 CSS 选择器'), tab: S('可选网页 id'),
      force: S('可选，强制点击方式：auto(默认)/cdp/dom/jquery/react/parent-dom/keyboard'),
    }, ['container', 'ref']),
  },
  {
    name: 'fill',
    description: '聚焦输入框并输入文本（ref 可传快照里的 e12，也可直接传 CSS 选择器如 #kw 或页面上的字段标签文字）。'
      + '会先真实点击聚焦（内置点击兜底：被遮罩挡住也能聚焦），写完回读校验；受控组件吞掉 setter 时自动改用真实按键输入。'
      + '返回 verified=true 表示值确实写进去了，false 说明控件不认（需换字段/检查是否只读）。',
    inputSchema: T({
      container: S('容器 id'), ref: S('形如 e12，或 CSS 选择器，或页面上的字段标签文字'), text: S('要输入的文本'),
      tab: S('可选网页 id'),
      insertText: { type: 'boolean', description: '默认 true；设 false 则只用 setter 写值，不走真实按键兜底' },
    }, ['container', 'ref', 'text']),
  },
  {
    name: 'press',
    description: '向当前焦点发送按键，如 Enter / Escape / Tab。',
    inputSchema: T({ container: S('容器 id'), key: S('按键名'), tab: S('可选网页 id') }, ['container', 'key']),
  },
  {
    name: 'goto',
    description: '让容器当前网页导航到指定 URL。',
    inputSchema: T({ container: S('容器 id'), url: S('目标地址'), tab: S('可选网页 id') }, ['container', 'url']),
  },
  {
    name: 'wait_for',
    description: '等待页面出现某个文本/选择器/URL/ref，用于等待异步加载完成。',
    inputSchema: T({
      container: S('容器 id'), text: S('要等待的文本'), tab: S('可选网页 id'),
      selector: S('可选，等待该 CSS 选择器出现'), url: S('可选，等待当前 URL 包含该片段'),
      ref: S('可选，等待快照 ref（eN）出现'), timeoutMs: { type: 'number' },
    }, ['container']),
  },
  {
    name: 'screenshot',
    description: '对容器网页截图，返回 PNG（base64），并自动存盘到 用户数据目录/screenshots/。可整页、可只截某个元素/文字、可裁任意区域，并可叠加红框/箭头/序号等标注——用来直接拼操作手册。',
    inputSchema: T({
      container: S('容器 id'),
      tab: S('可选网页 id'),
      full: { type: 'boolean', description: 'true = 整页（含滚动区）' },
      selector: S('只截这个 CSS 选择器对应的元素'),
      text: S('只截这个文字所在的元素（走语义定位，会自动记住）'),
      clip: S('任意区域，页面坐标 x,y,w,h'),
      scale: { type: 'number', description: '清晰度倍数，写手册建议 2' },
      padding: { type: 'number', description: '元素截图外扩像素，默认 8' },
      name: S('文件名前缀，建议用「01-新建客户」这种'),
      annotations: {
        type: 'array',
        description: '标注数组。元素标注用 {type:"rect", text:"保存"} 或 {selector:"...", label:"1"}；也支持坐标标注 {type:"arrow", x1,y1,x2,y2}、{type:"badge", x,y,label:"1"}、{type:"text", x,y,text:"..."}。坐标是相对截图的 CSS 像素。',
        items: { type: 'object' },
      },
    }, ['container']),
  },
  {
    name: 'make_manual',
    description: '把一组截图 + 说明合成 Word(.docx) 或 PPT(.pptx) 操作手册，直接落盘。每步可引用已有截图路径，也可现场截图（shot 参数同 screenshot）。',
    inputSchema: T({
      container: S('容器 id'),
      title: S('手册标题'),
      subtitle: S('副标题（可选）'),
      summary: S('手册说明（可选，Word 生效）'),
      format: S('docx 或 pptx，默认 docx'),
      out: S('输出文件完整路径（可选，默认下载目录/FXK 操作手册/）'),
      steps: {
        type: 'array',
        description: '步骤数组：[{title, desc, caption, image:"/绝对路径/截图.png" 或 {base64}, shot:{selector|text|full|clip,scale}, annotations:[同 screenshot]}]',
        items: { type: 'object' },
      },
    }, ['container', 'title', 'steps']),
  },
  {
    name: 'new_tab',
    description: '在指定容器内新开一个网页（共享该容器的登录态）。默认在后台静默打开，不切走用户正在看的页面；默认归入绿色的「Agent Auto」分组，用完请用 close_group 关闭。',
    inputSchema: T({ container: S('容器 id'), url: S('网址'), group: S('可选分组名，省略则放「Agent Auto」；传空字符串表示不分组'), foreground: { type: 'boolean', description: 'true 表示把界面切到这个新页签（默认 false，静默后台打开）' } }, ['container', 'url']),
  },
  {
    name: 'list_groups',
    description: '列出容器里的页签分组及组内页签（Agent 打开的页签默认都在「Agent Auto」组）。',
    inputSchema: T({ container: S('容器 id') }, ['container']),
  },
  {
    name: 'close_group',
    description: '关闭一个页签分组。默认连组里的页签一起关——Agent 任务做完必须调它清理自己开的页面。',
    inputSchema: T({ container: S('容器 id'), group: S('组名或组 id，省略则为 Agent Auto'), keepTabs: { type: 'boolean', description: 'true 表示只解散分组、保留页签' } }, ['container']),
  },
  {
    name: 'list_scripts',
    description: '列出已保存的操作剧本（录制下来的一串点击/填写步骤）。',
    inputSchema: T(),
  },
  {
    name: 'run_script',
    description: '执行一个操作剧本。剧本里的 {{参数}} 会用 args 里同名的值替换。',
    inputSchema: T({ container: S('容器'), name: S('剧本名'), args: { type: 'object', description: '参数键值' } }, ['container', 'name']),
  },
  {
    name: 'save_script',
    description: '把最近的操作存成剧本。第一次手动做一遍，之后就可以一条命令重放。',
    inputSchema: T({ name: S('剧本名'), count: { type: 'number', description: '取最近几步，默认 10' } }, ['name']),
  },
  {
    name: 'recent_ops',
    description: '查看最近执行过的操作（可用于判断该存哪几步）。',
    inputSchema: T({ count: { type: 'number' } }),
  },
  {
    name: 'switch_tab',
    description: '切换容器当前操作的网页。默认只改变 Agent 自己的目标页签，不切走用户正在看的页面；foreground:true 才会真的切界面。',
    inputSchema: T({ container: S('容器 id'), tab: S('网页 id'), foreground: { type: 'boolean', description: 'true 表示真的把界面切过去（默认 false，静默）' } }, ['container', 'tab']),
  },
  {
    name: 'run_batch',
    description: '一次执行多步浏览器操作（goto/click/fill/press/wait/snapshot/text/scroll/select/upload/back/forward/reload/eval/screenshot/sleep）。'
      + '支持 {{变量}} 插值与 saveAs，最多 50 步；默认遇错即停。',
    inputSchema: T({
      container: S('容器 id'), tab: S('可选网页 id'),
      steps: { type: 'array', description: '步骤数组，每步形如 {op:"click", ref:"@3"}', items: { type: 'object' } },
      stopOnError: { type: 'boolean', description: '默认 true；false 时遇错继续执行' },
      vars: { type: 'object', description: '初始变量，用于 {{key}} 插值' },
    }, ['container', 'steps']),
  },
  {
    name: 'page_text',
    description: '提取页面正文（标题、URL、可读文本、标题列表、链接），不拉整棵 DOM、不截图，适合快速阅读通用网页。',
    inputSchema: T({ container: S('容器 id'), tab: S('可选网页 id'), maxChars: { type: 'number', description: '正文最大字符数，默认 12000' } }, ['container']),
  },
  {
    name: 'hover',
    description: '把鼠标移到目标元素上（支持 @N / eN / CSS 选择器 / 语义文字），只触发 mouseMoved，不点击。',
    inputSchema: T({ container: S('容器 id'), ref: S('@N / eN / CSS 选择器 / 页面文字'), tab: S('可选网页 id') }, ['container', 'ref']),
  },
  {
    name: 'scroll',
    description: '滚动页面：ref/selector 滚到元素；to=top/bottom 滚到顶/底；x/y 绝对位置；dx/dy 相对滚动。返回滚动后的页面几何。',
    inputSchema: T({
      container: S('容器 id'), tab: S('可选网页 id'),
      ref: S('可选，@N / eN / CSS 选择器 / 语义文字'), selector: S('可选，CSS 选择器'),
      to: S('可选，top 或 bottom'), x: { type: 'number' }, y: { type: 'number' },
      dx: { type: 'number' }, dy: { type: 'number' },
    }, ['container']),
  },
  {
    name: 'select_option',
    description: '操作原生 <select>：按 value 或选项文字选中，并派发 input + change 事件。ref 支持 @N / eN / CSS 选择器 / 语义文字。',
    inputSchema: T({
      container: S('容器 id'), ref: S('@N / eN / CSS 选择器 / 页面文字'), tab: S('可选网页 id'),
      value: S('选项 value'), label: S('选项显示文字'),
    }, ['container', 'ref']),
  },
  {
    name: 'upload_files',
    description: '给 <input type="file"> 设置本地文件（支持 @N / eN / CSS 选择器 / 语义文字），通过 CDP DOM.setFileInputFiles 完成。',
    inputSchema: T({
      container: S('容器 id'), ref: S('@N / eN / CSS 选择器 / 页面文字'), tab: S('可选网页 id'),
      files: { type: 'array', items: { type: 'string' }, description: '本地文件绝对路径数组' },
    }, ['container', 'ref', 'files']),
  },
  {
    name: 'navigate_history',
    description: '页签历史导航：dir=back / forward / reload。',
    inputSchema: T({
      container: S('容器 id'), tab: S('可选网页 id'),
      dir: { type: 'string', enum: ['back', 'forward', 'reload'], description: '导航方向' },
    }, ['container', 'dir']),
  },
  {
    name: 'diagnostics',
    description: '读取页签级观测：console、4xx/5xx 网络错误、JS 弹窗、加载/崩溃错误。可清空，或设置弹窗自动策略 accept/dismiss。',
    inputSchema: T({
      container: S('容器 id'), tab: S('可选网页 id'),
      clear: { type: 'boolean', description: '读取后清空记录' },
      dialogPolicy: { type: 'string', enum: ['accept', 'dismiss'], description: 'JS 弹窗自动应答策略' },
    }, ['container']),
  },
  {
    name: 'create_container',
    description: '新建一个隔离容器（独立 cookie/存储环境）。',
    inputSchema: T({
      name: S('容器名称'), url: S('初始网址'), region: S('可选地区标识'),
      ephemeral: { type: 'boolean', description: 'true 表示临时容器（不持久化）' },
    }, ['name']),
  },
]
