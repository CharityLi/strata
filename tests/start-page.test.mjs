import test from 'node:test'
import assert from 'node:assert/strict'
import {
  NEWTAB_URL,
  START_PAGE_URL,
  isBlankTabUrl,
  resolveStartPageUrl,
} from '../src/main/container/paths.js'

test('START_PAGE_URL: 起始页固定为 limestart', () => {
  assert.equal(START_PAGE_URL, 'https://www.limestart.cn/')
})

test('isBlankTabUrl: 空输入 / about:blank / 内置 newtab（含 recent 尾巴）/ limestart 都算空白页', () => {
  const blanks = [
    undefined,
    null,
    '',
    '   ',
    'about:blank',
    'about:newtab',
    NEWTAB_URL,
    NEWTAB_URL + '?recent=%5B%5D',
    'file:///Applications/Fx%20Browser.app/Contents/Resources/app/src/renderer/newtab.html',
    'file:///Applications/Fx%20Browser.app/Contents/Resources/app/src/renderer/newtab.html?recent=%5B%5D',
    'file:///Applications/FXK%20MultiContainer.app/Contents/Resources/app/src/renderer/newtab.html',
    START_PAGE_URL,
  ]
  for (const u of blanks) assert.equal(isBlankTabUrl(u), true, `应判定为空白页: ${String(u)}`)
})

test('isBlankTabUrl: 真实网页与其它 file:// 页面不算空白页', () => {
  const real = [
    'https://www.limestart.cn/other',
    'https://www.fxiaoke.com/',
    'http://192.168.1.10:7864/dashboard/',
    'file:///tmp/error.html',
    NEWTAB_URL.replace('newtab.html', 'error.html'),
  ]
  for (const u of real) assert.equal(isBlankTabUrl(u), false, `不应判定为空白页: ${u}`)
})

test('resolveStartPageUrl: 空白输入统一落到 limestart，真实网址原样保留', () => {
  assert.equal(resolveStartPageUrl(''), START_PAGE_URL)
  assert.equal(resolveStartPageUrl(undefined), START_PAGE_URL)
  assert.equal(resolveStartPageUrl('about:blank'), START_PAGE_URL)
  assert.equal(resolveStartPageUrl(NEWTAB_URL), START_PAGE_URL)
  assert.equal(resolveStartPageUrl(START_PAGE_URL), START_PAGE_URL)
  assert.equal(resolveStartPageUrl('https://github.com/'), 'https://github.com/')
  assert.equal(resolveStartPageUrl(' https://github.com/ '), 'https://github.com/')
})
