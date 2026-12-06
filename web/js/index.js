/*
 * Copyright 2026 MPCBexplorer
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
/**
 * index.js — 首页看板六区块（Ticket 08 / docs/04 §4.6、docs/00 §0.2.1）
 *
 * A 四类别总量卡（点击跳列表） · B 待办完成率环（中心百分比 / 暂无待办）
 * C 心愿单三项汇总 + 进度条（只取 summary，不列条目） · D 随机回顾上下排列（灵感 / 知识点，各自独立已看队列）
 * E 碎片知识构成环（学科/标签滑块、tag 维度懒加载） · F 陈旧提醒 Top N + 阈值分布
 * 顶部告警横幅承接 /api/health.warnings。
 *
 * 约束（spec 用户故事 62-66）：不直接 fetch（全部走 api.js）；类别/状态/按钮文案全部来自
 * /api/meta/categories；不用字符串拼接 HTML；颜色只引用 design token（图表色经 getComputedStyle 读变量）。
 */
import { API } from '/js/api.js';
import { el, render, frag, relTime, fullTime, toast, statusLabel,
         renderWarnings, errorCard, renderMarkdown, renderLatexText } from '/js/dom.js';
import { formatCents } from '/js/shared/currency.js';
import { renderComposeRing, buildTagLevel } from '/js/shared/compose-ring.js';
import { initLang, t, getLang, setLang } from '/js/i18n.js';

// ============ 状态 ============

let CATEGORIES = [];                       // /api/meta/categories，不硬编码枚举
const catOf = type => CATEGORIES.find(c => c.type === type);

const SEEN_LIMIT = 50;                     // 已看队列上限，超过重开一轮（避免 exclude 过长）

const CURRENT_VERSION = '1.8.0-beta';     // 与 build.ps1 -Version 及 settings.js 保持一致

/** 提取主版本号（去掉 +beta/+alpha/-rc 等预发布后缀）。 */
function baseVersion(v) {
  if (!v) return '0';
  return String(v).split(/[+]/)[0];
}

/** 比较两个主版本号字符串，a > b 返回 true。 */
function versionGt(a, b) {
  const pa = baseVersion(a).split('.').map(Number);
  const pb = baseVersion(b).split('.').map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** 随机回顾：每个类别各自维护"本轮已看"与"上次渲染的数据"（切 tab 不重抽，用户故事 15）。 */
const recall = {
  inspiration: { seen: [], last: null, exhausted: false },
  knowledge: { seen: [], last: null, exhausted: false },
};

let lastOverview = null;                   // 主题切换后只重绘图表、不重新请求（docs/04 §4.6）
let lastWishSummary = null;
let lastStale = null;
let completionChart = null;

const els = {
  statCards: document.getElementById('statCards'),
  completionMeta: document.getElementById('completionMeta'),
  completionCanvas: document.getElementById('completionChart'),
  wishSummary: document.getElementById('wishSummary'),
  composeRing: document.getElementById('composeRing'),
  composePath: document.getElementById('composePath'),
  ringUp: document.getElementById('ringUp'),
  ringDown: document.getElementById('ringDown'),
  staleBody: document.getElementById('staleBody'),
  warnBanner: document.getElementById('warnBanner'),
  updateBanner: document.getElementById('updateBanner'),
  updateCloseBtn: document.getElementById('updateCloseBtn'),
  langToggle: document.getElementById('langToggle'),
  langDropdown: document.getElementById('langDropdown'),
};

// ============ 启动 ============

async function boot() {
  await initLang();
  bindComposeNav();
  bindThemeRedraw();

  // 先加载分类（统计卡片 renderStatCards 依赖 CATEGORIES），避免首次并发竞态导致 statCards 为空
  await loadCategories();

  // 其余路并发，不串行等待（验收：完整加载 <800ms）
  await Promise.allSettled([
    loadOverview(),
    loadWishSummary(),
    loadRandom('inspiration'),
    loadRandom('knowledge'),
    loadHealth(),
    loadStale(),
    loadCompose(),
  ]);

  // 应用 i18n 到静态文本
  applyI18n();
  if (els.langToggle && els.langDropdown) {
    const langOptions = els.langDropdown.querySelectorAll('.lang-option');
    els.langToggle.onclick = () => {
      const expanded = els.langToggle.getAttribute('aria-expanded') === 'true';
      els.langToggle.setAttribute('aria-expanded', String(!expanded));
      els.langDropdown.hidden = expanded;
    };
    langOptions.forEach(opt => {
      opt.onclick = () => {
        setLang(opt.getAttribute('data-lang'));
        els.langToggle.setAttribute('aria-expanded', 'false');
        els.langDropdown.hidden = true;
      };
    });
  }

  // 检查版本更新（静默失败，不影响首次加载）
  checkForUpdate();

  // 绑定“换一条”按钮（移至标题旁）
  bindRecallRefresh();
}

document.addEventListener('pouch:langchange', () => {
  applyI18n();
  if (lastOverview) {
    renderStatCards(lastOverview);
    renderCompletion(lastOverview);
  }
  if (lastWishSummary) renderWishSummary(lastWishSummary);
  if (recall.inspiration.last) renderRecall('inspiration', recall.inspiration.last);
  if (recall.knowledge.last) renderRecall('knowledge', recall.knowledge.last);
  if (compose.tags) renderRing();
  if (lastStale) renderStale(lastStale);
  if (els.langToggle) els.langToggle.setAttribute('aria-expanded', 'false');
  if (els.langDropdown) els.langDropdown.hidden = true;
});

/** 将页面上所有 [data-i18n] 元素的文本替换为当前语言的翻译。 */
function applyI18n() {
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.getAttribute('data-i18n');
    if (!key) return;
    const translated = t(key);
    if (typeof translated === 'string' && translated !== key) {
      el.textContent = translated;
    }
  });
}

