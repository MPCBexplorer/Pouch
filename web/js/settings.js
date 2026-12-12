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
 * settings.js — 设置页（数据位置、存储体积、备份管理）
 * 所有后端交互走 api.js，不直接 fetch。
 */
import { API } from '/js/api.js';
import { el, render, frag, toast, errorCard } from '/js/dom.js';
import { initLang, t, applyI18n, setLang, getLang } from '/js/i18n.js';

console.log('[settings.js] Module loaded');
console.log('[settings.js] DOM elements found:', {
  dataDir: !!document.getElementById('dataDir'),
  dataSize: !!document.getElementById('dataSize'),
  backupSize: !!document.getElementById('backupSize'),
  totalSize: !!document.getElementById('totalSize'),
  openFolderBtn: !!document.getElementById('openFolderBtn'),
  errorCard: !!document.getElementById('settingsError'),
});

const els = {
  dataDir: document.getElementById('dataDir'),
  dataSize: document.getElementById('dataSize'),
  backupSize: document.getElementById('backupSize'),
  totalSize: document.getElementById('totalSize'),
  openFolderBtn: document.getElementById('openFolderBtn'),
  refreshSizeBtn: document.getElementById('refreshSizeBtn'),
  clearBackupsBtn: document.getElementById('clearBackupsBtn'),
  cancelClearBtn: document.getElementById('cancelClearBtn'),
  confirmClearBtn: document.getElementById('confirmClearBtn'),
  clearConfirm: document.getElementById('clearConfirm'),
  errorCard: document.getElementById('settingsError'),
  backupLimit: document.getElementById('backupLimit'),
  storageHint: document.getElementById('storageHint'),
  // 版本检查
  checkUpdateBtn: document.getElementById('checkUpdateBtn'),
  currentVersionEl: document.getElementById('currentVersion'),
  latestVersionEl: document.getElementById('latestVersion'),
  latestPreVersionEl: document.getElementById('latestPreVersion'),
  updateResult: document.getElementById('updateResult'),
  // 列表页显示
  listFullRender: document.getElementById('listFullRender'),
  langToggle: document.getElementById('langToggle'),
  langDropdown: document.getElementById('langDropdown'),
};

/** 字节数 → 人类可读（KB / MB / GB，保留 1 位小数）。 */
function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return '—';
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const v = parseFloat((bytes / Math.pow(k, i)).toFixed(1));
  return `${v} ${sizes[i]}`;
}

async function loadStorageInfo() {
  try {
    const info = await API.getStorageInfo();
    els.dataDir.textContent = info.dataDir || '';
    els.dataSize.textContent = formatBytes(info.dataSize);
    els.backupSize.textContent = formatBytes(info.backupSize);
    const total = (info.dataSize || 0) + (info.backupSize || 0);
    els.totalSize.textContent = formatBytes(total);
    els.errorCard.hidden = true;
  } catch (e) {
    els.errorCard.hidden = false;
    render(els.errorCard, errorCard(t('settings.errorStorageInfo'), e));
  }
}

async function handleOpenFolder() {
  try {
    await API.openDataFolder();
    toast(t('settings.toastOpenedFolder'), 'ok');
  } catch (e) {
    toast(e?.message || t('settings.toastOpenFolderFailed'), 'error');
  }
}

async function handleClearBackups() {
  els.clearConfirm.hidden = false;
}

async function cancelClear() {
  els.clearConfirm.hidden = true;
}

async function confirmClear() {
  try {
    const result = await API.clearBackups();
    els.clearConfirm.hidden = true;
    toast(t('settings.toastClearedBackups', { n: result.cleared || 0, freed: formatBytes(result.freedBytes || 0) }), 'ok');
    await loadStorageInfo();
  } catch (e) {
    els.clearConfirm.hidden = true;
    toast(e?.message || t('settings.toastClearBackupsFailed'), 'error');
  }
}

/** 当前版本（与 build.ps1 -Version 保持一致，构建时可替换）。 */
const CURRENT_VERSION = '1.8.0-beta';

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

/** 检查版本更新（同时检测稳定版与预览版）。 */
async function checkUpdate() {
  els.checkUpdateBtn.disabled = true;
  els.checkUpdateBtn.textContent = '';
  els.checkUpdateBtn.insertAdjacentHTML('afterbegin', `<span class="spinner"></span>${t('settings.updateChecking')}`);
  els.updateResult.textContent = '';
  els.updateResult.className = 'update-result';

  try {
    const info = await API.checkVersion();
    if (!info.stable?.version) {
      throw new Error(t('settings.errorInvalidVersion'));
    }

    // 显示稳定版
    els.latestVersionEl.textContent = info.stable.version;
    // 显示预览版（如有）
    if (info.prerelease) {
      els.latestPreVersionEl.textContent = info.prerelease.version;
    } else {
      els.latestPreVersionEl.textContent = t('settings.noPrerelease');
    }

    // 比较当前版本与稳定版/预览版（按主版本号，忽略预发布后缀）
    const stableNewer = info.stable.version && versionGt(info.stable.version, CURRENT_VERSION);
    const preNewer = info.prerelease && info.prerelease.version && versionGt(info.prerelease.version, CURRENT_VERSION);

    if (!stableNewer && !preNewer) {
      els.updateResult.textContent = t('settings.updateLatest');
      els.updateResult.className = 'update-result update-ok';
      toast(t('settings.updateLatest'), 'ok');
    } else {
      const lines = [];
      if (stableNewer) {
        lines.push(`${t('settings.updateFoundStable', { version: info.stable.version })}`);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-primary btn-download';
        btn.textContent = t('settings.btnDownloadStable');
        btn.onclick = () => { window.open(info.stable.downloadUrl, '_blank'); };
        els.updateResult.appendChild(btn);
        lines.push(' ');
      }
      if (preNewer) {
        lines.push(`${t('settings.updateFoundPre', { version: info.prerelease.version })}`);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-primary btn-download';
        btn.textContent = t('settings.btnDownloadPre');
        btn.onclick = () => { window.open(info.prerelease.downloadUrl, '_blank'); };
        els.updateResult.appendChild(btn);
      }
      els.updateResult.textContent = lines.join('');
      els.updateResult.className = 'update-result update-available';
      toast(t('settings.updateFoundNew'), 'ok');
    }
  } catch (e) {
    els.latestVersionEl.textContent = t('settings.updateCheckFailed');
    els.latestPreVersionEl.textContent = t('settings.updateCheckFailed');
    els.updateResult.textContent = e.message || t('settings.updateErrorMsg');
    els.updateResult.className = 'update-result update-error';
    toast(t('settings.updateCheckFailed'), 'error');
  } finally {
    els.checkUpdateBtn.disabled = false;
    els.checkUpdateBtn.textContent = t('settings.btnRetry');
  }
}

