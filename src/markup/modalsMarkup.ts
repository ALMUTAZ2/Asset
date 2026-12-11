export const MODALS_MARKUP = `
  <!-- ==================== MODAL 1: STAFF REVIEW & APPROVAL MODAL ==================== -->
  <div id="reviewModal" class="hidden fixed inset-0 z-50 bg-se-extra-dark-blue/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
    <div class="bg-white rounded-3xl shadow-2xl max-w-3xl w-full max-h-[92vh] overflow-y-auto animate-fade-up">
      <div class="sticky top-0 bg-se-dark-blue text-white px-6 py-4 flex items-center justify-between rounded-t-3xl z-10">
        <div>
          <p class="text-xs text-se-light-blue">مراجعة واعتماد أمر العمل</p>
          <h3 id="rmTitle" class="text-lg font-extrabold">رقم أمر العمل: ---</h3>
        </div>
        <button onclick="closeModal('reviewModal')" class="p-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white">
          <i data-lucide="x" class="w-5 h-5"></i>
        </button>
      </div>

      <div class="p-6 space-y-5">
        <div id="rmDetailsGrid" class="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs"></div>

        <!-- Quality Checklist Display -->
        <div id="rmChecklistBox" class="bg-slate-50 rounded-2xl p-4 border border-slate-200"></div>

        <!-- Attached Photos Gallery -->
        <div>
          <h4 class="text-xs font-extrabold text-se-dark-blue mb-2 flex items-center gap-1.5">
            <i data-lucide="images" class="w-4 h-4 text-se-mid-blue"></i>
            الملفات المرفقة ومسار الأرشفة السحابية
          </h4>
          <div id="rmPhotosGrid" class="grid grid-cols-2 sm:grid-cols-4 gap-3"></div>
        </div>

        <!-- Staff Decision Section -->
        <div id="rmDecisionArea" class="bg-se-navy-50/70 rounded-2xl p-4 border border-se-navy-100 space-y-4">
          <h4 class="text-sm font-extrabold text-se-dark-blue">قرار المراجعة والتقييم</h4>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block text-xs font-bold text-se-dark-blue mb-1">حالة الاعتماد</label>
              <select id="rmStatusSelect" class="w-full rounded-xl border border-slate-300 bg-white py-2.5 px-3 text-xs font-bold outline-none">
                <option value="معتمد">معتمد (تم)</option>
                <option value="قيد المراجعة">قيد المراجعة</option>
                <option value="ملاحظات معلقة">ملاحظات معلقة (تتطلب تعديل المقاول)</option>
                <option value="مرفوض">مرفوض (غير معتمد)</option>
              </select>
            </div>
            <div>
              <label class="block text-xs font-bold text-se-dark-blue mb-1">تقييم حالة التنفيذ</label>
              <select id="rmQualitySelect" class="w-full rounded-xl border border-slate-300 bg-white py-2.5 px-3 text-xs font-bold outline-none">
                <option value="ممتاز">ممتاز</option>
                <option value="جيد جداً">جيد جداً</option>
                <option value="جيد">جيد</option>
                <option value="سوء جودة التنفيذ">سوء جودة التنفيذ</option>
              </select>
            </div>
          </div>

          <div>
            <label class="block text-xs font-bold text-se-dark-blue mb-1.5">ملاحظات سريعة (اضغط للإضافة):</label>
            <div class="flex flex-wrap gap-1.5 mb-2" id="quickNoteChips"></div>
            <textarea id="rmNoteInput" rows="2" placeholder="اكتب ملاحظة المراجعة أو سبب الرفض..."
              class="w-full rounded-xl border border-slate-300 bg-white p-3 text-xs font-semibold outline-none"></textarea>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 pt-2">
            <button type="button" onclick="printSingleWorkOrder(window.__getCurrentReviewId())" class="px-4 py-2.5 rounded-xl bg-slate-200 hover:bg-slate-300 text-se-dark-blue text-xs font-bold flex items-center gap-1.5">
              <i data-lucide="printer" class="w-4 h-4"></i>
              <span>طباعة بطاقة أمر العمل</span>
            </button>
            <div class="flex gap-2">
              <button type="button" onclick="closeModal('reviewModal')" class="px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-slate-700 text-xs font-bold">إلغاء</button>
              <button type="button" id="rmSaveBtn" onclick="saveReviewDecision()" class="px-6 py-2.5 rounded-xl bg-se-mid-blue hover:bg-se-blue text-white text-xs font-extrabold shadow">
                حفظ قرار المراجعة
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>

  <!-- ==================== MODAL 2: STAFF ADD/EDIT INVOICE MODAL ==================== -->
  <div id="invoiceModal" class="hidden fixed inset-0 z-50 bg-se-extra-dark-blue/60 flex items-center justify-center p-4 overflow-y-auto">
    <div class="bg-white rounded-3xl shadow-2xl max-w-2xl w-full max-h-[92vh] overflow-y-auto animate-fade-up">
      <div class="bg-se-dark-blue text-white px-6 py-4 flex items-center justify-between rounded-t-3xl">
        <h3 id="imHeading" class="text-base font-extrabold">إضافة فاتورة جديدة</h3>
        <button onclick="closeModal('invoiceModal')" class="p-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white">
          <i data-lucide="x" class="w-5 h-5"></i>
        </button>
      </div>
      <form onsubmit="saveStaffInvoice(event)" class="p-6 grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
        <input type="hidden" id="imId" />
        <div>
          <label class="block font-bold mb-1 text-se-dark-blue">رقم أمر العمل *</label>
          <input type="text" id="im_wo" required inputmode="numeric" pattern="[0-9]+" oninput="this.value=this.value.replace(/[^0-9]/g,'')" class="w-full rounded-xl border border-slate-300 bg-slate-50 py-2 px-3 font-mono font-bold" dir="ltr" />
        </div>
        <div>
          <label class="block font-bold mb-1 text-se-dark-blue">المقاول *</label>
          <select id="im_contractor" required class="w-full rounded-xl border border-slate-300 bg-slate-50 py-2 px-3 font-semibold"></select>
        </div>
        <div>
          <label class="block font-bold mb-1 text-se-dark-blue">الاستشاري *</label>
          <select id="im_consultant" required class="w-full rounded-xl border border-slate-300 bg-slate-50 py-2 px-3 font-semibold"></select>
        </div>
        <div>
          <label class="block font-bold mb-1 text-se-dark-blue">تاريخ الفاتورة</label>
          <input type="date" id="im_invoiceDate" class="w-full rounded-xl border border-slate-300 bg-slate-50 py-2 px-3 font-semibold" />
        </div>
        <div>
          <label class="block font-bold mb-1 text-se-dark-blue">نوع العمل *</label>
          <select id="im_workType" required class="w-full rounded-xl border border-slate-300 bg-slate-50 py-2 px-3 font-semibold"></select>
        </div>
        <div>
          <label class="block font-bold mb-1 text-se-dark-blue">وصف العمل *</label>
          <div class="flex gap-1.5">
            <input type="text" id="im_workDesc" list="workDescList" required class="flex-1 rounded-xl border border-slate-300 bg-slate-50 py-2 px-3 font-semibold" />
            <button type="button" onclick="promptAddCatalogItem('workDesc', 'im_workDesc')" title="إضافة وصف عمل جديد للقائمة"
              class="px-3 py-2 rounded-xl bg-se-mid-blue/10 hover:bg-se-mid-blue text-se-mid-blue hover:text-white border border-se-mid-blue/30 text-xs font-extrabold whitespace-nowrap transition">+ إضافة</button>
          </div>
        </div>
        <div>
          <label class="block font-bold mb-1 text-se-dark-blue">نوع المعدة *</label>
          <select id="im_equipType" required class="w-full rounded-xl border border-slate-300 bg-slate-50 py-2 px-3 font-semibold"></select>
        </div>
        <div>
          <label class="block font-bold mb-1 text-se-dark-blue">الموقع الوظيفي</label>
          <input type="text" id="im_funcLoc" class="w-full rounded-xl border border-slate-300 bg-slate-50 py-2 px-3 font-mono" dir="ltr" />
        </div>
        <div>
          <label class="block font-bold mb-1 text-se-dark-blue">المكتب *</label>
          <select id="im_office" required class="w-full rounded-xl border border-slate-300 bg-slate-50 py-2 px-3 font-semibold"></select>
        </div>
        <div>
          <label class="block font-bold mb-1 text-se-dark-blue">تاريخ التسليم للأصول</label>
          <input type="date" id="im_deliveryDate" class="w-full rounded-xl border border-slate-300 bg-slate-50 py-2 px-3 font-semibold" />
        </div>
        <div>
          <label class="block font-bold mb-1 text-se-dark-blue">الحالة</label>
          <select id="im_status" class="w-full rounded-xl border border-slate-300 bg-slate-50 py-2 px-3 font-bold">
            <option value="قيد المراجعة">قيد المراجعة</option>
            <option value="معتمد">معتمد</option>
            <option value="ملاحظات معلقة">ملاحظات معلقة</option>
            <option value="مرفوض">مرفوض</option>
          </select>
        </div>
        <div>
          <label class="block font-bold mb-1 text-se-dark-blue">ملاحظة</label>
          <input type="text" id="im_note" class="w-full rounded-xl border border-slate-300 bg-slate-50 py-2 px-3" />
        </div>

        <!-- Optional Single PDF Upload -->
        <div class="sm:col-span-2 border-2 border-dashed border-slate-300 hover:border-se-mid-blue rounded-2xl p-4 bg-slate-50/70 transition">
          <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h4 class="text-xs font-extrabold text-se-dark-blue">إرفاق ملف الأعمال والفاتورة (اختياري - PDF)</h4>
              <p class="text-[11px] text-slate-500">يُسمح برفع ملف PDF واحد فقط لكل أمر عمل بحد أقصى 500 ميجابايت.</p>
            </div>
            <div class="flex items-center gap-1.5">
              <label class="text-[11px] font-bold text-slate-600">تصنيف الملف:</label>
              <select id="im_photoStageSelect" class="rounded-lg border border-slate-300 bg-white py-1 px-2 text-[11px] font-bold outline-none">
                <option value="الفاتورة وصور التنفيذ قبل وبعد التنفيذ">الفاتورة وصور التنفيذ قبل وبعد التنفيذ</option>
              </select>
            </div>
          </div>
          <label for="im_pdfInput" class="flex flex-col items-center justify-center py-4 px-3 bg-white rounded-xl border border-slate-200 cursor-pointer hover:bg-se-light-blue/10 transition text-center">
            <i data-lucide="cloud-upload" class="w-6 h-6 text-se-mid-blue mb-1"></i>
            <span class="text-xs font-bold text-se-dark-blue">اضغط لاختيار ملف PDF واحد فقط (اختياري)</span>
            <span class="text-[11px] text-slate-400 mt-0.5">الحد الأقصى 500 ميجابايت — لاستبدال الملف احذفه أولاً ثم أعد الرفع</span>
            <input type="file" id="im_pdfInput" accept=".pdf,application/pdf" class="hidden" onchange="handleStaffPdfSelection(event)" />
          </label>
          <div id="imPendingPdfGrid" class="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5"></div>
        </div>

        <div class="sm:col-span-2 flex justify-end gap-2 pt-3 border-t border-slate-100">
          <button type="button" onclick="closeModal('invoiceModal')" class="px-4 py-2.5 rounded-xl bg-slate-100 font-bold text-slate-700">إلغاء</button>
          <button type="submit" id="imSubmitBtn" class="px-6 py-2.5 rounded-xl bg-se-mid-blue hover:bg-se-blue text-white font-extrabold">حفظ الفاتورة</button>
        </div>
      </form>
    </div>
  </div>

  <!-- ==================== MODAL 3: FULLSCREEN ATTACHMENT & PDF PREVIEW ==================== -->
  <div id="lightboxModal" class="hidden fixed inset-0 z-[70] bg-black/90 flex flex-col w-screen h-screen" onclick="closeModal('lightboxModal')">
    <div class="w-full h-full flex flex-col bg-se-extra-dark-blue overflow-hidden" onclick="event.stopPropagation()">
      <div class="px-5 py-3 bg-se-dark-blue text-white flex flex-wrap items-center justify-between gap-3 shrink-0 border-b border-white/10">
        <div class="min-w-0">
          <div id="lbTitle" class="text-sm font-extrabold truncate">معاينة المرفق</div>
          <div id="lbPath" class="text-[11px] text-se-light-blue font-mono truncate" dir="ltr"></div>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <a id="lbDownloadBtn" href="#" download class="px-4 py-2 rounded-xl bg-se-mid-blue hover:bg-se-blue text-white text-xs font-extrabold flex items-center gap-1.5 shadow transition">
            <i data-lucide="download" class="w-4 h-4"></i>
            <span>تحميل الملف</span>
          </a>
          <button onclick="closeModal('lightboxModal')" class="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-rose-600 text-white text-xs font-bold flex items-center gap-1.5 transition">
            <i data-lucide="x" class="w-4 h-4"></i>
            <span>إغلاق</span>
          </button>
        </div>
      </div>
      <div class="flex-1 w-full h-full p-2 sm:p-4 flex flex-col items-center justify-center bg-black/50 overflow-hidden">
        <img id="lbImage" src="" alt="صورة مرفقة" class="max-w-full max-h-full rounded-xl object-contain" />
        <iframe id="lbPdfFrame" class="hidden w-full h-full rounded-xl bg-white border-0 shadow-2xl" title="معاينة ملف PDF"></iframe>
        <div id="lbDocView" class="hidden flex flex-col items-center justify-center text-white text-center p-6 space-y-3">
          <i data-lucide="file-text" class="w-16 h-16 text-se-light-blue"></i>
          <p id="lbDocName" class="text-sm font-bold"></p>
        </div>
      </div>
    </div>
  </div>

  <!-- ==================== MODAL 4: CUSTOM CONFIRM / PROMPT MODAL ==================== -->
  <div id="confirmModal" class="hidden fixed inset-0 z-[80] bg-se-extra-dark-blue/60 flex items-center justify-center p-4">
    <div class="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 animate-fade-up space-y-4">
      <div class="flex items-center gap-3">
        <div class="w-10 h-10 rounded-xl bg-se-light-blue/20 text-se-mid-blue flex items-center justify-center shrink-0">
          <i data-lucide="help-circle" class="w-5 h-5"></i>
        </div>
        <h3 id="cmTitle" class="text-base font-extrabold text-se-dark-blue">تأكيد الإجراء</h3>
      </div>
      <p id="cmMessage" class="text-xs sm:text-sm text-slate-600 leading-relaxed"></p>
      <input type="text" id="cmInput" class="hidden w-full rounded-xl border border-slate-300 bg-slate-50 py-2.5 px-3 text-sm font-semibold outline-none" />
      <div class="flex justify-end gap-2 pt-2">
        <button type="button" onclick="closeModal('confirmModal')" class="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold">إلغاء</button>
        <button type="button" id="cmConfirmBtn" class="px-5 py-2 rounded-xl bg-se-mid-blue hover:bg-se-blue text-white text-xs font-extrabold">تأكيد</button>
      </div>
    </div>
  </div>

  <!-- ==================== MODAL 5: RESET PASSWORD MODAL ==================== -->
  <div id="resetPassModal" class="hidden fixed inset-0 z-[90] bg-se-extra-dark-blue/65 flex items-center justify-center p-4">
    <div class="bg-white rounded-3xl shadow-2xl max-w-md w-full overflow-hidden animate-fade-up">
      <div class="bg-se-dark-blue text-white px-6 py-4 flex items-center justify-between">
        <div class="flex items-center gap-2">
          <i data-lucide="key-round" class="w-5 h-5 text-se-light-blue"></i>
          <h3 class="text-base font-extrabold">إعادة تعيين كلمة المرور</h3>
        </div>
        <button onclick="closeModal('resetPassModal')" class="p-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white">
          <i data-lucide="x" class="w-4 h-4"></i>
        </button>
      </div>
      <form onsubmit="handleResetPassword(event)" class="p-6 space-y-4 text-xs">
        <div>
          <label class="block font-extrabold text-se-dark-blue mb-1">الرقم الوظيفي *</label>
          <input type="text" id="rp_username" required placeholder="أدخل الرقم الوظيفي"
            class="w-full rounded-xl border border-slate-300 bg-slate-50 py-2.5 px-3 font-mono font-bold outline-none text-left" dir="ltr" />
        </div>
        <div>
          <label class="block font-extrabold text-se-dark-blue mb-1">كلمة المرور الحالية *</label>
          <input type="password" id="rp_currentPass" required placeholder="أدخل كلمة المرور الحالية"
            class="w-full rounded-xl border border-slate-300 bg-slate-50 py-2.5 px-3 font-mono outline-none text-left" dir="ltr" />
        </div>
        <div>
          <label class="block font-extrabold text-se-dark-blue mb-1">كلمة المرور الجديدة *</label>
          <input type="password" id="rp_newPass" required minlength="4" autocomplete="new-password" placeholder="4 خانات على الأقل"
            class="w-full rounded-xl border border-slate-300 bg-slate-50 py-2.5 px-3 font-mono outline-none text-left" dir="ltr" />
        </div>
        <div>
          <label class="block font-extrabold text-se-dark-blue mb-1">تأكيد كلمة المرور الجديدة *</label>
          <input type="password" id="rp_confirmPass" required minlength="4" autocomplete="new-password" placeholder="أعد كتابة كلمة المرور الجديدة"
            class="w-full rounded-xl border border-slate-300 bg-slate-50 py-2.5 px-3 font-mono outline-none text-left" dir="ltr" />
        </div>
        <div id="rp_error" class="hidden p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-bold"></div>
        <div class="flex justify-end gap-2 pt-2">
          <button type="button" onclick="closeModal('resetPassModal')" class="px-4 py-2.5 rounded-xl bg-slate-100 font-bold text-slate-700">إلغاء</button>
          <button type="submit" class="px-5 py-2.5 rounded-xl bg-se-mid-blue hover:bg-se-blue text-white font-extrabold shadow">حفظ كلمة المرور الجديدة</button>
        </div>
      </form>
    </div>
  </div>

  <!-- ==================== MODAL 6: PRINT / PDF REPORT PREVIEW MODAL ==================== -->
  <div id="printPreviewModal" class="hidden fixed inset-0 z-[85] bg-se-extra-dark-blue/75 flex items-center justify-center p-3 sm:p-6">
    <div class="bg-white rounded-3xl shadow-2xl max-w-5xl w-full max-h-[92vh] flex flex-col overflow-hidden animate-fade-up">
      <div class="bg-se-dark-blue text-white px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div class="flex items-center gap-2">
          <i data-lucide="file-text" class="w-5 h-5 text-se-light-blue"></i>
          <h3 class="text-sm sm:text-base font-extrabold">معاينة التقرير التنفيذي (جاهز للطباعة والحفظ كـ PDF)</h3>
        </div>
        <div class="flex items-center gap-2">
          <button type="button" id="btnDownloadPdfDirect" onclick="downloadDirectPdf()" class="px-4 py-2 rounded-xl bg-se-mid-blue hover:bg-se-blue text-white text-xs font-extrabold flex items-center gap-1.5 shadow transition">
            <i data-lucide="file-down" class="w-4 h-4"></i>
            <span>حفظ PDF مباشرة</span>
          </button>
          <button type="button" onclick="triggerNativePdfPrint()" class="px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold flex items-center gap-1.5 transition">
            <i data-lucide="printer" class="w-4 h-4"></i>
            <span>طباعة</span>
          </button>
          <button type="button" onclick="downloadReportHtml()" class="px-3.5 py-2 rounded-xl bg-se-tertiary-green hover:bg-se-tertiary-green/90 text-white text-xs font-bold flex items-center gap-1.5 transition">
            <i data-lucide="download" class="w-4 h-4"></i>
            <span>تنزيل HTML</span>
          </button>
          <button type="button" onclick="closeModal('printPreviewModal')" class="p-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white">
            <i data-lucide="x" class="w-5 h-5"></i>
          </button>
        </div>
      </div>
      <div id="printPreviewBody" class="p-6 overflow-y-auto flex-1 bg-white text-right" dir="rtl"></div>
    </div>
  </div>
  <!-- ==================== INVOICE SUBMITTING OVERLAY ==================== -->
  <div id="invoiceSubmittingModal" class="hidden fixed inset-0 z-[125] bg-se-extra-dark-blue/70 backdrop-blur-md flex items-center justify-center p-4">
    <div class="bg-white rounded-3xl max-w-sm w-full p-7 shadow-2xl border border-slate-200 text-center space-y-4">
      <div class="w-16 h-16 mx-auto rounded-2xl bg-gradient-to-br from-[#0080FF] to-[#0027B9] text-white flex items-center justify-center shadow-lg shadow-[#0080FF]/30">
        <i data-lucide="send" class="w-7 h-7 animate-pulse"></i>
      </div>
      <div class="space-y-1.5">
        <h3 id="submittingModalTitle" class="text-base font-black text-se-dark-blue">جاري تقديم الفاتورة لقسم استلام الأصول</h3>
        <p id="submittingModalSub" class="text-xs text-slate-500 font-semibold">يرجى الانتظار لحظات حتى يكتمل التقديم...</p>
      </div>
      <div class="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
        <div class="h-full w-2/3 bg-gradient-to-r from-[#0080FF] via-[#32C2FF] to-[#00FF86] rounded-full animate-pulse"></div>
      </div>
    </div>
  </div>
`;