async function loadCategories() {
  try {
    const data = await API.getCategories();
    CATEGORIES = Array.isArray(data?.categories) ? data.categories : [];
  } catch (e) {
    render(els.statCards, errorCard('类别加载失败', e));
  }
}

async function loadHealth() {
  try {
    const h = await API.getHealth();
    renderWarnings(els.warnBanner, h.warnings || []);
  } catch { /* 健康检查失败不打扰用户，其他区块会各自报错 */ }
}

/** 检查版本更新（GitHub API，静默失败不影响启动）。 */
async function checkForUpdate() {
  try {
    const info = await API.checkVersion();
    const stableNewer = info.stable?.version && versionGt(info.stable.version, CURRENT_VERSION);
    const preNewer = info.prerelease?.version && versionGt(info.prerelease.version, CURRENT_VERSION);
    if (stableNewer || preNewer) {
      showUpdateBanner(info.stable, info.prerelease);
    }
  } catch { /* 网络或 API 失败时静默忽略 */ }
}

function showUpdateBanner(stable, prerelease) {
  const banner = els.updateBanner;
  const versionText = document.getElementById('updateVersionText');
  if (!banner || !versionText) return;

  const parts = [];
  if (stable?.version) parts.push(t('update.stable', { version: stable.version }));
  if (prerelease?.version) parts.push(t('update.prerelease', { version: prerelease.version }));
  versionText.textContent = parts.join(' / ');

  const btn = document.getElementById('updateGoBtn');
  if (btn) {
    btn.textContent = stable ? t('update.downloadStable') : t('update.downloadPre');
    btn.onclick = () => { window.open(stable?.downloadUrl || prerelease?.downloadUrl, '_blank'); };
    // 如果有预览版，额外追加一个预览版下载按钮
    if (prerelease && stable) {
      const existing = btn;
      const preBtn = document.createElement('button');
      preBtn.type = 'button';
      preBtn.className = 'btn btn-primary btn-download';
      preBtn.textContent = t('update.downloadPre');
      preBtn.onclick = () => { window.open(prerelease.downloadUrl, '_blank'); };
      existing.insertAdjacentElement('afterend', preBtn);
    }
  }
  banner.classList.remove('hidden');
}