async function init() {
  console.log('[settings.js] init() 开始');
  console.log('[settings.js] DOM 元素状态:', {
    draftTitle: !!els.currentVersionEl,
  });

  await initLang();
  applyI18n();

  // 初始化版本显示
  if (els.currentVersionEl) {
    els.currentVersionEl.textContent = CURRENT_VERSION;
  }

  // 绑定按钮事件
  els.openFolderBtn.onclick = handleOpenFolder;
  els.refreshSizeBtn.onclick = loadStorageInfo;
  els.clearBackupsBtn.onclick = handleClearBackups;
  els.cancelClearBtn.onclick = cancelClear;
  els.confirmClearBtn.onclick = confirmClear;
  els.checkUpdateBtn.onclick = checkUpdate;

  // 语言切换按钮 + 下拉菜单
  if (els.langToggle && els.langDropdown) {
    const langOptions = els.langDropdown.querySelectorAll('.lang-option');
    const updateLangSelect = () => {
      els.langToggle.setAttribute('aria-expanded', 'false');
      els.langDropdown.hidden = true;
    };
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
    // 初始化：按钮文本已由 applyI18n 处理
  }

  // 首次加载即获取存储信息
  console.log('[settings.js] 调用 loadStorageInfo()...');
  loadStorageInfo();
  console.log('[settings.js] loadStorageInfo() 已调用');

  // 备份保留上限：从后端读取当前值，用户修改后同步到后端和 localStorage
  if (els.backupLimit) {
    async function loadBackupLimit() {
      try {
        const info = await API.getBackupLimit();
        console.log('[settings] getBackupLimit raw:', info);
        const keep = info.keep ?? 10;
        console.log('[settings] backupLimit keep:', keep, typeof keep);
        els.backupLimit.value = keep;
        updateStorageHint(keep);
      } catch (e) {
        const stored = localStorage.getItem('pouch.backupLimit');
        const v = stored !== null ? stored : '10';
        console.log('[settings] backupLimit fallback:', v, stored);
        els.backupLimit.value = v;
        updateStorageHint(v);
      }
    }
    loadBackupLimit();
    els.backupLimit.onchange = async () => {
      const val = els.backupLimit.value.trim();
      const n = Number(val);
      if (!Number.isInteger(n) || n < 0 || n > 1000) {
        toast(t('settings.errorInvalidBackupLimit'), 'error');
        els.backupLimit.value = localStorage.getItem('pouch.backupLimit') ?? '10';
        return;
      }
      try {
        const result = await API.setBackupLimit(n);
        localStorage.setItem('pouch.backupLimit', String(result.keep ?? n));
        toast(t('settings.toastBackupLimitSaved', { n: result.keep ?? n }), 'ok');
        updateStorageHint(result.keep ?? n);
      } catch (e) {
        localStorage.setItem('pouch.backupLimit', val);
        toast(e?.message || t('settings.errorSaveBackupLimitFailed'), 'error');
      }
    };
  }

  /** 刷新存储提示中的备份上限占位符。 */
  function updateStorageHint(keep) {
    if (!els.storageHint) return;
    const tpl = t('settings.hintStorage');
    els.storageHint.textContent = tpl.replace('{{n}}', String(keep));
  }

  // 首次加载即自动检查版本更新
  checkUpdate();

  // 列表页正文完全渲染开关（未设置时默认开启）
  const stored = localStorage.getItem('pouch.listFullRender');
  if (stored === null) {
    localStorage.setItem('pouch.listFullRender', 'true');
  }
  if (els.listFullRender) {
    els.listFullRender.checked = stored === null || stored === 'true';
    els.listFullRender.onchange = () => {
      localStorage.setItem('pouch.listFullRender', els.listFullRender.checked);
      toast(els.listFullRender.checked ? t('settings.toastListFullRenderOn') : t('settings.toastListFullRenderOff'), 'ok');
    };
  }

  // 语言切换后重新渲染
  document.addEventListener('pouch:langchange', () => {
    applyI18n();
    if (els.langToggle) els.langToggle.setAttribute('aria-expanded', 'false');
    if (els.langDropdown) els.langDropdown.hidden = true;
    // 更新版本检查结果文本（该元素由 JS 动态设置，无 data-i18n）
    if (els.updateResult.classList.contains('update-ok')) {
      els.updateResult.textContent = t('settings.updateLatest');
    } else if (els.updateResult.classList.contains('update-error')) {
      els.updateResult.textContent = t('settings.updateCheckFailed');
    } else if (els.updateResult.classList.contains('update-available')) {
      checkUpdate();
    }
    // 刷新存储提示中的备份上限占位符
    updateStorageHint(els.backupLimit ? els.backupLimit.value : '10');
  });
}

init();


















