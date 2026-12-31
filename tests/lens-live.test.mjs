import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildLensReport, findBrowserExecutable } from '../src/lens-live.js'

test('自动 Lens 报告保留 AI 概览、去重条目并提醒核对', () => {
  const report = buildLensReport({
    title: 'Google 搜索',
    url: 'https://www.google.com/search?vsrid=secret-session&udm=26',
    text: '搜索结果 AI 概览 画面是蓝发少女，头戴蓝色蝴蝶结，站在教室窗边。 外观匹配 以下网页包含相似图片：Danbooru 条目、画师主页与讨论帖，均仅作外观相似参考。',
    ai: '画面是蓝发少女，蓝色蝴蝶结。',
    items: ['Danbooru akugaki koa drawn by a', 'Danbooru akugaki koa drawn by b'],
  })
  assert.match(report, /无头浏览器实搜/)
  assert.match(report, /AI 概览：画面是蓝发少女/)
  assert.match(report, /1\. Danbooru akugaki koa drawn by a/)
  assert.match(report, /2\. Danbooru akugaki koa drawn by b/)
  assert.match(report, /不一定正确/)
  assert.doesNotMatch(report, /vsrid=secret-session/)
})

test('自动 Lens 找原图模式输出完全匹配页面状态', () => {
  const report = buildLensReport({
    text: '搜索结果 完全匹配 找不到完全匹配的结果 这可能意味着该图片是独一无二的，或者尚未大范围共享。 这可能是因为图片经过裁剪、压缩或仅在小范围传播，页面上没有同一张图片的公开网页。',
    ai: '',
    items: ['关于 Google'],
  }, { goal: 'source' })
  assert.match(report, /找原图 \/ 完全匹配/)
  assert.match(report, /找不到完全匹配的结果/)
  assert.match(report, /转载页不等于原作者/)
})

test('空页面不会伪装成已识别', () => {
  const report = buildLensReport({ text: '', ai: '', items: [] })
  assert.match(report, /没有读到有效的 Lens 结果页面/)
  assert.doesNotMatch(report, /AI 概览：/)
})

test('原图模式输出可点击的真实来源链接，未匹配时标明外观匹配', () => {
  const report = buildLensReport({
    text: '搜索结果 完全匹配 找不到完全匹配的结果 这可能意味着该图片是独一无二的，或者尚未大范围共享。 外观匹配 以下网页包含相似图片，但相似不等于同一张原图，也不能直接当作原作者或原始发布页。',
    ai: '',
    items: [
      { text: 'Danbooru post | Danbooru', href: 'https://www.google.com/goto?url=opaque', url: 'https://danbooru.donmai.us/posts/123' },
      { text: 'Kemono post', href: 'https://www.google.com/goto?url=opaque2' },
    ],
    itemsKind: 'visual',
  }, { goal: 'source' })
  assert.match(report, /未找到完全匹配；以下是外观匹配条目/)
  assert.match(report, /Danbooru post \| Danbooru\n   https:\/\/danbooru\.donmai\.us\/posts\/123/)
  assert.match(report, /2\. Kemono post/)
  assert.match(report, /注：部分条目的 Google 跳转页不直接返回网址/)
  assert.match(report, /注意：完全匹配页/)
  assert.doesNotMatch(report, /google\.com\/goto/)
})

test('浏览器路径支持环境变量覆盖并忽略不存在的路径', () => {
  const missing = path.join(os.tmpdir(), `sc-lens-missing-${process.pid}`)
  assert.equal(findBrowserExecutable({ SEARCH_CHARACTER_BROWSER: missing }), '')
  const file = path.join(os.tmpdir(), `sc-lens-browser-${process.pid}.exe`)
  fs.writeFileSync(file, 'stub')
  try {
    assert.equal(findBrowserExecutable({ SEARCH_CHARACTER_BROWSER: file }), file)
  } finally {
    fs.rmSync(file, { force: true })
  }
})