document.getElementById('updateCloseBtn')?.addEventListener('click', () => {
  document.getElementById('updateBanner')?.classList.add('hidden');
});

// ============ 区块 A：总量统计 ============

async function loadOverview() {
  try {
    const s = await API.statsOverview();
    lastOverview = s;
    renderStatCards(s);
    renderCompletion(s);
  } catch (e) {
    render(els.statCards, errorCard('统计数据加载失败', e));
    render(els.completionMeta, errorCard('完成情况加载失败', e));
  }
}

function renderStatCards(s) {
  render(els.statCards, frag(
    CATEGORIES.map(c => el('a', {
      class: 'stat-card',
      href: `/list.html?type=${c.type}`,
      attrs: { 'aria-label': t('statCards.aria', { label: c.label, count: s.counts[c.type] ?? 0 }) },
      style: { '--card-accent': `var(--cat-${c.type})` },
      children: [
        el('span', { class: 'stat-num', text: String(s.counts[c.type] ?? 0) }),
        el('span', { class: 'stat-label', text: t('category.' + c.type, { default: c.label }) }),
      ],
    }))
  ));
}

// ============ 区块 B：完成率环 ============

/**
 * rate 为 null = "无待办"（一条都没有或全部已取消），不是 0%（用户故事 4）。
 * 此时隐藏画布并给出引导，避免一个误导人的空环。
 */
function renderCompletion(s) {
  const c = s.todoCompletion;
  const meta = els.completionMeta;

  if (!c || c.rate === null) {
    if (completionChart) { completionChart.destroy(); completionChart = null; }
    els.completionCanvas.style.display = 'none';
    render(meta, frag([
      el('p', { class: 'empty-hint', text: t('completion.noTodo') }),
      el('p', { class: 'chart-meta-sub', text: s.todoCancelled > 0
        ? t('completion.cancelled', { count: s.todoCancelled })
        : t('completion.addTodo') }),
      el('a', { class: 'btn btn-ghost', href: '/list.html?type=todo', text: t('completion.addTodoBtn') }),
    ]));
    return;
  }

  els.completionCanvas.style.display = '';
  drawCompletionChart(c.done, c.open);

  const pct = Math.round(c.rate * 100);
  render(meta, frag([
    el('div', { class: 'meta-row', children: [
      el('span', { class: ['dot', 'dot-done'], attrs: { 'aria-hidden': 'true' } }),
      el('span', { text: t('completion.done', { count: c.done }) }),
    ]}),
    el('div', { class: 'meta-row', children: [
      el('span', { class: ['dot', 'dot-open'], attrs: { 'aria-hidden': 'true' } }),
      el('span', { text: t('completion.open', { count: c.open }) }),
    ]}),
    s.todoCancelled > 0
      ? el('p', { class: 'meta-note', text: t('completion.cancelledNote', { count: s.todoCancelled }) })
      : null,
    el('p', { class: 'meta-rate', text: t('completion.rate', { pct }) }),
  ]));
}

function drawCompletionChart(done, open) {
  const css = getComputedStyle(document.documentElement);
  const color = v => css.getPropertyValue(v).trim();
  if (completionChart) completionChart.destroy();
  completionChart = new Chart(els.completionCanvas, {
    type: 'doughnut',
    data: {
      labels: [t('completion.done', { count: '' }), t('completion.open', { count: '' })],
      datasets: [{
        data: [done, open],
        backgroundColor: [color('--cat-todo'), color('--gray-300')],
        borderColor: color('--bg-surface'),
        borderWidth: 3,
        hoverOffset: 6,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      cutout: '68%',
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: ctx => {
          const label = ctx.label || '';
          const parsed = ctx.parsed ?? 0;
          return getLang() === 'zh-CN' ? `${label}：${parsed} 项` : `${label}: ${parsed} items`;
        } } },
      },
    },
  });
}

/** 主题切换后只重绘图表，不重新请求（docs/04 §4.6）。 */
function bindThemeRedraw() {
  document.addEventListener('pouch:themechange', () => {
    if (lastOverview) renderCompletion(lastOverview);
  });
}

// ============ 区块 C：心愿单汇总 ============

