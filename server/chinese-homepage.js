import { brandLockup } from '../core/brand-mark.js';
import {
  brandFontFaces,
  brandGrid,
  brandHead,
  brandLockupStyles,
  brandMono,
  brandPalette,
  brandSocial,
} from '../core/brand-theme.js';

/** Simplified Chinese public landing page; no private data or runtime state. */
export const chineseHomepage = `<!doctype html>
<html lang="zh-Hans">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>myself.md：自主导出个人数据，授权 AI 访问</title><meta name="description" content="使用 myself.md 导出健康、屏幕使用时间和已记录的位置数据。通过 MCP 连接兼容的 AI 助手，由你选择数据范围并批准访问。支持的数据因平台而异。">
<meta name="robots" content="index,follow"><link rel="canonical" href="https://myself.md/zh-hans/">
<link rel="alternate" hreflang="en" href="https://myself.md/">
<link rel="alternate" hreflang="zh-Hans" href="https://myself.md/zh-hans/">
<link rel="alternate" hreflang="x-default" href="https://myself.md/">
<meta property="og:type" content="website"><meta property="og:site_name" content="myself.md"><meta property="og:locale" content="zh_CN"><meta property="og:locale:alternate" content="en_US">
<meta property="og:title" content="myself.md：自主导出个人数据，授权 AI 访问"><meta property="og:description" content="使用 myself.md 导出健康、屏幕使用时间和已记录的位置数据。通过 MCP 连接兼容的 AI 助手，由你选择数据范围并批准访问。支持的数据因平台而异。"><meta property="og:url" content="https://myself.md/zh-hans/">
${brandSocial}
<meta name="twitter:title" content="myself.md：自主导出个人数据，授权 AI 访问"><meta name="twitter:description" content="使用 myself.md 导出健康、屏幕使用时间和已记录的位置数据。通过 MCP 连接兼容的 AI 助手，由你选择数据范围并批准访问。支持的数据因平台而异。">
${brandHead}
<script type="application/ld+json">{"@context": "https://schema.org", "@type": "WebPage", "name": "myself.md：自主导出个人数据，授权 AI 访问", "description": "使用 myself.md 导出健康、屏幕使用时间和已记录的位置数据。通过 MCP 连接兼容的 AI 助手，由你选择数据范围并批准访问。支持的数据因平台而异。", "url": "https://myself.md/zh-hans/", "inLanguage": "zh-Hans", "isPartOf": {"@type": "WebSite", "name": "myself.md", "url": "https://myself.md/"}}</script>
<style>
${brandFontFaces}${brandLockupStyles}*{box-sizing:border-box}html{color-scheme:dark;scroll-behavior:smooth}body{margin:0;${brandGrid};color:${brandPalette.text};font:16px/1.8 Geist,'PingFang SC','Microsoft YaHei',system-ui,sans-serif}a{color:inherit;text-underline-offset:5px}a:focus-visible,summary:focus-visible{outline:2px solid ${brandPalette.text};outline-offset:5px}.wrap{width:min(1120px,calc(100% - 48px));margin:auto}.skip{position:absolute;top:-100px}.skip:focus{top:8px;background:${brandPalette.card};padding:12px;z-index:3}header{display:flex;justify-content:space-between;align-items:center;gap:24px;min-height:88px;border-bottom:1px solid ${brandPalette.line}}.brand{display:inline-flex;align-items:center;gap:10px;min-height:44px;text-decoration:none}nav{display:flex;gap:24px;flex-wrap:wrap;font-size:14px}nav a{min-height:44px;display:inline-flex;align-items:center}.hero{display:grid;grid-template-columns:1.2fr .8fr;gap:64px;align-items:center;padding:80px 0}.eyebrow{font-family:${brandMono};font-size:13px;color:${brandPalette.muted}}h1{font-size:clamp(36px,4.5vw,56px);line-height:1.3;letter-spacing:-.025em;text-wrap:balance;margin:20px 0 24px}h2{font-size:32px;line-height:1.4;text-wrap:balance;margin:0 0 32px}h3{font-size:20px;line-height:1.5;margin:0 0 12px}p{margin:0 0 20px}.lead{font-size:18px;max-width:36em;color:${brandPalette.muted}}.actions{display:flex;flex-wrap:wrap;align-items:center;gap:20px;margin:32px 0 20px}.button{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:12px 24px;background:${brandPalette.primary};color:${brandPalette.onPrimary};font-weight:600;text-decoration:none;border-radius:8px}.note,figcaption{font-size:14px;color:${brandPalette.muted}}figure{margin:0;text-align:center}figure img{display:block;width:auto;max-width:100%;max-height:520px;margin:0 auto 20px;border:1px solid ${brandPalette.line};border-radius:12px;height:auto}section.content{padding:64px 0;border-top:1px solid ${brandPalette.line}}.columns{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:40px}article p,li p,details p{color:${brandPalette.muted}}ol.columns{padding-left:24px}ol li{padding-left:4px}details{border-bottom:1px solid ${brandPalette.line};padding:20px 0}summary{font-size:18px;font-weight:600;cursor:pointer}details p{max-width:800px;margin:16px 0 0}footer{display:flex;justify-content:space-between;gap:24px;flex-wrap:wrap;padding:32px 0 48px;font-size:14px;border-top:1px solid ${brandPalette.line}}footer div{display:flex;gap:24px;flex-wrap:wrap}@media(max-width:760px){.wrap{width:calc(100% - 40px)}header{align-items:flex-start;padding:20px 0}nav{gap:16px}.hero{grid-template-columns:1fr;gap:40px;padding:48px 0}.columns{grid-template-columns:1fr;gap:28px}section.content{padding:48px 0}h2{font-size:28px}figure img{max-height:420px}}@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
</style></head>
<body><a class="skip" href="#main">跳至主要内容</a><div class="wrap"><header><a class="brand" href="/zh-hans/">${brandLockup}</a><nav aria-label="主要导航"><a href="#features">功能</a><a href="#faq">常见问题</a><a href="/" lang="en" hreflang="en">English</a></nav></header>
<main id="main"><section class="hero"><div><p class="eyebrow">个人数据 · iOS 与 Android · MCP</p><h1>让 AI 了解你的数据。<br>由你决定分享什么。</h1><p class="lead">将选定的健康、屏幕使用时间和位置记录导出为自己掌控的文件。通过 MCP 连接兼容的 AI 助手，只开放你批准的数据。</p><div class="actions"><a class="button" href="/docs">阅读接入指南</a><a href="/datasets">查看支持的数据</a></div><p class="note">开源项目。App Store 和 Google Play 公开下载即将推出。</p></div><figure><img src="/dashboard/showcase/selection.jpg" alt="myself.md 数据类型和导出范围选择界面，界面语言为英语" width="450" height="978" fetchpriority="high" decoding="async"><figcaption>产品界面预览，具体界面与可用功能以当前版本为准。</figcaption></figure></section>
<section class="content" id="features"><h2>为你的日常工作方式而设计</h2><div class="columns"><article><h3>选择分享范围</h3><p>创建导出配置，选择数据类型、日期范围和目标位置。系统权限仍然适用。</p></article><article><h3>文件由你掌控</h3><p>使用本地文件、自己的 HTTPS 接收端或配对的云服务。具体可用方式以文档为准。</p></article><article><h3>按授权连接 AI</h3><p>兼容的助手可通过 MCP 查询已批准的数据。实时手机查询需要已安装的应用可连接，并获得你的批准。</p></article></div></section>
<section class="content"><h2>从这里开始</h2><ol class="columns"><li><h3>选择数据</h3><p>查看当前平台和数据源实际提供的记录，不将支持某个类型等同于已有数据。</p></li><li><h3>批准访问</h3><p>在手机上授予必要的系统权限，选择可供助手使用的配置。</p></li><li><h3>导出或查询</h3><p>保存自己的文件，或让兼容助手在授权范围内读取并分析记录。</p></li></ol></section>
<section class="content" id="faq"><h2>常见问题</h2><details><summary>Apple 和 Android 的数据完全相同吗？</summary><p>不完全相同。Apple Health、Android Health Connect 和其他数据源的能力及权限不同。请查看各数据集的可用性与限制。</p></details><details><summary>AI 能自行获得访问权限吗？</summary><p>不能。助手不能代替你批准授权。你可以选择开放哪些配置，并管理或撤销访问。</p></details><details><summary>现在如何开始？</summary><p>先阅读英文文档和开源代码。公开手机应用商店下载即将推出；接入步骤与当前发行方式请以文档为准。</p></details></section>
<section class="content"><h2>阅读接入指南</h2><p>开源项目。App Store 和 Google Play 公开下载即将推出。</p><a class="button" href="/docs">阅读接入指南</a><p class="note" style="margin-top:20px">本页为简体中文产品介绍。详细文档和隐私政策目前提供英文版本；应用语言与地区可用性请查看各产品的商店页面或发行说明。</p></section></main>
<footer><span>© 2026 myself.md</span><div><a href="/docs">使用指南（英文）</a><a href="/privacy">隐私政策（英文）</a><a href="/" lang="en" hreflang="en">English</a></div></footer></div></body></html>
`;
export const chineseHomepageMarkdown = `# 让 AI 了解你的数据。由你决定分享什么。

将选定的健康、屏幕使用时间和位置记录导出为自己掌控的文件。通过 MCP 连接兼容的 AI 助手，只开放你批准的数据。

## 选择分享范围

创建导出配置，选择数据类型、日期范围和目标位置。系统权限仍然适用。

## 文件由你掌控

使用本地文件、自己的 HTTPS 接收端或配对的云服务。具体可用方式以文档为准。

## 按授权连接 AI

兼容的助手可通过 MCP 查询已批准的数据。实时手机查询需要已安装的应用可连接，并获得你的批准。

## Apple 和 Android 的数据完全相同吗？

不完全相同。Apple Health、Android Health Connect 和其他数据源的能力及权限不同。请查看各数据集的可用性与限制。

## AI 能自行获得访问权限吗？

不能。助手不能代替你批准授权。你可以选择开放哪些配置，并管理或撤销访问。

## 现在如何开始？

先阅读英文文档和开源代码。公开手机应用商店下载即将推出；接入步骤与当前发行方式请以文档为准。

[开始使用](https://myself.md/docs)

[English](https://myself.md/)
`;
