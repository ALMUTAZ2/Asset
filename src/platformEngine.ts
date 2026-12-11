import * as XLSX from 'xlsx';
import { onAuthStateChanged, signInWithCustomToken, signOut } from 'firebase/auth';
import { auth } from './firebase';
import {
  cloudGetStatus,
  cloudSaveConfig,
  cloudUploadViaServer,
  FILEJUMP_DEFAULT_API_BASE,
  fjTestConnection,
} from './filejump';
import {
  type AuditLogRecord,
  type ContractorRecord,
  type InvoiceChecklist,
  type InvoicePhoto,
  type InvoiceRecord,
  type OneDriveCloudSettings,
  type DropboxCloudSettings,
  type StaffRole,
  type StaffUser,
  fsAddAuditLog,
  fsBulkApproveInvoices,
  fsChangeOwnPassword,
  fsCreateContractor,
  fsCreateStaffUser,
  fsDeleteInvoice,
  fsDeleteStaffUser,
  fsGetStaffUser,
  fsListContractors,
  fsSaveInvoice,
  fsSaveOneDriveSettings,
  fsToggleContractorActive,
  fsUpdateContractorPin,
  fsUpdateInvoicePhotos,
  fsUpdateInvoiceReview,
  fsUpdateStaffPassword,
  fsUpdateStaffRole,
  sanitizeId,
  subscribeAllCollections,
  verifyStaffPassword,
} from './firestoreStore';
import {
  CONSULTANTS,
  DEFAULT_CONTRACTOR_NAMES,
  EQUIP_TYPES,
  OFFICES,
  QUICK_REVIEW_NOTES,
  WORK_DESCS,
  WORK_TYPES,
  buildSeedInvoices,
  buildSeedContractors,
  buildSeedStaffUsers,
  buildSeedAuditLogs,
} from './seedData';
import {
  type SessionInfo,
  createDashboardAndExportController,
  escapeHtml,
  formatNow,
  getInvoiceSlaInfo,
  refreshLucideIcons,
  statusBadgeHtml,
  todayISO,
} from './engine/dashboardAndExport';

interface AppState {
  invoices: InvoiceRecord[];
  contractors: ContractorRecord[];
  staffUsers: StaffUser[];
  auditLog: AuditLogRecord[];
  dropbox: OneDriveCloudSettings & { accessToken: string; appSecret: string; refreshToken: string; tokenExpiresAt: number };
  oneDrive: OneDriveCloudSettings & { accessToken: string; appSecret: string; refreshToken: string; tokenExpiresAt: number };
}

const LOCAL_DROPBOX_CONFIG_KEY = 'sec_dropbox_full_config_v2';

function saveLocalDropboxConfig(cfg: Partial<DropboxCloudSettings>): void {
  try {
    localStorage.setItem(
      LOCAL_DROPBOX_CONFIG_KEY,
      JSON.stringify({
        baseFolder: cfg.baseFolder || '',
        connectedUser: cfg.connectedUser || '',
        updatedAt: cfg.updatedAt || '',
      })
    );
  } catch {}
}