/**
 * 只取 summary，不请求/不渲染 items（docs/00 §0.2.1 C：首页保持轻量，条目管理去心愿单页）。
 * 三项数字由后端统一计算，前端只做格式化（用户故事 6)。
 */
async function loadWishSummary() {
  try {
    const data = await API.getWishlist();
    lastWishSummary = data.summary;
    renderWishSummary(lastWishSummary);
  } catch (e) {
    render(els.wishSummary, errorCard('心愿单汇总加载失败', e));
  }
}

function renderWishSummary(s) {
  if (!s) { render(els.wishSummary, el('p', { class: 'empty-hint', text: t('wish.noData') })); return; }
  // 两条进度：数量 + 金额（与心愿单页同口径；首页保持 slim 样式）
  const itemCount = s.itemCount || 0;
  const countPct = itemCount > 0 ? Math.round(((s.purchasedCount || 0) / itemCount) * 100) : 0;
  const amountPct = s.totalWishCents > 0 ? Math.round((s.spentCents / s.totalWishCents) * 100) : 0;
  render(els.wishSummary, frag([
    el('div', { class: 'sum-row', children: [
      summaryItem(t('wish.total'), s.totalWishCents, 'sum-total'),
      summaryItem(t('wish.spent'), s.spentCents, 'sum-spent'),
      summaryItem(t('wish.remaining'), s.remainingCents, 'sum-remaining'),
    ]}),
    sumProgressBar(t('wish.countLabel'), countPct, t('wish.countAria')),
    sumProgressBar(t('wish.amountLabel'), amountPct, t('wish.amountAria')),
    el('p', { class: 'sum-note', text: s.purchasedCount > 0
      ? t('wish.purchased', { purchased: s.purchasedCount, total: s.itemCount })
      : t('wish.totalItems', { total: s.itemCount }) }),
  ]));
}

/** 首页 slim 进度：小标签 + 条（复用 .sum-progress，数量/金额两条同样式）。 */
function sumProgressBar(label, pct, ariaLabel) {
  return el('div', { class: 'sum-progress-item', children: [
    el('span', { class: 'sum-progress-label', text: label }),
    el('div', { class: 'sum-progress', attrs: { role: 'progressbar', 'aria-valuenow': String(pct),
                                             'aria-valuemin': '0', 'aria-valuemax': '100',
                                             'aria-label': ariaLabel },
      children: [el('div', { class: 'sum-progress-fill', style: { width: pct + '%' } })] }),
  ]});
}

function summaryItem(label, cents, cls) {
  return el('div', { class: ['sum-item', cls], children: [
    el('span', { class: 'sum-label', text: label }),
    el('span', { class: 'sum-value', text: formatCents(cents) }),
  ]});
}

// ============ 区块 D：随机回顾（双 tab，用户故事 13-17） ============

// ============ 区块 D：随机回顾（灵感 / 知识点 上下排列，各自独立已看队列） ============

/** 绑定标题旁的“换一条”按钮。 */
function bindRecallRefresh() {
  document.querySelectorAll('.recall-refresh').forEach(btn => {
    btn.addEventListener('click', () => {
      const type = btn.getAttribute('data-type');
      if (type) loadRandom(type);
    });
  });
}

async function loadRandom(type) {
  const box = document.getElementById(`recallBody${type.charAt(0).toUpperCase() + type.slice(1)}`);
  const st = recall[type];
  box.classList.add('is-loading');
  try {
    const data = await API.getRandom(type, st.seen);   // 后端排除已看，实现"一轮不重复"（用户故事 14）
    if (data.exhausted) st.seen = [];            // 服务端已遍历完一轮，前端队列同步重开
    if (data.record) {
      st.seen.push(data.record.id);
      if (st.seen.length > SEEN_LIMIT) st.seen = [];
    }
    st.last = data;
    st.exhausted = data.exhausted;
    renderRecall(type, data);
  } catch (e) {
    render(box, errorCard('随机回顾加载失败', e));
  } finally {
    box.classList.remove('is-loading');
  }
}

function renderRecall(type, data) {
  const box = document.getElementById(`recallBody${type.charAt(0).toUpperCase() + type.slice(1)}`);
  const st = recall[type];

  if (!data || !data.record) {
    const cat = catOf(type);
    render(box, frag([
      el('p', { class: 'empty-hint', text: t('recall.empty', { label: cat ? cat.label : '记录' }) }),
      el('a', { class: 'btn btn-ghost', href: `/list.html?type=${type}`, text: t('recall.addTodoBtn') }),
    ]));
    return;
  }

  const r = data.record;
  const cat = catOf(type);
  const mdHtml = renderMarkdown(r.content);
  render(box, frag([
    el('a', { class: 'recall-link', href: `/detail.html?id=${r.id}&from=%2F`, children: [
      el('h3', { class: 'recall-title', html: renderLatexText(r.title) }),
      mdHtml
        ? el('div', { class: 'recall-excerpt', html: mdHtml })
        : el('p', { class: 'recall-excerpt empty-hint', text: t('recall.noContent') }),
      el('div', { class: 'recall-foot', children: [
        ...(r.tags || []).slice(0, 3).map(t => el('span', { class: 'badge badge-tag', text: t })),
        el('span', { class: 'recall-time', text: relTime(r.createdAt),
                     attrs: { title: fullTime(r.createdAt) } }),
      ]}),
    ]}),
    st.exhausted
      ? el('p', { class: 'recall-exhausted', text: t('recall.exhausted') })
      : null,
  ]));
  // 更新标题旁的总数统计
  const poolEl = document.querySelector(`.recall-pool[data-type="${type}"]`);
  if (poolEl) {
    const label = cat ? t('category.' + cat.type, { default: cat.label }) : '';
    poolEl.textContent = t(`recall.pool.${type}`, { count: data.poolSize }) + (label ? ' ' + label : '');
  }
}

// ============ 区块 E：构成环（只按标签；←/→ 沿层级调整粒度） ============

const compose = { tags: null, path: '' };   // 全量标签树缓存；path='' = 一级标签

function bindComposeNav() {
  els.ringUp?.addEventListener('click', () => navRing(-1));
  els.ringDown?.addEventListener('click', () => navRing(1));
}

/** 懒加载全量标签树（一次请求，之后上下钻全是客户端计算）。 */
async function loadCompose() {
  if (compose.tags) { renderRing(); return; }
  try {
    const data = await API.tags('knowledge');
    compose.tags = (data.tags || []).filter(t => t && t.count > 0);
    renderRing();
  } catch (e) {
    render(els.composeRing, errorCard('构成数据加载失败', e));
  }
}

/** 渲染当前层级：面包屑 + 圆环 + 箭头可用性。 */
function renderRing() {
  if (!compose.tags) return;
  let slices, hasChildren;
  if (compose.path === '__level1__') {
    // 显示所有叶子标签（最细粒度，跨父标签）
    // 一级标签无子标签的显示自己；有一级标签的显示其子标签
    slices = compose.tags
      .filter(t => t && t.tag && !compose.tags.some(x => x && x.tag && x.tag.startsWith(t.tag + '/')))
      .map(t => {
        const idx = t.tag.indexOf('/');
        return {
          label: idx < 0 ? t.tag : t.tag.substring(idx + 1),
          count: t.count || 0,
          full: t.tag,
        };
      })
      .sort((a, b) => b.count - a.count);
    hasChildren = false;
  } else {
    ({ slices, hasChildren } = buildTagLevel(compose.tags, compose.path));
  }
  renderComposeRing(els.composeRing, slices, handleSliceClick);
  if (els.composePath) els.composePath.textContent = compose.path === '__level1__' ? t('compose.level2') : t('compose.allTags');
  if (els.ringUp) els.ringUp.disabled = !compose.path;
  if (els.ringDown) els.ringDown.disabled = !hasChildren;
}

/** 点击扇环：钻入该标签的子标签。叶子标签（无子标签）点击无反应。 */
function handleSliceClick(slice) {
  if (!slice || !slice.full) return;
  compose.path = slice.full;
  renderRing();
}