function loadLocalDropboxConfig(): Partial<DropboxCloudSettings> | null {
  try {
    const raw = localStorage.getItem(LOCAL_DROPBOX_CONFIG_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function initPlatformEngine(onFatalError?: (err: Error) => void): () => void {
  const localSavedConfig = loadLocalDropboxConfig();
  // Secrets (API tokens) are stored strictly on the local server, never in the browser.
  const dropboxConfig = {
    clientId: '',
    appSecret: '',
    refreshToken: '',
    accessToken: '',
    tokenExpiresAt: 0,
    tenantId: 'dropbox',
    baseFolder: localSavedConfig?.baseFolder || 'Asset',
    connectedUser: localSavedConfig?.connectedUser || '',
    updatedAt: localSavedConfig?.updatedAt || '',
  };
  let hasServerCloudToken = false;
  let serverCloudTokenHint = '';

  const appState: AppState = {
    invoices: buildSeedInvoices(),
    contractors: buildSeedContractors(),
    staffUsers: buildSeedStaffUsers(),
    auditLog: buildSeedAuditLogs(),
    dropbox: dropboxConfig,
    oneDrive: dropboxConfig,
  };

  let currentSession: SessionInfo | null = null;
  let publicContractorNames: string[] = [...DEFAULT_CONTRACTOR_NAMES];
  let contractorNamesLoaded = true;
  let contractorNamesRequest: Promise<void> | null = null;
  let currentStaffSection = 'dashboard';
  const selectedInvoiceIds = new Set<string>();
  let pendingPhotos: InvoicePhoto[] = [];
  let currentReviewId: string | null = null;
  let unsubFirestore: (() => void) | null = null;
  let destroyed = false;
  let bootHidden = false;
  let bootHideTimer: ReturnType<typeof setTimeout> | null = null;
  const bootStartedAt = Date.now();
  const bootSplashDurationMs = 0;

  const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
    document.getElementById(id) as T | null;

  // ==================== TOAST & MODAL UTILITIES ====================
  function showToast(
    message: string,
    type: 'success' | 'error' | 'warning' | 'info' = 'success'
  ): void {
    const colors: Record<string, string> = {
      success: 'bg-se-tertiary-green text-white',
      error: 'bg-se-tertiary-red text-white',
      warning: 'bg-se-tertiary-orange text-white',
      info: 'bg-se-mid-blue text-white',
    };
    const container = $('toastContainer');
    if (!container) return;
    const el = document.createElement('div');
    el.className = `pointer-events-auto px-4 py-3 rounded-xl shadow-xl text-xs sm:text-sm font-bold flex items-center justify-between gap-3 animate-fade-up ${colors[type] || colors.info}`;
    el.innerHTML = `<span>${escapeHtml(message)}</span><button onclick="this.parentElement.remove()" class="opacity-80 hover:opacity-100 font-extrabold">✕</button>`;
    container.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  function closeModal(id: string): void {
    const el = $(id);
    if (el) el.classList.add('hidden');
  }

  function openConfirmModal(opts: {
    title: string;
    message: string;
    withInput?: boolean;
    defaultValue?: string;
    placeholder?: string;
    onConfirm?: (val: string) => void | Promise<void>;
  }): void {
    const titleEl = $('cmTitle');
    const msgEl = $('cmMessage');
    const inp = $<HTMLInputElement>('cmInput');
    const btn = $<HTMLButtonElement>('cmConfirmBtn');
    const modal = $('confirmModal');
    if (!titleEl || !msgEl || !inp || !btn || !modal) return;

    titleEl.textContent = opts.title;
    msgEl.textContent = opts.message;
    if (opts.withInput) {
      inp.classList.remove('hidden');
      inp.value = opts.defaultValue || '';
      inp.placeholder = opts.placeholder || '';
    } else {
      inp.classList.add('hidden');
    }

    btn.onclick = () => {
      const val = inp.value.trim();
      closeModal('confirmModal');
      if (opts.onConfirm) {
        void opts.onConfirm(val);
      }
    };
    modal.classList.remove('hidden');
    if (opts.withInput) setTimeout(() => inp.focus(), 80);
  }

  let activeLightboxBlobUrl: string | null = null;

  function openLightbox(src: string, title?: string, path?: string, fileName?: string): void {
    const img = $<HTMLImageElement>('lbImage');
    const pdfFrame = $<HTMLIFrameElement>('lbPdfFrame');
    const docView = $('lbDocView');
    const docName = $('lbDocName');
    const downloadBtn = $<HTMLAnchorElement>('lbDownloadBtn');
    const lbTitle = $('lbTitle');
    const lbPath = $('lbPath');
    const modal = $('lightboxModal');

    if (activeLightboxBlobUrl) {
      try {
        URL.revokeObjectURL(activeLightboxBlobUrl);
      } catch {
        // ignore
      }
      activeLightboxBlobUrl = null;
    }

    if (lbTitle) lbTitle.textContent = title || 'معاينة المرفق';
    if (lbPath) lbPath.textContent = path || '';
    const resolvedName = fileName || path?.split('/').pop() || 'attachment';

    const cloudMatch = String(path || '').trim().match(/^fj:(\d+)$/);
    const cloudId = cloudMatch ? cloudMatch[1] : '';
    const effectiveSrc = src || (cloudId ? `/api/cloud/stream/${encodeURIComponent(cloudId)}` : '');
    const effectiveDownload = src
      ? src
      : cloudId
        ? `/api/cloud/stream/${encodeURIComponent(cloudId)}?download=1&name=${encodeURIComponent(
            resolvedName.toLowerCase().endsWith('.pdf') ? resolvedName : `${resolvedName}.pdf`
          )}`
        : '';

    const isImage = effectiveSrc.startsWith('data:image/');
    const isPdf =
      Boolean(effectiveSrc) &&
      (effectiveSrc.startsWith('data:application/pdf') ||
        resolvedName.toLowerCase().endsWith('.pdf') ||
        effectiveSrc.toLowerCase().includes('.pdf') ||
        Boolean(cloudId));

    if (!effectiveSrc) {
      if (img) {
        img.src = '';
        img.classList.add('hidden');
      }
      if (pdfFrame) {
        pdfFrame.src = 'about:blank';
        pdfFrame.classList.add('hidden');
      }
      if (docView) docView.classList.remove('hidden');
      if (docName) docName.textContent = `${resolvedName} — الملف غير متوفر للمعاينة`;
      if (downloadBtn) {
        downloadBtn.href = '#';
        downloadBtn.classList.add('pointer-events-none', 'opacity-50');
      }
    } else if (isImage) {
      if (img) {
        img.src = effectiveSrc;
        img.classList.remove('hidden');
      }
      if (pdfFrame) {
        pdfFrame.src = 'about:blank';
        pdfFrame.classList.add('hidden');
      }
      if (docView) docView.classList.add('hidden');
      if (downloadBtn) {
        downloadBtn.classList.remove('pointer-events-none', 'opacity-50');
        downloadBtn.href = effectiveSrc;
        downloadBtn.setAttribute('download', resolvedName);
      }
    } else if (isPdf) {
      if (img) {
        img.src = '';
        img.classList.add('hidden');
      }
      if (docView) docView.classList.add('hidden');

      let previewUrl = effectiveSrc;
      let dlUrl = effectiveDownload || effectiveSrc;
      if (effectiveSrc.startsWith('data:application/pdf')) {
        try {
          const base64Part = effectiveSrc.split(',')[1] || '';
          const bin = atob(base64Part);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const blob = new Blob([bytes], { type: 'application/pdf' });
          previewUrl = URL.createObjectURL(blob);
          dlUrl = previewUrl;
          activeLightboxBlobUrl = previewUrl;
        } catch {
          previewUrl = effectiveSrc;
        }
      }

      if (pdfFrame) {
        pdfFrame.src = previewUrl;
        pdfFrame.classList.remove('hidden');
      }
      if (downloadBtn) {
        downloadBtn.classList.remove('pointer-events-none', 'opacity-50');
        downloadBtn.href = dlUrl;
        downloadBtn.setAttribute('download', resolvedName.toLowerCase().endsWith('.pdf') ? resolvedName : `${resolvedName}.pdf`);
      }
    } else {
      if (img) {
        img.src = '';
        img.classList.add('hidden');
      }
      if (pdfFrame) {
        pdfFrame.src = 'about:blank';
        pdfFrame.classList.add('hidden');
      }
      if (docView) docView.classList.remove('hidden');
      if (docName) docName.textContent = resolvedName;
      if (downloadBtn) {
        downloadBtn.classList.remove('pointer-events-none', 'opacity-50');
        downloadBtn.href = effectiveDownload || effectiveSrc;
        downloadBtn.setAttribute('download', resolvedName);
      }
    }

    if (modal) modal.classList.remove('hidden');
    refreshLucideIcons();
  }

  // ==================== AUDIT LOG (FIRESTORE) ====================
  function logAudit(
    action: string,
    details: string,
    opts?: { failed?: boolean; reason?: string; userOverride?: string }
  ): void {
    const userLabel =
      opts?.userOverride ||
      (currentSession
        ? currentSession.type === 'staff'
          ? `${currentSession.name} (${currentSession.role})`
          : `${currentSession.name} (مقاول)`
        : '');
    if (!userLabel) return;
    const finalDetails =
      opts?.failed && !details.startsWith('[فشل:')
        ? `[فشل: ${opts.reason || details}] ${details}`
        : details;
    const entry: AuditLogRecord = {
      id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      time: formatNow(),
      user: userLabel,
      action,
      details: finalDetails,
      createdAtMs: Date.now(),
    };
    appState.auditLog.unshift(entry);
    if (appState.auditLog.length > 60) appState.auditLog.pop();
    void fsAddAuditLog(entry).catch((err) => {
      console.error('Audit log write failed:', err);
    });
  }

  // ==================== DASHBOARD & EXPORT CONTROLLER ====================
  const dashCtrl = createDashboardAndExportController({
    getInvoices: () => appState.invoices,
    getSession: () => currentSession,
    logAudit,
    showToast,
  });

  // ==================== SHARED SELECTS & DYNAMIC CATALOG ====================
  const CUSTOM_CATALOG_KEY = 'se_custom_catalog_v1';
  type CatalogKey = 'contractor' | 'consultant' | 'workType' | 'workDesc' | 'equipType';
  interface CustomCatalogStore {
    consultants: string[];
    workTypes: string[];
    equipTypes: string[];
    workDescs: string[];
  }

  function loadCustomCatalog(): CustomCatalogStore {
    try {
      const raw = localStorage.getItem(CUSTOM_CATALOG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<CustomCatalogStore>;
        return {
          consultants: Array.isArray(parsed.consultants) ? parsed.consultants : [],
          workTypes: Array.isArray(parsed.workTypes) ? parsed.workTypes : [],
          equipTypes: Array.isArray(parsed.equipTypes) ? parsed.equipTypes : [],
          workDescs: Array.isArray(parsed.workDescs) ? parsed.workDescs : [],
        };
      }
    } catch {
      // ignore storage errors
    }
    return { consultants: [], workTypes: [], equipTypes: [], workDescs: [] };
  }

  function saveCustomCatalog(store: CustomCatalogStore): void {
    try {
      localStorage.setItem(CUSTOM_CATALOG_KEY, JSON.stringify(store));
    } catch {
      // ignore storage errors
    }
  }

  function mergeUnique(base: string[], ...extras: string[][]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    [base, ...extras].forEach((arr) => {
      arr.forEach((v) => {
        const clean = String(v || '').trim();
        if (clean && !seen.has(clean)) {
          seen.add(clean);
          out.push(clean);
        }
      });
    });
    return out;
  }

  function getMergedCatalog() {
    const custom = loadCustomCatalog();
    const invConsultants = appState.invoices.map((i) => i.consultant);
    const invWorkTypes = appState.invoices.map((i) => i.workType);
    const invEquipTypes = appState.invoices.map((i) => i.equipType);
    const invWorkDescs = appState.invoices.map((i) => i.workDesc);
    const invOffices = appState.invoices.map((i) => i.office);
    return {
      consultants: mergeUnique(CONSULTANTS, custom.consultants, invConsultants),
      workTypes: mergeUnique(WORK_TYPES, custom.workTypes, invWorkTypes),
      equipTypes: mergeUnique(EQUIP_TYPES, custom.equipTypes, invEquipTypes),
      workDescs: mergeUnique(WORK_DESCS, custom.workDescs, invWorkDescs),
      offices: mergeUnique(OFFICES, invOffices),
    };
  }

  async function promptAddCatalogItem(key: CatalogKey, targetId: string): Promise<void> {
    const labels: Record<CatalogKey, string> = {
      contractor: 'اسم المقاول الجديد',
      consultant: 'اسم الاستشاري الجديد',
      workType: 'نوع العمل الجديد',
      workDesc: 'وصف العمل الجديد',
      equipType: 'نوع المعدة الجديد',
    };
    const el = $<HTMLSelectElement | HTMLInputElement>(targetId);
    const prevVal = el?.dataset.prevVal || '';
    const raw = window.prompt(`أدخل ${labels[key]}:`);
    const val = (raw || '').trim();
    if (!val) {
      if (el && el.tagName === 'SELECT') el.value = prevVal || (el as HTMLSelectElement).options[0]?.value || '';
      return;
    }

    if (key === 'contractor') {
      const exists = appState.contractors.find((c) => c.name.trim() === val);
      if (!exists) {
        const newCtr: ContractorRecord = {
          id: `ctr_${Date.now()}`,
          name: val,
          pin: '1234',
          active: true,
          updatedAt: new Date().toISOString(),
        };
        appState.contractors.push(newCtr);
        try {
          await fsCreateContractor(newCtr, '1234');
          logAudit('إضافة مقاول', `إضافة المقاول من القائمة: ${val}`);
          showToast(`تمت إضافة المقاول "${val}" وحفظه في قاعدة البيانات (PIN الافتراضي: 1234)`, 'success');
        } catch {
          showToast('تعذر حفظ المقاول في قاعدة البيانات', 'error');
        }
      }
      refreshDynamicContractorSelects();
      if (el) {
        el.value = val;
        el.dataset.prevVal = val;
      }
      return;
    }

    const store = loadCustomCatalog();
    if (key === 'consultant' && !store.consultants.includes(val)) store.consultants.push(val);
    if (key === 'workType' && !store.workTypes.includes(val)) store.workTypes.push(val);
    if (key === 'equipType' && !store.equipTypes.includes(val)) store.equipTypes.push(val);
    if (key === 'workDesc' && !store.workDescs.includes(val)) store.workDescs.push(val);
    saveCustomCatalog(store);
    populateStaticSelects();
    if (el) {
      el.value = val;
      el.dataset.prevVal = val;
    }
    showToast(`تمت إضافة "${val}" وحفظها في القائمة ✓`, 'success');
  }

  function populateStaticSelects(): void {
    const cat = getMergedCatalog();
    const fill = (
      id: string,
      items: string[],
      firstOpt: string | null = null,
      addKey: CatalogKey | null = null
    ) => {
      const el = $<HTMLSelectElement>(id);
      if (!el) return;
      const prev = el.value && el.value !== '__ADD_NEW__' ? el.value : '';
      el.innerHTML =
        (firstOpt ? `<option value="">${firstOpt}</option>` : '') +
        items.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('') +
        (addKey ? `<option value="__ADD_NEW__">+ إضافة جديد...</option>` : '');
      if (prev && items.includes(prev)) el.value = prev;
      el.dataset.prevVal = el.value;
      if (addKey) {
        el.onchange = () => {
          if (el.value === '__ADD_NEW__') {
            void promptAddCatalogItem(addKey, id);
          } else {
            el.dataset.prevVal = el.value;
          }
        };
      }
    };

    fill('cf_consultant', cat.consultants, null, 'consultant');
    fill('cf_workType', cat.workTypes, null, 'workType');
    fill('cf_equipType', cat.equipTypes, null, 'equipType');
    fill('cf_office', cat.offices);

    fill('im_consultant', cat.consultants, null, 'consultant');
    fill('im_workType', cat.workTypes, null, 'workType');
    fill('im_equipType', cat.equipTypes, null, 'equipType');
    fill('im_office', cat.offices);

    fill('dashOfficeFilter', cat.offices, 'كل المكاتب');
    fill('dashWorkTypeFilter', cat.workTypes, 'كل أنواع الأعمال');
    fill('dashConsultantFilter', cat.consultants, 'كل الاستشاريين');

    fill('invFilterOffice', cat.offices, 'كل المكاتب');
    fill('invFilterWorkType', cat.workTypes, 'كل أنواع الأعمال');

    const dl = $('workDescList');
    if (dl) {
      dl.innerHTML = cat.workDescs.map((d) => `<option value="${escapeHtml(d)}"></option>`).join('');
    }
    refreshDynamicContractorSelects();
  }

  function refreshDynamicContractorSelects(): void {
    const names = appState.contractors.map((c) => c.name);
    const fill = (id: string, firstOpt: string | null = null, allowAdd = false) => {
      const el = $<HTMLSelectElement>(id);
      if (!el) return;
      const prev = el.value && el.value !== '__ADD_NEW__' ? el.value : '';
      el.innerHTML =
        (firstOpt ? `<option value="">${firstOpt}</option>` : '') +
        names.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('') +
        (allowAdd ? `<option value="__ADD_NEW__">+ إضافة مقاول جديد...</option>` : '');
      if (prev) el.value = prev;
      el.dataset.prevVal = el.value;
      if (allowAdd) {
        el.onchange = () => {
          if (el.value === '__ADD_NEW__') {
            void promptAddCatalogItem('contractor', id);
          } else {
            el.dataset.prevVal = el.value;
          }
        };
      }
    };
    fill('im_contractor', null, true);
    fill('invFilterContractor', 'كل المقاولين');
    fill('dashContractorFilter', 'كل المقاولين');
  }

  const ARABIC_MONTHS = [
    'يناير',
    'فبراير',
    'مارس',
    'أبريل',
    'مايو',
    'يونيو',
    'يوليو',
    'أغسطس',
    'سبتمبر',
    'أكتوبر',
    'نوفمبر',
    'ديسمبر',
  ];

  function formatArabicYearMonth(ym: string): string {
    const parts = ym.split('-');
    if (parts.length !== 2) return ym;
    const year = parts[0];
    const monthIdx = Number(parts[1]) - 1;
    if (monthIdx < 0 || monthIdx > 11) return ym;
    return `${ARABIC_MONTHS[monthIdx]} ${year}`;
  }

  function refreshDynamicMonthSelect(): void {
    const el = $<HTMLSelectElement>('invFilterMonth');
    if (!el) return;
    const prev = el.value;
    const monthsSet = new Set<string>();
    appState.invoices.forEach((inv) => {
      const ym = (inv.invoiceDate || inv.deliveryDate || '').trim().slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(ym)) monthsSet.add(ym);
    });
    const sortedMonths = Array.from(monthsSet).sort((a, b) => b.localeCompare(a));
    el.innerHTML =
      '<option value="">كل الأشهر</option>' +
      sortedMonths
        .map((ym) => `<option value="${escapeHtml(ym)}">${escapeHtml(formatArabicYearMonth(ym))}</option>`)
        .join('');
    if (prev && sortedMonths.includes(prev)) el.value = prev;
  }

  // ==================== LOGIN LOGIC ====================
  function switchLoginTab(mode: 'staff' | 'contractor'): void {
    const cBtn = $('tabContractorBtn');
    const sBtn = $('tabStaffBtn');
    const cForm = $('contractorLoginForm');
    const sForm = $('staffLoginForm');
    $('loginErrorBox')?.classList.add('hidden');
    if (!cBtn || !sBtn || !cForm || !sForm) return;

    if (mode === 'contractor') {
      cBtn.className =
        'flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-sm font-bold transition-all bg-se-dark-blue text-white shadow-sm';
      sBtn.className =
        'flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-sm font-bold transition-all text-slate-600 hover:text-se-dark-blue';
      cForm.classList.remove('hidden');
      sForm.classList.add('hidden');
    } else {
      sBtn.className =
        'flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-sm font-bold transition-all bg-se-dark-blue text-white shadow-sm';
      cBtn.className =
        'flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-sm font-bold transition-all text-slate-600 hover:text-se-dark-blue';
      sForm.classList.remove('hidden');
      cForm.classList.add('hidden');
    }
  }

  function showLoginError(msg: string): void {
    const errText = $('loginErrorText');
    const errBox = $('loginErrorBox');
    if (errText) errText.textContent = msg;
    if (errBox) errBox.classList.remove('hidden');
  }

  function renderContractorDropdown(filter = ''): void {
    const listEl = $('contractorDropdownList');
    if (!listEl) return;
    const q = filter.trim().toLowerCase();
    const filtered = publicContractorNames.filter((name) => name.toLowerCase().includes(q));
    if (!filtered.length) {
      listEl.innerHTML = `<div class="p-3 text-xs text-slate-400 text-center">${contractorNamesLoaded ? 'لا توجد نتائج مطابقة' : 'جاري تحميل القائمة...'}</div>`;
      return;
    }
    listEl.innerHTML = filtered
      .map(
        (name) => `
      <button type="button" onclick="selectContractorFromList('${escapeHtml(name)}')"
        class="w-full text-right px-4 py-2.5 text-sm font-semibold hover:bg-se-mid-blue/20 hover:text-se-blue transition">
        <span>${escapeHtml(name)}</span>
      </button>
    `
      )
      .join('');
  }

  async function loadPublicContractorNames(): Promise<void> {
    if (!contractorNamesRequest) {
      contractorNamesRequest = (async () => {
        try {
          const response = await fetch('/api/auth/contractors', { cache: 'no-store' });
          if (response.ok) {
            const result = (await response.json().catch(() => ({}))) as { names?: unknown };
            if (Array.isArray(result.names) && result.names.length > 0) {
              publicContractorNames = result.names.filter((name): name is string => typeof name === 'string');
              return;
            }
          }
        } catch {
          // Fallback to Firestore
        }
        try {
          const remoteContractors = await fsListContractors();
          const activeNames = remoteContractors.filter((c) => c.active !== false).map((c) => c.name);
          if (activeNames.length > 0) {
            publicContractorNames = activeNames;
          }
        } catch {
          // Keep default contractor list if offline
        }
      })().finally(() => {
        contractorNamesRequest = null;
        renderContractorDropdown($<HTMLInputElement>('contractorSearchInput')?.value || '');
      });
    }
    await contractorNamesRequest;
  }

  async function openContractorDropdown(): Promise<void> {
    const inp = $<HTMLInputElement>('contractorSearchInput');
    $('contractorDropdownList')?.classList.remove('hidden');
    renderContractorDropdown(inp?.value || '');
    await loadPublicContractorNames();
  }

  function toggleContractorDropdown(): void {
    const listEl = $('contractorDropdownList');
    if (!listEl) return;
    if (listEl.classList.contains('hidden')) openContractorDropdown();
    else listEl.classList.add('hidden');
  }

  function filterContractorDropdown(val: string): void {
    const sel = $<HTMLInputElement>('selectedContractorValue');
    if (sel) sel.value = val.trim();
    renderContractorDropdown(val);
    $('contractorDropdownList')?.classList.remove('hidden');
  }

  function selectContractorFromList(name: string): void {
    const search = $<HTMLInputElement>('contractorSearchInput');
    const sel = $<HTMLInputElement>('selectedContractorValue');
    if (search) search.value = name;
    if (sel) sel.value = name;
    $('contractorDropdownList')?.classList.add('hidden');
  }

  function showWelcomeSplash(displayName: string, subtitle: string, callback: () => void): void {
    const splash = $('welcomeSplash');
    const nameEl = $('welcomeSplashName');
    const subEl = $('welcomeSplashSub');
    const barEl = $('welcomeProgressBar');
    if (!splash || !nameEl || !subEl || !barEl) {
      callback();
      return;
    }

    nameEl.textContent = `مرحباً، ${displayName}`;
    subEl.textContent = subtitle || 'جاري تجهيز لوحة العمل الخاصة بك...';
    barEl.classList.remove('animate-welcome-bar');
    void barEl.offsetWidth;
    barEl.classList.add('animate-welcome-bar');

    splash.classList.remove('hidden');
    refreshLucideIcons();

    setTimeout(() => {
      splash.classList.add('hidden');
      if (!destroyed) callback();
    }, 3000);
  }

  function openResetPasswordModal(): void {
    const userInp = $<HTMLInputElement>('rp_username');
    const curInp = $<HTMLInputElement>('rp_currentPass');
    const newInp = $<HTMLInputElement>('rp_newPass');
    const confInp = $<HTMLInputElement>('rp_confirmPass');
    if (!userInp || !curInp || !newInp || !confInp) return;
    if (!currentSession || currentSession.type !== 'staff') {
      showToast('سجّل الدخول أولاً لتغيير كلمة المرور بأمان.', 'info');
      return;
    }

    userInp.value = currentSession.username || '';
    userInp.readOnly = true;
    userInp.classList.add('bg-slate-100', 'text-slate-500');
    curInp.value = '';
    newInp.value = '';
    confInp.value = '';
    $('rp_error')?.classList.add('hidden');
    $('resetPassModal')?.classList.remove('hidden');
    refreshLucideIcons();
  }

  async function handleResetPassword(e: Event): Promise<void> {
    e.preventDefault();
    const username = ($<HTMLInputElement>('rp_username')?.value || '').trim().toLowerCase();
    const currentPass = ($<HTMLInputElement>('rp_currentPass')?.value || '').trim();
    const newPass = ($<HTMLInputElement>('rp_newPass')?.value || '').trim();
    const confirmPass = ($<HTMLInputElement>('rp_confirmPass')?.value || '').trim();
    const errEl = $('rp_error');

    const showErr = (msg: string) => {
      if (errEl) {
        errEl.textContent = msg;
        errEl.classList.remove('hidden');
      }
    };

    if (!currentSession || currentSession.type !== 'staff' || username !== currentSession.username) {
      showErr('سجّل الدخول إلى حساب الموظف لتغيير كلمة المرور.');
      return;
    }
    if (newPass.length < 4) {
      showErr('يجب أن تتكون كلمة المرور الجديدة من 4 خانات على الأقل.');
      return;
    }
    if (newPass !== confirmPass) {
      showErr('تأكيد كلمة المرور الجديدة غير متطابق.');
      return;
    }

    const currentUserRecord: StaffUser = appState.staffUsers.find(
      (u) => u.username.toLowerCase() === username
    ) || {
      id: `st_${username}`,
      name: currentSession.name,
      username,
      role: (currentSession.role as StaffRole) || 'reviewer',
      updatedAt: new Date().toISOString(),
    };

    try {
      await fsChangeOwnPassword(currentPass, newPass, currentUserRecord);
      const localUser = appState.staffUsers.find((u) => u.username.toLowerCase() === username);
      if (localUser) {
        localUser.password = newPass;
        localUser.updatedAt = new Date().toISOString();
      }
      logAudit('تغيير كلمة المرور', `تم تحديث كلمة المرور للموظف: ${currentSession.name} (${currentSession.username})`);
      closeModal('resetPassModal');
      if (currentStaffSection === 'users') renderUsersManagement();
      showToast('تم تحديث كلمة المرور وحفظها في قاعدة البيانات بنجاح.', 'success');
    } catch (error) {
      showErr(error instanceof Error ? error.message : 'تعذر تحديث كلمة المرور حالياً.');
    }
  }

  async function prepareSecurity(): Promise<void> {
    try {
      const response = await fetch('/api/auth/prepare', {
        method: 'POST',
        cache: 'no-store',
      });
      if (response.status === 202) {
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    } catch {
      // Offline / dev mode fallback
    }
  }

  async function submitLoginCredentials(payload: Record<string, string>): Promise<void> {
    try {
      await prepareSecurity();
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(payload),
      });
      if (response.ok) {
        const result = (await response.json().catch(() => ({}))) as { customToken?: string; error?: string };
        if (result.customToken) {
          await signInWithCustomToken(auth, result.customToken);
          return;
        }
      }
    } catch {
      // Local dev server fallback
    }

    // Local / Firestore direct authentication fallback
    if (payload.type === 'staff') {
      const user = sanitizeId((payload.username || '').trim()).toLowerCase();
      const pass = (payload.password || '').trim();

      const remoteUser = await fsGetStaffUser(user).catch(() => null);
      const seedUser = appState.staffUsers.find((u) => u.username.toLowerCase() === user);
      const found = remoteUser || seedUser;

      if (!found) {
        logAudit('تسجيل دخول موظف', `الرقم الوظيفي: ${user || 'غير مدخل'}`, {
          failed: true,
          reason: 'الرقم الوظيفي غير موجود',
          userOverride: `محاولة دخول (${user || 'مجهول'})`,
        });
        throw new Error('الرقم الوظيفي أو كلمة المرور غير صحيحة.');
      }

      const isPasswordValid = await verifyStaffPassword(found, pass, seedUser);
      if (!isPasswordValid) {
        logAudit('تسجيل دخول موظف', `الرقم الوظيفي: ${user}`, {
          failed: true,
          reason: 'كلمة المرور غير صحيحة',
          userOverride: `${found.name || user} (${user})`,
        });
        throw new Error('الرقم الوظيفي أو كلمة المرور غير صحيحة.');
      }

      const role = user === '100889' ? 'admin' : (found.role || 'reviewer');
      const name = found.name || (user === '100889' ? 'المعتز محمد ابوطالب' : user);

      currentSession = {
        type: 'staff',
        name,
        username: user,
        role: role as 'admin' | 'reviewer' | 'viewer',
      };

      logAudit('تسجيل دخول', `دخول موظف الشركة: ${name} (${user})`);
      showWelcomeSplash(name, `الرقم الوظيفي: ${user} — جاري فتح لوحة التحكم...`, () => {
        enterStaffPortal();
        startSessionSubscriptions(currentSession!);
        refreshActiveView();
      });
      return;
    }

    if (payload.type === 'contractor') {
      const name = (payload.name || '').trim();
      const pin = (payload.pin || '').trim();

      if (!name || !pin) {
        throw new Error('اختر اسم المقاول وأدخل الرقم السري.');
      }

      const remoteContractors = await fsListContractors().catch(() => []);
      const remoteFound = remoteContractors.find((c) => c.name === name);
      const seedFound = appState.contractors.find((c) => c.name === name);
      const found = remoteFound || seedFound;

      if (found && !found.active) {
        throw new Error('تم إيقاف حساب هذا المقاول مؤقتاً، يرجى مراجعة القسم.');
      }

      const expectedPin = found?.pin || seedFound?.pin;
      if (expectedPin && pin !== expectedPin) {
        throw new Error('الرقم السري (PIN) غير صحيح.');
      }

      currentSession = {
        type: 'contractor',
        name,
        contractorId: found?.id,
        role: 'contractor',
      };

      logAudit('تسجيل دخول', `دخول المقاول: ${name}`);
      showWelcomeSplash(name, 'جاري فتح بوابة المقاول الخاصة بك...', () => {
        enterContractorPortal();
        startSessionSubscriptions(currentSession!);
        refreshActiveView();
      });
      return;
    }
  }

  async function handleContractorLogin(e: Event): Promise<void> {
    e.preventDefault();
    const name = (
      $<HTMLInputElement>('selectedContractorValue')?.value ||
      $<HTMLInputElement>('contractorSearchInput')?.value ||
      ''
    ).trim();
    const pin = ($<HTMLInputElement>('contractorPinInput')?.value || '').trim();
    if (!name || !pin) {
      showLoginError('اختر اسم المقاول وأدخل الرقم السري.');
      return;
    }

    try {
      await submitLoginCredentials({ type: 'contractor', name, pin });
    } catch (error) {
      showLoginError(error instanceof Error ? error.message : 'تعذر تسجيل الدخول حالياً.');
    }
  }

  async function handleStaffLogin(e: Event): Promise<void> {
    e.preventDefault();
    const username = ($<HTMLInputElement>('staffUsernameInput')?.value || '').trim();
    const password = ($<HTMLInputElement>('staffPasswordInput')?.value || '').trim();
    if (!username || !password) {
      showLoginError('أدخل الرقم الوظيفي وكلمة المرور.');
      return;
    }

    try {
      await submitLoginCredentials({ type: 'staff', username, password });
    } catch (error) {
      showLoginError(error instanceof Error ? error.message : 'تعذر تسجيل الدخول حالياً.');
    }
  }

  async function logout(): Promise<void> {
    if (currentSession) logAudit('تسجيل خروج', `خروج: ${currentSession.name}`);
    if (unsubFirestore) {
      unsubFirestore();
      unsubFirestore = null;
    }
    currentSession = null;
    appState.invoices = buildSeedInvoices();
    appState.contractors = buildSeedContractors();
    appState.staffUsers = buildSeedStaffUsers();
    appState.auditLog = buildSeedAuditLogs();
    selectedInvoiceIds.clear();
    dashCtrl.resetActiveKpi();
    $('contractorView')?.classList.add('hidden');
    $('staffView')?.classList.add('hidden');
    $('loginView')?.classList.remove('hidden');
    const cPin = $<HTMLInputElement>('contractorPinInput');
    const sPass = $<HTMLInputElement>('staffPasswordInput');
    if (cPin) cPin.value = '';
    if (sPass) sPass.value = '';
    $('loginErrorBox')?.classList.add('hidden');
    await signOut(auth);
    refreshLucideIcons();
  }

  // ==================== CONTRACTOR PORTAL ====================
  function enterContractorPortal(): void {
    if (!currentSession) return;
    $('loginView')?.classList.add('hidden');
    $('staffView')?.classList.add('hidden');
    $('contractorView')?.classList.remove('hidden');

    const hdr = $('contractorHeaderName');
    if (hdr) hdr.textContent = `مرحباً، ${currentSession.name}`;
    updateOneDriveBadges();
    resetContractorForm();
    switchContractorTab('list');
    renderContractorKPIs();
    renderContractorTable();
    enableDragScroll($('contractorTableScrollWrap'));
    refreshLucideIcons();
  }

  function switchContractorTab(tab: 'list' | 'form'): void {
    const listPanel = $('contractorListPanel');
    const formPanel = $('contractorFormPanel');
    const listBtn = $('cTabListBtn');
    const formBtn = $('cTabFormBtn');
    if (!listPanel || !formPanel || !listBtn || !formBtn) return;

    if (tab === 'list') {
      listPanel.classList.remove('hidden');
      formPanel.classList.add('hidden');
      listBtn.className =
        'px-4 py-2.5 rounded-xl text-sm font-bold flex items-center gap-2 bg-navy-900 text-white transition';
      formBtn.className =
        'px-4 py-2.5 rounded-xl text-sm font-bold flex items-center gap-2 text-slate-600 hover:bg-slate-100 transition';
    } else {
      formPanel.classList.remove('hidden');
      listPanel.classList.add('hidden');
      formBtn.className =
        'px-4 py-2.5 rounded-xl text-sm font-bold flex items-center gap-2 bg-se-mid-blue/200 text-white transition';
      listBtn.className =
        'px-4 py-2.5 rounded-xl text-sm font-bold flex items-center gap-2 text-slate-600 hover:bg-slate-100 transition';
    }
    refreshLucideIcons();
  }

  let activeContractorKpiKey: string | null = null;

  function renderContractorKPIs(): void {
    if (!currentSession) return;
    const mine = appState.invoices.filter((i) => i.contractor === currentSession!.name);
    const total = mine.length;
    const approved = mine.filter((i) => i.status === 'معتمد').length;
    const pending = mine.filter((i) => i.status === 'قيد المراجعة').length;
    const flagged = mine.filter((i) => i.status === 'مرفوض' || i.status === 'ملاحظات معلقة').length;
    const rate = total ? Math.round((approved / total) * 100) : 0;

    const cards = [
      { key: 'total', label: 'إجمالي فواتيري', val: total, icon: 'file-text', cls: 'bg-se-navy-50 text-se-dark-blue' },
      { key: 'approved', label: 'المعتمدة', val: approved, icon: 'check-circle-2', cls: 'bg-se-tertiary-green/20 text-se-tertiary-green' },
      { key: 'pending', label: 'قيد المراجعة', val: pending, icon: 'clock', cls: 'bg-se-light-blue/20 text-se-mid-blue' },
      { key: 'flagged', label: 'مرفوضة / ملاحظات', val: flagged, icon: 'alert-circle', cls: 'bg-se-tertiary-red/20 text-se-tertiary-red' },
      { key: 'rate', label: 'نسبة الاعتماد', val: rate + '%', icon: 'trending-up', cls: 'bg-se-mid-blue/20 text-se-mid-blue' },
    ];

    const grid = $('contractorKpiGrid');
    if (grid) {
      grid.innerHTML = cards
        .map(
          (c) => `
        <div onclick="selectContractorKpiCard('${c.key}')" title="اضغط لعرض التفاصيل"
          class="bg-white rounded-2xl p-4 shadow-sm border ${activeContractorKpiKey === c.key ? 'border-se-mid-blue ring-2 ring-se-mid-blue/25' : 'border-slate-200'} flex items-center justify-between gap-3 cursor-pointer hover:border-se-mid-blue/60 transition">
          <div>
            <p class="text-xs font-bold text-slate-500">${c.label}</p>
            <p class="text-2xl font-black text-se-dark-blue mt-1">${c.val}</p>
          </div>
          <div class="w-10 h-10 rounded-xl ${c.cls} flex items-center justify-center shrink-0">
            <i data-lucide="${c.icon}" class="w-5 h-5"></i>
          </div>
        </div>
      `
        )
        .join('');
    }
    if (activeContractorKpiKey) {
      renderContractorKpiDrilldown(activeContractorKpiKey);
    }
    refreshLucideIcons();
  }

  function selectContractorKpiCard(key: string): void {
    if (activeContractorKpiKey === key) {
      closeContractorKpiDrilldown();
      return;
    }
    activeContractorKpiKey = key;
    renderContractorKPIs();
    $('contractorKpiDrilldown')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function closeContractorKpiDrilldown(): void {
    activeContractorKpiKey = null;
    $('contractorKpiDrilldown')?.classList.add('hidden');
    renderContractorKPIs();
  }

  function renderContractorKpiDrilldown(key: string): void {
    if (!currentSession) return;
    const panel = $('contractorKpiDrilldown');
    const titleEl = $('contractorDrilldownTitle');
    const subEl = $('contractorDrilldownSub');
    const bodyEl = $('contractorDrilldownBody');
    if (!panel || !bodyEl) return;

    const mine = appState.invoices.filter((i) => i.contractor === currentSession!.name);
    let rows = mine;
    let title = 'تفاصيل إجمالي فواتيري';
    let sub = `إجمالي ${mine.length} فاتورة`;

    if (key === 'approved') {
      rows = mine.filter((i) => i.status === 'معتمد');
      title = 'تفاصيل الفواتير المعتمدة';
      sub = `عدد الفواتير المعتمدة: ${rows.length} من أصل ${mine.length}`;
    } else if (key === 'pending') {
      rows = mine.filter((i) => i.status === 'قيد المراجعة');
      title = 'تفاصيل الفواتير قيد المراجعة';
      sub = `عدد الفواتير قيد المراجعة: ${rows.length} من أصل ${mine.length}`;
    } else if (key === 'flagged') {
      rows = mine.filter((i) => i.status === 'مرفوض' || i.status === 'ملاحظات معلقة');
      title = 'تفاصيل الفواتير المرفوضة أو ذات الملاحظات';
      sub = `عدد الفواتير التي تحتاج إجراء: ${rows.length}`;
    } else if (key === 'rate') {
      const approvedCount = mine.filter((i) => i.status === 'معتمد').length;
      const rate = mine.length ? Math.round((approvedCount / mine.length) * 100) : 0;
      rows = mine.filter((i) => i.status === 'معتمد');
      title = `تفاصيل نسبة الاعتماد (${rate}%)`;
      sub = `تم اعتماد ${approvedCount} فاتورة من أصل ${mine.length} فاتورة`;
    }

    if (titleEl) titleEl.textContent = title;
    if (subEl) subEl.textContent = sub;

    if (!rows.length) {
      bodyEl.innerHTML = `<tr><td colspan="6" class="py-8 text-center text-slate-400 font-bold">لا توجد فواتير ضمن هذا التصنيف حالياً.</td></tr>`;
    } else {
      bodyEl.innerHTML = rows
        .map(
          (inv) => `
        <tr class="hover:bg-slate-50">
          <td class="py-2.5 px-3 font-mono font-extrabold text-se-dark-blue whitespace-nowrap">${escapeHtml(inv.wo)}</td>
          <td class="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">${escapeHtml(inv.invoiceDate || '-')}</td>
          <td class="py-2.5 px-3 whitespace-nowrap"><span class="px-2 py-0.5 rounded-lg bg-se-navy-50 text-se-blue font-bold">${escapeHtml(inv.workType)}</span></td>
          <td class="py-2.5 px-3 font-semibold text-slate-700">${escapeHtml(inv.workDesc)}</td>
          <td class="py-2.5 px-3 font-semibold whitespace-nowrap">${escapeHtml(inv.office)}</td>
          <td class="py-2.5 px-3">
            ${statusBadgeHtml(inv.status)}
            ${inv.note ? `<div class="text-[11px] text-slate-500 mt-1">${escapeHtml(inv.note)}</div>` : ''}
          </td>
        </tr>
      `
        )
        .join('');
    }
    panel.classList.remove('hidden');
  }

  function renderContractorTable(): void {
    if (!currentSession) return;
    const q = ($<HTMLInputElement>('contractorTableSearch')?.value || '').trim().toLowerCase();
    const st = $<HTMLSelectElement>('contractorStatusFilter')?.value || '';

    const list = appState.invoices.filter((inv) => {
      if (inv.contractor !== currentSession!.name) return false;
      if (st && inv.status !== st) return false;
      if (q && !`${inv.wo} ${inv.funcLoc} ${inv.workDesc} ${inv.office} ${inv.note}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    const tbody = $('contractorTableBody');
    if (!tbody) return;
    if (!list.length) {
      tbody.innerHTML = `<tr><td colspan="12" class="py-10 text-center text-slate-400 font-bold">لا توجد فواتير مطابقة حالياً. يمكنك رفع فاتورة جديدة من الزر أعلاه.</td></tr>`;
      return;
    }

    const describeAttachment = (photos: InvoicePhoto[]) => {
      const pdfCount = photos.filter(
        (p) =>
          p.name?.toLowerCase().endsWith('.pdf') ||
          p.dataUrl?.startsWith('data:application/pdf') ||
          p.oneDrivePath?.toLowerCase().endsWith('.pdf')
      ).length;
      if (pdfCount === photos.length) {
        return { icon: 'file-text', label: photos.length === 1 ? 'ملف PDF' : `${photos.length} ملف PDF`, isPdf: true };
      }
      if (pdfCount === 0) {
        return { icon: 'image', label: photos.length === 1 ? 'صورة' : `${photos.length} صور`, isPdf: false };
      }
      return { icon: 'paperclip', label: `${photos.length} مرفقات`, isPdf: false };
    };

    const CONTRACTOR_EDIT_WINDOW_MS = 5 * 60 * 1000;
    const isEditWindowExpired = (inv: InvoiceRecord) => {
      if (inv.status !== 'قيد المراجعة') return false;
      const submittedMs = Date.parse(inv.updatedAt || '');
      if (!Number.isFinite(submittedMs)) return true;
      return Date.now() - submittedMs > CONTRACTOR_EDIT_WINDOW_MS;
    };

    tbody.innerHTML = list
      .map((inv) => {
        const photos = inv.photos || [];
        const canResubmit =
          inv.status === 'مرفوض' || inv.status === 'ملاحظات معلقة' || inv.status === 'قيد المراجعة';
        const editExpired = canResubmit ? isEditWindowExpired(inv) : false;
        return `
          <tr class="hover:bg-slate-50/80 transition">
            <td class="py-3 px-3 font-mono font-extrabold text-se-dark-blue whitespace-nowrap" dir="ltr">${escapeHtml(inv.wo)}</td>
            <td class="py-3 px-3 text-xs font-semibold whitespace-nowrap">${escapeHtml(inv.consultant)}</td>
            <td class="py-3 px-3 text-xs font-mono text-slate-600 whitespace-nowrap" dir="ltr">${escapeHtml(inv.invoiceDate || '-')}</td>
            <td class="py-3 px-3 whitespace-nowrap"><span class="px-2 py-0.5 rounded-lg bg-se-navy-50 text-se-blue text-xs font-bold">${escapeHtml(inv.workType)}</span></td>
            <td class="py-3 px-3 text-xs font-bold text-se-dark-blue">${escapeHtml(inv.workDesc)}</td>
            <td class="py-3 px-3 text-xs font-bold text-se-blue whitespace-nowrap">${escapeHtml(inv.equipType)}</td>
            <td class="py-3 px-3 font-mono text-[11px] text-slate-600 whitespace-nowrap" dir="ltr">${escapeHtml(inv.funcLoc || '-')}</td>
            <td class="py-3 px-3 text-xs font-semibold whitespace-nowrap">${escapeHtml(inv.office)}</td>
            <td class="py-3 px-3 text-xs font-mono text-slate-600 whitespace-nowrap" dir="ltr">${escapeHtml(inv.deliveryDate || '-')}</td>
            <td class="py-3 px-3 whitespace-nowrap">
              ${
                photos.length
                  ? (() => {
                      const att = describeAttachment(photos);
                      return `
                <button onclick="openInvoicePhotosLightbox('${escapeHtml(inv.id)}')" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg ${att.isPdf ? 'bg-rose-50 hover:bg-rose-100 text-rose-700' : 'bg-se-light-blue/20 hover:bg-se-light-blue/30 text-se-mid-blue'} text-xs font-bold">
                  <i data-lucide="${att.icon}" class="w-3.5 h-3.5"></i>
                  <span>${att.label}</span>
                </button>
              `;
                    })()
                  : '<span class="text-xs text-slate-400">بدون مرفقات</span>'
              }
            </td>
            <td class="py-3 px-3">
              <div>${statusBadgeHtml(inv.status)}</div>
              ${inv.note ? `<div class="text-[11px] text-slate-600 mt-1 max-w-[180px]">${escapeHtml(inv.note)}</div>` : ''}
            </td>
            <td class="py-3 px-3 text-center whitespace-nowrap">
              ${
                canResubmit
                  ? editExpired
                    ? `<button type="button" disabled class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-400 text-xs font-bold cursor-not-allowed" title="انتهت مهلة التعديل (5 دقائق من التقديم)">مقفل للتدقيق</button>`
                    : `
                <button onclick="editContractorInvoice('${escapeHtml(inv.id)}')" class="px-3 py-1.5 rounded-lg bg-se-mid-blue/20 hover:bg-se-mid-blue/200 text-se-blue hover:text-white text-xs font-bold transition">
                  ${inv.status === 'مرفوض' || inv.status === 'ملاحظات معلقة' ? 'تعديل وإعادة إرسال' : 'تعديل'}
                </button>
              `
                  : '<span class="text-xs text-se-tertiary-green font-bold">مكتملة</span>'
              }
            </td>
          </tr>
        `;
      })
      .join('');
    refreshLucideIcons();
  }

  function openInvoicePhotosLightbox(invId: string): void {
    const inv = appState.invoices.find((i) => i.id === invId);
    if (!inv || !inv.photos || !inv.photos.length) return;
    const p = inv.photos[0];
    openLightbox(p.dataUrl, `أمر عمل ${inv.wo} — ${p.stage || 'مرفق'}`, p.oneDrivePath, p.name);
  }

  function editContractorInvoice(id: string): void {
    if (!currentSession) return;
    const inv = appState.invoices.find((i) => i.id === id && i.contractor === currentSession!.name);
    if (!inv) return;
    if (inv.status === 'قيد المراجعة') {
      const submittedMs = Date.parse(inv.updatedAt || '');
      const expired = !Number.isFinite(submittedMs) || Date.now() - submittedMs > 5 * 60 * 1000;
      if (expired) {
        showToast('انتهت مهلة التعديل (5 دقائق من وقت تقديم الفاتورة) ولا يمكن تعديل المستندات', 'warning');
        return;
      }
    }

    const setVal = (elId: string, val: string) => {
      const el = $<HTMLInputElement | HTMLSelectElement>(elId);
      if (el) el.value = val;
    };

    setVal('cEditId', inv.id);
    const heading = $('cFormHeading');
    if (heading) heading.textContent = `تعديل وإعادة إرسال أمر العمل: ${inv.wo}`;
    const tabLbl = $('cTabFormLabel');
    if (tabLbl) tabLbl.textContent = 'تعديل الفاتورة';

    setVal('cf_wo', inv.wo);
    setVal('cf_contractor', inv.contractor);
    setVal('cf_consultant', inv.consultant);
    setVal('cf_invoiceDate', inv.invoiceDate || todayISO());
    setVal('cf_workType', inv.workType);
    setVal('cf_workDesc', inv.workDesc);
    setVal('cf_equipType', inv.equipType);
    setVal('cf_funcLoc', inv.funcLoc || '');
    setVal('cf_office', inv.office);
    setVal('cf_deliveryDate', inv.deliveryDate || todayISO());
    setVal('cf_contractorNote', inv.note || '');

    const ck = (inv.checklist || {}) as Record<string, boolean | undefined>;
    document.querySelectorAll<HTMLInputElement>('.cf-check').forEach((cb) => {
      const key = cb.dataset.key || '';
      cb.checked = !!ck[key];
    });
    updateChecklistProgress();

    pendingPhotos = Array.isArray(inv.photos) ? [...inv.photos] : [];
    renderPendingPhotos();
    switchContractorTab('form');
  }

  function resetContractorForm(): void {
    $<HTMLFormElement>('contractorInvoiceForm')?.reset();
    const editEl = $<HTMLInputElement>('cEditId');
    if (editEl) editEl.value = '';
    const heading = $('cFormHeading');
    if (heading) heading.textContent = 'تقديم فاتورة صيانة / طوارئ جديدة';
    const tabLbl = $('cTabFormLabel');
    if (tabLbl) tabLbl.textContent = 'رفع فاتورة جديدة';
    if (currentSession) {
      const cEl = $<HTMLInputElement>('cf_contractor');
      if (cEl) cEl.value = currentSession.name;
    }
    const invDate = $<HTMLInputElement>('cf_invoiceDate');
    const delDate = $<HTMLInputElement>('cf_deliveryDate');
    if (invDate) {
      const today = todayISO();
      invDate.value = today;
      invDate.min = today;
      invDate.max = today;
      invDate.readOnly = true;
    }
    if (delDate) delDate.value = todayISO();
    $('duplicateWoAlert')?.classList.add('hidden');
    pendingPhotos = [];
    renderPendingPhotos();
    updateChecklistProgress();
  }

  function checkDuplicateWo(woVal: string): void {
    const clean = woVal.trim();
    const editId = $<HTMLInputElement>('cEditId')?.value || '';
    const alertBox = $('duplicateWoAlert');
    const alertText = $('duplicateWoText');
    if (!alertBox || !alertText) return;
    if (!clean) {
      alertBox.classList.add('hidden');
      return;
    }
    const dup = appState.invoices.find((i) => i.wo === clean && i.id !== editId);
    if (dup) {
      alertText.textContent = `تنبيه تكرار: رقم أمر العمل (${clean}) مسجّل مسبقاً لدى (${dup.contractor}) بحالة "${dup.status}". يرجى التأكد قبل الرفع.`;
      alertBox.classList.remove('hidden');
    } else {
      alertBox.classList.add('hidden');
    }
  }

  function updateChecklistProgress(): void {
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('.cf-check'));
    const checked = boxes.filter((b) => b.checked).length;
    const pct = boxes.length ? Math.round((checked / boxes.length) * 100) : 0;
    const bar = $('checklistProgressBar');
    if (bar) bar.style.width = pct + '%';
    const badge = $('checklistScoreBadge');
    if (badge) {
      badge.textContent = `جاهزية: ${pct}%`;
      badge.className =
        pct === 100
          ? 'text-xs font-extrabold px-3 py-1 rounded-full bg-emerald-100 text-emerald-800'
          : 'text-xs font-extrabold px-3 py-1 rounded-full bg-amber-100 text-amber-800';
    }
  }

  function compressImageFile(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (ev) => {
        const img = new Image();
        img.onload = () => {
          const maxDim = 600;
          let w = img.width;
          let h = img.height;
          if (w > maxDim || h > maxDim) {
            if (w > h) {
              h = Math.round((h * maxDim) / w);
              w = maxDim;
            } else {
              w = Math.round((w * maxDim) / h);
              h = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx2d = canvas.getContext('2d');
          if (!ctx2d) {
            reject(new Error('Canvas unavailable'));
            return;
          }
          ctx2d.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.62));
        };
        img.onerror = reject;
        img.src = String(ev.target?.result || '');
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async function handlePhotoSelection(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const files = Array.from(input.files || []);
    if (!files.length || !currentSession) return;

    if (pendingPhotos.length >= 1) {
      showToast('يُسمح برفع ملف PDF واحد فقط لكل أمر عمل. احذف الملف الحالي أولاً لإعادة الرفع.', 'warning');
      input.value = '';
      return;
    }

    const file = files[0];
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      showToast('يُسمح برفع ملفات بصيغة PDF فقط', 'error');
      input.value = '';
      return;
    }

    const MAX_PDF_BYTES = 500 * 1024 * 1024;
    if (file.size > MAX_PDF_BYTES) {
      showToast('حجم الملف يتجاوز الحد الأقصى المسموح به (500 ميجابايت)', 'error');
      input.value = '';
      return;
    }

    const stage = $<HTMLSelectElement>('photoStageSelect')?.value || 'الفاتورة وصور التنفيذ قبل وبعد التنفيذ';
    const wo = ($<HTMLInputElement>('cf_wo')?.value || '').trim() || 'NEW_WO';

    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (ev) => resolve(String(ev.target?.result || ''));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const safeName = `${Date.now()}_${file.name.replace(/[^\w.\-\u0600-\u06FF]/g, '_')}`;
      const oneDrivePath = `${appState.dropbox.baseFolder}/${currentSession.name}/${wo}/${safeName}`;
      pendingPhotos.push({ name: safeName, stage, dataUrl, oneDrivePath, synced: false });
      renderPendingPhotos();
      showToast('تم تجهيز وإرفاق ملف PDF بنجاح', 'success');
    } catch {
      showToast('تعذر معالجة ملف PDF المختار', 'error');
    } finally {
      input.value = '';
    }
  }

  function renderPendingPhotos(): void {
    const grid = $('pendingPhotosGrid');
    if (!grid) return;
    if (!pendingPhotos.length) {
      grid.innerHTML = '';
      return;
    }
    grid.innerHTML = pendingPhotos
      .map((p, idx) => {
        const isImage = p.dataUrl.startsWith('data:image/');
        const ext = p.name.split('.').pop()?.toUpperCase() || 'FILE';
        return `
      <div class="relative group bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
        ${isImage
          ? `<img src="${p.dataUrl}" onclick="openPendingPhotoLightbox(${idx})" class="w-full h-28 object-cover cursor-pointer" />`
          : `<div onclick="openPendingPhotoLightbox(${idx})" class="w-full h-28 bg-slate-100 flex flex-col items-center justify-center p-2 cursor-pointer text-center">
               <span class="px-2.5 py-1 rounded-lg bg-accent-100 text-se-blue font-black text-xs mb-1">${ext}</span>
               <span class="text-[10px] text-slate-600 truncate max-w-full px-1">${escapeHtml(p.name)}</span>
             </div>`
        }
        <div class="p-2 text-[11px]">
          <div class="font-bold text-se-dark-blue truncate">${escapeHtml(p.stage)}</div>
        </div>
        <button type="button" onclick="removePendingPhoto(${idx})" class="absolute top-1.5 left-1.5 w-6 h-6 rounded-full bg-rose-600 text-white text-xs font-bold flex items-center justify-center shadow">✕</button>
      </div>
    `;
      })
      .join('');
  }

  function exportContractorExcel(): void {
    if (!currentSession) return;
    const q = ($<HTMLInputElement>('contractorTableSearch')?.value || '').trim().toLowerCase();
    const st = $<HTMLSelectElement>('contractorStatusFilter')?.value || '';

    const mineAll = appState.invoices.filter((inv) => inv.contractor === currentSession!.name);
    const list = mineAll.filter((inv) => {
      if (st && inv.status !== st) return false;
      if (q && !`${inv.wo} ${inv.funcLoc} ${inv.workDesc} ${inv.office} ${inv.note}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    if (!list.length) {
      showToast('لا توجد فواتير مطابقة للتصدير', 'warning');
      return;
    }

    const rows = list.map((inv, idx) => ({
      'م': idx + 1,
      'رقم أمر العمل': inv.wo,
      'الاستشاري': inv.consultant || '-',
      'تاريخ الفاتورة': inv.invoiceDate || '-',
      'نوع العمل': inv.workType || '-',
      'وصف العمل': inv.workDesc || '-',
      'نوع المعدة': inv.equipType || '-',
      'الموقع الوظيفي': inv.funcLoc || '-',
      'المكتب': inv.office || '-',
      'تاريخ التسليم للأصول': inv.deliveryDate || '-',
      'الحالة': inv.status,
      'الملاحظات': inv.note || '-',
    }));

    const approved = mineAll.filter((i) => i.status === 'معتمد').length;
    const pending = mineAll.filter((i) => i.status === 'قيد المراجعة').length;
    const flagged = mineAll.filter((i) => i.status === 'مرفوض' || i.status === 'ملاحظات معلقة').length;
    const rate = mineAll.length ? Math.round((approved / mineAll.length) * 100) : 0;

    const summaryRows = [
      { 'البند': 'اسم المقاول', 'القيمة': currentSession.name },
      { 'البند': 'إجمالي الفواتير', 'القيمة': mineAll.length },
      { 'البند': 'الفواتير المعتمدة', 'القيمة': approved },
      { 'البند': 'قيد المراجعة', 'القيمة': pending },
      { 'البند': 'مرفوضة / ملاحظات معلقة', 'القيمة': flagged },
      { 'البند': 'نسبة الاعتماد', 'القيمة': `${rate}%` },
      { 'البند': 'عدد السجلات المصدّرة', 'القيمة': list.length },
      { 'البند': 'تاريخ التصدير', 'القيمة': new Date().toLocaleDateString('ar-SA') },
    ];

    const wb = XLSX.utils.book_new();
    const wsInvoices = XLSX.utils.json_to_sheet(rows);
    wsInvoices['!cols'] = [
      { wch: 6 },
      { wch: 16 },
      { wch: 18 },
      { wch: 14 },
      { wch: 16 },
      { wch: 32 },
      { wch: 16 },
      { wch: 18 },
      { wch: 14 },
      { wch: 18 },
      { wch: 16 },
      { wch: 28 },
    ];
    wsInvoices['!views'] = [{ rightToLeft: true }];

    const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
    wsSummary['!cols'] = [{ wch: 26 }, { wch: 34 }];
    wsSummary['!views'] = [{ rightToLeft: true }];

    XLSX.utils.book_append_sheet(wb, wsInvoices, 'سجل الفواتير');
    XLSX.utils.book_append_sheet(wb, wsSummary, 'ملخص المقاول');

    const safeName = currentSession.name.replace(/[^\w\u0600-\u06FF-]+/g, '_');
    const fileName = `سجل_فواتير_${safeName}_${todayISO()}.xlsx`;
    XLSX.writeFile(wb, fileName);
    showToast('تم تصدير ملف الإكسل المنسق بنجاح ✓', 'success');
  }

  function openPendingPhotoLightbox(idx: number): void {
    const p = pendingPhotos[idx];
    if (!p) return;
    openLightbox(p.dataUrl, p.stage, p.oneDrivePath, p.name);
  }

  function removePendingPhoto(idx: number): void {
    pendingPhotos.splice(idx, 1);
    renderPendingPhotos();
  }

  async function submitContractorInvoice(e: Event): Promise<void> {
    e.preventDefault();
    if (!currentSession) return;
    const editId = $<HTMLInputElement>('cEditId')?.value || '';
    const wo = ($<HTMLInputElement>('cf_wo')?.value || '').trim();
    if (!/^\d+$/.test(wo)) {
      showToast('رقم أمر العمل يجب أن يحتوي على أرقام فقط', 'error');
      $<HTMLInputElement>('cf_wo')?.focus();
      return;
    }
    const duplicateWo = appState.invoices.find(
      (i) => i.wo.trim().toLowerCase() === wo.toLowerCase() && i.id !== editId
    );
    if (duplicateWo) {
      showToast(`رقم أمر العمل (${wo}) مسجل مسبقاً، لا يمكن تكراره`, 'error');
      $<HTMLInputElement>('cf_wo')?.focus();
      return;
    }

    const checklist: InvoiceChecklist = {};
    document.querySelectorAll<HTMLInputElement>('.cf-check').forEach((cb) => {
      const k = cb.dataset.key as keyof InvoiceChecklist | undefined;
      if (k) checklist[k] = cb.checked;
    });

    const submittingOverlay = $('invoiceSubmittingModal');
    const subTitleEl = $('submittingModalTitle');
    const subDescEl = $('submittingModalSub');
    if (subTitleEl) subTitleEl.textContent = 'جاري تقديم الفاتورة لقسم استلام الأصول';
    if (subDescEl) subDescEl.textContent = 'يرجى الانتظار لحظات حتى يكتمل التقديم...';
    const submitBtn = $<HTMLButtonElement>('cfSubmitBtn');
    if (submittingOverlay) {
      submittingOverlay.classList.remove('hidden');
      refreshLucideIcons();
    }
    if (submitBtn) submitBtn.disabled = true;

    let failedPhotoError = '';
    try {
      if (pendingPhotos.length && (await getValidDropboxToken())) {
      for (const p of pendingPhotos) {
        if (!p.synced) {
          p.oneDrivePath = `${appState.dropbox.baseFolder}/${currentSession.name}/${wo}/${p.name}`;
          const uploaded = await uploadSinglePhotoToOneDrive(p, currentSession.name, wo);
          if (uploaded.success) {
            p.synced = true;
          } else if (!failedPhotoError) {
            failedPhotoError = uploaded.error || 'تعذر رفع أحد المرفقات';
          }
        }
      }
    } else {
      pendingPhotos.forEach((p) => {
        p.oneDrivePath = `${appState.dropbox.baseFolder}/${currentSession!.name}/${wo}/${p.name}`;
      });
    }

    const existing = editId ? appState.invoices.find((i) => i.id === editId) : null;
    const record: InvoiceRecord = {
      id: existing ? existing.id : `inv_${Date.now()}`,
      seq: existing ? existing.seq : appState.invoices.length + 1,
      wo,
      contractor: currentSession.name,
      consultant: $<HTMLSelectElement>('cf_consultant')?.value || CONSULTANTS[0],
      invoiceDate: editId ? $<HTMLInputElement>('cf_invoiceDate')?.value || todayISO() : todayISO(),
      workType: $<HTMLSelectElement>('cf_workType')?.value || WORK_TYPES[0],
      workDesc: ($<HTMLInputElement>('cf_workDesc')?.value || '').trim(),
      equipType: $<HTMLSelectElement>('cf_equipType')?.value || EQUIP_TYPES[0],
      funcLoc: ($<HTMLInputElement>('cf_funcLoc')?.value || '').trim(),
      office: $<HTMLSelectElement>('cf_office')?.value || OFFICES[0],
      deliveryDate: editId ? $<HTMLInputElement>('cf_deliveryDate')?.value || todayISO() : todayISO(),
      note: ($<HTMLInputElement>('cf_contractorNote')?.value || '').trim() || 'قيد المراجعة',
      status: 'قيد المراجعة',
      quality: 'جيد جداً',
      checklist,
      photos: [...pendingPhotos],
      updatedAt: new Date().toISOString(),
    };

      await fsSaveInvoice(record);
      await archiveInvoiceSummaryToCloud(record);
      if (editId) {
        logAudit('تعديل فاتورة مقاول', `أمر العمل ${wo} — إعادة إرسال للمراجعة`);
        showToast('تم تحديث وإعادة تقديم الفاتورة بنجاح', 'success');
      } else {
        logAudit('رفع فاتورة جديدة', `أمر العمل ${wo} (${record.workType})`);
        showToast('تم تقديم الفاتورة بنجاح', 'success');
      }
      if (failedPhotoError) {
        showToast(`⚠️ تم تقديم الفاتورة، ولكن تعذر رفع المرفق: ${failedPhotoError}`, 'warning');
      }
      resetContractorForm();
      switchContractorTab('list');
    } catch {
      showToast('تعذر حفظ الفاتورة في قاعدة البيانات', 'error');
    } finally {
      if (submittingOverlay) submittingOverlay.classList.add('hidden');
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  // ==================== STAFF PORTAL & RBAC ====================
  function applyStaffRoleVisibility(): void {
    if (!currentSession || currentSession.type !== 'staff') return;
    const roleNames: Record<string, string> = {
      admin: 'مدير النظام (صلاحيات كاملة)',
      reviewer: 'موظف الشركة (مراجعة واعتماد وتقارير)',
      viewer: 'مراقب (عرض وتقارير فقط)',
    };
    const nameLbl = $('staffNameLabel');
    const roleLbl = $('staffRoleLabel');
    const avatar = $('staffAvatarChar');
    const topWelcomeEl = $('staffTopWelcome');

    if (nameLbl) nameLbl.textContent = `مرحباً، ${currentSession.name}`;
    if (roleLbl) roleLbl.textContent = roleNames[currentSession.role] || currentSession.role;
    if (avatar) avatar.textContent = currentSession.name.charAt(0);
    if (topWelcomeEl) {
      topWelcomeEl.textContent = `مرحباً، ${currentSession.name} (${currentSession.username})`;
    }

    const isViewer = currentSession.role === 'viewer';
    const isAdmin = currentSession.username === '100889' || currentSession.role === 'admin';
    const canManageCloudArchive = isAdmin;
    $('staffAddInvBtn')?.classList.toggle('hidden', isViewer);
    document.querySelector('[data-sec="users"]')?.classList.toggle('hidden', !isAdmin);
    document.querySelector('[data-sec="onedrive"]')?.classList.toggle('hidden', !canManageCloudArchive);

    if (!isAdmin && currentStaffSection === 'users') {
      switchStaffSection('dashboard');
    }
    if (!canManageCloudArchive && currentStaffSection === 'onedrive') {
      switchStaffSection('dashboard');
    }
  }

  function enterStaffPortal(): void {
    if (!currentSession) return;
    $('loginView')?.classList.add('hidden');
    $('contractorView')?.classList.add('hidden');
    $('staffView')?.classList.remove('hidden');

    applyStaffRoleVisibility();
    updateOneDriveBadges();
    switchStaffSection('dashboard');
    enableDragScroll($('staffTableScrollWrap'));
    enableDragScroll($('dashDrilldownScrollWrap'));
    refreshLucideIcons();
  }

  function toggleMobileSidebar(show: boolean): void {
    const sb = $('staffSidebar');
    const ov = $('sidebarOverlay');
    if (!sb || !ov) return;
    if (show) {
      sb.classList.remove('translate-x-full');
      ov.classList.remove('hidden');
    } else {
      sb.classList.add('translate-x-full');
      ov.classList.add('hidden');
    }
  }

  function switchStaffSection(sec: string): void {
    const isAdmin = currentSession?.username === '100889' || currentSession?.role === 'admin';
    if ((sec === 'onedrive' || sec === 'users') && !isAdmin) {
      sec = 'dashboard';
    }
    currentStaffSection = sec;
    const titles: Record<string, string> = {
      dashboard: 'لوحة التحكم التنفيذية (Dashboard)',
      invoices: 'سجل ومراجعة فواتير الصيانة والطوارئ',
      reports: 'مركز التقارير والتصدير الشامل',
      users: 'إدارة الصلاحيات والمستخدمين وسجل التدقيق',
      onedrive: 'الأرشفة السحابية',
    };
    const titleEl = $('staffSectionTitle');
    if (titleEl) titleEl.textContent = titles[sec] || '';
    ['dashboard', 'invoices', 'reports', 'users', 'onedrive'].forEach((s) => {
      $('sec_' + s)?.classList.toggle('hidden', s !== sec);
    });
    document.querySelectorAll<HTMLElement>('.staff-nav-btn').forEach((btn) => {
      const btnSec = btn.dataset.sec || '';
      const active = btnSec === sec;
      const shouldHide = (btnSec === 'users' || btnSec === 'onedrive') && !isAdmin;
      btn.className = active
        ? 'staff-nav-btn w-full flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-bold transition bg-se-mid-blue text-white shadow'
        : 'staff-nav-btn w-full flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-bold transition text-slate-300 hover:bg-white/10 hover:text-white';
      if (shouldHide) btn.classList.add('hidden');
    });
    toggleMobileSidebar(false);

    if (sec === 'dashboard') dashCtrl.renderDashboard();
    if (sec === 'invoices') {
      refreshDynamicMonthSelect();
      renderStaffInvoicesTable();
    }
    if (sec === 'reports') dashCtrl.renderReportsModule();
    if (sec === 'users') renderUsersManagement();
    if (sec === 'onedrive') renderOneDriveModule();
    refreshLucideIcons();
  }

  // ==================== INVOICES MANAGEMENT ====================
  function getFilteredStaffInvoices(): InvoiceRecord[] {
    const q = ($<HTMLInputElement>('invSearch')?.value || '').trim().toLowerCase();
    const monthFilter = $<HTMLSelectElement>('invFilterMonth')?.value || '';
    const c = $<HTMLSelectElement>('invFilterContractor')?.value || '';
    const o = $<HTMLSelectElement>('invFilterOffice')?.value || '';
    const wt = $<HTMLSelectElement>('invFilterWorkType')?.value || '';
    const st = $<HTMLSelectElement>('invFilterStatus')?.value || '';
    const slaFilter = $<HTMLSelectElement>('invFilterSla')?.value || '';

    return appState.invoices.filter((inv) => {
      if (monthFilter) {
        const invYm = (inv.invoiceDate || inv.deliveryDate || '').trim().slice(0, 7);
        if (invYm !== monthFilter) return false;
      }
      if (c && inv.contractor !== c) return false;
      if (o && inv.office !== o) return false;
      if (wt && inv.workType !== wt) return false;
      if (st && inv.status !== st) return false;
      if (slaFilter && getInvoiceSlaInfo(inv).category !== slaFilter) return false;
      if (q && !`${inv.wo} ${inv.contractor} ${inv.funcLoc} ${inv.workDesc} ${inv.note}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }

  function exportFilteredStaffInvoicesExcel(): void {
    const filtered = getFilteredStaffInvoices();
    const parts: string[] = [];
    const q = ($<HTMLInputElement>('invSearch')?.value || '').trim();
    const monthFilter = $<HTMLSelectElement>('invFilterMonth')?.value || '';
    const c = $<HTMLSelectElement>('invFilterContractor')?.value || '';
    const o = $<HTMLSelectElement>('invFilterOffice')?.value || '';
    const wt = $<HTMLSelectElement>('invFilterWorkType')?.value || '';
    const st = $<HTMLSelectElement>('invFilterStatus')?.value || '';
    const slaFilter = $<HTMLSelectElement>('invFilterSla')?.value || '';

    if (monthFilter) parts.push(`الشهر: ${formatArabicYearMonth(monthFilter)}`);
    if (c) parts.push(`المقاول: ${c}`);
    if (o) parts.push(`المكتب: ${o}`);
    if (wt) parts.push(`النوع: ${wt}`);
    if (st) parts.push(`الحالة: ${st}`);
    if (slaFilter) parts.push(`التصنيف: ${slaFilter}`);
    if (q) parts.push(`بحث: ${q}`);

    const summary = parts.length ? parts.join(' | ') : 'جميع البيانات بدون تصفية';
    const fileSuffix = monthFilter ? `_${monthFilter}` : parts.length ? '_مفلتر' : '';
    dashCtrl.exportFilteredTableExcel(filtered, summary, fileSuffix);
  }

  function renderStaffInvoicesTable(): void {
    const list = getFilteredStaffInvoices();
    const countEl = $('staffTableCount');
    if (countEl) countEl.textContent = String(list.length);
    const bannerCountEl = $('staffTableBannerCount');
    if (bannerCountEl) bannerCountEl.textContent = String(list.length);
    const isViewer = currentSession?.role === 'viewer';
    const tbody = $('staffInvoicesBody');
    if (!tbody) return;

    if (!list.length) {
      tbody.innerHTML = `<tr><td colspan="16" class="py-10 text-center text-slate-400 font-bold">لا توجد فواتير مطابقة لخيارات البحث</td></tr>`;
      updateBulkBar();
      return;
    }

    tbody.innerHTML = list
      .map((inv) => {
        const photosCount = (inv.photos && inv.photos.length) || 0;
        const checked = selectedInvoiceIds.has(inv.id) ? 'checked' : '';
        const sla = getInvoiceSlaInfo(inv);
        return `
          <tr class="hover:bg-slate-50 transition">
            <td class="py-3 px-2.5"><input type="checkbox" ${checked} onchange="toggleSingleInvSelect('${escapeHtml(inv.id)}', this.checked)" class="w-4 h-4 accent-se-mid-blue rounded" /></td>
            <td class="py-3 px-2.5 font-mono font-extrabold text-se-dark-blue whitespace-nowrap" dir="ltr">${escapeHtml(inv.wo)}</td>
            <td class="py-3 px-2.5 font-bold text-se-dark-blue whitespace-nowrap">${escapeHtml(inv.contractor)}</td>
            <td class="py-3 px-2.5 text-slate-600 whitespace-nowrap">${escapeHtml(inv.consultant)}</td>
            <td class="py-3 px-2.5 font-mono text-xs text-slate-600 whitespace-nowrap" dir="ltr">${escapeHtml(inv.invoiceDate || '-')}</td>
            <td class="py-3 px-2.5 whitespace-nowrap">
              <span class="px-2 py-0.5 rounded-md bg-se-navy-50 text-se-blue text-[11px] font-bold">${escapeHtml(inv.workType)}</span>
            </td>
            <td class="py-3 px-2.5 text-xs font-semibold text-slate-700 min-w-[140px]">${escapeHtml(inv.workDesc)}</td>
            <td class="py-3 px-2.5 font-bold text-xs text-se-blue whitespace-nowrap">${escapeHtml(inv.equipType)}</td>
            <td class="py-3 px-2.5 font-mono text-[11px] text-slate-600 whitespace-nowrap" dir="ltr">${escapeHtml(inv.funcLoc || '-')}</td>
            <td class="py-3 px-2.5 font-semibold whitespace-nowrap">${escapeHtml(inv.office)}</td>
            <td class="py-3 px-2.5 font-mono text-xs text-slate-600 whitespace-nowrap" dir="ltr">${escapeHtml(inv.deliveryDate || '-')}</td>
            <td class="py-3 px-2.5 text-xs font-extrabold whitespace-nowrap ${sla.reviewed ? 'text-slate-400' : 'text-se-dark-blue'}">${escapeHtml(sla.daysText)}</td>
            <td class="py-3 px-2.5 whitespace-nowrap">
              <span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-extrabold border ${sla.badgeClass}">${escapeHtml(sla.category)}</span>
            </td>
            <td class="py-3 px-2.5 whitespace-nowrap">
              ${
                photosCount
                  ? (() => {
                      const photos = inv.photos || [];
                      const pdfCount = photos.filter(
                        (p) =>
                          p.name?.toLowerCase().endsWith('.pdf') ||
                          p.dataUrl?.startsWith('data:application/pdf') ||
                          p.oneDrivePath?.toLowerCase().endsWith('.pdf')
                      ).length;
                      const isPdfOnly = pdfCount === photos.length;
                      const label = isPdfOnly
                        ? photosCount === 1
                          ? 'ملف PDF'
                          : `${photosCount} ملف PDF`
                        : pdfCount === 0
                          ? photosCount === 1
                            ? 'صورة'
                            : `${photosCount} صور`
                          : `${photosCount} مرفقات`;
                      const cls = isPdfOnly ? 'bg-rose-50 text-rose-700' : 'bg-sky-50 text-sky-700';
                      return `<button onclick="openReviewModal('${escapeHtml(inv.id)}')" class="px-2 py-1 rounded-lg ${cls} text-[11px] font-bold">${label}</button>`;
                    })()
                  : '<span class="text-slate-400 text-[11px]">—</span>'
              }
            </td>
            <td class="py-3 px-2 w-[135px] max-w-[135px] text-center">
              <div>${statusBadgeHtml(inv.status)}</div>
              ${
                inv.status === 'مرفوض'
                  ? `<div class="mt-1 px-2 py-0.5 rounded-lg bg-rose-50 border border-rose-200 text-[11px] font-bold text-rose-700 leading-snug max-w-[125px] truncate mx-auto" title="${escapeHtml(inv.note || 'غير محدد')}">سبب الرفض: ${escapeHtml(inv.note || 'غير محدد')}</div>`
                  : inv.status === 'ملاحظات معلقة' && inv.note
                  ? `<div class="mt-1 text-[11px] font-semibold text-amber-700 max-w-[125px] truncate mx-auto" title="${escapeHtml(inv.note)}">${escapeHtml(inv.note)}</div>`
                  : ''
              }
            </td>
            <td class="py-3 px-2.5 whitespace-nowrap">
              <div class="flex items-center justify-center gap-1">
                <button onclick="openReviewModal('${escapeHtml(inv.id)}')" title="مراجعة واعتماد" class="px-2.5 py-1.5 rounded-lg bg-navy-900 hover:bg-se-mid-blue/200 text-white text-[11px] font-bold transition">مراجعة</button>
                ${
                  !isViewer
                    ? `
                  <button onclick="openStaffInvoiceModal('${escapeHtml(inv.id)}')" title="تعديل" class="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-se-dark-blue"><i data-lucide="edit-3" class="w-3.5 h-3.5"></i></button>
                  ${currentSession?.role === 'admin' ? `<button onclick="deleteInvoice('${escapeHtml(inv.id)}')" title="حذف" class="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white transition"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>` : ''}
                `
                    : ''
                }
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
    updateBulkBar();
    refreshLucideIcons();
  }

  function toggleSingleInvSelect(id: string, isChecked: boolean): void {
    if (isChecked) selectedInvoiceIds.add(id);
    else selectedInvoiceIds.delete(id);
    updateBulkBar();
  }

  function toggleSelectAllInv(isChecked: boolean): void {
    const visible = getFilteredStaffInvoices();
    visible.forEach((i) => (isChecked ? selectedInvoiceIds.add(i.id) : selectedInvoiceIds.delete(i.id)));
    renderStaffInvoicesTable();
  }

  function updateBulkBar(): void {
    const btn = $('bulkApproveBtn');
    const span = $('selectedCountSpan');
    const count = selectedInvoiceIds.size;
    if (span) span.textContent = String(count);
    if (btn) btn.classList.toggle('hidden', count === 0 || currentSession?.role === 'viewer');
  }

  function bulkApproveSelected(): void {
    if (currentSession?.role === 'viewer') return;
    const count = selectedInvoiceIds.size;
    if (!count) return;
    openConfirmModal({
      title: 'اعتماد جماعي للفواتير',
      message: `هل تريد اعتماد عدد (${count}) فاتورة محددة دفعة واحدة وتغيير ملاحظتها إلى "تم"؟`,
      onConfirm: async () => {
        const ids = Array.from(selectedInvoiceIds);
        const matchedInvoices = appState.invoices.filter((inv) => selectedInvoiceIds.has(inv.id));
        try {
          await fsBulkApproveInvoices(ids, matchedInvoices);
          selectedInvoiceIds.clear();
          const selAll = $<HTMLInputElement>('selectAllInv');
          if (selAll) selAll.checked = false;
          logAudit('اعتماد جماعي', `تم اعتماد ${count} فاتورة دفعة واحدة`);
          showToast(`تم اعتماد ${count} فاتورة بنجاح`, 'success');
        } catch {
          showToast('تعذر تنفيذ الاعتماد الجماعي في قاعدة البيانات', 'error');
        }
      },
    });
  }

  // Review Modal
  function openReviewModal(id: string): void {
    const inv = appState.invoices.find((i) => i.id === id);
    if (!inv) return;
    currentReviewId = id;
    const titleEl = $('rmTitle');
    if (titleEl) titleEl.textContent = `رقم أمر العمل: ${inv.wo}`;
    const sla = getInvoiceSlaInfo(inv);
    const fields: Array<[string, string]> = [
      ['رقم أمر العمل', inv.wo],
      ['المقاول', inv.contractor],
      ['الاستشاري', inv.consultant],
      ['تاريخ الفاتورة', inv.invoiceDate || '-'],
      ['نوع العمل', inv.workType],
      ['وصف العمل', inv.workDesc],
      ['نوع المعدة', inv.equipType],
      ['الموقع الوظيفي', inv.funcLoc || '-'],
      ['المكتب', inv.office],
      ['تاريخ التسليم للأصول', inv.deliveryDate || '-'],
      ['المدة بدون مراجعة (أيام عمل)', sla.daysText],
      ['التصنيف', sla.category],
      ['الحالة الحالية', inv.status],
      ['جودة التنفيذ', inv.quality || '-'],
    ];

    const detailsGrid = $('rmDetailsGrid');
    if (detailsGrid) {
      detailsGrid.innerHTML = fields
        .map(
          ([k, v]) => `
        <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80">
          <div class="text-[11px] text-slate-500 font-semibold">${k}</div>
          <div class="text-xs font-extrabold text-se-dark-blue mt-0.5">${escapeHtml(v)}</div>
        </div>
      `
        )
        .join('');
    }

    const ck = (inv.checklist || {}) as Record<string, boolean | undefined>;
    const ckLabels: Array<[string, string]> = [
      ['gis', 'توقيع GIS'],
      ['sap', 'إنشاء المعدة على SAP'],
      ['pretest', 'اختبار ما قبل التشغيل'],
      ['photosMatch', 'مطابقة الصور'],
      ['warningTape', 'الشريط التحذيري'],
    ];
    const ckBox = $('rmChecklistBox');
    if (ckBox) {
      ckBox.innerHTML = `
        <div class="text-xs font-extrabold text-se-dark-blue mb-2">التزام المقاول بقائمة التحقق قبل الرفع:</div>
        <div class="flex flex-wrap gap-2">
          ${ckLabels
            .map(
              ([k, lbl]) => `
            <span class="px-2.5 py-1 rounded-full text-[11px] font-bold ${ck[k] ? 'bg-emerald-100 text-emerald-800' : 'bg-se-tertiary-red/20 text-se-tertiary-red'}">
              ${ck[k] ? '✓' : '✕'} ${lbl}
            </span>
          `
            )
            .join('')}
        </div>
      `;
    }

    const photos = inv.photos || [];
    const photosGrid = $('rmPhotosGrid');
    if (photosGrid) {
      photosGrid.innerHTML = photos.length
        ? photos
            .map((p, idx) => {
              const isImg = typeof p.dataUrl === 'string' && p.dataUrl.startsWith('data:image/');
              const ext = p.name?.split('.').pop()?.toUpperCase() || 'PDF';
              return `
        <div onclick="openReviewPhotoLightbox('${escapeHtml(inv.id)}', ${idx})" class="rounded-xl border border-slate-200 overflow-hidden bg-white cursor-pointer hover:border-se-mid-blue transition">
          ${
            isImg
              ? `<img src="${p.dataUrl}" class="w-full h-24 object-cover hover:opacity-90 transition" />`
              : `<div class="w-full h-24 bg-slate-100 flex flex-col items-center justify-center p-2 text-center">
                   <span class="px-2.5 py-1 rounded-lg bg-accent-100 text-se-blue font-black text-xs mb-1">${escapeHtml(ext)}</span>
                   <span class="text-[10px] text-slate-600 truncate max-w-full px-1">${escapeHtml(p.name || 'ملف مرفق')}</span>
                   <span class="text-[10px] text-se-mid-blue font-bold mt-0.5">اضغط للمعاينة بكامل الشاشة</span>
                 </div>`
          }
          <div class="p-2 text-[10px]">
            <div class="font-bold text-se-dark-blue truncate">${escapeHtml(p.stage || 'مرفق')}</div>
          </div>
        </div>
      `;
            })
            .join('')
        : '<div class="col-span-full p-4 rounded-xl bg-slate-50 text-xs text-slate-400 text-center">لم يرفق المقاول ملفات لهذا الأمر</div>';
    }

    const stSel = $<HTMLSelectElement>('rmStatusSelect');
    const qSel = $<HTMLSelectElement>('rmQualitySelect');
    const noteInp = $<HTMLTextAreaElement>('rmNoteInput');
    if (stSel) stSel.value = inv.status;
    if (qSel) qSel.value = inv.quality || 'جيد جداً';
    if (noteInp) noteInp.value = inv.note || '';

    const chips = $('quickNoteChips');
    if (chips) {
      chips.innerHTML = QUICK_REVIEW_NOTES.map(
        (n) =>
          `<button type="button" onclick="appendReviewNote('${escapeHtml(n)}')" class="px-2.5 py-1 rounded-full bg-white hover:bg-navy-900 hover:text-white border border-slate-300 text-[11px] font-bold transition">${escapeHtml(n)}</button>`
      ).join('');
    }

    const isViewer = currentSession?.role === 'viewer';
    $('rmSaveBtn')?.classList.toggle('hidden', isViewer);
    $('reviewModal')?.classList.remove('hidden');
    refreshLucideIcons();
  }

  function openReviewPhotoLightbox(invId: string, photoIdx: number): void {
    const inv = appState.invoices.find((i) => i.id === invId);
    const p = inv?.photos?.[photoIdx];
    if (!p) return;
    openLightbox(p.dataUrl, p.stage || 'مرفق', p.oneDrivePath, p.name);
  }

  function appendReviewNote(text: string): void {
    const ta = $<HTMLTextAreaElement>('rmNoteInput');
    if (!ta) return;
    ta.value =
      text === 'تم'
        ? 'تم'
        : ta.value && ta.value !== 'تم' && ta.value !== 'قيد المراجعة'
        ? `${ta.value} — ${text}`
        : text;
  }

  async function saveReviewDecision(): Promise<void> {
    if (currentSession?.role === 'viewer') return;
    if (!currentReviewId) return;
    const inv = appState.invoices.find((i) => i.id === currentReviewId);
    if (!inv) return;

    const status = ($<HTMLSelectElement>('rmStatusSelect')?.value || inv.status) as InvoiceRecord['status'];
    const quality = $<HTMLSelectElement>('rmQualitySelect')?.value || inv.quality || 'جيد جداً';
    const note = ($<HTMLTextAreaElement>('rmNoteInput')?.value || '').trim() || (status === 'معتمد' ? 'تم' : '');

    try {
      await fsUpdateInvoiceReview(inv.id, status, quality, note, inv);
      logAudit('مراجعة فاتورة', `أمر العمل ${inv.wo} ⇐ ${status} (${note})`);
      closeModal('reviewModal');
      showToast('تم حفظ قرار المراجعة بنجاح', 'success');
    } catch {
      showToast('تعذر حفظ قرار المراجعة في قاعدة البيانات', 'error');
    }
  }

  let staffPendingPhotos: InvoicePhoto[] = [];

  function renderStaffPendingPdf(): void {
    const grid = $('imPendingPdfGrid');
    if (!grid) return;
    if (!staffPendingPhotos.length) {
      grid.innerHTML = '';
      return;
    }
    grid.innerHTML = staffPendingPhotos
      .map((p, idx) => {
        const ext = p.name.split('.').pop()?.toUpperCase() || 'PDF';
        return `
      <div class="relative flex items-center gap-3 bg-white rounded-xl border border-slate-200 p-2.5 shadow-xs">
        <span class="px-2.5 py-1.5 rounded-lg bg-accent-100 text-se-blue font-black text-xs shrink-0">${ext}</span>
        <div class="min-w-0 flex-1">
          <div class="text-xs font-bold text-se-dark-blue truncate">${escapeHtml(p.stage)}</div>
          <div class="text-[10px] text-slate-500 truncate">${escapeHtml(p.name)}</div>
        </div>
        <button type="button" onclick="removeStaffPendingPdf(${idx})" class="w-6 h-6 rounded-full bg-rose-600 text-white text-xs font-bold flex items-center justify-center shrink-0 shadow">✕</button>
      </div>
    `;
      })
      .join('');
  }

  async function handleStaffPdfSelection(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const files = Array.from(input.files || []);
    if (!files.length) return;

    if (staffPendingPhotos.length >= 1) {
      showToast('يُسمح برفع ملف PDF واحد فقط لكل أمر عمل. احذف الملف الحالي أولاً لإعادة الرفع.', 'warning');
      input.value = '';
      return;
    }

    const file = files[0];
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      showToast('يُسمح برفع ملفات بصيغة PDF فقط', 'error');
      input.value = '';
      return;
    }

    const MAX_PDF_BYTES = 500 * 1024 * 1024;
    if (file.size > MAX_PDF_BYTES) {
      showToast('حجم الملف يتجاوز الحد الأقصى المسموح به (500 ميجابايت)', 'error');
      input.value = '';
      return;
    }

    const stage = $<HTMLSelectElement>('im_photoStageSelect')?.value || 'الفاتورة وصور التنفيذ قبل وبعد التنفيذ';
    const wo = ($<HTMLInputElement>('im_wo')?.value || '').trim() || 'NEW_WO';
    const contractor = $<HTMLSelectElement>('im_contractor')?.value || 'عام';

    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (ev) => resolve(String(ev.target?.result || ''));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const safeName = `${Date.now()}_${file.name.replace(/[^\w.\-\u0600-\u06FF]/g, '_')}`;
      const oneDrivePath = `${appState.dropbox.baseFolder}/${contractor}/${wo}/${safeName}`;
      staffPendingPhotos.push({ name: safeName, stage, dataUrl, oneDrivePath, synced: false });
      renderStaffPendingPdf();
      showToast('تم تجهيز وإرفاق ملف PDF بنجاح', 'success');
    } catch {
      showToast('تعذر معالجة ملف PDF المختار', 'error');
    } finally {
      input.value = '';
    }
  }

  function removeStaffPendingPdf(idx: number): void {
    staffPendingPhotos.splice(idx, 1);
    renderStaffPendingPdf();
  }

  function openStaffInvoiceModal(id: string | null = null): void {
    if (currentSession?.role === 'viewer') return;
    refreshDynamicContractorSelects();
    const inv = id ? appState.invoices.find((i) => i.id === id) : null;
    const setVal = (elId: string, val: string) => {
      const el = $<HTMLInputElement | HTMLSelectElement>(elId);
      if (el) el.value = val;
    };

    setVal('imId', inv ? inv.id : '');
    const heading = $('imHeading');
    if (heading) heading.textContent = inv ? `تعديل أمر العمل: ${inv.wo}` : 'إضافة فاتورة جديدة';
    setVal('im_wo', inv ? inv.wo : '');
    if (inv) setVal('im_contractor', inv.contractor);
    if (inv) setVal('im_consultant', inv.consultant);
    setVal('im_invoiceDate', inv ? inv.invoiceDate || '' : todayISO());
    if (inv) setVal('im_workType', inv.workType);
    setVal('im_workDesc', inv ? inv.workDesc : '');
    if (inv) setVal('im_equipType', inv.equipType);
    setVal('im_funcLoc', inv ? inv.funcLoc || '' : '');
    if (inv) setVal('im_office', inv.office);
    setVal('im_deliveryDate', inv ? inv.deliveryDate || '' : todayISO());
    setVal('im_status', inv ? inv.status : 'قيد المراجعة');
    setVal('im_note', inv ? inv.note || '' : '');
    staffPendingPhotos = inv && Array.isArray(inv.photos) ? [...inv.photos] : [];
    renderStaffPendingPdf();
    $('invoiceModal')?.classList.remove('hidden');
  }

  async function saveStaffInvoice(e: Event): Promise<void> {
    e.preventDefault();
    const id = $<HTMLInputElement>('imId')?.value || '';
    const existing = id ? appState.invoices.find((i) => i.id === id) : null;
    const wo = ($<HTMLInputElement>('im_wo')?.value || '').trim();
    if (!/^\d+$/.test(wo)) {
      showToast('رقم أمر العمل يجب أن يحتوي على أرقام فقط', 'error');
      $<HTMLInputElement>('im_wo')?.focus();
      return;
    }
    const duplicateWo = appState.invoices.find(
      (i) => i.wo.trim().toLowerCase() === wo.toLowerCase() && i.id !== (existing ? existing.id : '')
    );
    if (duplicateWo) {
      showToast(`رقم أمر العمل (${wo}) مسجل مسبقاً، لا يمكن تكراره`, 'error');
      $<HTMLInputElement>('im_wo')?.focus();
      return;
    }
    const contractor = $<HTMLSelectElement>('im_contractor')?.value || '';

    const submittingOverlay = $('invoiceSubmittingModal');
    const subTitleEl = $('submittingModalTitle');
    const subDescEl = $('submittingModalSub');
    if (subTitleEl) subTitleEl.textContent = existing ? 'جاري تحديث بيانات الفاتورة...' : 'جاري إضافة الفاتورة...';
    if (subDescEl) subDescEl.textContent = 'يرجى الانتظار لحظات حتى يكتمل الحفظ...';
    if (submittingOverlay) {
      submittingOverlay.classList.remove('hidden');
      refreshLucideIcons();
    }
    const submitBtn = $<HTMLButtonElement>('imSubmitBtn');
    if (submitBtn) submitBtn.disabled = true;

    try {
      let failedPhotoError = '';
      if (staffPendingPhotos.length && (await getValidDropboxToken())) {
        for (const p of staffPendingPhotos) {
          if (!p.synced) {
            p.oneDrivePath = `${appState.dropbox.baseFolder}/${contractor}/${wo}/${p.name}`;
            const uploaded = await uploadSinglePhotoToOneDrive(p, contractor, wo);
            if (uploaded.success) {
              p.synced = true;
            } else if (!failedPhotoError) {
              failedPhotoError = uploaded.error || 'تعذر رفع المرفق';
            }
          }
        }
      } else {
        staffPendingPhotos.forEach((p) => {
          p.oneDrivePath = `${appState.dropbox.baseFolder}/${contractor}/${wo}/${p.name}`;
        });
      }

      const record: InvoiceRecord = {
        id: existing ? existing.id : `inv_${Date.now()}`,
        seq: existing ? existing.seq : appState.invoices.length + 1,
        wo,
        contractor,
        consultant: $<HTMLSelectElement>('im_consultant')?.value || CONSULTANTS[0],
        invoiceDate: $<HTMLInputElement>('im_invoiceDate')?.value || '',
        workType: $<HTMLSelectElement>('im_workType')?.value || WORK_TYPES[0],
        workDesc: ($<HTMLInputElement>('im_workDesc')?.value || '').trim(),
        equipType: $<HTMLSelectElement>('im_equipType')?.value || EQUIP_TYPES[0],
        funcLoc: ($<HTMLInputElement>('im_funcLoc')?.value || '').trim(),
        office: $<HTMLSelectElement>('im_office')?.value || OFFICES[0],
        deliveryDate: $<HTMLInputElement>('im_deliveryDate')?.value || '',
        status: ($<HTMLSelectElement>('im_status')?.value || 'قيد المراجعة') as InvoiceRecord['status'],
        note: ($<HTMLInputElement>('im_note')?.value || '').trim(),
        quality: existing ? existing.quality : 'جيد جداً',
        checklist: existing ? existing.checklist : {},
        photos: [...staffPendingPhotos],
        updatedAt: new Date().toISOString(),
      };

      await fsSaveInvoice(record);
      await archiveInvoiceSummaryToCloud(record);
      if (existing) {
        logAudit('تعديل سجل', `تعديل أمر العمل ${wo}`);
        showToast('تم تحديث بيانات الفاتورة بنجاح', 'success');
      } else {
        logAudit('إضافة سجل', `إضافة أمر العمل ${wo} (${contractor})`);
        showToast('تم تقديم الفاتورة بنجاح', 'success');
      }
      if (failedPhotoError) {
        showToast(`⚠️ تم تقديم الفاتورة، ولكن تعذر رفع المرفق: ${failedPhotoError}`, 'warning');
      }
      closeModal('invoiceModal');
    } catch {
      showToast('تعذر حفظ بيانات الفاتورة في قاعدة البيانات', 'error');
    } finally {
      if (submittingOverlay) submittingOverlay.classList.add('hidden');
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  function deleteInvoice(id: string): void {
    const inv = appState.invoices.find((i) => i.id === id);
    if (!inv) return;
    openConfirmModal({
      title: 'حذف الفاتورة',
      message: `هل أنت متأكد من حذف أمر العمل (${inv.wo}) الخاص بـ (${inv.contractor})؟ لا يمكن التراجع عن هذا الإجراء.`,
      onConfirm: async () => {
        try {
          await fsDeleteInvoice(id);
          selectedInvoiceIds.delete(id);
          logAudit('حذف فاتورة', `تم حذف أمر العمل ${inv.wo}`);
          showToast('تم حذف الفاتورة من السجل', 'info');
        } catch {
          showToast('تعذر حذف الفاتورة من قاعدة البيانات', 'error');
        }
      },
    });
  }

  // ==================== USERS, CONTRACTORS & AUDIT ====================
  function renderUsersManagement(): void {
    if (appState.contractors.length === 0) appState.contractors = buildSeedContractors();
    if (appState.staffUsers.length === 0) appState.staffUsers = buildSeedStaffUsers();
    if (appState.auditLog.length === 0) appState.auditLog = buildSeedAuditLogs();

    const q = ($<HTMLInputElement>('contractorAdminSearch')?.value || '').trim().toLowerCase();
    const filtered = appState.contractors.filter((c) => c.name.toLowerCase().includes(q));

    const cBody = $('contractorsAdminBody');
    if (cBody) {
      cBody.innerHTML = filtered
        .map(
          (c) => `
        <tr class="hover:bg-slate-50">
          <td class="py-2.5 px-4 font-bold text-se-dark-blue">${escapeHtml(c.name)}</td>
          <td class="py-2.5 px-3">
            <div class="inline-flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 font-mono">
              <span id="pinVal_ctr_${escapeHtml(c.id)}" class="text-xs font-bold text-slate-700 dark:text-slate-200 select-all" data-pin="${escapeHtml(c.pin || '1000')}" data-masked="true">••••</span>
              <button type="button" onclick="toggleContractorPinDisplay('${escapeHtml(c.id)}')" class="p-0.5 text-slate-400 hover:text-se-mid-blue transition" title="إظهار / إخفاء الرقم السري" aria-label="إظهار / إخفاء الرقم السري">
                <i id="pinIcon_ctr_${escapeHtml(c.id)}" data-lucide="eye" class="w-3.5 h-3.5"></i>
              </button>
            </div>
          </td>
          <td class="py-2.5 px-3">
            <span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${c.active ? 'bg-emerald-100 text-emerald-800' : 'bg-se-tertiary-red/20 text-se-tertiary-red'}">${c.active ? 'نشط' : 'موقوف'}</span>
          </td>
          <td class="py-2.5 px-3 text-center whitespace-nowrap">
            <button onclick="changeContractorPin('${escapeHtml(c.id)}')" class="text-se-dark-blue hover:text-se-mid-blue font-bold ml-2">تعديل PIN</button>
            <button onclick="toggleContractorActive('${escapeHtml(c.id)}')" class="text-xs font-bold ${c.active ? 'text-rose-600' : 'text-se-tertiary-green'} hover:underline">${c.active ? 'إيقاف' : 'تفعيل'}</button>
          </td>
        </tr>
      `
        )
        .join('');
    }

    const roleAr: Record<string, string> = { admin: 'مدير نظام', reviewer: 'موظف شركة', viewer: 'مراقب' };
    const sBody = $('staffUsersBody');
    if (sBody) {
      sBody.innerHTML = appState.staffUsers
        .map(
          (u) => `
        <tr class="hover:bg-slate-50">
          <td class="py-2.5 px-3 font-bold">${escapeHtml(u.name)}</td>
          <td class="py-2.5 px-3 font-mono" dir="ltr">${escapeHtml(u.username)}</td>
          <td class="py-2.5 px-3">
            <div class="inline-flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 font-mono">
              <span id="passVal_st_${escapeHtml(u.username)}" class="text-xs font-bold text-slate-700 dark:text-slate-200 select-all" data-pass="${escapeHtml(u.password || (u.username === '100889' ? '1234' : 'SE@' + u.username))}" data-masked="true">••••••••</span>
              <button type="button" onclick="toggleStaffPassDisplay('${escapeHtml(u.username)}')" class="p-0.5 text-slate-400 hover:text-se-mid-blue transition" title="إظهار / إخفاء كلمة المرور" aria-label="إظهار / إخفاء كلمة المرور">
                <i id="passIcon_st_${escapeHtml(u.username)}" data-lucide="eye" class="w-3.5 h-3.5"></i>
              </button>
            </div>
          </td>
          <td class="py-2.5 px-3">
            ${
              u.username !== '100889'
                ? `
              <select onchange="changeStaffRole('${escapeHtml(u.username)}', this.value)" class="rounded-lg border border-slate-300 bg-white py-1 px-2 text-xs font-bold text-se-dark-blue outline-none focus:border-accent-500">
                <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>مدير نظام (كامل)</option>
                <option value="reviewer" ${u.role === 'reviewer' ? 'selected' : ''}>موظف شركة (مراجعة واعتماد)</option>
                <option value="viewer" ${u.role === 'viewer' ? 'selected' : ''}>مراقب (عرض وتقارير)</option>
              </select>
            `
                : `<span class="px-2 py-0.5 rounded-full bg-navy-900 text-white font-bold">${roleAr[u.role] || u.role}</span>`
            }
          </td>
          <td class="py-2.5 px-3 text-center whitespace-nowrap">
            <button onclick="changeStaffPassword('${escapeHtml(u.username)}')" class="text-se-dark-blue hover:text-se-mid-blue font-bold ml-2">تعديل كلمة المرور</button>
            ${u.username !== '100889' ? `<button onclick="removeStaffUser('${escapeHtml(u.username)}')" class="text-rose-600 hover:underline font-bold">حذف</button>` : '<span class="text-slate-400">أدمن رئيسي</span>'}
          </td>
        </tr>
      `
        )
        .join('');
    }

    const aBody = $('auditLogBody');
    if (aBody) {
      aBody.innerHTML = appState.auditLog
        .slice(0, 40)
        .map((l) => {
          const prefixMatch = l.details.match(/^\[فشل:\s*([^\]]+)\]\s*(.*)$/);
          const isFailed =
            Boolean(prefixMatch) ||
            /فشل|تعذر|خطأ|غير صحيح|مرفوض/.test(l.action) ||
            l.details.startsWith('❌');
          const failReason = prefixMatch ? prefixMatch[1].trim() : l.details;
          const restDetails = prefixMatch ? prefixMatch[2].trim() : '';
          const statusBadge = isFailed
            ? `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 font-extrabold whitespace-nowrap">✕ فشل</span>`
            : `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-extrabold whitespace-nowrap">✓ نجح</span>`;
          const detailsHtml = isFailed
            ? `<span class="font-bold text-rose-600">سبب الفشل: ${escapeHtml(failReason)}</span>${restDetails && restDetails !== failReason ? `<span class="block text-[11px] text-slate-500 mt-0.5">${escapeHtml(restDetails)}</span>` : ''}`
            : `<span class="text-slate-600">${escapeHtml(l.details)}</span>`;
          return `
        <tr class="hover:bg-slate-50">
          <td class="py-2 px-4 font-mono text-slate-500 whitespace-nowrap">${escapeHtml(l.time)}</td>
          <td class="py-2 px-4 font-bold text-se-dark-blue">${escapeHtml(l.user)}</td>
          <td class="py-2 px-4"><span class="px-2 py-0.5 rounded-md ${isFailed ? 'bg-rose-500/15 text-rose-700' : 'bg-se-mid-blue/20 text-se-blue'} font-bold">${escapeHtml(l.action)}</span></td>
          <td class="py-2 px-4">${statusBadge}</td>
          <td class="py-2 px-4">${detailsHtml}</td>
        </tr>
      `;
        })
        .join('');
    }
    refreshLucideIcons();
  }

  function toggleContractorPinDisplay(id: string): void {
    const span = document.getElementById(`pinVal_ctr_${id}`);
    const icon = document.getElementById(`pinIcon_ctr_${id}`);
    if (!span) return;
    const isMasked = span.getAttribute('data-masked') === 'true';
    const pin = span.getAttribute('data-pin') || '----';
    if (isMasked) {
      span.textContent = pin;
      span.setAttribute('data-masked', 'false');
      span.classList.add('text-se-mid-blue');
      if (icon) icon.setAttribute('data-lucide', 'eye-off');
    } else {
      span.textContent = '••••';
      span.setAttribute('data-masked', 'true');
      span.classList.remove('text-se-mid-blue');
      if (icon) icon.setAttribute('data-lucide', 'eye');
    }
    refreshLucideIcons();
  }

  function toggleStaffPassDisplay(username: string): void {
    const span = document.getElementById(`passVal_st_${username}`);
    const icon = document.getElementById(`passIcon_st_${username}`);
    if (!span) return;
    const isMasked = span.getAttribute('data-masked') === 'true';
    const pass = span.getAttribute('data-pass') || '----';
    if (isMasked) {
      span.textContent = pass;
      span.setAttribute('data-masked', 'false');
      span.classList.add('text-se-mid-blue');
      if (icon) icon.setAttribute('data-lucide', 'eye-off');
    } else {
      span.textContent = '••••••••';
      span.setAttribute('data-masked', 'true');
      span.classList.remove('text-se-mid-blue');
      if (icon) icon.setAttribute('data-lucide', 'eye');
    }
    refreshLucideIcons();
  }

  function changeContractorPin(idOrName: string): void {
    const c = appState.contractors.find((x) => x.id === idOrName || x.name === idOrName);
    if (!c) return;
    openConfirmModal({
      title: 'تعديل الرقم السري للمقاول',
      message: `أدخل الرقم السري (PIN) الجديد لحساب: ${c.name}`,
      withInput: true,
      placeholder: 'أدخل PIN جديداً (4 خانات على الأقل)',
      onConfirm: async (newPin) => {
        if (!newPin) return;
        if (newPin.length < 4) {
          showToast('الرقم السري (PIN) يجب أن يتكون من 4 خانات على الأقل.', 'warning');
          return;
        }
        try {
          await fsUpdateContractorPin(c.id, newPin, c);
          c.pin = newPin;
          c.updatedAt = new Date().toISOString();
          renderUsersManagement();
          logAudit('تعديل PIN مقاول', `تم تحديث الرقم السري للمقاول: ${c.name}`);
          showToast(`تم تحديث الرقم السري لـ ${c.name} وحفظه في قاعدة البيانات بنجاح`, 'success');
        } catch {
          showToast('تعذر حفظ الرقم السري في قاعدة البيانات', 'error');
        }
      },
    });
  }

  async function toggleContractorActive(idOrName: string): Promise<void> {
    const c = appState.contractors.find((x) => x.id === idOrName || x.name === idOrName);
    if (!c) return;
    const nextActive = !c.active;
    try {
      await fsToggleContractorActive(c.id, nextActive, c);
      c.active = nextActive;
      c.updatedAt = new Date().toISOString();
      renderUsersManagement();
      logAudit('تغيير حالة مقاول', `${c.name} ⇐ ${nextActive ? 'تفعيل' : 'إيقاف'}`);
      showToast(`تم ${nextActive ? 'تفعيل' : 'إيقاف'} حساب ${c.name} وحفظه في قاعدة البيانات`, 'info');
    } catch {
      showToast('تعذر تحديث حالة المقاول في قاعدة البيانات', 'error');
    }
  }

  function addNewContractorPrompt(): void {
    openConfirmModal({
      title: 'إضافة مقاول جديد للمنصة',
      message: 'أدخل اسم الشركة أو المؤسسة. سيتم إنشاء رقم سري (PIN) أولي وحفظه في قاعدة البيانات.',
      withInput: true,
      placeholder: 'مثال: شركة النور للمقاولات الكهربائية',
      onConfirm: async (name) => {
        if (!name) return;
        if (appState.contractors.some((c) => c.name === name)) {
          showToast('هذا المقاول مسجل مسبقاً', 'warning');
          return;
        }
        const pinBytes = new Uint32Array(1);
        crypto.getRandomValues(pinBytes);
        const initialPin = String(100000 + (pinBytes[0] % 900000));
        const newCtr: ContractorRecord = {
          id: `ctr_${Date.now()}`,
          name,
          pin: initialPin,
          active: true,
          updatedAt: new Date().toISOString(),
        };
        try {
          await fsCreateContractor(newCtr, initialPin);
          if (!appState.contractors.some((c) => c.id === newCtr.id)) {
            appState.contractors.push(newCtr);
          }
          if (!publicContractorNames.includes(name)) {
            publicContractorNames.push(name);
          }
          refreshDynamicContractorSelects();
          renderUsersManagement();
          logAudit('إضافة مقاول', `تمت إضافة المقاول: ${name}`);
          openConfirmModal({
            title: 'تم إنشاء حساب المقاول وحفظه في قاعدة البيانات',
            message: `الرقم السري الأولي لـ ${name}: ${initialPin}. يمكنك إظهاره أو تعديله في أي وقت من جدول المقاولين.`,
          });
        } catch {
          showToast('تعذر حفظ المقاول الجديد في قاعدة البيانات', 'error');
        }
      },
    });
  }

  async function addStaffUser(e: Event): Promise<void> {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const name = ($<HTMLInputElement>('newStaffName')?.value || '').trim();
    const username = sanitizeId(($<HTMLInputElement>('newStaffUser')?.value || '').trim()).toLowerCase();
    const password = ($<HTMLInputElement>('newStaffPass')?.value || '').trim();
    const role = ($<HTMLSelectElement>('newStaffRole')?.value || 'reviewer') as StaffRole;

    if (!name || !username || !password) return;
    if (password.length < 4) {
      showToast('كلمة المرور يجب أن تتكون من 4 خانات على الأقل.', 'warning');
      return;
    }
    if (appState.staffUsers.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
      showToast('اسم المستخدم موجود مسبقاً', 'error');
      return;
    }

    const newUser: StaffUser = {
      id: `st_${username}`,
      name,
      username,
      role,
      password,
      updatedAt: new Date().toISOString(),
    };

    try {
      await fsCreateStaffUser(newUser, password);
      if (!appState.staffUsers.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
        appState.staffUsers.push(newUser);
      }
      renderUsersManagement();
      logAudit('إضافة موظف', `حساب جديد: ${name} (${username})`);
      form.reset();
      showToast('تم إنشاء حساب الموظف وحفظه في قاعدة البيانات بنجاح', 'success');
    } catch {
      showToast('تعذر حفظ حساب الموظف في قاعدة البيانات', 'error');
    }
  }

  function changeStaffPassword(usernameOrId: string): void {
    if (currentSession?.role !== 'admin') {
      showToast('هذه العملية متاحة لمدير النظام فقط', 'warning');
      return;
    }
    const user = appState.staffUsers.find(
      (u) => u.username === usernameOrId || u.id === usernameOrId
    );
    if (!user) return;
    openConfirmModal({
      title: 'تعديل كلمة مرور موظف القسم',
      message: `أدخل كلمة المرور الجديدة لحساب: ${user.name} (${user.username})`,
      withInput: true,
      placeholder: 'أدخل كلمة مرور جديدة (4 خانات على الأقل)',
      onConfirm: async (newPass) => {
        if (!newPass) return;
        if (newPass.length < 4) {
          showToast('كلمة المرور يجب أن تتكون من 4 خانات على الأقل.', 'warning');
          return;
        }
        try {
          await fsUpdateStaffPassword(user.username, newPass, user);
          user.password = newPass;
          user.updatedAt = new Date().toISOString();
          renderUsersManagement();
          logAudit('تعديل كلمة مرور موظف', `تم تحديث كلمة مرور: ${user.name} (${user.username})`);
          showToast(`تم تحديث كلمة مرور ${user.name} وحفظها في قاعدة البيانات بنجاح`, 'success');
        } catch {
          showToast('تعذر تحديث كلمة مرور الموظف في قاعدة البيانات', 'error');
        }
      },
    });
  }

  async function removeStaffUser(usernameOrId: string): Promise<void> {
    const user = appState.staffUsers.find(
      (u) => u.username === usernameOrId || u.id === usernameOrId
    );
    if (!user || user.username === '100889') return;
    try {
      await fsDeleteStaffUser(user.username);
      appState.staffUsers = appState.staffUsers.filter((u) => u.username !== user.username);
      renderUsersManagement();
      logAudit('حذف موظف', `تم حذف حساب الموظف: ${user.name} (${user.username})`);
      showToast('تم حذف حساب الموظف من قاعدة البيانات', 'info');
    } catch {
      showToast('تعذر حذف حساب الموظف من قاعدة البيانات', 'error');
    }
  }

  async function changeStaffRole(usernameOrId: string, newRole: string): Promise<void> {
    const user = appState.staffUsers.find(
      (u) => u.username === usernameOrId || u.id === usernameOrId
    );
    if (!user || user.username === '100889') return;
    const roleAr: Record<string, string> = {
      admin: 'مدير نظام (كامل)',
      reviewer: 'موظف شركة (مراجعة واعتماد)',
      viewer: 'مراقب (عرض وتقارير)',
    };
    const validRole = (['admin', 'reviewer', 'viewer'].includes(newRole) ? newRole : 'reviewer') as StaffRole;
    try {
      await fsUpdateStaffRole(user.username, validRole, user);
      user.role = validRole;
      user.updatedAt = new Date().toISOString();
      renderUsersManagement();
      logAudit(
        'تعديل صلاحية موظف',
        `تم تغيير صلاحية ${user.name} (${user.username}) إلى: ${roleAr[validRole] || validRole}`
      );
      showToast(`تم تحديث صلاحية ${user.name} إلى ${roleAr[validRole] || validRole} وحفظها في قاعدة البيانات`, 'success');
    } catch {
      showToast('تعذر تحديث صلاحية الموظف في قاعدة البيانات', 'error');
    }
  }

  // ==================== CLOUD ARCHIVE (LOCAL SERVER PROXY) ====================
  let dropboxRefreshTimer: ReturnType<typeof setTimeout> | null = null;

  async function syncCloudStatusFromServer(): Promise<void> {
    try {
      const status = await cloudGetStatus();
      hasServerCloudToken = Boolean(status.hasToken);
      serverCloudTokenHint = status.tokenHint || '';
      if (status.baseFolder) appState.dropbox.baseFolder = status.baseFolder;
      if (status.connectedUser) {
        appState.dropbox.connectedUser = status.connectedUser;
      } else if (hasServerCloudToken) {
        const tested = await fjTestConnection({}).catch(() => null);
        if (tested?.ok) {
          appState.dropbox.connectedUser = tested.connectedUser || 'متصل بالسحابة';
        }
      }
      updateDropboxBadges();
      updateDropboxExpiryHint();
    } catch {
      // Local server may not be reachable in static-only preview
    }
  }

  // Returns 'server-managed' when the local server has a saved cloud token.
  async function getValidDropboxToken(_forceRefresh = false): Promise<string> {
    if (hasServerCloudToken) return 'server-managed';
    await syncCloudStatusFromServer();
    return hasServerCloudToken ? 'server-managed' : '';
  }

  function filejumpBaseSegments(): string[] {
    return String(appState.dropbox.baseFolder || 'Asset')
      .replace(/\\/g, '/')
      .split('/')
      .map((s) => s.trim())
      .filter((s) => s && s.toLowerCase() !== 'apps');
  }

  function scheduleDropboxTokenRefresh(): void {
    if (dropboxRefreshTimer) clearTimeout(dropboxRefreshTimer);
  }

  function updateDropboxExpiryHint(): void {
    const hintEl = $('odTokenExpiryHint');
    if (!hintEl) return;
    hintEl.textContent = hasServerCloudToken
      ? 'مفتاح الربط السحابي محفوظ ومخفي بأمان في قاعدة بيانات الخادم المحلي (يتصل تلقائياً عند فتح المنصة).'
      : 'أدخل مفتاح الربط السحابي ليتم حفظه في الخادم المحلي بأمان.';
  }

  function renderDropboxModule(): void {
    const setVal = (id: string, val: string) => {
      const el = $<HTMLInputElement>(id);
      if (el) el.value = val;
    };
    setVal('odClientId', 'Local Cloud Proxy (Secure Server)');
    setVal('odAppSecret', '');
    setVal('odRefreshToken', '');
    setVal('odBaseFolder', appState.dropbox.baseFolder || 'Asset');
    setVal('odAccessToken', '');
    const tokenEl = $<HTMLInputElement>('odAccessToken');
    if (tokenEl) {
      tokenEl.type = 'password';
      tokenEl.placeholder = hasServerCloudToken
        ? '•••••••••••••••••••••••••••• (محفوظ ومخفي — اتركه فارغاً للإبقاء عليه)'
        : 'أدخل مفتاح الربط السحابي (يُحفظ مخفياً في الخادم المحلي)';
    }

    // Update connection status hints in form labels
    const clientIdEl = $('odClientId');
    const appSecretEl = $('odAppSecret');
    const refreshTokenEl = $('odRefreshToken');
    if (clientIdEl && appState.dropbox.clientId) {
      clientIdEl.classList.add('border-emerald-400', 'bg-emerald-50');
      clientIdEl.classList.remove('border-slate-300', 'bg-slate-50');
    } else if (clientIdEl) {
      clientIdEl.classList.remove('border-emerald-400', 'bg-emerald-50');
      clientIdEl.classList.add('border-slate-300', 'bg-slate-50');
    }
    if (appSecretEl && appState.dropbox.appSecret) {
      appSecretEl.classList.add('border-emerald-400', 'bg-emerald-50');
      appSecretEl.classList.remove('border-slate-300', 'bg-slate-50');
    } else if (appSecretEl) {
      appSecretEl.classList.remove('border-emerald-400', 'bg-emerald-50');
      appSecretEl.classList.add('border-slate-300', 'bg-slate-50');
    }
    if (refreshTokenEl && appState.dropbox.refreshToken) {
      refreshTokenEl.classList.add('border-emerald-400', 'bg-emerald-50');
      refreshTokenEl.classList.remove('border-slate-300', 'bg-slate-50');
    } else if (refreshTokenEl) {
      refreshTokenEl.classList.remove('border-emerald-400', 'bg-emerald-50');
      refreshTokenEl.classList.add('border-slate-300', 'bg-slate-50');
    }

    updateDropboxBadges();
    updateDropboxExpiryHint();

    const tree: Record<string, Record<string, { photos: InvoicePhoto[]; hasCard: boolean }>> = {};
    let totalPhotos = 0;
    let totalWos = 0;

    // Gather all unique contractors from both contractor list and invoices
    const allContractors = new Set<string>();
    appState.contractors.forEach((c) => {
      if (c.name && c.name.trim()) allContractors.add(c.name.trim());
    });
    appState.invoices.forEach((inv) => {
      if (inv.contractor && inv.contractor.trim()) allContractors.add(inv.contractor.trim());
    });

    allContractors.forEach((c) => {
      tree[c] = {};
    });

    appState.invoices.forEach((inv) => {
      const c = inv.contractor?.trim() || 'عام';
      if (!tree[c]) tree[c] = {};
      tree[c][inv.wo] = {
        photos: inv.photos || [],
        hasCard: true,
      };
      totalWos++;
      totalPhotos += (inv.photos || []).length;
    });

    const totalEl = $('odTotalPhotosCount');
    if (totalEl) totalEl.textContent = String(totalPhotos);
    const totalWosEl = $('odTotalWosCount');
    if (totalWosEl) totalWosEl.textContent = String(totalWos);

    const base = appState.dropbox.baseFolder || 'Asset';
    const lines = [`📁 الأرشفة السحابية (Google & Microsoft): ${base}`];
    Object.entries(tree)
      .slice(0, 10)
      .forEach(([contractor, wos]) => {
        lines.push(`  ├─ 📂 ${contractor}`);
        const woEntries = Object.entries(wos);
        if (woEntries.length === 0) {
          lines.push(`  │   └─ 📄 بيانات_المقاول.txt`);
        } else {
          woEntries.slice(0, 5).forEach(([wo, data]) => {
            lines.push(`  │   ├─ 📂 ${wo}`);
            lines.push(`  │   │   ├─ 📄 بطاقة_أمر_العمل_${wo}.txt`);
            data.photos.slice(0, 3).forEach((p) => {
              lines.push(`  │   │   └─ 🖼️ ${p.name} ${p.synced ? '[مؤرشفة ✓]' : '[محلي]'}`);
            });
            if (data.photos.length > 3) {
              lines.push(`  │   │   └─ ... +${data.photos.length - 3} صور إضافية`);
            }
          });
          if (woEntries.length > 5) {
            lines.push(`  │   └─ ... +${woEntries.length - 5} أوامر عمل إضافية`);
          }
        }
      });
    const preview = $('odFolderTreePreview');
    if (preview) {
      preview.innerHTML = lines.map((l) => `<div class="whitespace-pre">${escapeHtml(l)}</div>`).join('');
    }
  }

  function updateDropboxBadges(): void {
    const cfg = appState.dropbox;
    const odBadge = $('odStatusBadge');
    if (odBadge) {
      if (cfg.connectedUser && hasServerCloudToken) {
        odBadge.textContent = `متصل (${cfg.connectedUser})`;
        odBadge.className = 'text-xs font-extrabold px-3 py-1 rounded-full bg-emerald-100 text-emerald-800';
      } else if (hasServerCloudToken) {
        odBadge.textContent = 'المفتاح محفوظ على الخادم';
        odBadge.className = 'text-xs font-extrabold px-3 py-1 rounded-full bg-blue-100 text-blue-800';
      } else {
        odBadge.textContent = 'غير مرتبط حالياً';
        odBadge.className = 'text-xs font-extrabold px-3 py-1 rounded-full bg-slate-100 text-slate-600';
      }
    }
    refreshLucideIcons();
  }

  async function saveDropboxConfig(): Promise<void> {
    const saveBtn = $('dropboxSaveBtn') as HTMLButtonElement | null;
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '⏳ جاري الحفظ...'; }

    const newBaseFolder =
      ($<HTMLInputElement>('odBaseFolder')?.value || '').trim() || 'Asset';
    const newToken = ($<HTMLInputElement>('odAccessToken')?.value || '').trim();

    appState.dropbox.baseFolder = newBaseFolder;
    saveLocalDropboxConfig(appState.dropbox);

    try {
      const serverRes = await cloudSaveConfig({
        ...(newToken ? { token: newToken } : {}),
        baseFolder: newBaseFolder,
      });
      hasServerCloudToken = Boolean(serverRes.hasToken);
      serverCloudTokenHint = serverRes.tokenHint || '';
      if (serverRes.connectedUser) appState.dropbox.connectedUser = serverRes.connectedUser;

      const savedToFirebase = await fsSaveOneDriveSettings({
        clientId: '',
        appSecret: '',
        refreshToken: '',
        accessToken: '',
        tokenExpiresAt: 0,
        tenantId: 'dropbox',
        baseFolder: appState.dropbox.baseFolder,
        connectedUser: appState.dropbox.connectedUser,
        updatedAt: new Date().toISOString(),
      });

      saveLocalDropboxConfig(appState.dropbox);
      renderDropboxModule();

      const folderPath = appState.dropbox.baseFolder || 'Asset';
      const tokenStatus = hasServerCloudToken ? '✔ مفتاح الربط محفوظ على الخادم المحلي' : '⚠ لم يُدخل مفتاح';
      showToast(
        savedToFirebase
          ? `✅ تم حفظ الإعدادات بأمان (الخادم المحلي + Firebase) ✓\nالمجلد: ${folderPath}\n${tokenStatus}`
          : `✅ تم حفظ الإعدادات على الخادم المحلي ✓\nالمجلد: ${folderPath}\n${tokenStatus}`,
        'success'
      );
      logAudit('حفظ إعدادات الأرشفة السحابية', `المجلد: ${folderPath} | ${tokenStatus}`);
    } catch (err: any) {
      showToast(`❌ تعذر حفظ الإعدادات: ${err?.message || 'خطأ في الاتصال'}`, 'error');
    } finally {
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'حفظ الإعدادات'; }
    }
  }

  async function testDropboxConnection(): Promise<void> {
    appState.dropbox.baseFolder =
      ($<HTMLInputElement>('odBaseFolder')?.value || '').trim() || 'Asset';
    const typedToken = ($<HTMLInputElement>('odAccessToken')?.value || '').trim();

    if (!typedToken && !hasServerCloudToken) {
      showToast('يرجى إدخال مفتاح الربط السحابي أولاً', 'warning');
      return;
    }

    showToast('جاري فحص الاتصال السحابي عبر الخادم المحلي...', 'info');

    const result = await fjTestConnection({ token: typedToken });
    if (!result.ok) {
      appState.dropbox.connectedUser = '';
      updateDropboxBadges();
      const errMsg = result.error || 'مفتاح غير صالح';
      logAudit('اتصال الأرشفة السحابية', `فحص الربط السحابي للمجلد: ${appState.dropbox.baseFolder}`, {
        failed: true,
        reason: errMsg,
      });
      showToast(`تعذر الاتصال السحابي: ${errMsg}`, 'error');
      return;
    }

    hasServerCloudToken = true;
    appState.dropbox.connectedUser = result.connectedUser || 'متصل بالسحابة';
    saveLocalDropboxConfig(appState.dropbox);
    try {
      await fsSaveOneDriveSettings({
        clientId: '',
        appSecret: '',
        refreshToken: '',
        accessToken: '',
        tokenExpiresAt: 0,
        tenantId: 'dropbox',
        baseFolder: appState.dropbox.baseFolder,
        connectedUser: appState.dropbox.connectedUser,
        updatedAt: new Date().toISOString(),
      });
    } catch {
      // Settings persistence is best-effort; the connection itself succeeded.
    }

    await syncCloudStatusFromServer();
    renderDropboxModule();
    logAudit('اتصال الأرشفة السحابية', `تم التحقق بنجاح: ${appState.dropbox.connectedUser}`);
    showToast(`تم الاتصال بنجاح ✓ (${appState.dropbox.connectedUser})`, 'success');
  }

  function cleanDropboxBasePath(_raw: string): string {
    // Human-readable representation of the Filejump base folder path.
    const segs = filejumpBaseSegments();
    return segs.length ? segs.join(' / ') : 'Asset';
  }

  async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
    try {
      const res = await fetch(dataUrl);
      return await res.blob();
    } catch {
      const parts = dataUrl.split(',');
      const mime = parts[0].match(/:(.*?);/)?.[1] || 'image/jpeg';
      if (parts[0].includes('base64')) {
        const bstr = atob(parts[1]);
        let n = bstr.length;
        const u8arr = new Uint8Array(n);
        while (n--) {
          u8arr[n] = bstr.charCodeAt(n);
        }
        return new Blob([u8arr], { type: mime });
      } else {
        const text = decodeURIComponent(parts[1] || '');
        return new Blob([text], { type: mime });
      }
    }
  }

  /**
   * Upload a file (or text content) to Filejump under `pathUnderBase`, where the
   * leading segments become nested Filejump folders (created on demand and cached)
   * and the final segment is the file name. Returns `fj:<id>` as the stored path.
   */
  async function archiveInvoiceSummaryToCloud(inv: InvoiceRecord): Promise<{ success: boolean; error?: string }> {
    try {
      if (!(await getValidDropboxToken())) {
        return { success: false, error: 'مفتاح الأرشفة السحابية غير مضبوط على الخادم المحلي' };
      }
      const cleanSeg = (s: string) => String(s || '').replace(/[\\/:*?"<>|]/g, '_').trim();
      const cSeg = cleanSeg(inv.contractor || 'عام');
      const woSeg = cleanSeg(inv.wo || 'عام');
      const summaryCardContent = [
        '================================================================================',
        'الشركة السعودية للكهرباء | Saudi Electricity Company',
        'إدارة استلام الأصول - بطاقة أمر عمل رسمية',
        '================================================================================',
        `رقم أمر العمل (WO): ${inv.wo}`,
        `اسم المقاول: ${inv.contractor}`,
        `الاستشاري المشرف: ${inv.consultant || 'غير محدد'}`,
        `المكتب: ${inv.office || 'غير محدد'}`,
        `نوع العمل: ${inv.workType || 'غير محدد'}`,
        `وصف العمل: ${inv.workDesc || 'لا يوجد وصف'}`,
        `تاريخ الفاتورة: ${inv.invoiceDate || 'غير محدد'}`,
        `حالة الفاتورة: ${inv.status || 'قيد المراجعة'}`,
        `الملاحظات: ${inv.note || 'لا توجد ملاحظات'}`,
        `تاريخ الأرشفة: ${new Date().toLocaleString('ar-SA')}`,
        '================================================================================',
      ].join('\r\n');
      const res = await uploadFileOrTextToDropbox(`${cSeg}/${woSeg}/بطاقة_أمر_العمل_${woSeg}.txt`, summaryCardContent, '');
      return { success: res.success, error: res.error };
    } catch (err: any) {
      return { success: false, error: err?.message || 'تعذر الاتصال بالخادم المحلي' };
    }
  }

  async function uploadFileOrTextToDropbox(
    pathUnderBase: string,
    content: Blob | string,
    _token: string
  ): Promise<{ success: boolean; path: string; error?: string }> {
    const cleanSeg = (s: string) => String(s || '').replace(/[\\/:*?"<>|]/g, '_').trim();
    const allSegs = pathUnderBase
      .split('/')
      .map((seg) => cleanSeg(seg))
      .filter(Boolean);
    if (!allSegs.length) return { success: false, path: '', error: 'مسار الملف غير صالح' };

    const fileName = allSegs[allSegs.length - 1];
    const dirSegs = [...filejumpBaseSegments(), ...allSegs.slice(0, -1)];

    const blob =
      typeof content === 'string'
        ? new Blob([content], { type: 'text/plain;charset=utf-8' })
        : content;

    if (!(await getValidDropboxToken())) {
      return { success: false, path: '', error: 'لم يتم إدخال مفتاح الأرشفة السحابية على الخادم المحلي' };
    }

    try {
      const uploaded = await cloudUploadViaServer({
        fileName,
        dirSegments: dirSegs,
        blob,
      });
      return { success: true, path: uploaded.path || `fj:${uploaded.id}` };
    } catch (err: any) {
      console.error('Cloud upload via local server failed:', err);
      return { success: false, path: '', error: err?.message || 'خطأ في الاتصال بالخادم المحلي' };
    }
  }

  async function uploadSinglePhotoToDropbox(
    photo: InvoicePhoto,
    contractor?: string,
    wo?: string
  ): Promise<{ success: boolean; error?: string; path?: string }> {
    if (!(await getValidDropboxToken())) {
      return { success: false, error: 'لا يوجد مفتاح ربط سحابي محفوظ على الخادم المحلي' };
    }

    const cleanSeg = (s: string) => String(s || '').replace(/[\\/:*?"<>|]/g, '_').trim();
    const contractorSeg = cleanSeg(contractor || currentSession?.name || 'عام');
    const woSeg = cleanSeg(wo || 'عام');
    let fileNameSeg = cleanSeg(photo.name || `photo_${Date.now()}.jpg`);
    if (!fileNameSeg.includes('.')) {
      const mime = photo.dataUrl?.match(/:(.*?);/)?.[1] || '';
      const ext = mime.includes('png') ? '.png' : mime.includes('svg') ? '.svg' : mime.includes('pdf') ? '.pdf' : '.jpg';
      fileNameSeg += ext;
    }

    let blob: Blob;
    try {
      blob = await dataUrlToBlob(photo.dataUrl);
    } catch (e: any) {
      return { success: false, error: 'تعذر تحويل بيانات الصورة: ' + (e?.message || '') };
    }

    const subPath = `${contractorSeg}/${woSeg}/${fileNameSeg}`;
    const result = await uploadFileOrTextToDropbox(subPath, blob, '');
    if (result.success) {
      photo.oneDrivePath = result.path;
      photo.synced = true;
    }
    return result;
  }

  async function syncAllPhotosToDropbox(): Promise<void> {
    let token = await getValidDropboxToken(false).catch(() => '');
    if (!token) {
      showToast('يرجى حفظ إعدادات Dropbox وتجديد التوكن أولاً لإتمام المزامنة', 'warning');
      return;
    }

    const container = $('dropboxSyncProgressContainer');
    const bar = $('dropboxSyncProgressBar');
    const text = $('dropboxSyncProgressText');
    const titleEl = $('dropboxSyncProgressTitle');
    if (container) container.classList.remove('hidden');
    if (titleEl) titleEl.textContent = 'جاري تحضير ملفات ومجلدات المقاولين وأوامر العمل...';

    // 1. Gather all contractors
    const allContractorNames = new Set<string>();
    appState.contractors.forEach((c) => {
      if (c.name && c.name.trim()) allContractorNames.add(c.name.trim());
    });
    appState.invoices.forEach((inv) => {
      if (inv.contractor && inv.contractor.trim()) allContractorNames.add(inv.contractor.trim());
    });
    if (currentSession?.name && currentSession.type === 'contractor') {
      allContractorNames.add(currentSession.name.trim());
    }

    // 2. Prepare sync items
    interface SyncItem {
      type: 'wo_summary' | 'photo' | 'contractor_info' | 'master_report';
      subPath: string;
      getContent: () => Promise<Blob | string>;
      label: string;
      invRef?: InvoiceRecord;
      photoRef?: InvoicePhoto;
    }

    const items: SyncItem[] = [];
    const cleanSeg = (s: string) => String(s || '').replace(/[\\/:*?"<>|]/g, '_').trim();

    // Map invoices per contractor
    const wosByContractor: Record<string, InvoiceRecord[]> = {};
    allContractorNames.forEach((c) => {
      wosByContractor[c] = [];
    });
    appState.invoices.forEach((inv) => {
      const c = inv.contractor?.trim() || 'عام';
      if (!wosByContractor[c]) wosByContractor[c] = [];
      wosByContractor[c].push(inv);
    });

    // A. For every work order, add summary card + photos
    appState.invoices.forEach((inv) => {
      const cSeg = cleanSeg(inv.contractor || 'عام');
      const woSeg = cleanSeg(inv.wo || 'عام');

      // Summary text card for work order
      const summaryCardContent = [
        '================================================================================',
        'الشركة السعودية للكهرباء | Saudi Electricity Company',
        'إدارة استلام الأصول - منصة متابعة فواتير الصيانة والطوارئ',
        '================================================================================',
        `رقم أمر العمل (Work Order): ${inv.wo}`,
        `المقاول المنفذ: ${inv.contractor || 'غير محدد'}`,
        `الاستشاري المشرف: ${inv.consultant || 'غير محدد'}`,
        `المكتب المشرف: ${inv.office || 'غير محدد'}`,
        `نوع العمل: ${inv.workType || 'غير محدد'}`,
        `وصف العمل: ${inv.workDesc || 'لا يوجد وصف'}`,
        `الموقع الوظيفي (Functional Loc): ${inv.funcLoc || 'غير محدد'}`,
        `نوع المعدة (Equipment Type): ${inv.equipType || 'غير محدد'}`,
        `تاريخ الفاتورة: ${inv.invoiceDate || 'غير محدد'}`,
        `تاريخ التسليم: ${inv.deliveryDate || 'غير محدد'}`,
        `حالة الفاتورة الحالية: ${inv.status || 'قيد المراجعة'}`,
        `تقييم الجودة: ${inv.quality || 'غير محدد'}`,
        `الملاحظات: ${inv.note || 'لا توجد ملاحظات'}`,
        '--------------------------------------------------------------------------------',
        'قائمة التحقق والفحص (Checklist):',
        `- مطابقة نظم المعلومات الجغرافية (GIS): ${inv.checklist?.gis ? 'نعم / مطابق ✓' : 'لا / غير مكتمل'}`,
        `- مطابقة نظام ساب (SAP): ${inv.checklist?.sap ? 'نعم / مطابق ✓' : 'لا / غير مكتمل'}`,
        `- الفحص المسبق والاختبار (Pre-test): ${inv.checklist?.pretest ? 'نعم / تم ✓' : 'لا / لم يتم'}`,
        `- مطابقة الصور المرفقة للموقع (Photos Match): ${inv.checklist?.photosMatch ? 'نعم / مطابقة ✓' : 'لا / غير مطابقة'}`,
        `- شريط التحذير والسلامة (Warning Tape): ${inv.checklist?.warningTape ? 'نعم / مطابق ✓' : 'لا / غير مطابق'}`,
        '--------------------------------------------------------------------------------',
        `عدد الصور والمرفقات المسجلة: ${(inv.photos || []).length}`,
        `تاريخ وتوقيت الأرشفة والمزامنة مع Dropbox: ${new Date().toLocaleString('ar-SA')}`,
        '================================================================================',
      ].join('\r\n');

      items.push({
        type: 'wo_summary',
        subPath: `${cSeg}/${woSeg}/بطاقة_أمر_العمل_${woSeg}.txt`,
        getContent: async () => summaryCardContent,
        label: `بطاقة أمر العمل ${inv.wo} للمقاول ${inv.contractor}`,
        invRef: inv,
      });

      // Photos
      (inv.photos || []).forEach((photo) => {
        if (photo.dataUrl) {
          let fileNameSeg = cleanSeg(photo.name || `photo_${Date.now()}.jpg`);
          if (!fileNameSeg.includes('.')) {
            const mime = photo.dataUrl.match(/:(.*?);/)?.[1] || '';
            const ext = mime.includes('png') ? '.png' : mime.includes('svg') ? '.svg' : mime.includes('pdf') ? '.pdf' : '.jpg';
            fileNameSeg += ext;
          }
          items.push({
            type: 'photo',
            subPath: `${cSeg}/${woSeg}/${fileNameSeg}`,
            getContent: async () => dataUrlToBlob(photo.dataUrl),
            label: `صورة (${fileNameSeg}) لأمر العمل ${inv.wo}`,
            invRef: inv,
            photoRef: photo,
          });
        }
      });
    });

    // B. For contractors with no invoices, create contractor profile card
    allContractorNames.forEach((cName) => {
      const wos = wosByContractor[cName] || [];
      if (wos.length === 0) {
        const cSeg = cleanSeg(cName);
        const record = appState.contractors.find((c) => c.name === cName);
        const contractorCardContent = [
          '================================================================================',
          'الشركة السعودية للكهرباء | Saudi Electricity Company',
          'إدارة استلام الأصول - منصة متابعة فواتير الصيانة والطوارئ',
          '================================================================================',
          `اسم المقاول: ${cName}`,
          `حالة الاعتماد في المنصة: ${record ? (record.active ? 'نشط ومصرح له ✓' : 'موقوف') : 'مسجل'}`,
          `تاريخ وتوقيت إنشاء المجلد في Dropbox: ${new Date().toLocaleString('ar-SA')}`,
          '================================================================================',
        ].join('\r\n');

        items.push({
          type: 'contractor_info',
          subPath: `${cSeg}/بيانات_المقاول.txt`,
          getContent: async () => contractorCardContent,
          label: `مجلد وبيانات المقاول: ${cName}`,
        });
      }
    });

    // C. Master index report in the base directory
    const masterReportContent = [
      '================================================================================',
      'الشركة السعودية للكهرباء | Saudi Electricity Company',
      'إدارة استلام الأصول - التقرير الشامل لحصر ومزامنة المقاولين وأوامر العمل',
      '================================================================================',
      `تاريخ وتوقيت التقرير: ${new Date().toLocaleString('ar-SA')}`,
      `المسار الأساسي في Dropbox: ${cleanDropboxBasePath(appState.dropbox.baseFolder)}`,
      `إجمالي المقاولين: ${allContractorNames.size}`,
      `إجمالي أوامر العمل: ${appState.invoices.length}`,
      '--------------------------------------------------------------------------------',
      'حصر المقاولين وأوامر العمل المزامنة:',
      ...Array.from(allContractorNames).map((cName) => {
        const wos = wosByContractor[cName] || [];
        const woList = wos.length
          ? wos.map((w) => `    └─ أمر عمل: ${w.wo} | ${w.workType || 'صيانة'} | الحالة: ${w.status}`).join('\r\n')
          : '    (لا توجد أوامر عمل مسجلة حالياً لهذا المقاول)';
        return `📂 المقاول: ${cName} (${wos.length} أمر عمل)\r\n${woList}`;
      }),
      '================================================================================',
    ].join('\r\n');

    items.push({
      type: 'master_report',
      subPath: 'فهرس_وحصر_أوامر_العمل_والمقاولين.txt',
      getContent: async () => masterReportContent,
      label: 'تقرير وحصر أوامر العمل الشامل',
    });

    if (!items.length) {
      showToast('لا توجد بيانات مسجلة في المنصة للمزامنة حالياً', 'info');
      if (container) container.classList.add('hidden');
      return;
    }

    const total = items.length;
    let successCount = 0;
    let failCount = 0;
    let syncedWoCount = 0;
    let syncedPhotosCount = 0;
    let lastError = '';

    if (titleEl) titleEl.textContent = `جاري مزامنة كافة المقاولين وأوامر العمل (${total} عنصراً)...`;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      try {
        const content = await item.getContent();
        const res = await uploadFileOrTextToDropbox(item.subPath, content, token);
        if (res.success) {
          successCount++;
          if (item.type === 'wo_summary') syncedWoCount++;
          if (item.type === 'photo') {
            syncedPhotosCount++;
            if (item.photoRef) {
              item.photoRef.synced = true;
              item.photoRef.oneDrivePath = res.path;
            }
          }
        } else {
          failCount++;
          lastError = res.error || 'خطأ أثناء الرفع';
          if (lastError.includes('missing_scope') || lastError.includes('files.content.write')) {
            lastError = 'صلاحية الكتابة مفقودة (missing_scope: files.content.write). يرجى تفعيل صلاحية files.content.write في تبويب Permissions بتطبيق Dropbox ثم إعادة توليد التوكن.';
            // Add remaining items to failCount and break to avoid 600+ failed requests
            failCount += (items.length - 1 - i);
            break;
          }
        }
      } catch (e: any) {
        failCount++;
        lastError = e?.message || 'خطأ غير معروف';
      }

      const done = i + 1;
      const pct = Math.round((done / total) * 100);
      if (bar) bar.style.width = `${pct}%`;
      if (text) {
        text.textContent = `${done} / ${total} (${pct}%) — أوامر العمل: ${syncedWoCount} | الصور: ${syncedPhotosCount}`;
      }
    }

    // Persist updated photo sync statuses to Firestore
    const modifiedInvoices = appState.invoices.filter((inv) => (inv.photos || []).some((p) => p.synced));
    for (const inv of modifiedInvoices) {
      await fsUpdateInvoicePhotos(inv.id, inv.photos, inv).catch(() => {});
    }

    renderDropboxModule();

    // ── Sync Result Panel ──────────────────────────────────────────────
    const resultBox = $('dropboxSyncResultBox');
    const basePath  = cleanDropboxBasePath(appState.dropbox.baseFolder);
    const isSuccess = successCount > 0;
    const hasErrors = failCount > 0;

    if (resultBox) {
      const bgClass     = isSuccess ? (hasErrors ? 'bg-amber-50 border-amber-300' : 'bg-emerald-50 border-emerald-300') : 'bg-red-50 border-red-300';
      const iconClass   = isSuccess ? (hasErrors ? 'text-amber-500' : 'text-emerald-500') : 'text-red-500';
      const titleIcon   = isSuccess ? (hasErrors ? '⚠️' : '✅') : '❌';
      const titleText   = isSuccess
        ? (hasErrors ? 'اكتملت المزامنة مع أخطاء جزئية' : 'اكتملت المزامنة بنجاح كامل')
        : 'فشلت عملية المزامنة';

      resultBox.className = `rounded-xl border p-4 space-y-3 ${bgClass}`;
      resultBox.innerHTML = `
        <div class="flex items-center gap-2">
          <span class="text-xl">${titleIcon}</span>
          <span class="font-extrabold text-sm ${iconClass}">${titleText}</span>
          <button onclick="this.closest('#dropboxSyncResultBox').classList.add('hidden')"
            class="mr-auto text-slate-400 hover:text-slate-600 text-lg leading-none font-bold">×</button>
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
          <div class="bg-white rounded-xl p-3 border border-slate-200 shadow-sm">
            <div class="text-2xl font-extrabold text-se-mid-blue">${allContractorNames.size}</div>
            <div class="text-[11px] font-bold text-slate-500 mt-0.5">مقاول / مجلد</div>
          </div>
          <div class="bg-white rounded-xl p-3 border border-slate-200 shadow-sm">
            <div class="text-2xl font-extrabold text-se-dark-blue">${syncedWoCount}</div>
            <div class="text-[11px] font-bold text-slate-500 mt-0.5">أمر عمل</div>
          </div>
          <div class="bg-white rounded-xl p-3 border border-slate-200 shadow-sm">
            <div class="text-2xl font-extrabold text-emerald-600">${syncedPhotosCount}</div>
            <div class="text-[11px] font-bold text-slate-500 mt-0.5">صورة مرفوعة</div>
          </div>
          <div class="bg-white rounded-xl p-3 border border-slate-200 shadow-sm">
            <div class="text-2xl font-extrabold ${hasErrors ? 'text-red-500' : 'text-slate-300'}">${failCount}</div>
            <div class="text-[11px] font-bold text-slate-500 mt-0.5">فشل الرفع</div>
          </div>
        </div>
        <div class="flex items-center gap-2 bg-white rounded-xl border border-slate-200 px-3 py-2" dir="ltr">
          <svg class="w-4 h-4 shrink-0 text-se-mid-blue" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"/></svg>
          <span class="text-xs font-mono font-bold text-slate-700 truncate">${basePath}</span>
        </div>
        ${hasErrors && lastError ? `<p class="text-xs text-red-600 font-semibold">آخر خطأ: ${lastError}</p>` : ''}
        <p class="text-[11px] text-slate-400 font-medium text-left" dir="ltr">${new Date().toLocaleString('ar-SA')}</p>
      `;
      resultBox.classList.remove('hidden');
      resultBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    if (isSuccess) {
      logAudit(
        'مزامنة شاملة للأرشفة السحابية',
        `تم نقل ومزامنة ${syncedWoCount} أمر عمل و ${allContractorNames.size} مقاول و ${syncedPhotosCount} صورة | المسار: ${basePath}`,
        hasErrors
          ? { failed: true, reason: `تعذر رفع ${failCount} عنصر${lastError ? ` (${lastError})` : ''}` }
          : undefined
      );
      showToast(
        hasErrors
          ? `تمت مزامنة ${syncedWoCount} أمر عمل و ${syncedPhotosCount} صورة، وتعذر رفع ${failCount} عنصر`
          : `اكتملت المزامنة ✓ — ${allContractorNames.size} مقاول | ${syncedWoCount} أمر عمل | ${syncedPhotosCount} صورة`,
        hasErrors ? 'warning' : 'success'
      );
    } else {
      logAudit(
        'مزامنة شاملة للأرشفة السحابية',
        `المسار: ${basePath}`,
        { failed: true, reason: lastError || 'فشل رفع العناصر إلى التخزين السحابي' }
      );
      showToast(`❌ فشلت المزامنة السحابية: ${lastError}`, 'error');
    }

    setTimeout(() => {
      if (container) container.classList.add('hidden');
    }, 6000);
  }

  // Aliases for full backward compatibility
  const renderOneDriveModule = renderDropboxModule;
  const updateOneDriveBadges = updateDropboxBadges;
  const saveOneDriveConfig = saveDropboxConfig;
  const connectOneDriveOAuth = testDropboxConnection;
  const verifyOneDriveToken = testDropboxConnection;
  const uploadSinglePhotoToOneDrive = uploadSinglePhotoToDropbox;
  const syncLocalPhotosToOneDrive = syncAllPhotosToDropbox;

  // ==================== DRAG SCROLL & LIVE RE-RENDER ====================
  function enableDragScroll(el: HTMLElement | null): void {
    if (!el || el.dataset.dragInit) return;
    el.dataset.dragInit = '1';
    let isDown = false;
    let startX = 0;
    let startY = 0;
    let scrollLeft = 0;
    let scrollTop = 0;

    el.addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement)?.closest('button, a, input, select, textarea, label')) return;
      isDown = true;
      el.classList.add('is-dragging');
      startX = e.pageX - el.offsetLeft;
      startY = e.pageY - el.offsetTop;
      scrollLeft = el.scrollLeft;
      scrollTop = el.scrollTop;
    });
    const stopDrag = () => {
      isDown = false;
      el.classList.remove('is-dragging');
    };
    el.addEventListener('mouseleave', stopDrag);
    el.addEventListener('mouseup', stopDrag);
    el.addEventListener('mousemove', (e) => {
      if (!isDown) return;
      e.preventDefault();
      const x = e.pageX - el.offsetLeft;
      const y = e.pageY - el.offsetTop;
      el.scrollLeft = scrollLeft - (x - startX) * 1.25;
      el.scrollTop = scrollTop - (y - startY) * 1.25;
    });
  }

  function refreshActiveView(): void {
    if (destroyed) return;
    if (!currentSession) {
      // On login screen, refresh contractor dropdown if open
      const dd = $('contractorDropdownList');
      if (dd && !dd.classList.contains('hidden')) {
        renderContractorDropdown($<HTMLInputElement>('contractorSearchInput')?.value || '');
      }
      return;
    }

    if (currentSession.type === 'contractor') {
      renderContractorKPIs();
      renderContractorTable();
      return;
    }

    // Staff portal: keep live role in sync if changed by admin in Firestore
    const liveUser = appState.staffUsers.find((u) => u.username === currentSession?.username);
    if (liveUser && liveUser.role !== currentSession.role) {
      currentSession.role = liveUser.role;
      applyStaffRoleVisibility();
    }

    if (currentStaffSection === 'dashboard') dashCtrl.renderDashboard();
    else if (currentStaffSection === 'invoices') renderStaffInvoicesTable();
    else if (currentStaffSection === 'reports') dashCtrl.renderReportsModule();
    else if (currentStaffSection === 'users') renderUsersManagement();
    else if (currentStaffSection === 'onedrive') renderOneDriveModule();
  }

  function maybeHideBootOverlay(): void {
    if (bootHidden || destroyed) return;

    const remainingMs = bootSplashDurationMs - (Date.now() - bootStartedAt);
    if (remainingMs > 0) {
      if (!bootHideTimer) {
        bootHideTimer = setTimeout(() => {
          bootHideTimer = null;
          maybeHideBootOverlay();
        }, remainingMs);
      }
      return;
    }

    bootHidden = true;
    const overlay = $('dbBootOverlay');
    if (overlay) {
      overlay.classList.add('hidden');
      refreshLucideIcons();
    }
  }

  function togglePasswordVisibility(inputId: string, btn?: HTMLElement): void {
    const inp = $(inputId) as HTMLInputElement | null;
    if (!inp) return;
    const isPass = inp.type === 'password';
    inp.type = isPass ? 'text' : 'password';
    if (btn) {
      const icon = btn.querySelector('[data-lucide]');
      if (icon) {
        icon.setAttribute('data-lucide', isPass ? 'eye-off' : 'eye');
        refreshLucideIcons();
      }
    }
  }

  // ==================== WINDOW GLOBAL HANDLERS ====================
  const w = window as unknown as Record<string, unknown>;
  const bindings: Record<string, unknown> = {
    togglePasswordVisibility,
    switchLoginTab,
    openContractorDropdown,
    toggleContractorDropdown,
    filterContractorDropdown,
    selectContractorFromList,
    handleContractorLogin,
    handleStaffLogin,
    openResetPasswordModal,
    handleResetPassword,
    logout,
    exitPlatformApp,
    closeModal,
    openLightbox,
    switchContractorTab,
    renderContractorTable,
    openInvoicePhotosLightbox,
    editContractorInvoice,
    resetContractorForm,
    checkDuplicateWo,
    updateChecklistProgress,
    handlePhotoSelection,
    openPendingPhotoLightbox,
    removePendingPhoto,
    submitContractorInvoice,
    toggleMobileSidebar,
    switchStaffSection,
    renderDashboard: dashCtrl.renderDashboard,
    resetDashFilters: dashCtrl.resetDashFilters,
    selectDashKpiCard: dashCtrl.selectDashKpiCard,
    closeDashDrilldown: dashCtrl.closeDashDrilldown,
    renderDashDrilldown: dashCtrl.renderDashDrilldown,
    exportDashboardPdf: dashCtrl.exportDashboardPdf,
    exportDashboardExcel: dashCtrl.exportDashboardExcel,
    exportFullExcel: dashCtrl.exportFullExcel,
    downloadDirectPdf: dashCtrl.downloadDirectPdf,
    triggerNativePdfPrint: dashCtrl.triggerNativePdfPrint,
    downloadReportHtml: dashCtrl.downloadReportHtml,
    printExecutiveReport: dashCtrl.printExecutiveReport,
    printSingleWorkOrder: dashCtrl.printSingleWorkOrder,
    renderStaffInvoicesTable,
    toggleSingleInvSelect,
    toggleSelectAllInv,
    bulkApproveSelected,
    openReviewModal,
    openReviewPhotoLightbox,
    appendReviewNote,
    saveReviewDecision,
    openStaffInvoiceModal,
    handleStaffPdfSelection,
    removeStaffPendingPdf,
    saveStaffInvoice,
    deleteInvoice,
    exportFilteredStaffInvoicesExcel,
    renderUsersManagement,
    toggleContractorPinDisplay,
    toggleStaffPassDisplay,
    changeContractorPin,
    toggleContractorActive,
    addNewContractorPrompt,
    addStaffUser,
    removeStaffUser,
    changeStaffPassword,
    changeStaffRole,
    saveDropboxConfig,
    testDropboxConnection,
    syncAllPhotosToDropbox,
    saveOneDriveConfig,
    connectOneDriveOAuth,
    verifyOneDriveToken,
    syncLocalPhotosToOneDrive,
    promptAddCatalogItem,
    selectContractorKpiCard,
    closeContractorKpiDrilldown,
    exportContractorExcel,
    __getCurrentReviewId: () => currentReviewId,
  };

  Object.entries(bindings).forEach(([k, fn]) => {
    w[k] = fn;
  });

  const handleDocClick = (e: MouseEvent) => {
    const dd = $('contractorDropdownList');
    const inp = $('contractorSearchInput');
    if (dd && inp && !dd.contains(e.target as Node) && !inp.contains(e.target as Node)) {
      dd.classList.add('hidden');
    }
  };
  document.addEventListener('click', handleDocClick);

  function startSessionSubscriptions(session: SessionInfo): void {
    if (unsubFirestore) {
      unsubFirestore();
      unsubFirestore = null;
    }
    unsubFirestore = subscribeAllCollections({
      onStaff: (staff) => {
        appState.staffUsers = staff.length > 0 ? staff : (appState.staffUsers.length > 0 ? appState.staffUsers : buildSeedStaffUsers());
        maybeHideBootOverlay();
        refreshActiveView();
      },
      onContractors: (contractors) => {
        appState.contractors = contractors.length > 0 ? contractors : (appState.contractors.length > 0 ? appState.contractors : buildSeedContractors());
        refreshDynamicContractorSelects();
        maybeHideBootOverlay();
        refreshActiveView();
      },
      onInvoices: (invoices) => {
        appState.invoices = invoices.length > 0 ? invoices : (appState.invoices.length > 0 ? appState.invoices : buildSeedInvoices());
        populateStaticSelects();
        refreshDynamicMonthSelect();
        maybeHideBootOverlay();
        refreshActiveView();
      },
      onAuditLogs: (logs) => {
        appState.auditLog = logs.length > 0 ? logs : (appState.auditLog.length > 0 ? appState.auditLog : buildSeedAuditLogs());
        if (currentSession?.type === 'staff' && currentStaffSection === 'users') {
          renderUsersManagement();
        }
      },
      onOneDrive: (settings) => {
        appState.dropbox = {
          ...appState.dropbox,
          baseFolder: settings.baseFolder || appState.dropbox.baseFolder || 'Asset',
          connectedUser: settings.connectedUser || appState.dropbox.connectedUser,
          updatedAt: settings.updatedAt || appState.dropbox.updatedAt,
        };
        saveLocalDropboxConfig(appState.dropbox);
        updateDropboxBadges();
        updateDropboxExpiryHint();
        if (currentSession?.type === 'staff' && currentStaffSection === 'onedrive') {
          renderDropboxModule();
        }
      },
      onError: (err) => {
        console.warn('Firestore subscription notice:', err);
        if (appState.invoices.length === 0) {
          appState.invoices = buildSeedInvoices();
          refreshDynamicMonthSelect();
        }
        if (appState.contractors.length === 0) {
          appState.contractors = buildSeedContractors();
          refreshDynamicContractorSelects();
        }
        if (appState.staffUsers.length === 0) {
          appState.staffUsers = buildSeedStaffUsers();
        }
        if (appState.auditLog.length === 0) {
          appState.auditLog = buildSeedAuditLogs();
        }
        maybeHideBootOverlay();
        refreshActiveView();
      },
    }, session);

    if (session.type === 'staff' && session.role === 'admin' && window.location.hash.includes('access_token=')) {
      const params = new URLSearchParams(window.location.hash.slice(1));
      const token = params.get('access_token');
      if (token) {
        appState.dropbox.accessToken = token;
        window.history.replaceState(null, '', window.location.pathname);
        void testDropboxConnection();
      }
    }
  }

  async function handleAuthState(user: import('firebase/auth').User | null): Promise<void> {
    if (destroyed) return;
    if (unsubFirestore) {
      unsubFirestore();
      unsubFirestore = null;
    }

    if (!user) {
      if (currentSession) {
        return;
      }
      currentSession = null;
      appState.invoices = buildSeedInvoices();
      appState.contractors = buildSeedContractors();
      appState.staffUsers = buildSeedStaffUsers();
      appState.auditLog = buildSeedAuditLogs();
      $('contractorView')?.classList.add('hidden');
      $('staffView')?.classList.add('hidden');
      $('loginView')?.classList.remove('hidden');
      return;
    }

    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/auth/session', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      const result = (await response.json().catch(() => ({}))) as {
        session?: SessionInfo;
        error?: string;
      };
      if (response.status === 401) {
        await signOut(auth);
        return;
      }
      let resolvedSession: SessionInfo | undefined = result.session;
      if (!response.ok || !resolvedSession) {
        const claims = (await user.getIdTokenResult()).claims;
        if (claims.type && claims.name) {
          resolvedSession = {
            type: claims.type as 'staff' | 'contractor',
            name: String(claims.name),
            username: claims.username as string | undefined,
            contractorId: claims.contractorId as string | undefined,
            role: claims.role as any,
          };
        } else {
          throw new Error(result.error || 'تعذر التحقق من الجلسة.');
        }
      }

      currentSession = resolvedSession;
      if (appState.invoices.length === 0) appState.invoices = buildSeedInvoices();
      if (appState.contractors.length === 0) appState.contractors = buildSeedContractors();
      if (appState.staffUsers.length === 0) appState.staffUsers = buildSeedStaffUsers();
      if (appState.auditLog.length === 0) appState.auditLog = buildSeedAuditLogs();
      const localStored = loadLocalDropboxConfig();
      appState.dropbox = {
        ...dropboxConfig,
        baseFolder: localStored?.baseFolder || appState.dropbox.baseFolder || 'Asset',
        connectedUser: localStored?.connectedUser || appState.dropbox.connectedUser || '',
      };
      void syncCloudStatusFromServer();
      $('loginView')?.classList.add('hidden');
      if (resolvedSession.type === 'contractor') {
        $('staffView')?.classList.add('hidden');
        enterContractorPortal();
      } else {
        $('contractorView')?.classList.add('hidden');
        enterStaffPortal();
      }
      startSessionSubscriptions(resolvedSession);
      refreshActiveView();
    } catch (error) {
      if (!destroyed) showToast(error instanceof Error ? error.message : 'تعذر استعادة الجلسة.', 'error');
    }
  }

  // ==================== FIRESTORE BOOTSTRAP ====================
  populateStaticSelects();
  refreshLucideIcons();
  void syncCloudStatusFromServer();

  const percentEl = $('dbBootPercentText');
  if (percentEl) {
    const pTimer = setInterval(() => {
      if (bootHidden || destroyed) {
        clearInterval(pTimer);
        return;
      }
      const elapsed = Date.now() - bootStartedAt;
      const pct = Math.min(100, Math.round((elapsed / bootSplashDurationMs) * 100));
      percentEl.textContent = `${pct}%`;
      if (pct >= 100) clearInterval(pTimer);
    }, 40);
  }

  maybeHideBootOverlay();
  const unsubscribeAuth = onAuthStateChanged(auth, (user) => {
    void handleAuthState(user);
  });

  let allowCleanExitWithoutPrompt = false;

  function exitPlatformApp(): void {
    openConfirmModal({
      title: 'إغلاق البرنامج بالكامل',
      message: 'هل تريد إغلاق المنصة بالكامل؟',
      onConfirm: async () => {
        allowCleanExitWithoutPrompt = true;
        try {
          await fetch('/api/shutdown?immediate=1', { method: 'POST', keepalive: true });
        } catch {
          // Ignore
        }
        try {
          window.close();
        } catch {
          // Ignore
        }
        document.body.innerHTML =
          '<div dir="rtl" style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f172a;color:#fff;font-family:Cairo,sans-serif;text-align:center;padding:24px;"><div><h2 style="font-size:22px;font-weight:800;margin-bottom:8px;">تم إغلاق المنصة والخادم المحلي بنجاح</h2><p style="color:#94a3b8;font-size:14px;">تم إنهاء جميع العمليات والاتصالات. يمكنك إغلاق هذه النافذة الآن.</p></div></div>';
      },
    });
  }

  const handleBeforeUnload = (e: BeforeUnloadEvent): void => {
    if (allowCleanExitWithoutPrompt) return;
    e.preventDefault();
    e.returnValue = 'هل تريد إغلاق المنصة بالكامل؟';
  };

  const handlePageHide = (e: PageTransitionEvent): void => {
    if (e.persisted) return;
    try {
      navigator.sendBeacon('/api/shutdown');
    } catch {
      // Ignore
    }
  };

  window.addEventListener('beforeunload', handleBeforeUnload);
  window.addEventListener('pagehide', handlePageHide);

  return () => {
    destroyed = true;
    if (bootHideTimer) clearTimeout(bootHideTimer);
    document.removeEventListener('click', handleDocClick);
    window.removeEventListener('beforeunload', handleBeforeUnload);
    window.removeEventListener('pagehide', handlePageHide);
    unsubscribeAuth();
    if (unsubFirestore) unsubFirestore();
    dashCtrl.destroyAllCharts();
  };
}