/** dir=-1 上一级（更概览）；dir=1 下一级（更详细）。
 * 从根（''）→ 显示所有二级标签（path='__level1__'）。
 * 从具体标签（'工具'）→ 进入其子标签（'工具/Git'）。
 * 从 '__level1__' 或叶子标签 → 不动（无更深层级）。
 * 上一级：路径弹出末尾一段；已在根或 '__level1__' 时回到根。 */
function navRing(dir) {
  if (!compose.tags) return;
  if (dir > 0) {
    if (!compose.path) {
      // 根级：显示所有叶子标签（最细粒度，跨父标签）
      const leaves = compose.tags.filter(t =>
        t && t.tag && !compose.tags.some(x => x && x.tag && x.tag.startsWith(t.tag + '/'))
      );
      if (!leaves.length) return; // 没有叶子标签，不动
      compose.path = '__level1__';
    } else if (compose.path === '__level1__') {
      // 已在二级标签全景，无更深层级，不动
      return;
    } else {
      // 在具体标签下：进入其子标签
      const { slices } = buildTagLevel(compose.tags, compose.path);
      if (!slices.length) return;
      compose.path = slices[0].full;
    }
  } else {
    // 上一级：弹出末尾一段；'__level1__' 和根都回到根
    if (!compose.path || compose.path === '__level1__') {
      compose.path = '';
    } else {
      const parts = compose.path.split("/");
      parts.pop();
      compose.path = parts.join("/") || '';
    }
  }
  renderRing();
}

/** 某个 full 标签路径下是否还有子标签（用于渲染时判断 ringDown 可用性）。 */
function hasChildrenOf(full) {
  const prefix = full + '/';
  return compose.tags.some(t => t && t.tag && t.tag.startsWith(prefix));
}
// ============ 区块 F：陈旧提醒（用户故事 22-26） ============

async function loadStale() {
  try {
    const s = await API.getStale(10);
    lastStale = s;
    renderStale(lastStale);
  } catch (e) {
    render(els.staleBody, errorCard('陈旧提醒加载失败', e));
  }
}

function renderStale(s) {
  const items = s.items || [];

  // 阈值分布小条：即便清单被截断也能感知真实规模（用户故事 24）
  const byType = s.byType || {};
  const thresholds = s.thresholds || {};
  const dist = Object.keys(byType).filter(t => byType[t] > 0);
  const distNodes = dist.length
    ? dist.map(type => {
        const cat = catOf(type);
        return el('span', { class: 'badge badge-stale-count', text: t('stale.byType', { label: cat ? t('category.' + cat.type, { default: cat.label }) : type, count: byType[type] }) });
      })
    : null;

  if (!items.length) {
    render(els.staleBody, frag([
      el('p', { class: 'empty-hint', text: t('stale.none') }),
      distNodes ? el('div', { class: 'stale-dist', children: distNodes }) : null,
    ]));
    return;
  }

  render(els.staleBody, frag([
    el('ul', { class: 'stale-items', children: items.map(it => {
      const cat = catOf(it.type);
      return el('li', { class: 'stale-item', children: [
        el('a', { class: 'stale-link', href: `/detail.html?id=${it.id}&from=%2F`, children: [
          el('span', { class: ['badge', `badge-${it.type}`], text: cat ? t('category.' + cat.type, { default: cat.label }) : it.type }),
          el('span', { class: 'stale-title', text: it.title }),
          el('span', { class: ['badge', `badge-status-${it.status}`], text: statusLabel(cat, it.status) }),
          el('span', { class: 'stale-days', text: t('stale.days', { days: it.idleDays }) }),
        ]}),
        el('span', { class: 'stale-threshold',
                     text: thresholds[it.type] != null ? t('stale.threshold', { days: thresholds[it.type] }) : '' }),
      ]});
    }) }),
    distNodes ? el('div', { class: 'stale-dist', children: distNodes }) : null,
    (s.total > s.returned)
      ? el('p', { class: 'stale-more', text: t('stale.more', { returned: s.returned, total: s.total }) })
      : null,
  ]));
}

boot();















